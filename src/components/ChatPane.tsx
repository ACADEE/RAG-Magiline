import React, { useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  Check,
  CheckCircle2,
  ExternalLink,
  FileText,
  HelpCircle,
  Image as ImageIcon,
  Loader2,
  Maximize2,
  MessageSquarePlus,
  RotateCcw,
  SearchX,
  Send,
  Upload,
  X,
} from 'lucide-react';
import { fetchPageImageBlobUrl } from '../services/api';
import {
  ACCEPTED_DOCUMENT_ACCEPT,
  formatPageSpanLabel,
  getDocumentKind,
  type ChatMessageRecord,
  type CitationSource,
  type ConversationRecord,
  type PdfDocumentRecord,
} from '../types/domain';

interface VisualCitationFigureProps {
  source: CitationSource;
  onOpenInViewer: (source: CitationSource) => void;
  onExpandImage: (payload: { url: string; source: CitationSource }) => void;
  onRestoreDocument?: (documentId: string) => Promise<boolean>;
}

function VisualCitationFigure({
  source,
  onOpenInViewer,
  onExpandImage,
  onRestoreDocument,
}: VisualCitationFigureProps) {
  const [imageUrl, setImageUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [failed, setFailed] = useState<boolean>(false);

  useEffect(() => {
    const docId = source.documentId;
    const page = source.firstPage;
    if (!docId || !page || getDocumentKind(source.fileName) !== 'pdf') {
      setLoading(false);
      setFailed(true);
      return;
    }

    let cancelled = false;
    let createdUrl: string | null = null;
    setLoading(true);
    setFailed(false);

    const loadImg = async () => {
      try {
        let blobUrl: string;
        try {
          blobUrl = await fetchPageImageBlobUrl(docId, page);
        } catch (err) {
          const status = (err as { status?: number })?.status;
          if (status === 404 && onRestoreDocument) {
            const restored = await onRestoreDocument(docId);
            if (!restored || cancelled) throw err;
            blobUrl = await fetchPageImageBlobUrl(docId, page);
          } else {
            throw err;
          }
        }
        if (cancelled) {
          URL.revokeObjectURL(blobUrl);
          return;
        }
        createdUrl = blobUrl;
        setImageUrl(blobUrl);
        setLoading(false);
      } catch {
        if (!cancelled) {
          setFailed(true);
          setLoading(false);
        }
      }
    };

    void loadImg();

    return () => {
      cancelled = true;
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [source.documentId, source.firstPage, onRestoreDocument]);

  if (failed) {
    return null;
  }

  return (
    <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-3 py-2 border-b border-slate-100 flex items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-1.5 min-w-0">
          <ImageIcon className="w-3.5 h-3.5 text-blue-700 shrink-0" />
          <span className="font-mono text-blue-700 shrink-0">[{source.id}]</span>
          <span className="font-medium text-slate-900 truncate">
            {source.visualTitle || `Figure extraite · Page ${source.firstPage}`}
          </span>
        </div>
        <span className="text-slate-500 font-mono tabular-nums whitespace-nowrap shrink-0">
          {formatPageSpanLabel(source)}
        </span>
      </div>

      <div className="bg-slate-100/70 p-2 flex items-center justify-center min-h-[140px]">
        {loading ? (
          <div className="flex items-center gap-2 py-8 text-xs text-slate-500">
            <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
            <span>Chargement du schéma...</span>
          </div>
        ) : imageUrl ? (
          <button
            type="button"
            onClick={() => onExpandImage({ url: imageUrl, source })}
            className="relative group block w-full focus:outline-none"
            title="Agrandir le schéma ou l’image"
          >
            <img
              src={imageUrl}
              alt={source.visualTitle || `${source.fileName} page ${source.firstPage}`}
              className="w-full max-h-[260px] object-contain mx-auto rounded border border-slate-200 bg-white"
            />
            <span className="absolute bottom-2 right-2 inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium text-slate-800 bg-white/95 border border-slate-300 rounded shadow-sm opacity-90 group-hover:opacity-100">
              <Maximize2 className="w-3 h-3" />
              <span>Agrandir</span>
            </span>
          </button>
        ) : null}
      </div>

      <div className="px-3 py-1.5 bg-white border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] text-slate-500">
        <span className="truncate">{source.fileName}</span>
        <button
          type="button"
          onClick={() => onOpenInViewer(source)}
          className="inline-flex items-center gap-1 text-blue-700 hover:underline font-medium whitespace-nowrap shrink-0"
        >
          <ExternalLink className="w-3 h-3" />
          <span>Ouvrir la page</span>
        </button>
      </div>
    </div>
  );
}

interface ChatPaneProps {
  activeDocument: PdfDocumentRecord | null;
  allDocuments: PdfDocumentRecord[];
  selectedRagDocIds: string[];
  onToggleRagDoc: (documentId: string) => void;
  onSelectAllRagDocs: () => void;
  onRetryDocument: (documentId: string) => Promise<void>;
  conversations: ConversationRecord[];
  activeConversationId: string | null;
  onSelectConversation: (conversationId: string) => void;
  onCreateConversation: () => Promise<void>;
  messages: ChatMessageRecord[];
  onSendMessage: (question: string) => Promise<void>;
  onSelectCitation: (source: CitationSource) => void;
  isSending: boolean;
  preservedQuestion: string;
  onChangeQuestion: (value: string) => void;
  technicalError: string | null;
  onRetryLastFailed: () => Promise<void>;
  onRestoreDocument?: (documentId: string) => Promise<boolean>;
  onReplaceFailedDocument?: (oldDocumentId: string, file: File) => Promise<void>;
}

export function ChatPane({
  activeDocument,
  allDocuments,
  selectedRagDocIds,
  onToggleRagDoc,
  onSelectAllRagDocs,
  onRetryDocument,
  conversations,
  activeConversationId,
  onSelectConversation,
  onCreateConversation,
  messages,
  onSendMessage,
  onSelectCitation,
  isSending,
  preservedQuestion,
  onChangeQuestion,
  technicalError,
  onRetryLastFailed,
  onRestoreDocument,
  onReplaceFailedDocument,
}: ChatPaneProps) {
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);
  const [creatingThread, setCreatingThread] = useState(false);
  const [retryingDoc, setRetryingDoc] = useState(false);
  const [expandedVisual, setExpandedVisual] = useState<{
    url: string;
    source: CitationSource;
  } | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length, isSending]);

  useEffect(() => {
    if (!expandedVisual) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setExpandedVisual(null);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expandedVisual]);

  const readyDocuments = allDocuments.filter(
    (d) => d.status === 'READY' && Boolean(d.ragFileId),
  );
  const activeRagDocs = readyDocuments.filter((d) =>
    selectedRagDocIds.includes(d.documentId),
  );
  const processingDocs = allDocuments.filter(
    (d) =>
      d.status === 'UPLOADING' ||
      d.status === 'VALIDATING' ||
      d.status === 'INDEXING',
  );
  const canChat = activeRagDocs.length > 0;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = preservedQuestion.trim();
    if (!trimmed || !canChat || isSending) return;
    await onSendMessage(trimmed);
  };

  const renderRichAnswer = (msg: ChatMessageRecord) => {
    const parts = msg.content.split(/(\[\d+\])/g);
    return (
      <div className="text-sm text-slate-900 leading-relaxed whitespace-pre-wrap">
        {parts.map((part, idx) => {
          const match = /^\[(\d+)\]$/.exec(part);
          if (!match) {
            return <React.Fragment key={idx}>{part}</React.Fragment>;
          }
          const num = Number.parseInt(match[1], 10);
          const source = msg.sources.find((s) => s.id === num);
          if (!source) {
            return <React.Fragment key={idx}>{part}</React.Fragment>;
          }
          return (
            <button
              key={idx}
              type="button"
              onClick={() => onSelectCitation(source)}
              className="inline-flex items-center justify-center mx-0.5 px-1.5 py-0.5 text-xs font-mono font-medium text-blue-800 bg-blue-50 border border-blue-200 rounded hover:bg-blue-100 transition-colors align-baseline"
              title={`Ouvrir ${source.fileName} · ${formatPageSpanLabel(source)}`}
            >
              [{source.id}]
            </button>
          );
        })}
      </div>
    );
  };

  const renderStatusHeader = (msg: ChatMessageRecord) => {
    switch (msg.status) {
      case 'answered':
        return (
          <div className="flex items-center gap-1.5 text-xs font-medium text-emerald-700 mb-1.5">
            <CheckCircle2 className="w-3.5 h-3.5" />
            <span>Réponse sourcée</span>
          </div>
        );
      case 'partial':
        return (
          <div className="flex items-center gap-1.5 text-xs font-medium text-amber-700 mb-1.5">
            <AlertTriangle className="w-3.5 h-3.5" />
            <span>Information partielle dans les documents</span>
          </div>
        );
      case 'not_found':
        return (
          <div className="flex items-center gap-1.5 text-xs font-medium text-slate-600 mb-1.5">
            <SearchX className="w-3.5 h-3.5" />
            <span>Information absente des documents</span>
          </div>
        );
      case 'clarification_required':
        return (
          <div className="flex items-center gap-1.5 text-xs font-medium text-blue-700 mb-1.5">
            <HelpCircle className="w-3.5 h-3.5" />
            <span>Précision demandée</span>
          </div>
        );
      case 'technical_error':
        return (
          <div className="flex items-center gap-1.5 text-xs font-medium text-red-700 mb-1.5">
            <AlertCircle className="w-3.5 h-3.5" />
            <span>Erreur technique RAG</span>
          </div>
        );
      default:
        return null;
    }
  };

  if (allDocuments.length === 0) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-white p-8 text-center">
        <FileText className="w-10 h-10 text-slate-300 mb-3" />
        <p className="text-sm font-semibold text-slate-800">Conversation documentaire</p>
        <p className="text-xs text-slate-500 mt-1 max-w-xs leading-relaxed">
          Ajoutez un ou plusieurs documents (PDF, Excel, CSV, TXT) pour interroger votre base RAG et vérifier chaque réponse.
        </p>
      </div>
    );
  }

  return (
    <div className="h-full flex flex-col bg-white min-h-0">
      {/* Conversation Header */}
      <div className="flex items-center justify-between gap-2 px-4 py-2.5 border-b border-slate-200 shrink-0">
        <div className="flex items-center gap-2 min-w-0 flex-1">
          <label htmlFor="conversation-select" className="sr-only">
            Fil de conversation
          </label>
          <select
            id="conversation-select"
            value={activeConversationId || ''}
            onChange={(e) => onSelectConversation(e.target.value)}
            disabled={conversations.length === 0}
            className="text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-md px-2.5 py-1.5 max-w-[260px] truncate focus:outline-none focus:ring-1 focus:ring-blue-600"
          >
            {conversations.length === 0 ? (
              <option value="">Nouvelle conversation</option>
            ) : (
              conversations.map((c) => (
                <option key={c.conversationId} value={c.conversationId}>
                  {c.title}
                </option>
              ))
            )}
          </select>
        </div>

        <button
          type="button"
          disabled={(!canChat && !activeConversationId && messages.length === 0) || creatingThread || isSending}
          onClick={async () => {
            setCreatingThread(true);
            try {
              await onCreateConversation();
            } finally {
              setCreatingThread(false);
            }
          }}
          title="Effacer la conversation en cours et démarrer un nouveau fil"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
        >
          <MessageSquarePlus className="w-3.5 h-3.5" />
          <span>{creatingThread ? 'Réinitialisation...' : 'Nouveau fil'}</span>
        </button>
      </div>

      {/* Indexing in progress notice */}
      {processingDocs.length > 0 && (
        <div className="px-4 py-2.5 bg-blue-50 border-b border-blue-200 flex items-center gap-2.5 text-xs text-blue-900 shrink-0">
          <Loader2 className="w-4 h-4 text-blue-700 animate-spin shrink-0" />
          <div className="min-w-0">
            <span className="font-semibold">Indexation en cours</span>
            <span className="text-blue-800 tabular-nums">
              {' '}({processingDocs.length} document{processingDocs.length > 1 ? 's' : ''}) — ils s’ajouteront automatiquement au RAG dès qu’ils seront prêts.
            </span>
          </div>
        </div>
      )}

      {/* Active viewer document failed notice with direct retry or reimport button */}
      {activeDocument && activeDocument.status === 'FAILED' && (
        <div className="px-4 py-3 bg-red-50 border-b border-red-200 flex items-start justify-between gap-3 text-xs text-red-900 shrink-0">
          <input
            ref={replaceInputRef}
            type="file"
            accept={ACCEPTED_DOCUMENT_ACCEPT}
            className="hidden"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file && onReplaceFailedDocument) {
                void onReplaceFailedDocument(activeDocument.documentId, file);
              }
            }}
          />
          <div className="flex items-start gap-2 min-w-0">
            <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            <div className="min-w-0">
              <p className="font-semibold truncate">{activeDocument.fileName}</p>
              <p className="text-red-800 mt-0.5">{activeDocument.errorMessage}</p>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-1.5 shrink-0">
            {activeDocument.errorRecoverable && (
              <button
                type="button"
                disabled={retryingDoc}
                onClick={async () => {
                  setRetryingDoc(true);
                  try {
                    await onRetryDocument(activeDocument.documentId);
                  } finally {
                    setRetryingDoc(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-red-900 bg-white border border-red-300 rounded-md hover:bg-red-100 disabled:opacity-50 whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{retryingDoc ? 'Relance...' : 'Réessayer l’indexation'}</span>
              </button>
            )}
            {onReplaceFailedDocument && (
              <button
                type="button"
                onClick={() => replaceInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-red-900 bg-white border border-red-300 rounded-md hover:bg-red-100 whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>Réimporter le fichier</span>
              </button>
            )}
          </div>
        </div>
      )}

      {/* Messages area */}
      <div className="flex-1 overflow-y-auto px-4 sm:px-6 py-5 space-y-6">
        {messages.length === 0 ? (
          <div className="max-w-md mx-auto text-center py-12 space-y-2">
            <p className="text-sm font-semibold text-slate-800">
              {activeRagDocs.length > 1
                ? `Interroger ${activeRagDocs.length} documents`
                : activeRagDocs.length === 1
                  ? `Interroger « ${activeRagDocs[0].fileName} »`
                  : 'En attente d’un document prêt'}
            </p>
            <p className="text-xs text-slate-500 leading-relaxed">
              {canChat
                ? 'Posez votre question. Le chatbot recherche dans tous les documents RAG sélectionnés ci-dessous et cite la source exacte de chaque information.'
                : 'Dès qu’au moins un document atteindra le statut Prêt, vous pourrez poser vos questions ici.'}
            </p>
          </div>
        ) : (
          messages.map((msg) => {
            if (msg.role === 'user') {
              return (
                <div key={msg.messageId} className="flex justify-end">
                  <div className="max-w-[85%] bg-slate-900 text-white rounded-xl px-4 py-2.5 text-sm leading-relaxed">
                    {msg.content}
                  </div>
                </div>
              );
            }

            const visualSources: CitationSource[] = [];
            const seenVisualKeys = new Set<string>();
            for (const src of msg.sources || []) {
              if (src.hasVisual && src.documentId && src.firstPage) {
                const key = `${src.documentId}:${src.firstPage}`;
                if (!seenVisualKeys.has(key)) {
                  seenVisualKeys.add(key);
                  visualSources.push(src);
                }
              }
            }

            return (
              <div key={msg.messageId} className="space-y-3">
                <div className="bg-slate-50 border border-slate-200 rounded-xl p-4">
                  {renderStatusHeader(msg)}
                  {renderRichAnswer(msg)}

                  {visualSources.length > 0 && (
                    <div className="mt-4 pt-3 border-t border-slate-200 space-y-2.5">
                      <p className="text-xs font-semibold text-slate-700">
                        Schémas et visuels associés ({visualSources.length})
                      </p>
                      <div className="grid grid-cols-1 gap-3">
                        {visualSources.map((src) => (
                          <VisualCitationFigure
                            key={`${msg.messageId}_vis_${src.id}`}
                            source={src}
                            onOpenInViewer={onSelectCitation}
                            onExpandImage={setExpandedVisual}
                            onRestoreDocument={onRestoreDocument}
                          />
                        ))}
                      </div>
                    </div>
                  )}

                  {msg.sources && msg.sources.length > 0 && (
                    <div className="mt-4 pt-3 border-t border-slate-200 space-y-2">
                      <p className="text-xs font-semibold text-slate-700">
                        Sources citées ({msg.sources.length})
                      </p>
                      <div className="space-y-1.5">
                        {msg.sources.map((src) => (
                          <button
                            key={src.id}
                            type="button"
                            onClick={() => onSelectCitation(src)}
                            className="w-full text-left p-2.5 bg-white border border-slate-200 rounded-lg hover:border-blue-400 hover:bg-blue-50/30 transition-colors group"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <span className="font-medium text-slate-900 group-hover:text-blue-800">
                                <span className="font-mono text-blue-700 mr-1.5">[{src.id}]</span>
                                {src.fileName}
                              </span>
                              <span className="text-slate-500 font-mono tabular-nums">
                                {src.hasVisual ? 'Visuel · ' : ''}
                                {formatPageSpanLabel(src)}
                              </span>
                            </div>
                            <p className="mt-1 text-xs text-slate-600 line-clamp-2 leading-relaxed">
                              {src.excerpt}
                            </p>
                          </button>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            );
          })
        )}

        {isSending && (
          <div className="bg-slate-50 border border-slate-200 rounded-xl p-4 flex items-center gap-2.5 text-xs text-slate-600">
            <Loader2 className="w-4 h-4 animate-spin text-blue-700 shrink-0" />
            <span>
              Recherche dans {activeRagDocs.length} document{activeRagDocs.length > 1 ? 's' : ''} et vérification des citations...
            </span>
          </div>
        )}

        <div ref={bottomRef} />
      </div>

      {/* Distinct Technical Error Banner */}
      {technicalError && (
        <div className="mx-4 mb-2 p-3 bg-red-50 border border-red-200 rounded-lg flex items-start justify-between gap-3 shrink-0">
          <div className="flex items-start gap-2 text-xs text-red-900">
            <AlertCircle className="w-4 h-4 text-red-700 shrink-0 mt-0.5" />
            <div>
              <p className="font-semibold">Erreur technique du moteur RAG</p>
              <p className="text-red-800 mt-0.5">{technicalError}</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => void onRetryLastFailed()}
            disabled={isSending}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-red-900 bg-white border border-red-300 rounded-md hover:bg-red-100 whitespace-nowrap shrink-0"
          >
            <RotateCcw className="w-3.5 h-3.5" />
            <span>Réessayer</span>
          </button>
        </div>
      )}

      {/* Multi-document RAG Scope Selector + Composer */}
      <div className="border-t border-slate-200 bg-slate-50/70 p-3 sm:p-4 shrink-0 space-y-2.5">
        {readyDocuments.length > 0 && (
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-600">
              <span className="font-medium tabular-nums">
                Contexte RAG actif : <strong className="text-slate-900">{activeRagDocs.length} / {readyDocuments.length}</strong> prêt{readyDocuments.length > 1 ? 's' : ''}
              </span>
              {readyDocuments.length > 1 && activeRagDocs.length < readyDocuments.length && (
                <button
                  type="button"
                  onClick={onSelectAllRagDocs}
                  className="text-blue-700 hover:underline font-medium whitespace-nowrap"
                >
                  Tout activer
                </button>
              )}
            </div>

            <div className="flex flex-wrap gap-1.5 max-h-20 overflow-y-auto">
              {readyDocuments.map((doc) => {
                const selected = selectedRagDocIds.includes(doc.documentId);
                return (
                  <button
                    key={doc.documentId}
                    type="button"
                    onClick={() => onToggleRagDoc(doc.documentId)}
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border transition-colors max-w-[200px] ${
                      selected
                        ? 'bg-blue-50 border-blue-300 text-blue-900 font-medium'
                        : 'bg-white border-slate-200 text-slate-600 hover:border-slate-300'
                    }`}
                    title={
                      selected
                        ? `Exclure « ${doc.fileName} » des réponses du chatbot`
                        : `Inclure « ${doc.fileName} » dans les réponses du chatbot`
                    }
                  >
                    <span
                      className={`w-3.5 h-3.5 rounded flex items-center justify-center shrink-0 ${
                        selected ? 'bg-blue-700 text-white' : 'border border-slate-300 bg-white'
                      }`}
                    >
                      {selected && <Check className="w-2.5 h-2.5" />}
                    </span>
                    <span className="truncate">{doc.fileName}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        <form onSubmit={(e) => void handleSubmit(e)} className="flex items-end gap-2">
          <label htmlFor="chat-question-input" className="sr-only">
            Question sur les documents actifs
          </label>
          <textarea
            id="chat-question-input"
            rows={2}
            value={preservedQuestion}
            onChange={(e) => onChangeQuestion(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                if (preservedQuestion.trim() && canChat && !isSending) {
                  void onSendMessage(preservedQuestion.trim());
                }
              }
            }}
            disabled={!canChat || isSending}
            placeholder={
              canChat
                ? activeRagDocs.length > 1
                  ? `Posez une question sur les ${activeRagDocs.length} documents sélectionnés...`
                  : `Posez une question sur ${activeRagDocs[0]?.fileName || 'le document'}...`
                : processingDocs.length > 0
                  ? 'Indexation en cours — la saisie s’activera dès qu’un document sera prêt...'
                  : 'Sélectionnez ou importez au moins un document prêt.'
            }
            className="flex-1 resize-none bg-white border border-slate-300 rounded-lg px-3 py-2 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-blue-600 disabled:bg-slate-100 disabled:text-slate-500"
          />
          <button
            type="submit"
            disabled={!canChat || isSending || !preservedQuestion.trim()}
            className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 h-[42px] text-xs font-medium text-white bg-blue-700 rounded-lg hover:bg-blue-800 disabled:opacity-45 transition-colors whitespace-nowrap shrink-0"
          >
            <Send className="w-4 h-4" />
            <span className="hidden sm:inline">Envoyer</span>
          </button>
        </form>
      </div>

      {/* Lightbox Modal for Enlarged Visual Figure */}
      {expandedVisual && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-4 sm:p-6"
          onClick={() => setExpandedVisual(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Aperçu agrandi du schéma"
        >
          <div
            className="bg-white rounded-xl border border-slate-200 max-w-4xl w-full max-h-[90vh] flex flex-col overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-3 shrink-0">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900 truncate">
                  {expandedVisual.source.visualTitle ||
                    `Figure extraite · ${formatPageSpanLabel(expandedVisual.source)}`}
                </p>
                <p className="text-xs text-slate-500 truncate">
                  {expandedVisual.source.fileName} · {formatPageSpanLabel(expandedVisual.source)}
                </p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => {
                    const target = expandedVisual.source;
                    setExpandedVisual(null);
                    onSelectCitation(target);
                  }}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-800 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 whitespace-nowrap"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Ouvrir dans le lecteur</span>
                </button>
                <button
                  type="button"
                  onClick={() => setExpandedVisual(null)}
                  className="p-1.5 text-slate-500 hover:text-slate-900 rounded-md hover:bg-slate-100"
                  aria-label="Fermer l’aperçu"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
            <div className="flex-1 overflow-auto bg-slate-100 p-4 flex items-center justify-center">
              <img
                src={expandedVisual.url}
                alt={expandedVisual.source.visualTitle || expandedVisual.source.fileName}
                className="max-w-full max-h-[75vh] object-contain bg-white border border-slate-200 rounded"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
