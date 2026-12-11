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

export type SupportedDocumentKind = 'pdf' | 'xlsx' | 'xls' | 'csv' | 'txt';

export const ACCEPTED_DOCUMENT_ACCEPT =
  '.pdf,.xlsx,.xls,.csv,.txt,application/pdf,text/csv,text/plain,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_PDF_PAGES = 200;

export function getDocumentKind(fileName?: string | null): SupportedDocumentKind | null {
  const lower = String(fileName || '').trim().toLowerCase();
  if (lower.endsWith('.pdf')) return 'pdf';
  if (lower.endsWith('.xlsx')) return 'xlsx';
  if (lower.endsWith('.xls')) return 'xls';
  if (lower.endsWith('.csv')) return 'csv';
  if (lower.endsWith('.txt')) return 'txt';
  return null;
}

export function isSupportedDocumentFile(file: File): boolean {
  const kind = getDocumentKind(file.name);
  if (kind !== null) return true;
  const mime = (file.type || '').toLowerCase();
  return (
    mime === 'application/pdf' ||
    mime === 'text/csv' ||
    mime === 'application/csv' ||
    mime === 'text/plain' ||
    mime === 'application/vnd.ms-excel' ||
    mime === 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
  );
}

export function formatDocumentKindLabel(fileName?: string | null): string {
  switch (getDocumentKind(fileName)) {
    case 'pdf':
      return 'PDF';
    case 'xlsx':
    case 'xls':
      return 'Excel';
    case 'csv':
      return 'CSV';
    case 'txt':
      return 'TXT';
    default:
      return 'Doc';
  }
}

export function formatDocumentUnitCount(fileName: string, count: number): string {
  const kind = getDocumentKind(fileName);
  if (kind === 'xlsx' || kind === 'xls') {
    return `${count} ${count > 1 ? 'feuilles' : 'feuille'}`;
  }
  if (kind === 'csv' || kind === 'txt') {
    return `${count} ${count > 1 ? 'sections' : 'section'}`;
  }
  return `${count} ${count > 1 ? 'pages' : 'page'}`;
}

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
      return 'Vérification du fichier';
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
  const kind = getDocumentKind(source.fileName);
  const singular =
    kind === 'xlsx' || kind === 'xls'
      ? 'Feuille'
      : kind === 'csv' || kind === 'txt'
        ? 'Section'
        : 'Page';
  const plural =
    kind === 'xlsx' || kind === 'xls'
      ? 'Feuilles'
      : kind === 'csv' || kind === 'txt'
        ? 'Sections'
        : 'Pages';

  if (typeof source.firstPage === 'number' && source.firstPage >= 1) {
    if (typeof source.lastPage === 'number' && source.lastPage > source.firstPage) {
      return `${plural} ${source.firstPage}–${source.lastPage}`;
    }
    return `${singular} ${source.firstPage}`;
  }
  return 'Source non précisée';
}
