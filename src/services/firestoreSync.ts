import {
  Bytes,
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import { OperationType, db, handleFirestoreError } from '../lib/firebase';
import type {
  ChatAnswerStatus,
  ChatMessageRecord,
  CitationSource,
  ConversationRecord,
  DocumentStatus,
  PdfDocumentRecord,
} from '../types/domain';

function toMillis(ts: unknown): number {
  if (!ts) return 0;
  if (
    typeof ts === 'object' &&
    ts !== null &&
    'toMillis' in ts &&
    typeof (ts as { toMillis: () => number }).toMillis === 'function'
  ) {
    return (ts as { toMillis: () => number }).toMillis();
  }
  return 0;
}

function clampString(value: string, maxLen: number): string {
  return String(value || '').slice(0, maxLen);
}

export function subscribeUserDocuments(
  ownerUid: string,
  onChange: (docs: PdfDocumentRecord[]) => void,
): Unsubscribe {
  const path = 'documents';
  const q = query(collection(db, path), where('ownerUid', '==', ownerUid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((snap) => snap.data() as PdfDocumentRecord)
        .filter((d) => d.status !== 'DELETED')
        .sort((a, b) => toMillis(b.createdAt) - toMillis(a.createdAt));
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function createDocumentRecord(params: {
  documentId: string;
  ownerUid: string;
  fileName: string;
  fileSizeBytes: number;
  storageUri: string;
}): Promise<void> {
  const path = `documents/${params.documentId}`;
  try {
    await setDoc(doc(db, 'documents', params.documentId), {
      documentId: params.documentId,
      ownerUid: params.ownerUid,
      fileName: clampString(params.fileName, 255) || 'document.pdf',
      fileSizeBytes: Math.max(1, Math.min(20971520, Math.floor(params.fileSizeBytes))),
      pageCount: 0,
      status: 'UPLOADING' as DocumentStatus,
      ragFileId: '',
      storageUri: clampString(params.storageUri, 512),
      attemptCount: 0,
      errorCode: '',
      errorMessage: '',
      errorRecoverable: false,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function syncDocumentStatusToFirestore(params: {
  documentId: string;
  pageCount: number;
  status: DocumentStatus;
  ragFileId: string;
  storageUri: string;
  attemptCount: number;
  errorCode: string;
  errorMessage: string;
  errorRecoverable: boolean;
}): Promise<void> {
  const path = `documents/${params.documentId}`;
  try {
    if (params.status === 'DELETING' || params.status === 'DELETED') {
      await updateDoc(doc(db, 'documents', params.documentId), {
        status: params.status,
        updatedAt: serverTimestamp(),
      });
      return;
    }

    await updateDoc(doc(db, 'documents', params.documentId), {
      pageCount: Math.max(0, Math.min(200, Math.floor(params.pageCount))),
      status: params.status,
      ragFileId: clampString(params.ragFileId, 256),
      storageUri: clampString(params.storageUri, 512),
      attemptCount: Math.max(0, Math.min(20, Math.floor(params.attemptCount))),
      errorCode: clampString(params.errorCode, 128),
      errorMessage: clampString(params.errorMessage, 500),
      errorRecoverable: Boolean(params.errorRecoverable),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

const PDF_PART_CHUNK_BYTES = 650_000;
const MAX_PDF_PARTS = 64;

async function compressPdfBytes(
  rawBytes: Uint8Array,
): Promise<{ payload: Uint8Array; encoding: 'gzip' | 'raw' }> {
  if (typeof CompressionStream === 'undefined') {
    return { payload: rawBytes, encoding: 'raw' };
  }
  try {
    const stream = new Blob([new Uint8Array(rawBytes)])
      .stream()
      .pipeThrough(new CompressionStream('gzip'));
    const compressedBuf = await new Response(stream).arrayBuffer();
    const compressed = new Uint8Array(compressedBuf);
    if (compressed.byteLength > 0 && compressed.byteLength < rawBytes.byteLength * 0.96) {
      return { payload: compressed, encoding: 'gzip' };
    }
  } catch {
    // Fallback to raw bytes if CompressionStream fails
  }
  return { payload: rawBytes, encoding: 'raw' };
}

async function decompressPdfBytes(
  payload: Uint8Array,
  encoding: 'gzip' | 'raw',
): Promise<Uint8Array> {
  if (encoding !== 'gzip') return payload;
  if (typeof DecompressionStream === 'undefined') {
    throw new Error('Décompression gzip indisponible dans ce navigateur.');
  }
  const stream = new Blob([new Uint8Array(payload)])
    .stream()
    .pipeThrough(new DecompressionStream('gzip'));
  const decompressed = await new Response(stream).arrayBuffer();
  return new Uint8Array(decompressed);
}

export async function savePdfPartsToFirestore(
  documentId: string,
  ownerUid: string,
  pdfBuffer: ArrayBuffer,
): Promise<void> {
  const raw = new Uint8Array(pdfBuffer);
  if (raw.byteLength === 0) return;

  const { payload, encoding } = await compressPdfBytes(raw);
  const totalParts = Math.ceil(payload.byteLength / PDF_PART_CHUNK_BYTES);
  if (totalParts < 1 || totalParts > MAX_PDF_PARTS) {
    return;
  }

  const basePath = `documents/${documentId}/pdfParts`;
  const batchSize = 3;
  for (let i = 0; i < totalParts; i += batchSize) {
    const indices: number[] = [];
    for (let j = i; j < Math.min(i + batchSize, totalParts); j += 1) {
      indices.push(j);
    }
    await Promise.all(
      indices.map(async (partIndex) => {
        const partId = String(partIndex);
        const start = partIndex * PDF_PART_CHUNK_BYTES;
        const end = Math.min(start + PDF_PART_CHUNK_BYTES, payload.byteLength);
        const slice = payload.subarray(start, end);
        const partPath = `${basePath}/${partId}`;
        try {
          await setDoc(doc(db, 'documents', documentId, 'pdfParts', partId), {
            partId,
            documentId,
            ownerUid,
            partIndex,
            totalParts,
            encoding,
            payload: Bytes.fromUint8Array(slice),
            createdAt: serverTimestamp(),
          });
        } catch (error) {
          handleFirestoreError(error, OperationType.CREATE, partPath);
        }
      }),
    );
  }
}

export async function loadPdfPartsFromFirestore(
  documentId: string,
  ownerUid: string,
): Promise<ArrayBuffer | null> {
  const partsPath = `documents/${documentId}/pdfParts`;
  try {
    const q = query(
      collection(db, partsPath),
      where('ownerUid', '==', ownerUid),
      limit(MAX_PDF_PARTS),
    );
    const snap = await getDocs(q);
    if (snap.empty) return null;

    interface StoredPdfPart {
      partIndex: number;
      totalParts: number;
      encoding: 'raw' | 'gzip';
      payload: Bytes;
    }

    const parts = snap.docs
      .map((d) => d.data() as StoredPdfPart)
      .filter((p) => typeof p.partIndex === 'number' && p.payload instanceof Bytes)
      .sort((a, b) => a.partIndex - b.partIndex);

    if (parts.length === 0) return null;
    const expectedTotal = parts[0].totalParts;
    if (parts.length !== expectedTotal) return null;

    const encoding = parts[0].encoding || 'raw';
    let totalLen = 0;
    const byteSlices = parts.map((p, idx) => {
      if (p.partIndex !== idx) {
        throw new Error('PDF_PARTS_INCOMPLETE');
      }
      const arr = p.payload.toUint8Array();
      totalLen += arr.byteLength;
      return arr;
    });

    const combined = new Uint8Array(totalLen);
    let offset = 0;
    for (const slice of byteSlices) {
      combined.set(slice, offset);
      offset += slice.byteLength;
    }

    const restored = await decompressPdfBytes(combined, encoding);
    const out = new Uint8Array(restored.byteLength);
    out.set(restored);
    return out.buffer;
  } catch (error) {
    if (error instanceof Error && error.message === 'PDF_PARTS_INCOMPLETE') {
      return null;
    }
    handleFirestoreError(error, OperationType.LIST, partsPath);
  }
}

export async function deleteDocumentRecord(
  documentId: string,
  ownerUid?: string,
): Promise<void> {
  if (ownerUid) {
    const partsPath = `documents/${documentId}/pdfParts`;
    try {
      const q = query(
        collection(db, partsPath),
        where('ownerUid', '==', ownerUid),
        limit(MAX_PDF_PARTS),
      );
      const snap = await getDocs(q);
      await Promise.all(
        snap.docs.map((partSnap) =>
          deleteDoc(doc(db, 'documents', documentId, 'pdfParts', partSnap.id)),
        ),
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, partsPath);
    }
  }

  const docPath = `documents/${documentId}`;
  try {
    await deleteDoc(doc(db, 'documents', documentId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, docPath);
  }
}

export function subscribeUserConversations(
  ownerUid: string,
  onChange: (convs: ConversationRecord[]) => void,
): Unsubscribe {
  const path = 'conversations';
  const q = query(collection(db, path), where('ownerUid', '==', ownerUid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((snap) => {
          const data = snap.data() as ConversationRecord;
          const sortTs = toMillis(data.updatedAt) || (snap.metadata.hasPendingWrites ? Date.now() : 0);
          return { data, sortTs };
        })
        .sort((a, b) => b.sortTs - a.sortTs)
        .map((entry) => entry.data);
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

export async function createConversationRecord(params: {
  conversationId: string;
  ownerUid: string;
  title: string;
  documentIds: string[];
}): Promise<void> {
  const path = `conversations/${params.conversationId}`;
  try {
    await setDoc(doc(db, 'conversations', params.conversationId), {
      conversationId: params.conversationId,
      ownerUid: params.ownerUid,
      title: clampString(params.title, 200) || 'Nouvelle conversation',
      documentIds: params.documentIds.slice(0, 20),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateConversationRecord(params: {
  conversationId: string;
  title?: string;
  documentIds?: string[];
}): Promise<void> {
  const path = `conversations/${params.conversationId}`;
  try {
    const payload: Record<string, unknown> = {
      updatedAt: serverTimestamp(),
    };
    if (typeof params.title === 'string') {
      payload.title = clampString(params.title, 200) || 'Conversation';
    }
    if (Array.isArray(params.documentIds)) {
      payload.documentIds = params.documentIds.slice(0, 20);
    }
    await updateDoc(doc(db, 'conversations', params.conversationId), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteConversationWithMessages(
  conversationId: string,
  ownerUid: string,
): Promise<void> {
  const messagesPath = `conversations/${conversationId}/messages`;
  try {
    const q = query(collection(db, messagesPath), where('ownerUid', '==', ownerUid));
    const snap = await getDocs(q);
    await Promise.all(
      snap.docs.map((msgSnap) =>
        deleteDoc(doc(db, 'conversations', conversationId, 'messages', msgSnap.id)),
      ),
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, messagesPath);
  }

  const convPath = `conversations/${conversationId}`;
  try {
    await deleteDoc(doc(db, 'conversations', conversationId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, convPath);
  }
}

export function subscribeConversationMessages(
  conversationId: string,
  ownerUid: string,
  onChange: (messages: ChatMessageRecord[]) => void,
): Unsubscribe {
  const path = `conversations/${conversationId}/messages`;
  const q = query(collection(db, path), where('ownerUid', '==', ownerUid));
  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs
        .map((snap) => snap.data() as ChatMessageRecord)
        .sort((a, b) => toMillis(a.createdAt) - toMillis(b.createdAt));
      onChange(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    },
  );
}

function sanitizeSourcesForFirestore(sources: CitationSource[]): CitationSource[] {
  return sources.slice(0, 10).map((src, idx) => {
    const clean: CitationSource = {
      id: Number.isInteger(src.id) && src.id >= 1 ? src.id : idx + 1,
      fileName: clampString(src.fileName || 'document.pdf', 255),
      excerpt: clampString(src.excerpt || '', 4000),
    };
    if (typeof src.documentId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(src.documentId)) {
      clean.documentId = src.documentId;
    }
    if (typeof src.firstPage === 'number' && src.firstPage >= 1 && src.firstPage <= 200) {
      clean.firstPage = Math.floor(src.firstPage);
      if (
        typeof src.lastPage === 'number' &&
        src.lastPage >= clean.firstPage &&
        src.lastPage <= 200
      ) {
        clean.lastPage = Math.floor(src.lastPage);
      }
    }
    if (typeof src.score === 'number' && Number.isFinite(src.score)) {
      clean.score = src.score;
    }
    if (src.hasVisual === true && typeof clean.firstPage === 'number') {
      clean.hasVisual = true;
      if (typeof src.visualTitle === 'string' && src.visualTitle.trim().length > 0) {
        clean.visualTitle = clampString(src.visualTitle.trim(), 200);
      }
    }
    return clean;
  });
}

export async function createChatMessageRecord(params: {
  messageId: string;
  conversationId: string;
  ownerUid: string;
  role: 'user' | 'assistant';
  status: ChatAnswerStatus;
  content: string;
  reformulatedQuery: string;
  clientMessageId: string;
  sources: CitationSource[];
}): Promise<void> {
  const path = `conversations/${params.conversationId}/messages/${params.messageId}`;
  try {
    await setDoc(
      doc(db, 'conversations', params.conversationId, 'messages', params.messageId),
      {
        messageId: params.messageId,
        conversationId: params.conversationId,
        ownerUid: params.ownerUid,
        role: params.role,
        status: params.status,
        content: clampString(params.content, 20000),
        reformulatedQuery: clampString(params.reformulatedQuery, 1000),
        clientMessageId: params.clientMessageId,
        sources: sanitizeSourcesForFirestore(params.sources),
        createdAt: serverTimestamp(),
      },
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}
