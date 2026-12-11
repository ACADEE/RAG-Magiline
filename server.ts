import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import zlib from 'zlib';
import express from 'express';
import type { Request, Response } from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  isValidId,
  requireAuth,
  sanitizeFileName,
  type AuthenticatedRequest,
} from './server/auth.ts';
import {
  getDocumentKind,
  getDocumentMimeType,
  PdfValidationError,
  validateAndExtractDocument,
  validateRestoredDocumentQuick,
  type ExtractedChunkDraft,
} from './server/documentExtractor.ts';
import {
  analyzeVisualPages,
  checkGeminiConnectionStatus,
  embedChunksBatch,
  generateGroundedResponse,
  RagUnavailableError,
  reformulateQuestion,
  retrieveRelevantContextsMulti,
} from './server/rag.ts';
import { ensurePageImage, renderVisualPagesBatch } from './server/visual.ts';
import {
  appendImportNdjson,
  cacheMessageResponse,
  clearImportAbort,
  deleteAllDocumentArtifacts,
  getCachedMessageResponse,
  getDocumentBinaryPath,
  loadDocumentIndex,
  loadDocumentState,
  registerImportAbort,
  releaseImportSlot,
  saveDocumentBinary,
  saveDocumentIndex,
  saveDocumentState,
  tryAcquireImportSlot,
} from './server/store.ts';
import {
  MAX_PDF_BYTES,
  MAX_PDF_PAGES,
  type ChatTurnInput,
  type DocumentIndexRecord,
  type RagChunkRecord,
  type ServerDocumentState,
} from './server/types.ts';

const PORT = Number(process.env.PORT) || 3000;

function logTelemetry(event: string, fields: Record<string, string | number | boolean>): void {
  // Never log document text, filenames with sensitive payloads, or conversation messages.
  console.log(JSON.stringify({ ts: new Date().toISOString(), event, ...fields }));
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PDF_BYTES,
    files: 1,
  },
});

const uploadRestore = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_PDF_BYTES + 12 * 1024 * 1024,
    files: 2,
  },
});

async function runIngestionPipeline(documentId: string, ownerUid: string): Promise<void> {
  const initialState = loadDocumentState(documentId);
  if (!initialState || initialState.ownerUid !== ownerUid) return;
  if (initialState.status === 'DELETING' || initialState.status === 'DELETED') return;

  const startedAt = Date.now();
  const attempt = (initialState.attemptCount || 0) + 1;
  const controller = registerImportAbort(documentId);
  const slotAcquired = tryAcquireImportSlot(ownerUid);

  if (!slotAcquired) {
    const failedState: ServerDocumentState = {
      ...initialState,
      status: 'FAILED',
      attemptCount: attempt,
      errorCode: 'TOO_MANY_CONCURRENT_IMPORTS',
      errorMessage:
        'Deux documents sont déjà en cours d’indexation sur votre compte. Patientez quelques instants puis réessayez.',
      errorRecoverable: true,
      updatedAtIso: new Date().toISOString(),
    };
    saveDocumentState(failedState);
    clearImportAbort(documentId);
    return;
  }

  try {
    const validatingState: ServerDocumentState = {
      ...initialState,
      status: 'VALIDATING',
      attemptCount: attempt,
      errorCode: '',
      errorMessage: '',
      errorRecoverable: false,
      updatedAtIso: new Date().toISOString(),
    };
    saveDocumentState(validatingState);

    const docPath = getDocumentBinaryPath(ownerUid, documentId, initialState.fileName);
    if (!fs.existsSync(docPath)) {
      throw new PdfValidationError(
        'PDF_BINARY_MISSING',
        'Le fichier transféré est introuvable sur le serveur.',
        true,
      );
    }

    const docBuffer = fs.readFileSync(docPath);
    const validated = await validateAndExtractDocument(docBuffer, initialState.fileName);

    if (controller.signal.aborted) return;
    const latestBeforeIndex = loadDocumentState(documentId);
    if (!latestBeforeIndex || latestBeforeIndex.status === 'DELETING' || latestBeforeIndex.status === 'DELETED') {
      return;
    }

    const indexingState: ServerDocumentState = {
      ...validatingState,
      pageCount: validated.pageCount,
      status: 'INDEXING',
      updatedAtIso: new Date().toISOString(),
    };
    saveDocumentState(indexingState);

    const ragFileId = `rag_${documentId}`;

    let visualChunks: ExtractedChunkDraft[] = [];
    let visualImagePaths = new Map<number, string>();
    if (validated.kind === 'pdf' && validated.visualPages.length > 0) {
      const renderedPages = await renderVisualPagesBatch(
        ownerUid,
        documentId,
        docPath,
        validated.visualPages,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      if (renderedPages.length > 0) {
        const visionResult = await analyzeVisualPages(
          indexingState.fileName,
          renderedPages,
          controller.signal,
        );
        visualChunks = visionResult.visualChunks;
        visualImagePaths = visionResult.visualImagePaths;
      }
    }

    if (controller.signal.aborted) return;

    const combinedChunks: ExtractedChunkDraft[] = [...validated.chunks, ...visualChunks].map(
      (chunk, idx) => ({
        ...chunk,
        chunkIndex: idx,
      }),
    );

    if (combinedChunks.length === 0) {
      throw new PdfValidationError(
        'PDF_EMPTY_CONTENT',
        'Aucun texte ou contenu exploitable n’a été extrait de ce document.',
        false,
      );
    }

    const visualImagePathsByChunkIndex = new Map<number, string>();
    for (const chunk of combinedChunks) {
      if (chunk.chunkType === 'visual' && chunk.firstPage) {
        const imgPath = visualImagePaths.get(chunk.firstPage);
        if (imgPath) {
          visualImagePathsByChunkIndex.set(chunk.chunkIndex, imgPath);
        }
      }
    }

    const embeddings = await embedChunksBatch(
      combinedChunks,
      controller.signal,
      visualImagePathsByChunkIndex,
    );

    if (controller.signal.aborted) return;
    const latestBeforeReady = loadDocumentState(documentId);
    if (!latestBeforeReady || latestBeforeReady.status === 'DELETING' || latestBeforeReady.status === 'DELETED') {
      return;
    }

    const chunkRecords: RagChunkRecord[] = combinedChunks.map((draft, i) => {
      const record: RagChunkRecord = {
        chunkId: `${documentId}_c_${draft.chunkIndex}`,
        documentId,
        ownerUid,
        ragFileId,
        storageUri: indexingState.storageUri,
        chunkIndex: draft.chunkIndex,
        chunkType: draft.chunkType,
        text: draft.text,
        firstPage: draft.firstPage,
        lastPage: draft.lastPage,
        embedding: embeddings[i],
      };
      if (draft.visualTitle) {
        record.visualTitle = draft.visualTitle;
      }
      return record;
    });

    const indexRecord: DocumentIndexRecord = {
      documentId,
      ownerUid,
      fileName: indexingState.fileName,
      fileSizeBytes: indexingState.fileSizeBytes,
      pageCount: validated.pageCount,
      ragFileId,
      storageUri: indexingState.storageUri,
      attemptCount: attempt,
      createdAtIso: new Date().toISOString(),
      chunks: chunkRecords,
    };

    saveDocumentIndex(indexRecord);

    const durationMs = Date.now() - startedAt;
    appendImportNdjson(documentId, attempt, {
      attempt,
      documentId,
      ragFileId,
      storageUri: indexingState.storageUri,
      status: 'READY',
      pageCount: validated.pageCount,
      chunkCount: chunkRecords.length,
      visualChunkCount: visualChunks.length,
      durationMs,
      timestamp: new Date().toISOString(),
    });

    const readyState: ServerDocumentState = {
      ...indexingState,
      status: 'READY',
      ragFileId,
      pageCount: validated.pageCount,
      errorCode: '',
      errorMessage: '',
      errorRecoverable: false,
      updatedAtIso: new Date().toISOString(),
    };
    saveDocumentState(readyState);

    logTelemetry('ingestion_completed', {
      documentId,
      attempt,
      pageCount: validated.pageCount,
      chunkCount: chunkRecords.length,
      durationMs,
      status: 'READY',
    });
  } catch (error) {
    if (controller.signal.aborted) {
      return;
    }
    const latest = loadDocumentState(documentId);
    if (!latest || latest.status === 'DELETING' || latest.status === 'DELETED') {
      return;
    }

    const durationMs = Date.now() - startedAt;
    let errorCode = 'INDEXING_ERROR';
    let errorMessage = 'Une erreur technique est survenue pendant l’indexation du document.';
    let errorRecoverable = true;

    if (error instanceof PdfValidationError) {
      errorCode = error.code;
      errorMessage = error.message;
      errorRecoverable = error.recoverable;
    } else if (error instanceof RagUnavailableError) {
      errorCode = error.code;
      errorMessage = error.message;
      errorRecoverable = true;
    } else if (error instanceof Error && error.message === 'IMPORT_ABORTED') {
      return;
    }

    appendImportNdjson(documentId, attempt, {
      attempt,
      documentId,
      storageUri: latest.storageUri,
      status: 'FAILED',
      errorCode,
      durationMs,
      timestamp: new Date().toISOString(),
    });

    const failedState: ServerDocumentState = {
      ...latest,
      status: 'FAILED',
      attemptCount: attempt,
      errorCode,
      errorMessage,
      errorRecoverable,
      updatedAtIso: new Date().toISOString(),
    };
    saveDocumentState(failedState);

    logTelemetry('ingestion_failed', {
      documentId,
      attempt,
      errorCode,
      recoverable: errorRecoverable,
      durationMs,
      status: 'FAILED',
    });
  } finally {
    releaseImportSlot(ownerUid);
    clearImportAbort(documentId);
  }
}

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // Serve PDF.js worker from same origin for hermetic/iframe reliability
  app.use(
    '/pdfjs',
    express.static(path.resolve(process.cwd(), 'node_modules/pdfjs-dist/build'), {
      maxAge: '1d',
    }),
  );

  // 0. Server-side Gemini API connectivity check (never leaks API key)
  app.get('/api/gemini/status', async (req: Request, res: Response) => {
    const forceRefresh = req.query.refresh === '1' || req.query.refresh === 'true';
    const status = await checkGeminiConnectionStatus(forceRefresh);
    res.status(200).json(status);
  });

  // 1. Reserve document slot & opaque ID
  app.post('/api/documents', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const rawName = typeof req.body?.fileName === 'string' ? req.body.fileName : '';
    const rawSize = Number(req.body?.fileSizeBytes || 0);

    if (!Number.isFinite(rawSize) || rawSize <= 0 || rawSize > MAX_PDF_BYTES) {
      res.status(400).json({
        code: 'INVALID_FILE_SIZE',
        message: 'La taille du fichier doit être comprise entre 1 octet et 20 Mo.',
      });
      return;
    }

    const fileName = sanitizeFileName(rawName);
    const kind = getDocumentKind(fileName);
    if (!kind) {
      res.status(400).json({
        code: 'UNSUPPORTED_FILE_FORMAT',
        message:
          'Format non pris en charge. Formats acceptés : PDF (.pdf), Excel (.xlsx, .xls), CSV (.csv) et Texte (.txt).',
      });
      return;
    }

    const documentId = `doc_${crypto.randomUUID().replace(/-/g, '')}`;
    const storageUri = `rag-store://documents/${authReq.uid}/${documentId}/v1.${kind}`;

    const state: ServerDocumentState = {
      documentId,
      ownerUid: authReq.uid,
      fileName,
      fileSizeBytes: Math.floor(rawSize),
      pageCount: 0,
      status: 'UPLOADING',
      ragFileId: '',
      storageUri,
      attemptCount: 0,
      errorCode: '',
      errorMessage: '',
      errorRecoverable: false,
      updatedAtIso: new Date().toISOString(),
    };

    saveDocumentState(state);
    res.status(201).json(state);
  });

  // 2. Upload immutable document binary for reserved document
  app.post('/api/documents/:id/upload', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const documentId = req.params.id;
    if (!isValidId(documentId)) {
      res.status(400).json({ code: 'INVALID_ID', message: 'Identifiant de document invalide.' });
      return;
    }

    const existing = loadDocumentState(documentId);
    if (existing && existing.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
      return;
    }
    if (existing && (existing.status === 'DELETING' || existing.status === 'DELETED')) {
      res.status(409).json({ code: 'DOCUMENT_DELETED', message: 'Ce document est en cours de suppression.' });
      return;
    }

    upload.single('file')(req, res, (multerErr) => {
      if (multerErr) {
        const isTooLarge =
          multerErr instanceof multer.MulterError && multerErr.code === 'LIMIT_FILE_SIZE';
        res.status(400).json({
          code: isTooLarge ? 'PDF_TOO_LARGE' : 'UPLOAD_FAILED',
          message: isTooLarge
            ? 'Le fichier dépasse la limite maximale de 20 Mo.'
            : 'Échec du transfert du fichier.',
        });
        return;
      }

      if (!req.file || !req.file.buffer) {
        res.status(400).json({ code: 'MISSING_FILE', message: 'Aucun fichier reçu.' });
        return;
      }

      const rawName =
        typeof req.body?.fileName === 'string' && req.body.fileName.trim()
          ? req.body.fileName
          : req.file.originalname || existing?.fileName || 'document.pdf';
      const fileName = existing?.fileName || sanitizeFileName(rawName);
      const kind = getDocumentKind(fileName);
      if (!kind) {
        res.status(400).json({
          code: 'UNSUPPORTED_FILE_FORMAT',
          message:
            'Format non pris en charge. Formats acceptés : PDF (.pdf), Excel (.xlsx, .xls), CSV (.csv) et Texte (.txt).',
        });
        return;
      }

      const storageUri = saveDocumentBinary(authReq.uid, documentId, fileName, req.file.buffer);
      const baseState: ServerDocumentState = existing ?? {
        documentId,
        ownerUid: authReq.uid,
        fileName,
        fileSizeBytes: req.file.buffer.length,
        pageCount: 0,
        status: 'UPLOADING',
        ragFileId: '',
        storageUri,
        attemptCount: 0,
        errorCode: '',
        errorMessage: '',
        errorRecoverable: false,
        updatedAtIso: new Date().toISOString(),
      };
      const updated: ServerDocumentState = {
        ...baseState,
        fileSizeBytes: req.file.buffer.length,
        storageUri,
        status: 'VALIDATING',
        updatedAtIso: new Date().toISOString(),
      };
      saveDocumentState(updated);
      res.status(200).json(updated);
    });
  });

  // 3. Complete transfer & start idempotent validation/indexing
  app.post('/api/documents/:id/complete', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const documentId = req.params.id;
    if (!isValidId(documentId)) {
      res.status(400).json({ code: 'INVALID_ID', message: 'Identifiant invalide.' });
      return;
    }

    let existing = loadDocumentState(documentId);
    if (!existing) {
      const rawName =
        typeof req.body?.fileName === 'string' && req.body.fileName.trim()
          ? req.body.fileName
          : 'document.pdf';
      const safeName = sanitizeFileName(rawName);
      const docPath = getDocumentBinaryPath(authReq.uid, documentId, safeName);
      if (fs.existsSync(docPath)) {
        const stat = fs.statSync(docPath);
        const kind = getDocumentKind(safeName) || 'pdf';
        existing = {
          documentId,
          ownerUid: authReq.uid,
          fileName: safeName,
          fileSizeBytes: stat.size,
          pageCount: 0,
          status: 'VALIDATING',
          ragFileId: '',
          storageUri: `rag-store://documents/${authReq.uid}/${documentId}/v1.${kind}`,
          attemptCount: 0,
          errorCode: '',
          errorMessage: '',
          errorRecoverable: false,
          updatedAtIso: new Date().toISOString(),
        };
        saveDocumentState(existing);
      }
    }

    if (!existing || existing.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
      return;
    }

    if (existing.status === 'DELETING' || existing.status === 'DELETED') {
      res.status(409).json({ code: 'DOCUMENT_DELETED', message: 'Document supprimé.' });
      return;
    }

    // Idempotency guard: if already indexing or ready, do not duplicate
    if (existing.status === 'INDEXING' || existing.status === 'READY') {
      res.status(200).json(existing);
      return;
    }

    void runIngestionPipeline(documentId, authReq.uid);
    res.status(202).json(loadDocumentState(documentId) || existing);
  });

  // 4. Retry recoverable failed indexing idempotently
  app.post('/api/documents/:id/retry', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const documentId = req.params.id;
    if (!isValidId(documentId)) {
      res.status(400).json({ code: 'INVALID_ID', message: 'Identifiant invalide.' });
      return;
    }

    const existing = loadDocumentState(documentId);
    if (!existing || existing.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
      return;
    }

    if (existing.status === 'READY' || existing.status === 'INDEXING') {
      res.status(200).json(existing);
      return;
    }

    if (existing.status !== 'FAILED' || !existing.errorRecoverable) {
      res.status(400).json({
        code: 'RETRY_NOT_ALLOWED',
        message: 'Cette erreur ne peut pas être relancée automatiquement. Veuillez déposer un autre fichier.',
      });
      return;
    }

    void runIngestionPipeline(documentId, authReq.uid);
    res.status(202).json(loadDocumentState(documentId) || existing);
  });

  // 4b. Re-index an existing READY/FAILED document (e.g. to extract diagrams/images)
  app.post('/api/documents/:id/reindex', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const documentId = req.params.id;
    if (!isValidId(documentId)) {
      res.status(400).json({ code: 'INVALID_ID', message: 'Identifiant invalide.' });
      return;
    }

    const existing = loadDocumentState(documentId);
    if (!existing || existing.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
      return;
    }

    if (existing.status === 'DELETING' || existing.status === 'DELETED') {
      res.status(409).json({ code: 'DOCUMENT_DELETED', message: 'Document supprimé.' });
      return;
    }

    if (existing.status === 'INDEXING' || existing.status === 'VALIDATING') {
      res.status(200).json(existing);
      return;
    }

    void runIngestionPipeline(documentId, authReq.uid);
    res.status(202).json({
      ...existing,
      status: 'VALIDATING',
      updatedAtIso: new Date().toISOString(),
    });
  });

  // 4c. Batch availability check for persisted documents (detects ephemeral server cache resets)
  app.post('/api/documents/availability', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const rawIds: unknown[] = Array.isArray(req.body?.documentIds) ? req.body.documentIds : [];
    const documentIds = Array.from(
      new Set(rawIds.filter((id): id is string => isValidId(id))),
    ).slice(0, 50);

    const readyIds: string[] = [];
    const missingIds: string[] = [];
    const processingIds: string[] = [];

    for (const docId of documentIds) {
      const state = loadDocumentState(docId);
      if (!state || state.ownerUid !== authReq.uid || state.status === 'DELETING' || state.status === 'DELETED') {
        missingIds.push(docId);
        continue;
      }

      const docExists = fs.existsSync(getDocumentBinaryPath(authReq.uid, docId, state.fileName));
      if (!docExists) {
        missingIds.push(docId);
        continue;
      }

      if (state.status === 'READY') {
        const index = loadDocumentIndex(docId);
        const indexOk = Boolean(
          index &&
            index.ownerUid === authReq.uid &&
            index.ragFileId === state.ragFileId &&
            Array.isArray(index.chunks) &&
            index.chunks.length > 0,
        );
        if (indexOk) {
          readyIds.push(docId);
        } else {
          missingIds.push(docId);
        }
      } else if (state.status === 'FAILED') {
        missingIds.push(docId);
      } else {
        processingIds.push(docId);
      }
    }

    res.status(200).json({ readyIds, missingIds, processingIds });
  });

  // 4d. Download gzipped RAG index snapshot for client-side backup
  app.get('/api/documents/:id/index-snapshot', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const documentId = req.params.id;
    if (!isValidId(documentId)) {
      res.status(400).json({ code: 'INVALID_ID', message: 'Identifiant invalide.' });
      return;
    }

    const existing = loadDocumentState(documentId);
    if (!existing || existing.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
      return;
    }
    if (existing.status !== 'READY' || !existing.ragFileId) {
      res.status(409).json({ code: 'DOCUMENT_NOT_READY', message: 'Document non prêt.' });
      return;
    }

    const indexRecord = loadDocumentIndex(documentId);
    if (!indexRecord || indexRecord.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'INDEX_NOT_FOUND', message: 'Index RAG introuvable.' });
      return;
    }

    const gz = zlib.gzipSync(Buffer.from(JSON.stringify(indexRecord), 'utf8'));
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Cache-Control', 'private, no-store');
    res.status(200).send(gz);
  });

  // 4e. Restore persisted PDF binary (and optional RAG index snapshot) after server restart
  app.post('/api/documents/:id/restore', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const documentId = req.params.id;
    if (!isValidId(documentId)) {
      res.status(400).json({ code: 'INVALID_ID', message: 'Identifiant de document invalide.' });
      return;
    }

    const existing = loadDocumentState(documentId);
    if (existing && existing.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
      return;
    }

    uploadRestore.fields([
      { name: 'file', maxCount: 1 },
      { name: 'indexSnapshot', maxCount: 1 },
    ])(req, res, (multerErr) => {
      if (multerErr) {
        res.status(400).json({
          code: 'RESTORE_UPLOAD_FAILED',
          message: 'Échec de la restauration du fichier PDF.',
        });
        return;
      }

      const files = req.files as Record<string, Express.Multer.File[]> | undefined;
      const docFile = files?.file?.[0];
      if (!docFile || !docFile.buffer || docFile.buffer.length === 0 || docFile.buffer.length > MAX_PDF_BYTES) {
        res.status(400).json({
          code: 'INVALID_FILE_BINARY',
          message: 'Fichier restauré absent ou hors limite de taille.',
        });
        return;
      }

      const fileName = sanitizeFileName(
        typeof req.body?.fileName === 'string' ? req.body.fileName : existing?.fileName || 'document.pdf',
      );
      const quickValidation = validateRestoredDocumentQuick(docFile.buffer, fileName);
      if (!quickValidation.valid) {
        res.status(400).json({
          code: quickValidation.errorCode || 'INVALID_FILE_FORMAT',
          message: quickValidation.errorMessage || 'Le fichier restauré n’est pas valide.',
        });
        return;
      }

      const parsedPageCount = Number.parseInt(String(req.body?.pageCount || '0'), 10);
      const pageCount = Number.isInteger(parsedPageCount)
        ? Math.max(0, Math.min(MAX_PDF_PAGES, parsedPageCount))
        : existing?.pageCount || 0;
      const parsedAttempts = Number.parseInt(String(req.body?.attemptCount || '1'), 10);
      const attemptCount = Number.isInteger(parsedAttempts)
        ? Math.max(1, Math.min(20, parsedAttempts))
        : existing?.attemptCount || 1;
      const requestedRagFileId =
        typeof req.body?.ragFileId === 'string' && isValidId(req.body.ragFileId)
          ? req.body.ragFileId
          : `rag_${documentId}`;

      const storageUri = saveDocumentBinary(authReq.uid, documentId, fileName, docFile.buffer);

      // Try restoring pre-computed RAG index snapshot if provided
      const snapshotFile = files?.indexSnapshot?.[0];
      if (snapshotFile && snapshotFile.buffer && snapshotFile.buffer.length > 0) {
        try {
          const jsonStr = zlib.gunzipSync(snapshotFile.buffer).toString('utf8');
          const parsed = JSON.parse(jsonStr) as Partial<DocumentIndexRecord>;
          if (
            parsed &&
            parsed.documentId === documentId &&
            Array.isArray(parsed.chunks) &&
            parsed.chunks.length > 0
          ) {
            const safeRagFileId =
              typeof parsed.ragFileId === 'string' && isValidId(parsed.ragFileId)
                ? parsed.ragFileId
                : requestedRagFileId;
            const validChunks: RagChunkRecord[] = [];
            for (const rawChunk of parsed.chunks) {
              if (
                rawChunk &&
                typeof rawChunk.text === 'string' &&
                Array.isArray(rawChunk.embedding) &&
                rawChunk.embedding.length > 0 &&
                typeof rawChunk.embedding[0] === 'number'
              ) {
                const chunkRecord: RagChunkRecord = {
                  chunkId:
                    typeof rawChunk.chunkId === 'string' && isValidId(rawChunk.chunkId)
                      ? rawChunk.chunkId
                      : `${documentId}_c_${validChunks.length}`,
                  documentId,
                  ownerUid: authReq.uid,
                  ragFileId: safeRagFileId,
                  storageUri,
                  chunkIndex:
                    typeof rawChunk.chunkIndex === 'number'
                      ? rawChunk.chunkIndex
                      : validChunks.length,
                  chunkType: rawChunk.chunkType === 'visual' ? 'visual' : 'text',
                  text: rawChunk.text,
                  firstPage:
                    typeof rawChunk.firstPage === 'number' ? rawChunk.firstPage : undefined,
                  lastPage:
                    typeof rawChunk.lastPage === 'number' ? rawChunk.lastPage : undefined,
                  embedding: rawChunk.embedding,
                };
                if (typeof rawChunk.visualTitle === 'string' && rawChunk.visualTitle.trim()) {
                  chunkRecord.visualTitle = rawChunk.visualTitle.trim().slice(0, 160);
                }
                validChunks.push(chunkRecord);
              }
            }

            if (validChunks.length > 0) {
              const safePageCount =
                typeof parsed.pageCount === 'number' && parsed.pageCount > 0
                  ? Math.min(MAX_PDF_PAGES, Math.floor(parsed.pageCount))
                  : Math.max(1, pageCount);

              const restoredIndex: DocumentIndexRecord = {
                documentId,
                ownerUid: authReq.uid,
                fileName,
                fileSizeBytes: docFile.buffer.length,
                pageCount: safePageCount,
                ragFileId: safeRagFileId,
                storageUri,
                attemptCount,
                createdAtIso:
                  typeof parsed.createdAtIso === 'string'
                    ? parsed.createdAtIso
                    : new Date().toISOString(),
                chunks: validChunks,
              };
              saveDocumentIndex(restoredIndex);

              const readyState: ServerDocumentState = {
                documentId,
                ownerUid: authReq.uid,
                fileName,
                fileSizeBytes: docFile.buffer.length,
                pageCount: safePageCount,
                status: 'READY',
                ragFileId: safeRagFileId,
                storageUri,
                attemptCount,
                errorCode: '',
                errorMessage: '',
                errorRecoverable: false,
                updatedAtIso: new Date().toISOString(),
              };
              saveDocumentState(readyState);

              logTelemetry('document_restored_with_snapshot', {
                documentId,
                chunkCount: validChunks.length,
              });
              res.status(200).json({ restored: true, reindexed: false, state: readyState });
              return;
            }
          }
        } catch {
          // Fall through to full re-indexing from restored PDF binary
        }
      }

      const validatingState: ServerDocumentState = {
        documentId,
        ownerUid: authReq.uid,
        fileName,
        fileSizeBytes: docFile.buffer.length,
        pageCount,
        status: 'VALIDATING',
        ragFileId: '',
        storageUri,
        attemptCount,
        errorCode: '',
        errorMessage: '',
        errorRecoverable: false,
        updatedAtIso: new Date().toISOString(),
      };
      saveDocumentState(validatingState);
      void runIngestionPipeline(documentId, authReq.uid);

      logTelemetry('document_restored_reindexing', { documentId });
      res.status(202).json({ restored: true, reindexed: true, state: validatingState });
    });
  });

  // 5. Poll document status
  app.get('/api/documents/:id', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const documentId = req.params.id;
    if (!isValidId(documentId)) {
      res.status(400).json({ code: 'INVALID_ID', message: 'Identifiant invalide.' });
      return;
    }

    const existing = loadDocumentState(documentId);
    if (!existing || existing.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
      return;
    }

    res.status(200).json(existing);
  });

  // 6. Access-controlled document binary stream (/file and /pdf alias)
  const serveDocumentBinary = (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const documentId = req.params.id;
    if (!isValidId(documentId)) {
      res.status(400).json({ code: 'INVALID_ID', message: 'Identifiant invalide.' });
      return;
    }

    const existing = loadDocumentState(documentId);
    if (!existing || existing.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
      return;
    }

    if (existing.status === 'DELETING' || existing.status === 'DELETED') {
      res.status(410).json({ code: 'DOCUMENT_DELETED', message: 'Ce document a été supprimé.' });
      return;
    }

    const docPath = getDocumentBinaryPath(authReq.uid, documentId, existing.fileName);
    if (!fs.existsSync(docPath)) {
      res.status(404).json({ code: 'DOCUMENT_FILE_MISSING', message: 'Fichier document introuvable.' });
      return;
    }

    const kind = getDocumentKind(existing.fileName) || 'pdf';
    res.setHeader('Content-Type', getDocumentMimeType(kind));
    res.setHeader('Cache-Control', 'private, no-store');
    res.sendFile(docPath);
  };

  app.get('/api/documents/:id/file', requireAuth, serveDocumentBinary);
  app.get('/api/documents/:id/pdf', requireAuth, serveDocumentBinary);

  // 6b. Access-controlled rendered PNG image for a PDF page (for visual citations)
  app.get('/api/documents/:id/pages/:page/image', requireAuth, async (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const documentId = req.params.id;
    const pageNumber = Number.parseInt(String(req.params.page || ''), 10);

    if (!isValidId(documentId)) {
      res.status(400).json({ code: 'INVALID_ID', message: 'Identifiant de document invalide.' });
      return;
    }
    if (!Number.isInteger(pageNumber) || pageNumber < 1 || pageNumber > MAX_PDF_PAGES) {
      res.status(400).json({ code: 'INVALID_PAGE', message: 'Numéro de page invalide.' });
      return;
    }

    const existing = loadDocumentState(documentId);
    if (!existing || existing.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
      return;
    }
    if (existing.status === 'DELETING' || existing.status === 'DELETED') {
      res.status(410).json({ code: 'DOCUMENT_DELETED', message: 'Ce document a été supprimé.' });
      return;
    }
    if (getDocumentKind(existing.fileName) !== 'pdf') {
      res.status(400).json({
        code: 'NOT_A_PDF',
        message: 'L’aperçu image de page est disponible uniquement pour les documents PDF.',
      });
      return;
    }
    if (existing.pageCount > 0 && pageNumber > existing.pageCount) {
      res.status(404).json({ code: 'PAGE_NOT_FOUND', message: 'Page hors limites pour ce document.' });
      return;
    }

    const docPath = getDocumentBinaryPath(authReq.uid, documentId, existing.fileName);
    if (!fs.existsSync(docPath)) {
      res.status(404).json({ code: 'PDF_FILE_MISSING', message: 'Fichier PDF introuvable.' });
      return;
    }

    try {
      const imagePath = await ensurePageImage(authReq.uid, documentId, docPath, pageNumber);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.sendFile(imagePath);
    } catch {
      res.status(500).json({
        code: 'PAGE_IMAGE_RENDER_FAILED',
        message: 'Impossible de générer l’aperçu image de cette page.',
      });
    }
  });

  // 7. Create/authorize conversation scoped to 1 or more ready documents
  app.post('/api/conversations', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const rawIds: unknown[] = Array.isArray(req.body?.documentIds) ? req.body.documentIds : [];
    const uniqueDocIds = Array.from(
      new Set(rawIds.filter((id): id is string => isValidId(id))),
    ).slice(0, 20);

    for (const docId of uniqueDocIds) {
      const docState = loadDocumentState(docId);
      if (!docState || docState.ownerUid !== authReq.uid) {
        res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
        return;
      }
      if (docState.status !== 'READY' || !docState.ragFileId) {
        res.status(409).json({
          code: 'DOCUMENT_NOT_READY',
          message: 'Tous les documents sélectionnés doivent être au statut Prêt.',
        });
        return;
      }
    }

    const conversationId = `conv_${crypto.randomUUID().replace(/-/g, '')}`;
    res.status(201).json({ conversationId, documentIds: uniqueDocIds });
  });

  // Legacy single-doc route kept for compatibility
  app.post('/api/documents/:id/conversations', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const documentId = req.params.id;
    if (!isValidId(documentId)) {
      res.status(400).json({ code: 'INVALID_ID', message: 'Identifiant invalide.' });
      return;
    }

    const existing = loadDocumentState(documentId);
    if (!existing || existing.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
      return;
    }
    if (existing.status !== 'READY' || !existing.ragFileId) {
      res.status(409).json({
        code: 'DOCUMENT_NOT_READY',
        message: 'Le document doit être au statut Prêt avant de démarrer une conversation.',
      });
      return;
    }

    const conversationId = `conv_${crypto.randomUUID().replace(/-/g, '')}`;
    res.status(201).json({ conversationId, documentId, documentIds: [documentId] });
  });

  // 8. Query RAG + Gemini across one or multiple selected documents
  app.post('/api/conversations/:id/messages', requireAuth, async (req: Request, res: Response) => {
    const startedAt = Date.now();
    const authReq = req as AuthenticatedRequest;
    const conversationId = req.params.id;
    const rawDocIds: unknown[] = Array.isArray(req.body?.documentIds)
      ? req.body.documentIds
      : req.body?.documentId
        ? [req.body.documentId]
        : [];
    const documentIds = Array.from(
      new Set(rawDocIds.filter((id): id is string => isValidId(id))),
    ).slice(0, 20);

    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    const clientMessageId =
      typeof req.body?.clientMessageId === 'string' && isValidId(req.body.clientMessageId)
        ? req.body.clientMessageId
        : `msg_${crypto.randomUUID().replace(/-/g, '')}`;

    if (!isValidId(conversationId) || documentIds.length === 0) {
      res.status(400).json({
        code: 'INVALID_IDS',
        message: 'Sélectionnez au moins un document prêt avant d’envoyer une question.',
      });
      return;
    }

    if (!question || question.length > 4000) {
      res.status(400).json({
        code: 'INVALID_QUESTION',
        message: 'La question doit contenir entre 1 et 4000 caractères.',
      });
      return;
    }

    const cached = getCachedMessageResponse(authReq.uid, conversationId, clientMessageId);
    if (cached) {
      res.status(200).json(cached);
      return;
    }

    const authorizedDocs: Array<{ index: DocumentIndexRecord; expectedRagFileId: string }> = [];
    const fileNames: string[] = [];

    for (const docId of documentIds) {
      const docState = loadDocumentState(docId);
      if (!docState || docState.ownerUid !== authReq.uid) {
        res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
        return;
      }

      if (docState.status !== 'READY' || !docState.ragFileId) {
        res.status(409).json({
          code: 'DOCUMENT_NOT_READY',
          message: `Le document "${docState.fileName}" n’est pas encore prêt pour le chat.`,
        });
        return;
      }

      const indexRecord = loadDocumentIndex(docId);
      if (
        !indexRecord ||
        indexRecord.ownerUid !== authReq.uid ||
        indexRecord.ragFileId !== docState.ragFileId
      ) {
        res.status(409).json({
          code: 'MISSING_RAG_LINK',
          message: `Le lien entre "${docState.fileName}" et son index RAG est absent.`,
        });
        return;
      }

      authorizedDocs.push({ index: indexRecord, expectedRagFileId: docState.ragFileId });
      fileNames.push(docState.fileName);
    }

    const rawHistory = Array.isArray(req.body?.history) ? req.body.history : [];
    const history: ChatTurnInput[] = rawHistory
      .filter(
        (item: unknown): item is ChatTurnInput =>
          Boolean(item) &&
          typeof item === 'object' &&
          ((item as ChatTurnInput).role === 'user' || (item as ChatTurnInput).role === 'assistant') &&
          typeof (item as ChatTurnInput).content === 'string',
      )
      .slice(-8);

    try {
      const reformulatedQuery = await reformulateQuestion(question, history);
      const passages = await retrieveRelevantContextsMulti(
        authorizedDocs,
        authReq.uid,
        reformulatedQuery,
      );

      const responsePayload = await generateGroundedResponse({
        question,
        reformulatedQuery,
        history,
        passages,
        fileNames,
        clientMessageId,
        resolvePageImageBase64: async (docId, pageNumber) => {
          const docState = loadDocumentState(docId);
          if (!docState || docState.ownerUid !== authReq.uid) return null;
          if (docState.status === 'DELETING' || docState.status === 'DELETED') return null;
          if (getDocumentKind(docState.fileName) !== 'pdf') return null;
          if (docState.pageCount > 0 && pageNumber > docState.pageCount) return null;
          const docPath = getDocumentBinaryPath(authReq.uid, docId, docState.fileName);
          if (!fs.existsSync(docPath)) return null;
          const imagePath = await ensurePageImage(authReq.uid, docId, docPath, pageNumber);
          return fs.readFileSync(imagePath).toString('base64');
        },
      });

      cacheMessageResponse(authReq.uid, conversationId, clientMessageId, responsePayload);

      logTelemetry('chat_response', {
        docCount: documentIds.length,
        conversationId,
        status: responsePayload.status,
        sourcesCount: responsePayload.sources.length,
        durationMs: Date.now() - startedAt,
      });

      res.status(200).json(responsePayload);
    } catch (error) {
      const durationMs = Date.now() - startedAt;
      const code = error instanceof RagUnavailableError ? error.code : 'RAG_ENGINE_UNAVAILABLE';
      const message =
        error instanceof RagUnavailableError
          ? error.message
          : 'Le moteur de recherche RAG / Gemini est momentanément indisponible. Votre question a été conservée.';

      logTelemetry('chat_error', {
        docCount: documentIds.length,
        conversationId,
        errorCode: code,
        durationMs,
      });

      res.status(503).json({
        code,
        message,
        clientMessageId,
      });
    }
  });

  // 8b. Bulk delete multiple documents atomically
  app.post('/api/documents/bulk-delete', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const rawIds: unknown[] = Array.isArray(req.body?.documentIds) ? req.body.documentIds : [];
    const documentIds = Array.from(
      new Set(rawIds.filter((id): id is string => isValidId(id))),
    ).slice(0, 50);

    if (documentIds.length === 0) {
      res.status(400).json({ code: 'INVALID_IDS', message: 'Aucun document valide à supprimer.' });
      return;
    }

    const deletedIds: string[] = [];
    for (const documentId of documentIds) {
      const existing = loadDocumentState(documentId);
      if (!existing || existing.ownerUid !== authReq.uid) {
        continue;
      }
      const deletingState: ServerDocumentState = {
        ...existing,
        status: 'DELETING',
        updatedAtIso: new Date().toISOString(),
      };
      saveDocumentState(deletingState);
      deleteAllDocumentArtifacts(authReq.uid, documentId);
      saveDocumentState({
        ...deletingState,
        status: 'DELETED',
        ragFileId: '',
        updatedAtIso: new Date().toISOString(),
      });
      deletedIds.push(documentId);
    }

    logTelemetry('documents_bulk_deleted', { count: deletedIds.length });
    res.status(200).json({ deletedIds, status: 'DELETED' });
  });

  // 9. Immediate block & full deletion of document, index, and logs
  app.delete('/api/documents/:id', requireAuth, (req: Request, res: Response) => {
    const authReq = req as AuthenticatedRequest;
    const documentId = req.params.id;
    if (!isValidId(documentId)) {
      res.status(400).json({ code: 'INVALID_ID', message: 'Identifiant invalide.' });
      return;
    }

    const existing = loadDocumentState(documentId);
    if (!existing || existing.ownerUid !== authReq.uid) {
      res.status(404).json({ code: 'DOCUMENT_NOT_FOUND', message: 'Document introuvable.' });
      return;
    }

    const deletingState: ServerDocumentState = {
      ...existing,
      status: 'DELETING',
      updatedAtIso: new Date().toISOString(),
    };
    saveDocumentState(deletingState);

    try {
      deleteAllDocumentArtifacts(authReq.uid, documentId);
      const deletedState: ServerDocumentState = {
        ...deletingState,
        status: 'DELETED',
        ragFileId: '',
        updatedAtIso: new Date().toISOString(),
      };
      saveDocumentState(deletedState);

      logTelemetry('document_deleted', { documentId, status: 'DELETED' });
      res.status(200).json({ documentId, status: 'DELETED' });
    } catch {
      res.status(500).json({
        code: 'DELETE_PARTIAL_ERROR',
        message: 'La suppression complète a échoué temporairement. Réessayez.',
      });
    }
  });

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`SAV Magiline : RAG sans ingestion server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
