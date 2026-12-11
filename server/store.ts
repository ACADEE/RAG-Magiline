import fs from 'fs';
import path from 'path';
import { safeResolvePath } from './auth.ts';
import type {
  ChatResponsePayload,
  DocumentIndexRecord,
  ServerDocumentState,
} from './types.ts';

const DATA_ROOT = path.resolve(process.cwd(), '.rag-data');
const STATE_DIR = path.join(DATA_ROOT, 'states');
const UPLOAD_DIR = path.join(DATA_ROOT, 'uploads');
const INDEX_DIR = path.join(DATA_ROOT, 'indexes');
const IMPORT_LOG_DIR = path.join(DATA_ROOT, 'imports');
const PAGE_IMAGE_DIR = path.join(DATA_ROOT, 'pages');

for (const dir of [DATA_ROOT, STATE_DIR, UPLOAD_DIR, INDEX_DIR, IMPORT_LOG_DIR, PAGE_IMAGE_DIR]) {
  fs.mkdirSync(dir, { recursive: true });
}

const activeAbortControllers = new Map<string, AbortController>();
const activeUserImports = new Map<string, number>();
const idempotencyCache = new Map<string, { payload: ChatResponsePayload; expiresAt: number }>();

export const MAX_CONCURRENT_IMPORTS_PER_USER = 6;

function getDocumentStorageExt(fileName?: string): string {
  const ext = path.extname(fileName || '').toLowerCase();
  if (ext === '.pdf' || ext === '.xlsx' || ext === '.xls' || ext === '.csv' || ext === '.txt') {
    return ext;
  }
  return '.pdf';
}

export function getDocumentBinaryPath(
  ownerUid: string,
  documentId: string,
  fileName?: string,
): string {
  const ext = getDocumentStorageExt(fileName);
  const preferred = safeResolvePath(UPLOAD_DIR, ownerUid, documentId, `v1${ext}`);
  if (fs.existsSync(preferred)) {
    return preferred;
  }
  const legacyPdf = safeResolvePath(UPLOAD_DIR, ownerUid, documentId, 'v1.pdf');
  if (ext !== '.pdf' && fs.existsSync(legacyPdf)) {
    return legacyPdf;
  }
  return preferred;
}

export function getPdfBinaryPath(ownerUid: string, documentId: string): string {
  return getDocumentBinaryPath(ownerUid, documentId, 'document.pdf');
}

export function getStatePath(documentId: string): string {
  return safeResolvePath(STATE_DIR, `${documentId}.json`);
}

export function getIndexPath(documentId: string): string {
  return safeResolvePath(INDEX_DIR, `${documentId}.json`);
}

export function getImportNdjsonPath(documentId: string, attempt: number): string {
  return safeResolvePath(IMPORT_LOG_DIR, `${documentId}_attempt_${attempt}.ndjson`);
}

export function getPageImagePath(
  ownerUid: string,
  documentId: string,
  pageNumber: number,
): string {
  const safePage = Math.max(1, Math.min(200, Math.floor(pageNumber)));
  return safeResolvePath(PAGE_IMAGE_DIR, ownerUid, documentId, `page_${safePage}.png`);
}

export function saveDocumentState(state: ServerDocumentState): void {
  const filePath = getStatePath(state.documentId);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf8');
}

export function loadDocumentState(documentId: string): ServerDocumentState | null {
  const filePath = getStatePath(documentId);
  if (!fs.existsSync(filePath)) return null;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8')) as ServerDocumentState;
  } catch {
    return null;
  }
}

export function saveDocumentBinary(
  ownerUid: string,
  documentId: string,
  fileName: string,
  buffer: Buffer,
): string {
  const ext = getDocumentStorageExt(fileName);
  const filePath = safeResolvePath(UPLOAD_DIR, ownerUid, documentId, `v1${ext}`);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, buffer);
  return `rag-store://documents/${ownerUid}/${documentId}/v1${ext}`;
}

export function savePdfBinary(ownerUid: string, documentId: string, buffer: Buffer): string {
  return saveDocumentBinary(ownerUid, documentId, 'document.pdf', buffer);
}

export function saveDocumentIndex(record: DocumentIndexRecord): void {
  const indexPath = getIndexPath(record.documentId);
  fs.mkdirSync(path.dirname(indexPath), { recursive: true });
  fs.writeFileSync(indexPath, JSON.stringify(record), 'utf8');
}

export function loadDocumentIndex(documentId: string): DocumentIndexRecord | null {
  const indexPath = getIndexPath(documentId);
  if (!fs.existsSync(indexPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(indexPath, 'utf8')) as DocumentIndexRecord;
  } catch {
    return null;
  }
}

export function appendImportNdjson(
  documentId: string,
  attempt: number,
  entry: Record<string, unknown>,
): void {
  const logPath = getImportNdjsonPath(documentId, attempt);
  fs.mkdirSync(path.dirname(logPath), { recursive: true });
  fs.appendFileSync(logPath, `${JSON.stringify(entry)}\n`, 'utf8');
}

export function registerImportAbort(documentId: string): AbortController {
  const existing = activeAbortControllers.get(documentId);
  if (existing) {
    existing.abort();
  }
  const controller = new AbortController();
  activeAbortControllers.set(documentId, controller);
  return controller;
}

export function clearImportAbort(documentId: string): void {
  activeAbortControllers.delete(documentId);
}

export function abortActiveImport(documentId: string): void {
  const controller = activeAbortControllers.get(documentId);
  if (controller) {
    controller.abort();
    activeAbortControllers.delete(documentId);
  }
}

export function tryAcquireImportSlot(ownerUid: string): boolean {
  const current = activeUserImports.get(ownerUid) || 0;
  if (current >= MAX_CONCURRENT_IMPORTS_PER_USER) {
    return false;
  }
  activeUserImports.set(ownerUid, current + 1);
  return true;
}

export function releaseImportSlot(ownerUid: string): void {
  const current = activeUserImports.get(ownerUid) || 0;
  if (current <= 1) {
    activeUserImports.delete(ownerUid);
  } else {
    activeUserImports.set(ownerUid, current - 1);
  }
}

export function deleteAllDocumentArtifacts(ownerUid: string, documentId: string): void {
  abortActiveImport(documentId);

  const pdfDir = safeResolvePath(UPLOAD_DIR, ownerUid, documentId);
  if (fs.existsSync(pdfDir)) {
    fs.rmSync(pdfDir, { recursive: true, force: true });
  }

  const pageImgDir = safeResolvePath(PAGE_IMAGE_DIR, ownerUid, documentId);
  if (fs.existsSync(pageImgDir)) {
    fs.rmSync(pageImgDir, { recursive: true, force: true });
  }

  const indexPath = getIndexPath(documentId);
  if (fs.existsSync(indexPath)) {
    fs.rmSync(indexPath, { force: true });
  }

  const importFiles = fs.readdirSync(IMPORT_LOG_DIR);
  const prefix = `${documentId}_attempt_`;
  for (const file of importFiles) {
    if (file.startsWith(prefix) && file.endsWith('.ndjson')) {
      const target = safeResolvePath(IMPORT_LOG_DIR, file);
      fs.rmSync(target, { force: true });
    }
  }
}

export function getCachedMessageResponse(
  ownerUid: string,
  conversationId: string,
  clientMessageId: string,
): ChatResponsePayload | null {
  const key = `${ownerUid}:${conversationId}:${clientMessageId}`;
  const entry = idempotencyCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    idempotencyCache.delete(key);
    return null;
  }
  return entry.payload;
}

export function cacheMessageResponse(
  ownerUid: string,
  conversationId: string,
  clientMessageId: string,
  payload: ChatResponsePayload,
): void {
  const key = `${ownerUid}:${conversationId}:${clientMessageId}`;
  idempotencyCache.set(key, {
    payload,
    expiresAt: Date.now() + 10 * 60 * 1000,
  });
}
