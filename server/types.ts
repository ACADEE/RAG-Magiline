export type DocumentStatus =
  | 'UPLOADING'
  | 'VALIDATING'
  | 'INDEXING'
  | 'READY'
  | 'FAILED'
  | 'DELETING'
  | 'DELETED';

export type ChatAnswerStatus =
  | 'answered'
  | 'partial'
  | 'not_found'
  | 'clarification_required';

export interface CitationSource {
  id: number;
  documentId: string;
  fileName: string;
  excerpt: string;
  firstPage?: number;
  lastPage?: number;
  score?: number;
  hasVisual?: boolean;
  visualTitle?: string;
}

export interface RagChunkRecord {
  chunkId: string;
  documentId: string;
  ownerUid: string;
  ragFileId: string;
  storageUri: string;
  chunkIndex: number;
  chunkType?: 'text' | 'visual';
  visualTitle?: string;
  text: string;
  firstPage?: number;
  lastPage?: number;
  embedding: number[];
}

export interface DocumentIndexRecord {
  documentId: string;
  ownerUid: string;
  fileName: string;
  fileSizeBytes: number;
  pageCount: number;
  ragFileId: string;
  storageUri: string;
  attemptCount: number;
  createdAtIso: string;
  chunks: RagChunkRecord[];
}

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

export interface ChatTurnInput {
  role: 'user' | 'assistant';
  content: string;
}

export interface ChatResponsePayload {
  status: ChatAnswerStatus;
  answer: string;
  sources: CitationSource[];
  reformulatedQuery: string;
  clientMessageId: string;
}

export type SupportedDocumentKind = 'pdf' | 'xlsx' | 'xls' | 'csv' | 'txt';

export const MAX_PDF_BYTES = 20 * 1024 * 1024; // 20 Mo
export const MAX_PDF_PAGES = 200;
export const MAX_DOCUMENT_BYTES = MAX_PDF_BYTES;
export const MAX_DOCUMENT_UNITS = MAX_PDF_PAGES;
export const TOP_K_CHUNKS = 6;
