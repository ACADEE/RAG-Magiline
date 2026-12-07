export type DocumentStatus =
  | 'UPLOADING'
  | 'VALIDATING'
  | 'INDEXING'
  | 'READY'
  | 'FAILED'
  | 'DELETING'
  | 'DELETED';

export type ChatAnswerStatus =
  | 'user_prompt'
  | 'answered'
  | 'partial'
  | 'not_found'
  | 'clarification_required'
  | 'technical_error';

export interface CitationSource {
  id: number;
  documentId?: string;
  fileName: string;
  excerpt: string;
  firstPage?: number;
  lastPage?: number;
  score?: number;
  hasVisual?: boolean;
  visualTitle?: string;
}

export interface PdfDocumentRecord {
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
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ConversationRecord {
  conversationId: string;
  ownerUid: string;
  title: string;
  documentIds: string[];
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ChatMessageRecord {
  messageId: string;
  conversationId: string;
  ownerUid: string;
  role: 'user' | 'assistant';
  status: ChatAnswerStatus;
  content: string;
  reformulatedQuery: string;
  clientMessageId: string;
  sources: CitationSource[];
  createdAt?: unknown;
}

export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_PDF_PAGES = 200;

export function formatBytesFr(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 o';
  if (bytes < 1024) return `${bytes} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} Ko`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} Mo`;
}

export function formatStatusLabelFr(status: DocumentStatus): string {
  switch (status) {
    case 'UPLOADING':
      return 'Transfert en cours';
    case 'VALIDATING':
      return 'Vérification du PDF';
    case 'INDEXING':
      return 'Indexation en cours';
    case 'READY':
      return 'Prêt';
    case 'FAILED':
      return 'Échec';
    case 'DELETING':
      return 'Suppression en cours';
    case 'DELETED':
      return 'Supprimé';
  }
}

export function formatPageSpanLabel(source: CitationSource): string {
  if (typeof source.firstPage === 'number' && source.firstPage >= 1) {
    if (typeof source.lastPage === 'number' && source.lastPage > source.firstPage) {
      return `Pages ${source.firstPage}–${source.lastPage}`;
    }
    return `Page ${source.firstPage}`;
  }
  return 'Page non précisée';
}
