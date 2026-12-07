import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import {
  AlertCircle,
  BookOpen,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  FileText,
  FileWarning,
  Files,
  Loader2,
  RefreshCw,
  RotateCcw,
  Trash2,
  Upload,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { fetchPdfArrayBuffer } from '../services/api';
import {
  formatBytesFr,
  formatPageSpanLabel,
  formatStatusLabelFr,
  type CitationSource,
  type PdfDocumentRecord,
} from '../types/domain';

pdfjsLib.GlobalWorkerOptions.workerSrc = '/pdfjs/pdf.worker.min.mjs';

interface PdfViewerPaneProps {
  document: PdfDocumentRecord | null;
  documents: PdfDocumentRecord[];
  selectedRagDocIds: string[];
  activeCitation: CitationSource | null;
  onDismissCitation: () => void;
  onSelectDocument: (documentId: string) => void;
  onRetryDocument?: (documentId: string) => Promise<void>;
  onReindexDocument?: (documentId: string) => Promise<void>;
  onReplaceFailedDocument?: (oldDocumentId: string, file: File) => Promise<void>;
  onDeleteDocument?: (documentId: string) => Promise<void>;
  onBulkDeleteDocuments?: (documentIds: string[]) => Promise<void>;
  onUploadFiles?: (files: File[]) => Promise<void>;
  onRestoreDocument?: (documentId: string) => Promise<boolean>;
  isUploading?: boolean;
}

export function PdfViewerPane({
  document,
  documents,
  selectedRagDocIds,
  activeCitation,
  onDismissCitation,
  onSelectDocument,
  onRetryDocument,
  onReindexDocument,
  onReplaceFailedDocument,
  onDeleteDocument,
  onBulkDeleteDocuments,
  onUploadFiles,
  onRestoreDocument,
  isUploading = false,
}: PdfViewerPaneProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const uploadInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const replaceTargetIdRef = useRef<string | null>(null);

  const [paneView, setPaneView] = useState<'list' | 'reader'>('list');
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState<number>(0);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const [pageInput, setPageInput] = useState<string>('1');
  const [scale, setScale] = useState<number>(1.15);
  const [loadingPdf, setLoadingPdf] = useState<boolean>(false);
  const [renderingPage, setRenderingPage] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [confirmDeleteActive, setConfirmDeleteActive] = useState<boolean>(false);
  const [deletingActive, setDeletingActive] = useState<boolean>(false);
  const [confirmRowDeleteId, setConfirmRowDeleteId] = useState<string | null>(null);
  const [busyRowDeleteId, setBusyRowDeleteId] = useState<string | null>(null);
  const [busyRowReindexId, setBusyRowReindexId] = useState<string | null>(null);

  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [confirmBulkDelete, setConfirmBulkDelete] = useState<boolean>(false);
  const [isBulkDeleting, setIsBulkDeleting] = useState<boolean>(false);

  const validCheckedIds = checkedIds.filter((id) =>
    documents.some((d) => d.documentId === id),
  );

  // Switch back to reader automatically when user clicks a citation
  useEffect(() => {
    if (activeCitation) {
      setPaneView('reader');
    }
  }, [activeCitation]);

  // Reset inline confirmation when active document changes
  useEffect(() => {
    setConfirmDeleteActive(false);
    setDeletingActive(false);
  }, [document?.documentId]);

  // Load PDF binary from access-controlled endpoint whenever active document changes
  useEffect(() => {
    let cancelled = false;
    let loadedProxy: pdfjsLib.PDFDocumentProxy | null = null;
    let activeLoadingTask: pdfjsLib.PDFDocumentLoadingTask | null = null;

    setPdfDoc(null);
    setNumPages(0);
    setCurrentPage(1);
    setPageInput('1');
    setLoadError(null);

    if (!document || document.status === 'DELETING' || document.status === 'DELETED') {
      return;
    }

    const loadBinary = async () => {
      setLoadingPdf(true);
      try {
        let buffer: ArrayBuffer;
        try {
          buffer = await fetchPdfArrayBuffer(document.documentId);
        } catch (firstErr) {
          const status = (firstErr as { status?: number })?.status;
          if (status === 404 && onRestoreDocument) {
            const restored = await onRestoreDocument(document.documentId);
            if (cancelled) return;
            if (!restored) {
              throw firstErr;
            }
            buffer = await fetchPdfArrayBuffer(document.documentId);
          } else {
            throw firstErr;
          }
        }
        if (cancelled) return;
        const loadingTask = pdfjsLib.getDocument({
          data: new Uint8Array(buffer),
        });
        activeLoadingTask = loadingTask;
        loadedProxy = await loadingTask.promise;
        if (cancelled) {
          await loadedProxy.cleanup();
          await loadingTask.destroy();
          return;
        }
        setPdfDoc(loadedProxy);
        setNumPages(loadedProxy.numPages);
        setCurrentPage(1);
        setPageInput('1');
      } catch (err) {
        if (cancelled) return;
        setLoadError(
          err instanceof Error
            ? err.message
            : 'Impossible d’afficher ce document PDF.',
        );
      } finally {
        if (!cancelled) {
          setLoadingPdf(false);
        }
      }
    };

    void loadBinary();

    return () => {
      cancelled = true;
      if (loadedProxy) {
        void loadedProxy.cleanup();
      }
      if (activeLoadingTask) {
        void activeLoadingTask.destroy();
      }
    };
  }, [document?.documentId, document?.status, onRestoreDocument]);

  // Jump to cited page when user clicks a citation
  useEffect(() => {
    if (!activeCitation || !pdfDoc) return;
    if (
      typeof activeCitation.firstPage === 'number' &&
      activeCitation.firstPage >= 1 &&
      activeCitation.firstPage <= pdfDoc.numPages
    ) {
      setCurrentPage(activeCitation.firstPage);
      setPageInput(String(activeCitation.firstPage));
      containerRef.current?.scrollTo({ top: 0, behavior: 'smooth' });
    }
  }, [activeCitation, pdfDoc]);

  // Render active page onto HiDPI canvas
  useEffect(() => {
    if (paneView !== 'reader' || !pdfDoc || !canvasRef.current) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const render = async () => {
      setRenderingPage(true);
      try {
        const page = await pdfDoc.getPage(currentPage);
        if (cancelled || !canvasRef.current) return;

        const dpr = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.floor(viewport.width * dpr);
        canvas.height = Math.floor(viewport.height * dpr);
        canvas.style.width = `${Math.floor(viewport.width)}px`;
        canvas.style.height = `${Math.floor(viewport.height)}px`;

        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        renderTask = page.render({
          canvasContext: ctx,
          viewport,
          canvas,
        });
        await renderTask.promise;
      } catch (err) {
        if (!cancelled && err instanceof Error && err.name !== 'RenderingCancelledException') {
          console.error('PDF render error:', err);
        }
      } finally {
        if (!cancelled) {
          setRenderingPage(false);
        }
      }
    };

    void render();

    return () => {
      cancelled = true;
      if (renderTask) {
        renderTask.cancel();
      }
    };
  }, [paneView, pdfDoc, currentPage, scale]);

  const goToPage = (target: number) => {
    if (!numPages) return;
    const clamped = Math.max(1, Math.min(numPages, target));
    setCurrentPage(clamped);
    setPageInput(String(clamped));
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

  const renderStatusText = (doc: PdfDocumentRecord) => {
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

  if (!document && documents.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-slate-100 p-8 text-center">
        <BookOpen className="w-10 h-10 text-slate-300 mb-3" />
        <p className="text-sm font-semibold text-slate-700">Aucun document sélectionné</p>
        <p className="text-xs text-slate-500 mt-1 max-w-xs leading-relaxed">
          Importez un PDF ou choisissez un document dans la barre latérale pour l’afficher ici et vérifier les citations page par page.
        </p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-slate-100 border-r border-slate-200 min-h-0">
      <input
        ref={replaceInputRef}
        type="file"
        accept=".pdf,application/pdf"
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

      {/* Primary Document Pane Toolbar */}
      <div className="flex items-center justify-between gap-2 px-3 sm:px-4 py-2 bg-white border-b border-slate-200 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {/* Segmented switcher: Uploaded Documents List first, then Reader */}
          <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg shrink-0">
            <button
              type="button"
              onClick={() => setPaneView('list')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 tabular-nums ${
                paneView === 'list'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Files className="w-3.5 h-3.5" />
              <span>Envoyés ({documents.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setPaneView('reader')}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                paneView === 'reader'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span>Lecteur</span>
            </button>
          </div>

          {paneView === 'reader' && documents.length > 1 && (
            <select
              aria-label="Document affiché"
              value={document?.documentId || ''}
              onChange={(e) => onSelectDocument(e.target.value)}
              className="hidden sm:block text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-md px-2 py-1.5 max-w-[190px] truncate focus:outline-none focus:ring-1 focus:ring-blue-600"
            >
              {documents.map((d) => (
                <option key={d.documentId} value={d.documentId}>
                  {d.fileName}
                </option>
              ))}
            </select>
          )}

          {paneView === 'reader' && documents.length <= 1 && document && (
            <span
              className="hidden sm:inline text-xs font-semibold text-slate-900 truncate max-w-[190px]"
              title={document.fileName}
            >
              {document.fileName}
            </span>
          )}
        </div>

        {paneView === 'reader' ? (
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {/* Page navigation */}
            <div className="flex items-center gap-1 tabular-nums">
              <button
                type="button"
                onClick={() => goToPage(currentPage - 1)}
                disabled={!pdfDoc || currentPage <= 1}
                className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded disabled:opacity-35 transition-colors"
                aria-label="Page précédente"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  const parsed = Number.parseInt(pageInput, 10);
                  if (Number.isFinite(parsed)) goToPage(parsed);
                }}
                className="flex items-center gap-1 text-xs text-slate-600"
              >
                <input
                  type="text"
                  inputMode="numeric"
                  value={pageInput}
                  onChange={(e) => setPageInput(e.target.value)}
                  onBlur={() => {
                    const parsed = Number.parseInt(pageInput, 10);
                    if (Number.isFinite(parsed)) goToPage(parsed);
                    else setPageInput(String(currentPage));
                  }}
                  disabled={!pdfDoc}
                  className="w-10 text-center py-0.5 px-1 border border-slate-300 rounded text-xs font-mono text-slate-900 bg-white focus:outline-none focus:ring-1 focus:ring-blue-600"
                  aria-label="Numéro de page"
                />
                <span className="text-slate-400">/</span>
                <span className="font-mono">{numPages || document?.pageCount || '—'}</span>
              </form>
              <button
                type="button"
                onClick={() => goToPage(currentPage + 1)}
                disabled={!pdfDoc || currentPage >= numPages}
                className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded disabled:opacity-35 transition-colors"
                aria-label="Page suivante"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>

            <div className="h-4 w-px bg-slate-200 hidden sm:block" />

            {/* Zoom controls */}
            <div className="hidden sm:flex items-center gap-1 tabular-nums">
              <button
                type="button"
                onClick={() => setScale((s) => Math.max(0.6, Number((s - 0.15).toFixed(2))))}
                disabled={!pdfDoc}
                className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded disabled:opacity-35"
                aria-label="Réduire le zoom"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <span className="text-xs font-mono text-slate-600 w-11 text-center">
                {Math.round(scale * 100)}%
              </span>
              <button
                type="button"
                onClick={() => setScale((s) => Math.min(2.2, Number((s + 0.15).toFixed(2))))}
                disabled={!pdfDoc}
                className="p-1.5 text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded disabled:opacity-35"
                aria-label="Augmenter le zoom"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </div>

            {document && onDeleteDocument && document.status !== 'DELETING' && (
              <button
                type="button"
                onClick={() => setConfirmDeleteActive((v) => !v)}
                disabled={deletingActive}
                className="p-1.5 text-slate-500 hover:text-red-700 hover:bg-red-50 rounded-md transition-colors shrink-0"
                title={`Supprimer « ${document.fileName} »`}
                aria-label={`Supprimer ${document.fileName}`}
              >
                <Trash2 className="w-4 h-4" />
              </button>
            )}
          </div>
        ) : (
          <div className="flex items-center gap-2 shrink-0">
            {onUploadFiles && (
              <>
                <input
                  ref={uploadInputRef}
                  type="file"
                  accept=".pdf,application/pdf"
                  multiple
                  className="hidden"
                  onChange={(e) => {
                    const list = e.target.files ? Array.from(e.target.files) : [];
                    e.target.value = '';
                    if (list.length > 0) {
                      void onUploadFiles(list);
                    }
                  }}
                  disabled={isUploading}
                />
                <button
                  type="button"
                  onClick={() => uploadInputRef.current?.click()}
                  disabled={isUploading}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
                >
                  {isUploading ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Upload className="w-3.5 h-3.5" />
                  )}
                  <span>{isUploading ? 'Transfert...' : 'Ajouter'}</span>
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Inline delete confirmation for active reader document */}
      {paneView === 'reader' && confirmDeleteActive && document && onDeleteDocument && (
        <div className="px-4 py-2.5 bg-red-50 border-b border-red-200 flex items-center justify-between gap-3 text-xs shrink-0">
          <span className="text-red-900 font-medium truncate">
            Supprimer définitivement « {document.fileName} » ?
          </span>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmDeleteActive(false)}
              className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
            >
              Annuler
            </button>
            <button
              type="button"
              disabled={deletingActive}
              onClick={async () => {
                setDeletingActive(true);
                try {
                  await onDeleteDocument(document.documentId);
                  setConfirmDeleteActive(false);
                } finally {
                  setDeletingActive(false);
                }
              }}
              className="px-2.5 py-1 text-xs font-medium text-white bg-red-700 rounded-md hover:bg-red-800 disabled:opacity-50 whitespace-nowrap"
            >
              {deletingActive ? 'Suppression...' : 'Confirmer'}
            </button>
          </div>
        </div>
      )}

      {paneView === 'list' ? (
        /* Full Uploaded Documents Management View inside Document Pane */
        <div className="flex-1 flex flex-col bg-white min-h-0">
          {documents.length > 0 && (
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 text-xs shrink-0">
              <label className="inline-flex items-center gap-2 text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={validCheckedIds.length === documents.length && documents.length > 0}
                  onChange={toggleSelectAll}
                  className="rounded border-slate-300 text-blue-700 focus:ring-blue-600"
                />
                <span className="tabular-nums font-medium">
                  {validCheckedIds.length > 0
                    ? `${validCheckedIds.length} sélectionné${validCheckedIds.length > 1 ? 's' : ''}`
                    : `Tout sélectionner (${documents.length})`}
                </span>
              </label>

              {validCheckedIds.length > 0 && onBulkDeleteDocuments && !confirmBulkDelete && (
                <button
                  type="button"
                  onClick={() => setConfirmBulkDelete(true)}
                  disabled={isBulkDeleting}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-md hover:bg-red-100 transition-colors whitespace-nowrap"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Supprimer ({validCheckedIds.length})</span>
                </button>
              )}
            </div>
          )}

          {confirmBulkDelete && validCheckedIds.length > 0 && onBulkDeleteDocuments && (
            <div className="px-4 py-2.5 bg-red-50 border-b border-red-200 flex items-center justify-between gap-3 text-xs shrink-0">
              <span className="font-medium text-red-900 tabular-nums">
                Supprimer {validCheckedIds.length} document{validCheckedIds.length > 1 ? 's' : ''} et leur index RAG ?
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmBulkDelete(false)}
                  className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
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
                  className="px-2.5 py-1 text-xs font-medium text-white bg-red-700 rounded-md hover:bg-red-800 disabled:opacity-50 whitespace-nowrap"
                >
                  {isBulkDeleting ? 'Suppression...' : 'Confirmer'}
                </button>
              </div>
            </div>
          )}

          <div className="flex-1 overflow-y-auto divide-y divide-slate-200">
            {documents.length === 0 ? (
              <div className="p-8 text-center">
                <FileText className="w-8 h-8 text-slate-300 mx-auto mb-2" />
                <p className="text-sm font-medium text-slate-700">Aucun document envoyé</p>
                <p className="text-xs text-slate-500 mt-1">
                  Ajoutez un ou plusieurs fichiers PDF pour commencer.
                </p>
              </div>
            ) : (
              documents.map((doc) => {
                const isActive = doc.documentId === document?.documentId;
                const isInRag = selectedRagDocIds.includes(doc.documentId);
                const isChecked = validCheckedIds.includes(doc.documentId);
                const isConfirming = confirmRowDeleteId === doc.documentId;
                const isDeleting =
                  busyRowDeleteId === doc.documentId || doc.status === 'DELETING';
                const isReindexing = busyRowReindexId === doc.documentId;

                return (
                  <div
                    key={doc.documentId}
                    className={`p-4 transition-colors ${
                      isActive ? 'bg-blue-50/40' : 'hover:bg-slate-50'
                    }`}
                  >
                    <div className="flex items-start gap-3">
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
                          setPaneView('reader');
                        }}
                        className="flex-1 min-w-0 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 rounded"
                      >
                        <p
                          className={`text-sm truncate ${
                            isActive
                              ? 'font-semibold text-blue-900'
                              : 'font-medium text-slate-900'
                          }`}
                          title={doc.fileName}
                        >
                          {doc.fileName}
                        </p>
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 mt-1 text-xs text-slate-500 tabular-nums">
                          {renderStatusText(doc)}
                          <span aria-hidden="true">·</span>
                          <span>{formatBytesFr(doc.fileSizeBytes)}</span>
                          {doc.pageCount > 0 && (
                            <>
                              <span aria-hidden="true">·</span>
                              <span>
                                {doc.pageCount} {doc.pageCount > 1 ? 'pages' : 'page'}
                              </span>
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

                      <div className="flex items-center gap-1 shrink-0">
                        <button
                          type="button"
                          onClick={() => {
                            onSelectDocument(doc.documentId);
                            setPaneView('reader');
                          }}
                          className="px-2.5 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 whitespace-nowrap"
                        >
                          Ouvrir
                        </button>

                        {doc.status === 'READY' && onReindexDocument && !isDeleting && (
                          <button
                            type="button"
                            disabled={isReindexing}
                            onClick={async () => {
                              setBusyRowReindexId(doc.documentId);
                              try {
                                await onReindexDocument(doc.documentId);
                              } finally {
                                setBusyRowReindexId(null);
                              }
                            }}
                            className="p-1.5 text-slate-500 hover:text-blue-700 hover:bg-blue-50 rounded-md transition-colors disabled:opacity-45"
                            title="Réanalyser ce PDF (texte, images et schémas)"
                            aria-label={`Réanalyser ${doc.fileName}`}
                          >
                            <RefreshCw
                              className={`w-4 h-4 ${isReindexing ? 'animate-spin' : ''}`}
                            />
                          </button>
                        )}

                        {onDeleteDocument && !isConfirming && !isDeleting && (
                          <button
                            type="button"
                            onClick={() => setConfirmRowDeleteId(doc.documentId)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-700 bg-white border border-red-200 rounded-md hover:bg-red-50 transition-colors whitespace-nowrap"
                            aria-label={`Supprimer ${doc.fileName}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            <span className="hidden sm:inline">Supprimer</span>
                          </button>
                        )}
                      </div>
                    </div>

                    {doc.status === 'FAILED' && doc.errorMessage && (
                      <div className="mt-2.5 ml-7 p-2.5 bg-red-50 border border-red-200 rounded-md text-xs text-red-800 flex items-start justify-between gap-3">
                        <p className="leading-snug">{doc.errorMessage}</p>
                        <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                          {doc.errorRecoverable && onRetryDocument && (
                            <button
                              type="button"
                              onClick={() => void onRetryDocument(doc.documentId)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-900 bg-white border border-red-300 rounded hover:bg-red-100 whitespace-nowrap"
                            >
                              <RotateCcw className="w-3 h-3" />
                              <span>Réessayer</span>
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
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-red-900 bg-white border border-red-300 rounded hover:bg-red-100 disabled:opacity-50 whitespace-nowrap"
                            >
                              <Upload className="w-3 h-3" />
                              <span>Réimporter ce PDF</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {isConfirming && onDeleteDocument && (
                      <div className="mt-2.5 ml-7 p-2.5 bg-red-50 border border-red-200 rounded-md flex items-center justify-between gap-2 text-xs">
                        <span className="font-medium text-red-900">
                          Supprimer définitivement ce document ?
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <button
                            type="button"
                            onClick={() => setConfirmRowDeleteId(null)}
                            className="px-2.5 py-1 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded hover:bg-slate-50 whitespace-nowrap"
                          >
                            Annuler
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              setBusyRowDeleteId(doc.documentId);
                              setConfirmRowDeleteId(null);
                              try {
                                await onDeleteDocument(doc.documentId);
                              } finally {
                                setBusyRowDeleteId(null);
                              }
                            }}
                            className="px-2.5 py-1 text-xs font-medium text-white bg-red-700 rounded hover:bg-red-800 whitespace-nowrap"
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
        </div>
      ) : (
        <>
          {/* Mobile document switcher bar inside Reader mode */}
          {documents.length > 0 && document && (
            <div className="sm:hidden px-3 py-1.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 shrink-0">
              {documents.length > 1 ? (
                <select
                  aria-label="Choisir un document envoyé"
                  value={document.documentId}
                  onChange={(e) => onSelectDocument(e.target.value)}
                  className="flex-1 min-w-0 text-xs font-medium text-slate-800 bg-white border border-slate-200 rounded px-2 py-1 truncate"
                >
                  {documents.map((d) => (
                    <option key={d.documentId} value={d.documentId}>
                      {d.fileName}
                    </option>
                  ))}
                </select>
              ) : (
                <span className="text-xs font-medium text-slate-800 truncate">
                  {document.fileName}
                </span>
              )}
            </div>
          )}

          {/* Active citation verification banner */}
          {activeCitation && (
            <div className="bg-amber-50/90 border-b border-amber-200 px-4 py-3 shrink-0">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2 text-xs font-semibold text-amber-950">
                    <span className="font-mono">Extrait [{activeCitation.id}]</span>
                    <span aria-hidden="true">·</span>
                    <span>{activeCitation.fileName}</span>
                    <span aria-hidden="true">·</span>
                    <span className="tabular-nums">{formatPageSpanLabel(activeCitation)}</span>
                  </div>
                  <p className="text-xs text-amber-900 leading-relaxed max-h-24 overflow-y-auto whitespace-pre-wrap">
                    « {activeCitation.excerpt} »
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onDismissCitation}
                  className="p-1 text-amber-800 hover:text-amber-950 rounded shrink-0"
                  aria-label="Fermer l’extrait"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}

          {/* PDF Canvas Viewport */}
          <div
            ref={containerRef}
            className="flex-1 overflow-auto p-4 sm:p-6 flex justify-center items-start"
          >
            {loadingPdf ? (
              <div className="flex flex-col items-center justify-center py-20 text-slate-500">
                <Loader2 className="w-6 h-6 animate-spin mb-2 text-blue-700" />
                <p className="text-xs font-medium">Chargement du lecteur PDF...</p>
              </div>
            ) : loadError ? (
              <div className="max-w-sm bg-white border border-red-200 rounded-lg p-5 text-center my-12">
                <FileWarning className="w-7 h-7 text-red-600 mx-auto mb-2" />
                <p className="text-sm font-semibold text-slate-900">Lecture impossible</p>
                <p className="text-xs text-slate-600 mt-1 leading-relaxed">{loadError}</p>
              </div>
            ) : document && document.status === 'FAILED' && !pdfDoc ? (
              <div className="max-w-sm bg-white border border-red-200 rounded-lg p-5 text-center my-12 space-y-3">
                <AlertCircle className="w-7 h-7 text-red-600 mx-auto" />
                <div>
                  <p className="text-sm font-semibold text-slate-900">Document non exploitable</p>
                  <p className="text-xs text-slate-600 mt-1 leading-relaxed">
                    {document.errorMessage ||
                      'Le document a rencontré une erreur lors de sa validation.'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2">
                  {document.errorRecoverable && onRetryDocument && (
                    <button
                      type="button"
                      onClick={() => void onRetryDocument(document.documentId)}
                      className="px-3 py-1.5 text-xs font-medium text-white bg-slate-900 rounded-md hover:bg-slate-800 transition-colors"
                    >
                      Réessayer l’indexation
                    </button>
                  )}
                  {onReplaceFailedDocument && (
                    <button
                      type="button"
                      disabled={isUploading}
                      onClick={() => {
                        replaceTargetIdRef.current = document.documentId;
                        replaceInputRef.current?.click();
                      }}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-900 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-50 transition-colors"
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>Réimporter ce PDF</span>
                    </button>
                  )}
                </div>
              </div>
            ) : (
              <div className="relative bg-white shadow-sm border border-slate-200">
                <canvas ref={canvasRef} className="block" />
                {renderingPage && (
                  <div className="absolute top-2 right-2 bg-white/90 border border-slate-200 rounded px-2 py-1 text-[11px] text-slate-600 flex items-center gap-1.5">
                    <Loader2 className="w-3 h-3 animate-spin" />
                    <span>Rendu...</span>
                  </div>
                )}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
