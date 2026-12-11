import React, { useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  FileText,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  ACCEPTED_DOCUMENT_ACCEPT,
  formatBytesFr,
  formatDocumentKindLabel,
  formatDocumentUnitCount,
  formatStatusLabelFr,
  type PdfDocumentRecord,
} from '../types/domain';

interface DocumentSidebarProps {
  documents: PdfDocumentRecord[];
  activeDocumentId: string | null;
  selectedRagDocIds: string[];
  onSelectDocument: (documentId: string) => void;
  onUploadFiles: (files: File[]) => Promise<void>;
  onRetryDocument: (documentId: string) => Promise<void>;
  onReindexDocument: (documentId: string) => Promise<void>;
  onReplaceFailedDocument?: (oldDocumentId: string, file: File) => Promise<void>;
  onDeleteDocument: (documentId: string) => Promise<void>;
  onBulkDeleteDocuments: (documentIds: string[]) => Promise<void>;
  uploadError: string | null;
  onClearUploadError: () => void;
  isUploading: boolean;
  onCloseMobile?: () => void;
}

export function DocumentSidebar({
  documents,
  activeDocumentId,
  selectedRagDocIds,
  onSelectDocument,
  onUploadFiles,
  onRetryDocument,
  onReindexDocument,
  onReplaceFailedDocument,
  onDeleteDocument,
  onBulkDeleteDocuments,
  uploadError,
  onClearUploadError,
  isUploading,
  onCloseMobile,
}: DocumentSidebarProps) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const replaceTargetIdRef = useRef<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [busyDeleteId, setBusyDeleteId] = useState<string | null>(null);
  const [busyRetryId, setBusyRetryId] = useState<string | null>(null);

  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState(false);

  const validCheckedIds = checkedIds.filter((id) =>
    documents.some((d) => d.documentId === id),
  );

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return;
    const list = Array.from(files);
    if (inputRef.current) {
      inputRef.current.value = '';
    }
    onClearUploadError();
    await onUploadFiles(list);
  };

  const toggleChecked = (documentId: string) => {
    setConfirmBulkDelete(false);
    setCheckedIds((prev) =>
      prev.includes(documentId)
        ? prev.filter((id) => id !== documentId)
        : [...prev, documentId],
    );
  };

  const toggleSelectAll = () => {
    setConfirmBulkDelete(false);
    if (validCheckedIds.length === documents.length) {
      setCheckedIds([]);
    } else {
      setCheckedIds(documents.map((d) => d.documentId));
    }
  };

  const renderStatusIndicator = (doc: PdfDocumentRecord) => {
    switch (doc.status) {
      case 'READY':
        return (
          <span className="inline-flex items-center gap-1 text-emerald-700 font-medium">
            <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
            <span>{formatStatusLabelFr(doc.status)}</span>
          </span>
        );
      case 'FAILED':
        return (
          <span className="inline-flex items-center gap-1 text-red-700 font-medium">
            <AlertCircle className="w-3.5 h-3.5 shrink-0" />
            <span>{formatStatusLabelFr(doc.status)}</span>
          </span>
        );
      case 'DELETING':
      case 'DELETED':
        return (
          <span className="inline-flex items-center gap-1 text-slate-500 font-medium">
            <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
            <span>{formatStatusLabelFr(doc.status)}</span>
          </span>
        );
      default:
        return (
          <span className="inline-flex items-center gap-1 text-blue-700 font-medium">
            <Loader2 className="w-3.5 h-3.5 shrink-0 animate-spin" />
            <span>{formatStatusLabelFr(doc.status)}</span>
          </span>
        );
    }
  };

  return (
    <aside className="flex flex-col h-full bg-white border-r border-slate-200 w-full">
      <input
        ref={replaceInputRef}
        type="file"
        accept={ACCEPTED_DOCUMENT_ACCEPT}
        className="hidden"
        onChange={(e) => {
          const file = e.target.files?.[0];
          const targetId = replaceTargetIdRef.current;
          e.target.value = '';
          replaceTargetIdRef.current = null;
          if (file && targetId && onReplaceFailedDocument) {
            void onReplaceFailedDocument(targetId, file);
          }
        }}
        disabled={isUploading}
      />
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
        <h2 className="text-sm font-semibold text-slate-900">
          Base documentaire ({documents.length})
        </h2>
        {onCloseMobile && (
          <button
            type="button"
            onClick={onCloseMobile}
            className="lg:hidden p-1.5 text-slate-500 hover:text-slate-900 rounded-md"
            aria-label="Fermer la liste des documents"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Multi-file Upload Dropzone */}
      <div className="p-4 border-b border-slate-200">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragOver(true);
          }}
          onDragLeave={() => setIsDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setIsDragOver(false);
            void handleFiles(e.dataTransfer.files);
          }}
          className={`border border-dashed rounded-lg p-3.5 text-center transition-colors ${
            isDragOver
              ? 'border-blue-600 bg-blue-50/60'
              : 'border-slate-300 bg-slate-50/70 hover:border-slate-400'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept={ACCEPTED_DOCUMENT_ACCEPT}
            multiple
            className="hidden"
            onChange={(e) => void handleFiles(e.target.files)}
            disabled={isUploading}
          />
          <Upload className="w-4 h-4 text-slate-500 mx-auto mb-1.5" />
          <p className="text-xs font-medium text-slate-800 mb-0.5">
            Glissez vos PDF, Excel, CSV ou TXT ici
          </p>
          <p className="text-[11px] text-slate-500 mb-2.5 tabular-nums">
            PDF, XLSX, XLS, CSV, TXT · 20 Mo max
          </p>
          <button
            type="button"
            onClick={() => inputRef.current?.click()}
            disabled={isUploading}
            className="w-full py-2 px-3 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap"
          >
            {isUploading ? 'Transfert en cours...' : 'Ajouter des documents'}
          </button>
        </div>

        {uploadError && (
          <div className="mt-3 p-2.5 bg-red-50 border border-red-200 rounded-md text-xs text-red-800 flex items-start justify-between gap-2">
            <div className="flex items-start gap-2">
              <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              <span>{uploadError}</span>
            </div>
            <button
              type="button"
              onClick={onClearUploadError}
              className="text-red-600 hover:text-red-900 shrink-0"
              aria-label="Fermer le message d’erreur"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
        )}
      </div>

      {/* Bulk selection bar */}
      {documents.length > 0 && (
        <div className="px-4 py-2 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 text-xs">
          <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={validCheckedIds.length === documents.length && documents.length > 0}
              onChange={toggleSelectAll}
              className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
            />
            <span className="tabular-nums">
              {validCheckedIds.length > 0
                ? `${validCheckedIds.length} sélectionné${validCheckedIds.length > 1 ? 's' : ''}`
                : 'Tout cocher'}
            </span>
          </label>

          {validCheckedIds.length > 0 && !confirmBulkDelete && (
            <button
              type="button"
              onClick={() => setConfirmBulkDelete(true)}
              disabled={isBulkDeleting}
              className="inline-flex items-center gap-1 px-2 py-1 text-xs font-medium text-red-700 hover:text-red-900 hover:bg-red-50 rounded transition-colors whitespace-nowrap"
            >
              <Trash2 className="w-3.5 h-3.5" />
              <span>Supprimer ({validCheckedIds.length})</span>
            </button>
          )}
        </div>
      )}

      {confirmBulkDelete && validCheckedIds.length > 0 && (
        <div className="px-4 py-2.5 bg-red-50 border-b border-red-200 flex items-center justify-between gap-2">
          <span className="text-xs font-medium text-red-900 tabular-nums">
            Supprimer {validCheckedIds.length} document{validCheckedIds.length > 1 ? 's' : ''} ?
          </span>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmBulkDelete(false)}
              className="px-2 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50"
            >
              Annuler
            </button>
            <button
              type="button"
              disabled={isBulkDeleting}
              onClick={async () => {
                setIsBulkDeleting(true);
                setConfirmBulkDelete(false);
                try {
                  await onBulkDeleteDocuments(validCheckedIds);
                  setCheckedIds([]);
                } finally {
                  setIsBulkDeleting(false);
                }
              }}
              className="px-2 py-1 text-xs font-medium text-white bg-red-700 rounded hover:bg-red-800 disabled:opacity-50"
            >
              Confirmer
            </button>
          </div>
        </div>
      )}

      {/* Document list */}
      <div className="flex-1 overflow-y-auto divide-y divide-slate-100">
        {documents.length === 0 ? (
          <div className="p-6 text-center">
            <FileText className="w-7 h-7 text-slate-300 mx-auto mb-2" />
            <p className="text-xs font-medium text-slate-700">Aucun document importé</p>
            <p className="text-xs text-slate-500 mt-1">
              Ajoutez un ou plusieurs fichiers (PDF, Excel, CSV, TXT) pour les interroger ensemble ou séparément.
            </p>
          </div>
        ) : (
          documents.map((doc) => {
            const isActiveViewer = doc.documentId === activeDocumentId;
            const isInRag = selectedRagDocIds.includes(doc.documentId);
            const isChecked = validCheckedIds.includes(doc.documentId);
            const isConfirmingDelete = confirmDeleteId === doc.documentId;
            const isDeleting = busyDeleteId === doc.documentId || doc.status === 'DELETING';
            const isRetrying = busyRetryId === doc.documentId;

            return (
              <div
                key={doc.documentId}
                className={`p-3.5 transition-colors ${
                  isActiveViewer ? 'bg-blue-50/50' : 'hover:bg-slate-50'
                }`}
              >
                <div className="flex items-start gap-2.5">
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={() => toggleChecked(doc.documentId)}
                    aria-label={`Sélectionner ${doc.fileName}`}
                    className="mt-1 rounded border-slate-300 text-blue-700 focus:ring-blue-600 shrink-0"
                  />

                  <button
                    type="button"
                    onClick={() => {
                      onSelectDocument(doc.documentId);
                      onCloseMobile?.();
                    }}
                    className="flex-1 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
                  >
                    <p
                      className={`text-sm truncate ${
                        isActiveViewer ? 'font-semibold text-blue-900' : 'font-medium text-slate-900'
                      }`}
                      title={doc.fileName}
                    >
                      {doc.fileName}
                    </p>
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 mt-1 text-xs text-slate-500 tabular-nums">
                      {renderStatusIndicator(doc)}
                      <span aria-hidden="true">·</span>
                      <span className="font-mono text-[11px] text-slate-600">
                        {formatDocumentKindLabel(doc.fileName)}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>{formatBytesFr(doc.fileSizeBytes)}</span>
                      {doc.pageCount > 0 && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span>{formatDocumentUnitCount(doc.fileName, doc.pageCount)}</span>
                        </>
                      )}
                      {isInRag && doc.status === 'READY' && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span className="text-blue-700 font-medium">Actif RAG</span>
                        </>
                      )}
                    </div>
                  </button>

                  {doc.status === 'READY' && !isConfirmingDelete && !isDeleting && (
                    <button
                      type="button"
                      disabled={isRetrying}
                      onClick={async () => {
                        setBusyRetryId(doc.documentId);
                        try {
                          await onReindexDocument(doc.documentId);
                        } finally {
                          setBusyRetryId(null);
                        }
                      }}
                      className="p-1.5 text-slate-400 hover:text-blue-700 rounded-md transition-colors shrink-0 disabled:opacity-45"
                      title="Réanalyser ce document"
                      aria-label={`Réanalyser ${doc.fileName}`}
                    >
                      <RefreshCw className={`w-3.5 h-3.5 ${isRetrying ? 'animate-spin' : ''}`} />
                    </button>
                  )}

                  {!isConfirmingDelete && !isDeleting && (
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteId(doc.documentId)}
                      className="p-1.5 text-slate-400 hover:text-red-700 rounded-md transition-colors shrink-0"
                      title="Supprimer ce document"
                      aria-label={`Supprimer ${doc.fileName}`}
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>

                {doc.status === 'FAILED' && doc.errorMessage && (
                  <div className="mt-2 ml-6 p-2 bg-red-50 border border-red-200 rounded text-xs text-red-800 space-y-1.5">
                    <p className="leading-snug">{doc.errorMessage}</p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      {doc.errorRecoverable && (
                        <button
                          type="button"
                          disabled={isRetrying}
                          onClick={async () => {
                            setBusyRetryId(doc.documentId);
                            try {
                              await onRetryDocument(doc.documentId);
                            } finally {
                              setBusyRetryId(null);
                            }
                          }}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-red-900 bg-white border border-red-300 rounded hover:bg-red-100 transition-colors whitespace-nowrap"
                        >
                          <RotateCcw className="w-3 h-3" />
                          {isRetrying ? 'Relance...' : 'Réessayer l’indexation'}
                        </button>
                      )}
                      {onReplaceFailedDocument && (
                        <button
                          type="button"
                          disabled={isUploading}
                          onClick={() => {
                            replaceTargetIdRef.current = doc.documentId;
                            replaceInputRef.current?.click();
                          }}
                          className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-red-900 bg-white border border-red-300 rounded hover:bg-red-100 disabled:opacity-50 transition-colors whitespace-nowrap"
                        >
                          <Upload className="w-3 h-3" />
                          <span>Réimporter le fichier</span>
                        </button>
                      )}
                    </div>
                  </div>
                )}

                {isConfirmingDelete && (
                  <div className="mt-2 ml-6 p-2 bg-slate-100 border border-slate-200 rounded flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-700 font-medium">
                      Supprimer ce document ?
                    </span>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setConfirmDeleteId(null)}
                        className="px-2 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 whitespace-nowrap"
                      >
                        Annuler
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setBusyDeleteId(doc.documentId);
                          setConfirmDeleteId(null);
                          try {
                            await onDeleteDocument(doc.documentId);
                          } finally {
                            setBusyDeleteId(null);
                          }
                        }}
                        className="px-2 py-1 text-xs font-medium text-white bg-red-700 rounded hover:bg-red-800 whitespace-nowrap"
                      >
                        Confirmer
                      </button>
                    </div>
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </aside>
  );
}
