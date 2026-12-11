import { auth } from '../lib/firebase';
import type { ChatAnswerStatus, CitationSource, DocumentStatus } from '../types/domain';

export interface ServerDocumentState {
  documentId: string;
  ownerUid: string;
  fileName: string;
  fileSizeBytes: number;
  pageCount: number;
  status: DocumentStatus;
  ragFileId: string;
  storageUri: string;
  attemptCount: number;
  errorCode: string;
  errorMessage: string;
  errorRecoverable: boolean;
  updatedAtIso: string;
}

export interface ChatApiResponse {
  status: Exclude<ChatAnswerStatus, 'user_prompt' | 'technical_error'>;
  answer: string;
  sources: CitationSource[];
  reformulatedQuery: string;
  clientMessageId: string;
}

export class ApiRequestError extends Error {
  public readonly status: number;
  public readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'ApiRequestError';
    this.status = status;
    this.code = code;
  }
}

async function getAuthHeaders(): Promise<Record<string, string>> {
  const user = auth.currentUser;
  if (!user) {
    throw new ApiRequestError(401, 'UNAUTHENTICATED', 'Connexion Google requise.');
  }
  const token = await user.getIdToken();
  return {
    Authorization: `Bearer ${token}`,
  };
}

async function parseJsonOrThrow<T>(response: Response): Promise<T> {
  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }

  if (!response.ok) {
    throw new ApiRequestError(
      response.status,
      typeof body.code === 'string' ? body.code : 'REQUEST_FAILED',
      typeof body.message === 'string'
        ? body.message
        : `Erreur serveur (${response.status}).`,
    );
  }

  return body as T;
}

export async function reserveDocument(
  fileName: string,
  fileSizeBytes: number,
): Promise<ServerDocumentState> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/documents', {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fileName, fileSizeBytes }),
  });
  return parseJsonOrThrow<ServerDocumentState>(res);
}

export async function uploadPdfFile(
  documentId: string,
  file: File,
): Promise<ServerDocumentState> {
  const headers = await getAuthHeaders();
  const formData = new FormData();
  formData.append('fileName', file.name || 'document.pdf');
  formData.append('file', file);
  const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}/upload`, {
    method: 'POST',
    headers,
    body: formData,
  });
  return parseJsonOrThrow<ServerDocumentState>(res);
}

export async function completeDocumentIngestion(
  documentId: string,
  fileName?: string,
): Promise<ServerDocumentState> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}/complete`, {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ fileName: fileName || 'document.pdf' }),
  });
  return parseJsonOrThrow<ServerDocumentState>(res);
}

export async function retryDocumentIngestion(
  documentId: string,
): Promise<ServerDocumentState> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}/retry`, {
    method: 'POST',
    headers,
  });
  return parseJsonOrThrow<ServerDocumentState>(res);
}

export async function reindexDocumentIngestion(
  documentId: string,
): Promise<ServerDocumentState> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}/reindex`, {
    method: 'POST',
    headers,
  });
  return parseJsonOrThrow<ServerDocumentState>(res);
}

export async function fetchDocumentStatus(
  documentId: string,
): Promise<ServerDocumentState> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}`, {
    method: 'GET',
    headers,
  });
  return parseJsonOrThrow<ServerDocumentState>(res);
}

export interface DocumentAvailabilityResponse {
  readyIds: string[];
  missingIds: string[];
  processingIds: string[];
}

export async function checkDocumentsAvailability(
  documentIds: string[],
): Promise<DocumentAvailabilityResponse> {
  if (documentIds.length === 0) {
    return { readyIds: [], missingIds: [], processingIds: [] };
  }
  const headers = await getAuthHeaders();
  const res = await fetch('/api/documents/availability', {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ documentIds }),
  });
  return parseJsonOrThrow<DocumentAvailabilityResponse>(res);
}

export async function fetchDocumentIndexSnapshot(
  documentId: string,
): Promise<ArrayBuffer> {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `/api/documents/${encodeURIComponent(documentId)}/index-snapshot`,
    {
      method: 'GET',
      headers,
    },
  );
  if (!res.ok) {
    throw new ApiRequestError(
      res.status,
      'SNAPSHOT_UNAVAILABLE',
      'Snapshot d’index indisponible.',
    );
  }
  return res.arrayBuffer();
}

function inferMimeTypeFromFileName(fileName: string): string {
  const lower = (fileName || '').toLowerCase();
  if (lower.endsWith('.xlsx')) {
    return 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  }
  if (lower.endsWith('.xls')) {
    return 'application/vnd.ms-excel';
  }
  if (lower.endsWith('.csv')) {
    return 'text/csv';
  }
  if (lower.endsWith('.txt')) {
    return 'text/plain';
  }
  return 'application/pdf';
}

export async function restoreDocumentOnServer(params: {
  documentId: string;
  fileName: string;
  pageCount: number;
  ragFileId: string;
  attemptCount: number;
  pdfBuffer: ArrayBuffer;
  indexSnapshotGz?: ArrayBuffer;
}): Promise<{ restored: boolean; reindexed: boolean; state: ServerDocumentState }> {
  const headers = await getAuthHeaders();
  const formData = new FormData();
  const mimeType = inferMimeTypeFromFileName(params.fileName || 'document.pdf');
  formData.append(
    'file',
    new Blob([params.pdfBuffer], { type: mimeType }),
    params.fileName || 'document.pdf',
  );
  formData.append('fileName', params.fileName || 'document.pdf');
  formData.append('pageCount', String(params.pageCount || 0));
  formData.append('ragFileId', params.ragFileId || '');
  formData.append('attemptCount', String(params.attemptCount || 1));

  if (params.indexSnapshotGz && params.indexSnapshotGz.byteLength > 0) {
    formData.append(
      'indexSnapshot',
      new Blob([params.indexSnapshotGz], { type: 'application/gzip' }),
      `${params.documentId}.index.json.gz`,
    );
  }

  const res = await fetch(
    `/api/documents/${encodeURIComponent(params.documentId)}/restore`,
    {
      method: 'POST',
      headers,
      body: formData,
    },
  );
  return parseJsonOrThrow<{
    restored: boolean;
    reindexed: boolean;
    state: ServerDocumentState;
  }>(res);
}

export async function fetchDocumentArrayBuffer(
  documentId: string,
): Promise<ArrayBuffer> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}/file`, {
    method: 'GET',
    headers,
  });
  if (!res.ok) {
    let message = 'Impossible de charger le document.';
    let code = 'DOCUMENT_LOAD_ERROR';
    try {
      const body = (await res.json()) as Record<string, unknown>;
      if (typeof body.message === 'string') message = body.message;
      if (typeof body.code === 'string') code = body.code;
    } catch {
      // ignore non-json error
    }
    throw new ApiRequestError(res.status, code, message);
  }
  return res.arrayBuffer();
}

export const fetchPdfArrayBuffer = fetchDocumentArrayBuffer;

export async function fetchPageImageBlobUrl(
  documentId: string,
  pageNumber: number,
): Promise<string> {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `/api/documents/${encodeURIComponent(documentId)}/pages/${Math.floor(pageNumber)}/image`,
    {
      method: 'GET',
      headers,
    },
  );
  if (!res.ok) {
    throw new ApiRequestError(
      res.status,
      'PAGE_IMAGE_ERROR',
      'Impossible de charger l’aperçu visuel de cette page.',
    );
  }
  const blob = await res.blob();
  return URL.createObjectURL(blob);
}

export async function authorizeConversation(
  documentIds: string[],
): Promise<{ conversationId: string; documentIds: string[] }> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/conversations', {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ documentIds }),
  });
  return parseJsonOrThrow<{ conversationId: string; documentIds: string[] }>(res);
}

export async function sendChatQuery(params: {
  conversationId: string;
  documentIds: string[];
  question: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  clientMessageId: string;
}): Promise<ChatApiResponse> {
  const headers = await getAuthHeaders();
  const res = await fetch(
    `/api/conversations/${encodeURIComponent(params.conversationId)}/messages`,
    {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        documentIds: params.documentIds,
        question: params.question,
        history: params.history,
        clientMessageId: params.clientMessageId,
      }),
    },
  );
  return parseJsonOrThrow<ChatApiResponse>(res);
}

export async function deleteServerDocument(documentId: string): Promise<void> {
  const headers = await getAuthHeaders();
  const res = await fetch(`/api/documents/${encodeURIComponent(documentId)}`, {
    method: 'DELETE',
    headers,
  });
  await parseJsonOrThrow<{ documentId: string; status: string }>(res);
}

export async function bulkDeleteServerDocuments(
  documentIds: string[],
): Promise<{ deletedIds: string[]; status: string }> {
  const headers = await getAuthHeaders();
  const res = await fetch('/api/documents/bulk-delete', {
    method: 'POST',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ documentIds }),
  });
  return parseJsonOrThrow<{ deletedIds: string[]; status: string }>(res);
}

export interface GeminiStatusResponse {
  connected: boolean;
  message: string;
  checkedAtIso: string;
}

export async function fetchGeminiStatus(
  forceRefresh = false,
): Promise<GeminiStatusResponse> {
  const url = forceRefresh ? '/api/gemini/status?refresh=1' : '/api/gemini/status';
  const res = await fetch(url, { method: 'GET' });
  return parseJsonOrThrow<GeminiStatusResponse>(res);
}

