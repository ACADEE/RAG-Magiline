import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  BookOpen,
  Home,
  Loader2,
  LogOut,
  MessageSquare,
  PanelLeft,
  Upload,
} from 'lucide-react';
import { ChatPane } from './components/ChatPane';
import { DocumentSidebar } from './components/DocumentSidebar';
import { GeminiStatusFooter } from './components/GeminiStatusFooter';
import { HomePage } from './components/HomePage';
import { PdfViewerPane } from './components/PdfViewerPane';
import { auth, signInWithGoogle, signOutUser } from './lib/firebase';
import {
  ApiRequestError,
  authorizeConversation,
  bulkDeleteServerDocuments,
  checkDocumentsAvailability,
  completeDocumentIngestion,
  deleteServerDocument,
  fetchDocumentIndexSnapshot,
  fetchDocumentStatus,
  fetchPdfArrayBuffer,
  reindexDocumentIngestion,
  reserveDocument,
  restoreDocumentOnServer,
  retryDocumentIngestion,
  sendChatQuery,
  uploadPdfFile,
} from './services/api';
import {
  createChatMessageRecord,
  createConversationRecord,
  createDocumentRecord,
  deleteConversationWithMessages,
  deleteDocumentRecord,
  loadPdfPartsFromFirestore,
  savePdfPartsToFirestore,
  subscribeConversationMessages,
  subscribeUserConversations,
  subscribeUserDocuments,
  syncDocumentStatusToFirestore,
  updateConversationRecord,
} from './services/firestoreSync';
import {
  deletePdfBackupFromLocalStore,
  getPdfBackupFromLocalStore,
  saveIndexSnapshotToLocalStore,
  savePdfToLocalStore,
} from './services/pdfBackupStore';
import {
  ACCEPTED_DOCUMENT_ACCEPT,
  isSupportedDocumentFile,
  MAX_PDF_BYTES,
  type ChatMessageRecord,
  type CitationSource,
  type ConversationRecord,
  type PdfDocumentRecord,
} from './types/domain';

function makeId(prefix: string): string {
  const raw =
    typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID().replace(/-/g, '')
      : `${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
  return `${prefix}_${raw}`;
}

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState<boolean>(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [signingIn, setSigningIn] = useState<boolean>(false);

  const [documents, setDocuments] = useState<PdfDocumentRecord[]>([]);
  const [activeDocumentId, setActiveDocumentId] = useState<string | null>(null);
  const [selectedRagDocIds, setSelectedRagDocIds] = useState<string[]>([]);

  const [conversations, setConversations] = useState<ConversationRecord[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessageRecord[]>([]);

  const [isUploading, setIsUploading] = useState<boolean>(false);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const [questionInput, setQuestionInput] = useState<string>('');
  const [isSending, setIsSending] = useState<boolean>(false);
  const [technicalError, setTechnicalError] = useState<string | null>(null);
  const [lastFailedPayload, setLastFailedPayload] = useState<{
    question: string;
    clientMessageId: string;
  } | null>(null);

  const [activeCitation, setActiveCitation] = useState<CitationSource | null>(null);
  const [activeView, setActiveView] = useState<'home' | 'workspace'>('home');
  const [sidebarOpenDesktop, setSidebarOpenDesktop] = useState<boolean>(true);
  const [sidebarOpenMobile, setSidebarOpenMobile] = useState<boolean>(false);
  const [mobileTab, setMobileTab] = useState<'document' | 'conversation'>('conversation');
  const [emptyDragOver, setEmptyDragOver] = useState<boolean>(false);

  const pollingBusyRef = useRef<Set<string>>(new Set());
  const uploadingDocsRef = useRef<Set<string>>(new Set());
  const lostStateMissCountRef = useRef<Map<string, number>>(new Map());
  const inMemoryPdfCacheRef = useRef<Map<string, ArrayBuffer>>(new Map());
  const seenReadyDocIdsRef = useRef<Set<string>>(new Set());
  const checkedAvailabilityRef = useRef<Set<string>>(new Set());
  const snapshotBackedUpRef = useRef<Set<string>>(new Set());
  const restoringDocsRef = useRef<Map<string, Promise<boolean>>>(new Map());
  const resettingThreadRef = useRef<boolean>(false);
  const globalFileInputRef = useRef<HTMLInputElement | null>(null);

  // Auth listener
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, (currentUser) => {
      setUser(currentUser);
      setAuthReady(true);
      if (!currentUser) {
        setActiveView('home');
        setDocuments([]);
        setActiveDocumentId(null);
        setSelectedRagDocIds([]);
        uploadingDocsRef.current.clear();
        lostStateMissCountRef.current.clear();
        inMemoryPdfCacheRef.current.clear();
        seenReadyDocIdsRef.current.clear();
        checkedAvailabilityRef.current.clear();
        snapshotBackedUpRef.current.clear();
        restoringDocsRef.current.clear();
        setConversations([]);
        setActiveConversationId(null);
        setMessages([]);
        setActiveCitation(null);
      }
    });
    return () => unsub();
  }, []);

  // Subscribe to current user's documents
  useEffect(() => {
    if (!user) return;
    const unsub = subscribeUserDocuments(user.uid, (docs) => {
      setDocuments(docs);
      setActiveDocumentId((prev) => {
        if (prev && docs.some((d) => d.documentId === prev)) {
          return prev;
        }
        return docs[0]?.documentId || null;
      });

      const readyIds = docs
        .filter((d) => d.status === 'READY' && Boolean(d.ragFileId))
        .map((d) => d.documentId);

      // Automatically include newly READY documents in the RAG scope, and remove deleted/non-ready ones
      setSelectedRagDocIds((prev) => {
        const filtered = prev.filter((id) => readyIds.includes(id));
        const newlyReady = readyIds.filter((id) => !seenReadyDocIdsRef.current.has(id));
        for (const id of readyIds) {
          seenReadyDocIdsRef.current.add(id);
        }
        return Array.from(new Set([...filtered, ...newlyReady]));
      });
    });
    return () => unsub();
  }, [user]);

  const activeDocument = useMemo(
    () => documents.find((d) => d.documentId === activeDocumentId) || null,
    [documents, activeDocumentId],
  );

  // Subscribe to current user's multi-document conversations
  useEffect(() => {
    if (!user) {
      setConversations([]);
      setActiveConversationId(null);
      return;
    }
    const unsub = subscribeUserConversations(user.uid, (convs) => {
      setConversations(convs);
      setActiveConversationId((prev) => {
        if (resettingThreadRef.current) return prev;
        if (prev && convs.some((c) => c.conversationId === prev)) {
          return prev;
        }
        return convs[0]?.conversationId || null;
      });
    });
    return () => unsub();
  }, [user]);

  // Subscribe to messages for the active conversation
  useEffect(() => {
    if (!user || !activeConversationId) {
      setMessages([]);
      return;
    }
    const unsub = subscribeConversationMessages(
      activeConversationId,
      user.uid,
      (msgs) => {
        setMessages(msgs);
      },
    );
    return () => unsub();
  }, [user, activeConversationId]);

  const backupReadyDocumentSnapshot = useCallback(
    async (docItem: PdfDocumentRecord) => {
      if (!user || docItem.status !== 'READY' || !docItem.ragFileId) return;
      if (snapshotBackedUpRef.current.has(docItem.documentId)) return;
      snapshotBackedUpRef.current.add(docItem.documentId);

      try {
        let existing = await getPdfBackupFromLocalStore(user.uid, docItem.documentId);
        if (!existing?.pdfBuffer) {
          const cached = inMemoryPdfCacheRef.current.get(docItem.documentId);
          const pdfBuf = cached || (await fetchPdfArrayBuffer(docItem.documentId));
          inMemoryPdfCacheRef.current.set(docItem.documentId, pdfBuf);
          await savePdfToLocalStore(user.uid, docItem.documentId, pdfBuf);
          try {
            await savePdfPartsToFirestore(docItem.documentId, user.uid, pdfBuf);
          } catch (err) {
            console.warn('Firestore backup warning:', err);
          }
          existing = { pdfBuffer: pdfBuf };
        }
        if (!existing?.indexSnapshotGz) {
          const snapshotGz = await fetchDocumentIndexSnapshot(docItem.documentId);
          await saveIndexSnapshotToLocalStore(user.uid, docItem.documentId, snapshotGz);
        }
      } catch {
        snapshotBackedUpRef.current.delete(docItem.documentId);
      }
    },
    [user],
  );

  const rehydrateSingleDocument = useCallback(
    async (docItem: PdfDocumentRecord): Promise<boolean> => {
      if (!user) return false;
      if (uploadingDocsRef.current.has(docItem.documentId)) return false;

      const pending = restoringDocsRef.current.get(docItem.documentId);
      if (pending) return pending;

      const task = (async (): Promise<boolean> => {
        try {
          const localBackup = await getPdfBackupFromLocalStore(user.uid, docItem.documentId);
          let pdfBuffer =
            inMemoryPdfCacheRef.current.get(docItem.documentId) ||
            localBackup?.pdfBuffer ||
            null;
          const indexSnapshotGz = localBackup?.indexSnapshotGz;

          if (!pdfBuffer) {
            try {
              pdfBuffer = await loadPdfPartsFromFirestore(docItem.documentId, user.uid);
              if (pdfBuffer) {
                inMemoryPdfCacheRef.current.set(docItem.documentId, pdfBuffer);
                await savePdfToLocalStore(user.uid, docItem.documentId, pdfBuffer);
              }
            } catch {
              pdfBuffer = null;
            }
          }

          if (!pdfBuffer) {
            if (docItem.status === 'READY') {
              await syncDocumentStatusToFirestore({
                documentId: docItem.documentId,
                pageCount: docItem.pageCount,
                status: 'FAILED',
                ragFileId: '',
                storageUri: docItem.storageUri,
                attemptCount: docItem.attemptCount,
                errorCode: 'SERVER_CACHE_EXPIRED',
                errorMessage:
                  'Ce fichier a été envoyé avant la sauvegarde persistante et n’est plus en mémoire serveur. Cliquez sur « Réimporter le fichier » pour le conserver durablement.',
                errorRecoverable: false,
              });
              setSelectedRagDocIds((prev) => prev.filter((id) => id !== docItem.documentId));
            }
            return false;
          }

          const result = await restoreDocumentOnServer({
            documentId: docItem.documentId,
            fileName: docItem.fileName,
            pageCount: docItem.pageCount,
            ragFileId: docItem.ragFileId,
            attemptCount: docItem.attemptCount || 1,
            pdfBuffer,
            indexSnapshotGz,
          });

          if (result.reindexed) {
            await syncDocumentStatusToFirestore({
              documentId: docItem.documentId,
              pageCount: result.state.pageCount,
              status: result.state.status,
              ragFileId: result.state.ragFileId,
              storageUri: result.state.storageUri,
              attemptCount: result.state.attemptCount,
              errorCode: result.state.errorCode,
              errorMessage: result.state.errorMessage,
              errorRecoverable: result.state.errorRecoverable,
            });
          } else {
            snapshotBackedUpRef.current.add(docItem.documentId);
          }

          return true;
        } catch {
          return false;
        } finally {
          restoringDocsRef.current.delete(docItem.documentId);
        }
      })();

      restoringDocsRef.current.set(docItem.documentId, task);
      return task;
    },
    [user],
  );

  const ensureDocumentsAvailableOnServer = useCallback(
    async (docIds: string[]): Promise<{ readyIds: string[]; reindexingIds: string[]; missingIds: string[] }> => {
      if (!user || docIds.length === 0) {
        return { readyIds: [], reindexingIds: [], missingIds: [] };
      }

      const initial = await checkDocumentsAvailability(docIds);
      if (initial.missingIds.length === 0) {
        return {
          readyIds: initial.readyIds,
          reindexingIds: initial.processingIds,
          missingIds: [],
        };
      }

      const missingDocs = initial.missingIds
        .map((id) => documents.find((d) => d.documentId === id))
        .filter((d): d is PdfDocumentRecord => Boolean(d));

      await Promise.all(missingDocs.map((docItem) => rehydrateSingleDocument(docItem)));

      const verified = await checkDocumentsAvailability(docIds);
      return {
        readyIds: verified.readyIds,
        reindexingIds: verified.processingIds,
        missingIds: verified.missingIds,
      };
    },
    [user, documents, rehydrateSingleDocument],
  );

  const handleRestoreDocumentById = useCallback(
    async (documentId: string): Promise<boolean> => {
      const target = documents.find((d) => d.documentId === documentId);
      if (!target) return false;
      return rehydrateSingleDocument(target);
    },
    [documents, rehydrateSingleDocument],
  );

  // Verify server availability of READY documents on startup / sync and rehydrate missing ones automatically
  useEffect(() => {
    if (!user) return;
    const readyDocs = documents.filter(
      (d) => d.status === 'READY' && Boolean(d.ragFileId),
    );
    const unchecked = readyDocs.filter(
      (d) => !checkedAvailabilityRef.current.has(d.documentId),
    );
    if (unchecked.length === 0) return;

    for (const d of unchecked) {
      checkedAvailabilityRef.current.add(d.documentId);
    }

    void (async () => {
      try {
        const availability = await checkDocumentsAvailability(
          unchecked.map((d) => d.documentId),
        );
        for (const readyId of availability.readyIds) {
          const target = readyDocs.find((d) => d.documentId === readyId);
          if (target) {
            void backupReadyDocumentSnapshot(target);
          }
        }
        for (const missingId of availability.missingIds) {
          const target = readyDocs.find((d) => d.documentId === missingId);
          if (target) {
            void rehydrateSingleDocument(target);
          }
        }
      } catch {
        for (const d of unchecked) {
          checkedAvailabilityRef.current.delete(d.documentId);
        }
      }
    })();
  }, [user, documents, backupReadyDocumentSnapshot, rehydrateSingleDocument]);

  // Poll server ingestion status for any non-terminal in-progress document
  useEffect(() => {
    if (!user) return;
    const inFlight = documents.filter(
      (d) =>
        d.status === 'UPLOADING' ||
        d.status === 'VALIDATING' ||
        d.status === 'INDEXING',
    );
    if (inFlight.length === 0) return;

    const timer = window.setInterval(() => {
      for (const docItem of inFlight) {
        // Never race with an active uploadPdfFile / completeDocumentIngestion sequence
        if (uploadingDocsRef.current.has(docItem.documentId)) continue;
        if (pollingBusyRef.current.has(docItem.documentId)) continue;
        pollingBusyRef.current.add(docItem.documentId);

        void (async () => {
          try {
            const serverState = await fetchDocumentStatus(docItem.documentId);
            lostStateMissCountRef.current.delete(docItem.documentId);
            if (
              serverState.status !== docItem.status ||
              serverState.pageCount !== docItem.pageCount ||
              serverState.ragFileId !== docItem.ragFileId ||
              serverState.errorMessage !== docItem.errorMessage ||
              serverState.attemptCount !== docItem.attemptCount
            ) {
              await syncDocumentStatusToFirestore({
                documentId: docItem.documentId,
                pageCount: serverState.pageCount,
                status: serverState.status,
                ragFileId: serverState.ragFileId,
                storageUri: serverState.storageUri,
                attemptCount: serverState.attemptCount,
                errorCode: serverState.errorCode,
                errorMessage: serverState.errorMessage,
                errorRecoverable: serverState.errorRecoverable,
              });
            }
            if (serverState.status === 'READY' && serverState.ragFileId) {
              void backupReadyDocumentSnapshot({
                ...docItem,
                pageCount: serverState.pageCount,
                status: serverState.status,
                ragFileId: serverState.ragFileId,
                storageUri: serverState.storageUri,
                attemptCount: serverState.attemptCount,
              });
            }
          } catch (err) {
            if (err instanceof ApiRequestError && err.status === 404) {
              if (uploadingDocsRef.current.has(docItem.documentId)) {
                return;
              }
              if (docItem.status === 'UPLOADING') {
                const misses = (lostStateMissCountRef.current.get(docItem.documentId) || 0) + 1;
                lostStateMissCountRef.current.set(docItem.documentId, misses);
                if (misses < 10) {
                  return;
                }
                const restored = await rehydrateSingleDocument(docItem);
                if (restored) {
                  lostStateMissCountRef.current.delete(docItem.documentId);
                  return;
                }
                lostStateMissCountRef.current.delete(docItem.documentId);
                await syncDocumentStatusToFirestore({
                  documentId: docItem.documentId,
                  pageCount: docItem.pageCount,
                  status: 'FAILED',
                  ragFileId: '',
                  storageUri: docItem.storageUri,
                  attemptCount: docItem.attemptCount,
                  errorCode: 'SERVER_STATE_LOST',
                  errorMessage:
                    'Le transfert a été interrompu avant sa fin. Cliquez sur « Réimporter le fichier » pour le renvoyer.',
                  errorRecoverable: false,
                });
                return;
              }
              const restored = await rehydrateSingleDocument(docItem);
              if (restored) {
                lostStateMissCountRef.current.delete(docItem.documentId);
                return;
              }
              const misses = (lostStateMissCountRef.current.get(docItem.documentId) || 0) + 1;
              lostStateMissCountRef.current.set(docItem.documentId, misses);
              if (misses >= 3 && !uploadingDocsRef.current.has(docItem.documentId)) {
                lostStateMissCountRef.current.delete(docItem.documentId);
                await syncDocumentStatusToFirestore({
                  documentId: docItem.documentId,
                  pageCount: docItem.pageCount,
                  status: 'FAILED',
                  ragFileId: '',
                  storageUri: docItem.storageUri,
                  attemptCount: docItem.attemptCount,
                  errorCode: 'SERVER_STATE_LOST',
                  errorMessage:
                    'Le traitement du fichier a été interrompu sur le serveur. Cliquez sur « Réimporter le fichier » pour relancer.',
                  errorRecoverable: false,
                });
              }
            }
          } finally {
            pollingBusyRef.current.delete(docItem.documentId);
          }
        })();
      }
    }, 1500);

    return () => window.clearInterval(timer);
  }, [user, documents, backupReadyDocumentSnapshot, rehydrateSingleDocument]);

  // Reconcile FAILED (SERVER_STATE_LOST / SERVER_CACHE_EXPIRED) documents against live server state
  // (heals Firestore if an external stale tab falsely marked an actively-indexing or ready doc as FAILED)
  useEffect(() => {
    if (!user) return;
    const suspectFailed = documents.filter(
      (d) =>
        d.status === 'FAILED' &&
        (d.errorCode === 'SERVER_STATE_LOST' || d.errorCode === 'SERVER_CACHE_EXPIRED'),
    );
    if (suspectFailed.length === 0) return;

    const reconcile = async () => {
      try {
        const availability = await checkDocumentsAvailability(
          suspectFailed.map((d) => d.documentId),
        );
        const liveIds = [...availability.readyIds, ...availability.processingIds];
        for (const docId of liveIds) {
          try {
            const serverState = await fetchDocumentStatus(docId);
            if (
              serverState.status === 'READY' ||
              serverState.status === 'VALIDATING' ||
              serverState.status === 'INDEXING'
            ) {
              await syncDocumentStatusToFirestore({
                documentId: docId,
                pageCount: serverState.pageCount,
                status: serverState.status,
                ragFileId: serverState.ragFileId,
                storageUri: serverState.storageUri,
                attemptCount: serverState.attemptCount,
                errorCode: '',
                errorMessage: '',
                errorRecoverable: false,
              });
              if (serverState.status === 'READY' && serverState.ragFileId) {
                const target = suspectFailed.find((d) => d.documentId === docId);
                if (target) {
                  void backupReadyDocumentSnapshot({
                    ...target,
                    pageCount: serverState.pageCount,
                    status: serverState.status,
                    ragFileId: serverState.ragFileId,
                    storageUri: serverState.storageUri,
                    attemptCount: serverState.attemptCount,
                  });
                }
              }
            }
          } catch {
            // ignore transient check error
          }
        }
      } catch {
        // ignore transient availability check error
      }
    };

    void reconcile();
    const timer = window.setInterval(() => {
      void reconcile();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [user, documents, backupReadyDocumentSnapshot]);

  const handleGoogleSignIn = async () => {
    setAuthError(null);
    setSigningIn(true);
    try {
      await signInWithGoogle();
    } catch (err) {
      setAuthError(
        err instanceof Error
          ? err.message
          : 'La connexion Google a été annulée ou refusée.',
      );
    } finally {
      setSigningIn(false);
    }
  };

  const uploadSingleFile = useCallback(
    async (file: File): Promise<string | null> => {
      if (!user) return null;
      if (!isSupportedDocumentFile(file)) {
        return `« ${file.name} » refusé : formats acceptés PDF (.pdf), Excel (.xlsx, .xls), CSV (.csv) et TXT (.txt).`;
      }
      if (file.size <= 0) {
        return `« ${file.name} » est vide.`;
      }
      if (file.size > MAX_PDF_BYTES) {
        return `« ${file.name} » dépasse la limite de 20 Mo.`;
      }

      let reservedDocId: string | null = null;
      let reservedUri = '';

      try {
        const pdfBuffer = await file.arrayBuffer();
        const reserved = await reserveDocument(file.name, file.size);
        reservedDocId = reserved.documentId;
        reservedUri = reserved.storageUri;

        uploadingDocsRef.current.add(reserved.documentId);
        inMemoryPdfCacheRef.current.set(reserved.documentId, pdfBuffer);

        await savePdfToLocalStore(user.uid, reserved.documentId, pdfBuffer);

        await createDocumentRecord({
          documentId: reserved.documentId,
          ownerUid: user.uid,
          fileName: reserved.fileName,
          fileSizeBytes: reserved.fileSizeBytes,
          storageUri: reserved.storageUri,
        });

        setActiveDocumentId((prev) => prev || reserved.documentId);

        const uploaded = await uploadPdfFile(reserved.documentId, file);
        await syncDocumentStatusToFirestore({
          documentId: reserved.documentId,
          pageCount: uploaded.pageCount,
          status: uploaded.status,
          ragFileId: uploaded.ragFileId,
          storageUri: uploaded.storageUri,
          attemptCount: uploaded.attemptCount,
          errorCode: uploaded.errorCode,
          errorMessage: uploaded.errorMessage,
          errorRecoverable: uploaded.errorRecoverable,
        });

        // Await durable Firestore binary slice persistence BEFORE starting polling/ingestion
        try {
          await savePdfPartsToFirestore(reserved.documentId, user.uid, pdfBuffer);
        } catch (persistErr) {
          console.warn('Firestore PDF parts persistence warning:', persistErr);
        }

        try {
          await completeDocumentIngestion(reserved.documentId, reserved.fileName);
        } catch (completeErr) {
          if (completeErr instanceof ApiRequestError && completeErr.status === 404) {
            // Multi-instance fallback: atomically restore & trigger ingestion in a single request
            const restored = await restoreDocumentOnServer({
              documentId: reserved.documentId,
              fileName: reserved.fileName,
              pageCount: 0,
              ragFileId: '',
              attemptCount: 1,
              pdfBuffer,
            });
            await syncDocumentStatusToFirestore({
              documentId: reserved.documentId,
              pageCount: restored.state.pageCount,
              status: restored.state.status,
              ragFileId: restored.state.ragFileId,
              storageUri: restored.state.storageUri,
              attemptCount: restored.state.attemptCount,
              errorCode: restored.state.errorCode,
              errorMessage: restored.state.errorMessage,
              errorRecoverable: restored.state.errorRecoverable,
            });
          } else {
            throw completeErr;
          }
        }
        return null;
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : `Échec du transfert de « ${file.name} ».`;
        if (reservedDocId) {
          await syncDocumentStatusToFirestore({
            documentId: reservedDocId,
            pageCount: 0,
            status: 'FAILED',
            ragFileId: '',
            storageUri: reservedUri,
            attemptCount: 1,
            errorCode: err instanceof ApiRequestError ? err.code : 'UPLOAD_ERROR',
            errorMessage: msg,
            errorRecoverable: true,
          });
        }
        return msg;
      } finally {
        if (reservedDocId) {
          uploadingDocsRef.current.delete(reservedDocId);
        }
      }
    },
    [user],
  );

  const handleUploadFiles = useCallback(
    async (files: File[]) => {
      if (!user || files.length === 0) return;
      setUploadError(null);
      setIsUploading(true);
      const errors: string[] = [];

      try {
        const concurrency = 2;
        for (let i = 0; i < files.length; i += concurrency) {
          const batch = files.slice(i, i + concurrency);
          const batchErrors = await Promise.all(batch.map((f) => uploadSingleFile(f)));
          for (const err of batchErrors) {
            if (err) errors.push(err);
          }
        }
        if (errors.length > 0) {
          setUploadError(errors.join(' '));
        }
      } finally {
        setIsUploading(false);
      }
    },
    [user, uploadSingleFile],
  );

  const handleRetryDocument = useCallback(
    async (documentId: string) => {
      const target = documents.find((d) => d.documentId === documentId);
      if (!target) return;
      try {
        const nextState = await retryDocumentIngestion(documentId);
        await syncDocumentStatusToFirestore({
          documentId,
          pageCount: nextState.pageCount,
          status: nextState.status,
          ragFileId: nextState.ragFileId,
          storageUri: nextState.storageUri,
          attemptCount: nextState.attemptCount,
          errorCode: '',
          errorMessage: '',
          errorRecoverable: false,
        });
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 404) {
          const restored = await rehydrateSingleDocument(target);
          if (restored) return;
        }
        setUploadError(
          err instanceof Error ? err.message : 'Impossible de relancer l’indexation.',
        );
      }
    },
    [documents, rehydrateSingleDocument],
  );

  const handleReindexDocument = useCallback(
    async (documentId: string) => {
      const target = documents.find((d) => d.documentId === documentId);
      if (!target) return;
      try {
        seenReadyDocIdsRef.current.delete(documentId);
        const nextState = await reindexDocumentIngestion(documentId);
        await syncDocumentStatusToFirestore({
          documentId,
          pageCount: nextState.pageCount,
          status: nextState.status,
          ragFileId: nextState.ragFileId,
          storageUri: nextState.storageUri,
          attemptCount: nextState.attemptCount,
          errorCode: '',
          errorMessage: '',
          errorRecoverable: false,
        });
      } catch (err) {
        if (err instanceof ApiRequestError && err.status === 404) {
          const restored = await rehydrateSingleDocument(target);
          if (restored) return;
        }
        setUploadError(
          err instanceof Error ? err.message : 'Impossible de réanalyser ce document.',
        );
      }
    },
    [documents, rehydrateSingleDocument],
  );

  const handleDeleteDocument = useCallback(
    async (documentId: string) => {
      if (!user) return;
      const target = documents.find((d) => d.documentId === documentId);
      if (!target) return;

      await syncDocumentStatusToFirestore({
        documentId,
        pageCount: target.pageCount,
        status: 'DELETING',
        ragFileId: target.ragFileId,
        storageUri: target.storageUri,
        attemptCount: target.attemptCount,
        errorCode: '',
        errorMessage: '',
        errorRecoverable: false,
      });

      try {
        await deleteServerDocument(documentId);
      } catch (err) {
        if (!(err instanceof ApiRequestError && err.status === 404)) {
          setUploadError(
            err instanceof Error ? err.message : 'Erreur lors de la suppression.',
          );
          return;
        }
      }

      await deleteDocumentRecord(documentId, user.uid);
      await deletePdfBackupFromLocalStore(user.uid, documentId);
      inMemoryPdfCacheRef.current.delete(documentId);
      uploadingDocsRef.current.delete(documentId);
      lostStateMissCountRef.current.delete(documentId);
      setSelectedRagDocIds((prev) => prev.filter((id) => id !== documentId));
      seenReadyDocIdsRef.current.delete(documentId);
      checkedAvailabilityRef.current.delete(documentId);
      snapshotBackedUpRef.current.delete(documentId);
      if (activeDocumentId === documentId) {
        setActiveCitation(null);
      }
    },
    [user, documents, activeDocumentId],
  );

  const handleReplaceFailedDocument = useCallback(
    async (oldDocumentId: string, file: File) => {
      if (!user) return;
      setUploadError(null);
      setIsUploading(true);
      try {
        const err = await uploadSingleFile(file);
        if (err) {
          setUploadError(err);
          return;
        }
        await handleDeleteDocument(oldDocumentId);
      } finally {
        setIsUploading(false);
      }
    },
    [user, uploadSingleFile, handleDeleteDocument],
  );

  const handleBulkDeleteDocuments = useCallback(
    async (documentIds: string[]) => {
      if (!user || documentIds.length === 0) return;

      for (const docId of documentIds) {
        const target = documents.find((d) => d.documentId === docId);
        if (target) {
          await syncDocumentStatusToFirestore({
            documentId: docId,
            pageCount: target.pageCount,
            status: 'DELETING',
            ragFileId: target.ragFileId,
            storageUri: target.storageUri,
            attemptCount: target.attemptCount,
            errorCode: '',
            errorMessage: '',
            errorRecoverable: false,
          });
        }
      }

      try {
        await bulkDeleteServerDocuments(documentIds);
      } catch (err) {
        setUploadError(
          err instanceof Error ? err.message : 'Erreur lors de la suppression groupée.',
        );
        return;
      }

      for (const docId of documentIds) {
        await deleteDocumentRecord(docId, user.uid);
        await deletePdfBackupFromLocalStore(user.uid, docId);
        inMemoryPdfCacheRef.current.delete(docId);
        uploadingDocsRef.current.delete(docId);
        seenReadyDocIdsRef.current.delete(docId);
        checkedAvailabilityRef.current.delete(docId);
        snapshotBackedUpRef.current.delete(docId);
      }

      setSelectedRagDocIds((prev) => prev.filter((id) => !documentIds.includes(id)));
      if (activeDocumentId && documentIds.includes(activeDocumentId)) {
        setActiveCitation(null);
      }
    },
    [user, documents, activeDocumentId],
  );

  const handleToggleRagDoc = useCallback((docId: string) => {
    setSelectedRagDocIds((prev) =>
      prev.includes(docId) ? prev.filter((id) => id !== docId) : [...prev, docId],
    );
  }, []);

  const handleSelectAllRagDocs = useCallback(() => {
    const readyIds = documents
      .filter((d) => d.status === 'READY' && Boolean(d.ragFileId))
      .map((d) => d.documentId);
    setSelectedRagDocIds(readyIds);
  }, [documents]);

  const handleCreateConversation = useCallback(async () => {
    if (!user) return;
    const prevConvId = activeConversationId;

    resettingThreadRef.current = true;
    setMessages([]);
    setTechnicalError(null);
    setLastFailedPayload(null);
    setQuestionInput('');
    setActiveCitation(null);
    setActiveConversationId(null);

    try {
      if (prevConvId) {
        await deleteConversationWithMessages(prevConvId, user.uid);
      }

      if (selectedRagDocIds.length > 0) {
        const { conversationId } = await authorizeConversation(selectedRagDocIds);
        await createConversationRecord({
          conversationId,
          ownerUid: user.uid,
          title: 'Nouvelle conversation',
          documentIds: selectedRagDocIds,
        });
        setActiveConversationId(conversationId);
      }
    } catch (err) {
      setTechnicalError(
        err instanceof Error
          ? err.message
          : 'Impossible de réinitialiser la conversation.',
      );
    } finally {
      resettingThreadRef.current = false;
    }
  }, [user, activeConversationId, selectedRagDocIds]);

  const executeChatRequest = useCallback(
    async (question: string, reuseClientMessageId?: string) => {
      if (!user || selectedRagDocIds.length === 0) return;

      setIsSending(true);
      setTechnicalError(null);

      let convId = activeConversationId;
      const clientMessageId = reuseClientMessageId || makeId('cmsg');

      try {
        const availability = await ensureDocumentsAvailableOnServer(selectedRagDocIds);
        if (availability.reindexingIds.length > 0) {
          throw new Error(
            'Le document vient d’être restauré et est en cours de réindexation suite à un redémarrage du serveur. Patientez quelques instants puis réessayez.',
          );
        }
        if (availability.missingIds.length > 0) {
          throw new Error(
            'Un ou plusieurs documents sélectionnés ne sont plus disponibles. Veuillez les réimporter depuis l’onglet Envoyés.',
          );
        }

        let isNewThread = false;
        if (!convId) {
          const authConv = await authorizeConversation(selectedRagDocIds);
          convId = authConv.conversationId;
          await createConversationRecord({
            conversationId: convId,
            ownerUid: user.uid,
            title: question.slice(0, 80),
            documentIds: selectedRagDocIds,
          });
          setActiveConversationId(convId);
          isNewThread = true;
        } else {
          const existingConv = conversations.find((c) => c.conversationId === convId);
          if (existingConv) {
            const titleUpdate =
              messages.length === 0 && existingConv.title === 'Nouvelle conversation'
                ? question.slice(0, 80)
                : undefined;
            await updateConversationRecord({
              conversationId: convId,
              title: titleUpdate,
              documentIds: selectedRagDocIds,
            });
          }
        }

        const history = messages
          .filter((m) => m.status !== 'technical_error')
          .slice(-8)
          .map((m) => ({
            role: m.role,
            content: m.content,
          }));

        let response;
        try {
          response = await sendChatQuery({
            conversationId: convId,
            documentIds: selectedRagDocIds,
            question,
            history,
            clientMessageId,
          });
        } catch (chatErr) {
          const shouldRehydrate =
            chatErr instanceof ApiRequestError &&
            (chatErr.code === 'DOCUMENT_NOT_FOUND' || chatErr.code === 'MISSING_RAG_LINK');
          if (!shouldRehydrate) {
            throw chatErr;
          }
          const retryCheck = await ensureDocumentsAvailableOnServer(selectedRagDocIds);
          if (retryCheck.readyIds.length !== selectedRagDocIds.length) {
            throw chatErr;
          }
          response = await sendChatQuery({
            conversationId: convId,
            documentIds: selectedRagDocIds,
            question,
            history,
            clientMessageId,
          });
        }

        if (
          !reuseClientMessageId ||
          !messages.some((m) => m.clientMessageId === clientMessageId && m.role === 'user')
        ) {
          await createChatMessageRecord({
            messageId: makeId('msg_u'),
            conversationId: convId,
            ownerUid: user.uid,
            role: 'user',
            status: 'user_prompt',
            content: question,
            reformulatedQuery: '',
            clientMessageId,
            sources: [],
          });
        }

        await createChatMessageRecord({
          messageId: makeId('msg_a'),
          conversationId: convId,
          ownerUid: user.uid,
          role: 'assistant',
          status: response.status,
          content: response.answer,
          reformulatedQuery: response.reformulatedQuery,
          clientMessageId,
          sources: response.sources,
        });

        if (isNewThread) {
          setActiveConversationId(convId);
        }

        setQuestionInput('');
        setLastFailedPayload(null);
      } catch (err) {
        const message =
          err instanceof Error
            ? err.message
            : 'Le service de recherche documentaire est indisponible.';
        setTechnicalError(message);
        setQuestionInput(question);
        setLastFailedPayload({ question, clientMessageId });
      } finally {
        setIsSending(false);
      }
    },
    [
      user,
      selectedRagDocIds,
      activeConversationId,
      messages,
      conversations,
      ensureDocumentsAvailableOnServer,
    ],
  );

  const handleSendMessage = useCallback(
    async (question: string) => {
      await executeChatRequest(question);
    },
    [executeChatRequest],
  );

  const handleRetryLastFailed = useCallback(async () => {
    if (!lastFailedPayload) return;
    await executeChatRequest(
      lastFailedPayload.question,
      lastFailedPayload.clientMessageId,
    );
  }, [lastFailedPayload, executeChatRequest]);

  const handleSelectCitation = useCallback(
    (source: CitationSource) => {
      if (
        source.documentId &&
        documents.some((d) => d.documentId === source.documentId)
      ) {
        setActiveDocumentId(source.documentId);
      }
      setActiveCitation(source);
      setMobileTab('document');
    },
    [documents],
  );

  if (!authReady) {
    return (
      <div className="h-dvh bg-slate-50 flex flex-col overflow-hidden">
        <div className="flex-1 min-h-0 flex items-center justify-center">
          <div className="flex items-center gap-2.5 text-sm text-slate-600">
            <Loader2 className="w-4 h-4 animate-spin text-blue-700" />
            <span>Initialisation de l’espace documentaire...</span>
          </div>
        </div>
        <GeminiStatusFooter />
      </div>
    );
  }

  if (!user) {
    return (
      <div className="h-dvh bg-slate-50 flex flex-col overflow-hidden">
        <header className="h-14 border-b border-slate-200 bg-white px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0">
          <span className="text-sm sm:text-base font-bold tracking-tight text-slate-900 truncate">
            SAV Magiline : RAG sans ingestion
          </span>
          <button
            type="button"
            onClick={() => void handleGoogleSignIn()}
            disabled={signingIn}
            className="px-3.5 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
          >
            {signingIn ? 'Connexion...' : 'Connexion Google'}
          </button>
        </header>

        <HomePage
          isAuthenticated={false}
          documentCount={0}
          signingIn={signingIn}
          authError={authError}
          onSignIn={handleGoogleSignIn}
          onEnterWorkspace={() => setActiveView('workspace')}
        />

        <GeminiStatusFooter />
      </div>
    );
  }

  return (
    <div className="h-dvh flex flex-col bg-slate-50 overflow-hidden">
      <input
        ref={globalFileInputRef}
        type="file"
        accept={ACCEPTED_DOCUMENT_ACCEPT}
        multiple
        className="hidden"
        onChange={(e) => {
          const list = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          if (list.length > 0) {
            void handleUploadFiles(list);
          }
        }}
        disabled={isUploading}
      />

      {/* Top Bar Contract */}
      <header className="h-14 bg-white border-b border-slate-200 px-3 sm:px-6 flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1 sm:flex-initial">
          {activeView === 'workspace' && (
            <button
              type="button"
              onClick={() => {
                if (window.innerWidth >= 1024) {
                  setSidebarOpenDesktop((v) => !v);
                } else {
                  setSidebarOpenMobile((v) => !v);
                }
              }}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 bg-slate-100 hover:bg-slate-200/70 rounded-md transition-colors whitespace-nowrap shrink-0"
              aria-label="Afficher ou masquer la liste des documents"
            >
              <PanelLeft className="w-4 h-4 shrink-0" />
              <span className="tabular-nums">Documents ({documents.length})</span>
            </button>
          )}
          <button
            type="button"
            onClick={() => setActiveView('home')}
            className="text-left text-sm sm:text-base font-bold tracking-tight text-slate-900 truncate sm:whitespace-nowrap hover:text-blue-800 transition-colors"
            title="SAV Magiline : RAG sans ingestion"
          >
            SAV Magiline : RAG sans ingestion
          </button>
        </div>

        <nav className="flex items-center gap-3 sm:gap-5 text-xs font-medium shrink-0" aria-label="Navigation principale">
          <button
            type="button"
            onClick={() => setActiveView('home')}
            className={`inline-flex items-center gap-1 py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              activeView === 'home'
                ? 'border-blue-700 text-slate-900 font-semibold'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Home className="w-3.5 h-3.5 hidden sm:inline shrink-0" />
            <span>Accueil</span>
          </button>
          <button
            type="button"
            onClick={() => setActiveView('workspace')}
            className={`inline-flex items-center gap-1 py-1 border-b-2 transition-colors whitespace-nowrap shrink-0 ${
              activeView === 'workspace'
                ? 'border-blue-700 text-slate-900 font-semibold'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <span>Espace docs</span>
          </button>
        </nav>

        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          {activeView === 'workspace' ? (
            <button
              type="button"
              onClick={() => globalFileInputRef.current?.click()}
              disabled={isUploading}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 disabled:opacity-50 transition-colors whitespace-nowrap shrink-0"
            >
              {isUploading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <Upload className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="hidden sm:inline">{isUploading ? 'Transfert...' : 'Ajouter des fichiers'}</span>
              <span className="sm:hidden">{isUploading ? '...' : 'Ajouter'}</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => setActiveView('workspace')}
              className="hidden sm:inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-white bg-blue-700 rounded-md hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
            >
              <span>Ouvrir l’espace docs</span>
            </button>
          )}

          <span className="hidden xl:inline text-xs text-slate-600 truncate max-w-[160px]">
            {user.email}
          </span>
          <button
            type="button"
            onClick={() => void signOutUser()}
            className="inline-flex items-center gap-1.5 px-2.5 sm:px-3 py-1.5 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            title={`Déconnecter ${user.email || ''}`}
          >
            <LogOut className="w-3.5 h-3.5 shrink-0" />
            <span className="hidden sm:inline">Déconnexion</span>
          </button>
        </div>
      </header>

      {activeView === 'home' ? (
        <HomePage
          isAuthenticated
          userEmail={user.email}
          documentCount={documents.length}
          signingIn={signingIn}
          authError={authError}
          onSignIn={handleGoogleSignIn}
          onEnterWorkspace={() => setActiveView('workspace')}
        />
      ) : (
        <>

      {/* Mobile Tab Switcher */}
      {documents.length > 0 && (
        <div className="lg:hidden bg-white border-b border-slate-200 px-3 py-1.5 flex items-center gap-2 shrink-0">
          <div className="flex-1 grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setMobileTab('document')}
              className={`flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mobileTab === 'document'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <BookOpen className="w-3.5 h-3.5" />
              <span className="tabular-nums">Document ({documents.length})</span>
            </button>
            <button
              type="button"
              onClick={() => setMobileTab('conversation')}
              className={`flex items-center justify-center gap-1.5 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mobileTab === 'conversation'
                  ? 'bg-white text-slate-900 shadow-sm'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <MessageSquare className="w-3.5 h-3.5" />
              <span>Conversation</span>
            </button>
          </div>
        </div>
      )}

      {/* Main Workspace */}
      <div className="flex-1 flex min-h-0 relative">
        {sidebarOpenDesktop && documents.length > 0 && (
          <div className="hidden lg:block w-[290px] shrink-0 h-full">
            <DocumentSidebar
              documents={documents}
              activeDocumentId={activeDocumentId}
              selectedRagDocIds={selectedRagDocIds}
              onSelectDocument={(id) => {
                setActiveDocumentId(id);
                setActiveCitation(null);
              }}
              onUploadFiles={handleUploadFiles}
              onRetryDocument={handleRetryDocument}
              onReindexDocument={handleReindexDocument}
              onReplaceFailedDocument={handleReplaceFailedDocument}
              onDeleteDocument={handleDeleteDocument}
              onBulkDeleteDocuments={handleBulkDeleteDocuments}
              uploadError={uploadError}
              onClearUploadError={() => setUploadError(null)}
              isUploading={isUploading}
            />
          </div>
        )}

        {sidebarOpenMobile && (
          <div className="lg:hidden fixed inset-0 z-40 flex">
            <div
              className="fixed inset-0 bg-slate-900/40"
              onClick={() => setSidebarOpenMobile(false)}
            />
            <div className="relative z-50 w-[300px] max-w-[85vw] h-full bg-white shadow-xl">
              <DocumentSidebar
                documents={documents}
                activeDocumentId={activeDocumentId}
                selectedRagDocIds={selectedRagDocIds}
                onSelectDocument={(id) => {
                  setActiveDocumentId(id);
                  setActiveCitation(null);
                }}
                onUploadFiles={handleUploadFiles}
                onRetryDocument={handleRetryDocument}
                onReindexDocument={handleReindexDocument}
                onReplaceFailedDocument={handleReplaceFailedDocument}
                onDeleteDocument={handleDeleteDocument}
                onBulkDeleteDocuments={handleBulkDeleteDocuments}
                uploadError={uploadError}
                onClearUploadError={() => setUploadError(null)}
                isUploading={isUploading}
                onCloseMobile={() => setSidebarOpenMobile(false)}
              />
            </div>
          </div>
        )}

        {documents.length === 0 ? (
          <main className="flex-1 flex items-center justify-center p-6 overflow-y-auto">
            <div className="max-w-lg w-full space-y-4">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setEmptyDragOver(true);
                }}
                onDragLeave={() => setEmptyDragOver(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setEmptyDragOver(false);
                  const files = e.dataTransfer.files;
                  if (files && files.length > 0) {
                    void handleUploadFiles(Array.from(files));
                  }
                }}
                className={`bg-white border-2 border-dashed rounded-xl p-8 sm:p-10 text-center transition-colors ${
                  emptyDragOver
                    ? 'border-blue-600 bg-blue-50/60'
                    : 'border-slate-300 hover:border-slate-400'
                }`}
              >
                <div className="w-12 h-12 rounded-xl bg-slate-100 flex items-center justify-center mx-auto mb-4">
                  {isUploading ? (
                    <Loader2 className="w-6 h-6 text-blue-700 animate-spin" />
                  ) : (
                    <Upload className="w-6 h-6 text-slate-700" />
                  )}
                </div>
                <h1 className="text-lg font-bold text-slate-900">
                  Déposez vos documents
                </h1>
                <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                  Glissez-déposez un ou plusieurs fichiers PDF, Excel (.xlsx, .xls), CSV ou TXT ici pour alimenter votre base RAG.
                </p>
                <p className="text-xs text-slate-500 mt-2 tabular-nums">
                  PDF (texte & schémas), Excel, CSV, TXT · 20 Mo max par fichier
                </p>
                <div className="mt-6">
                  <button
                    type="button"
                    onClick={() => globalFileInputRef.current?.click()}
                    disabled={isUploading}
                    className="inline-flex items-center justify-center gap-2 px-5 py-2.5 text-sm font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 transition-colors"
                  >
                    <Upload className="w-4 h-4" />
                    <span>
                      {isUploading ? 'Transfert en cours...' : 'Sélectionner des fichiers'}
                    </span>
                  </button>
                </div>
              </div>

              {uploadError && (
                <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-800 flex items-start justify-between gap-2">
                  <span>{uploadError}</span>
                  <button
                    type="button"
                    onClick={() => setUploadError(null)}
                    className="text-red-700 font-medium hover:underline shrink-0"
                  >
                    Fermer
                  </button>
                </div>
              )}
            </div>
          </main>
        ) : (
          <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 min-h-0">
            <section
              className={`lg:col-span-6 h-full min-h-0 ${
                mobileTab === 'document' ? 'block' : 'hidden lg:block'
              }`}
              aria-label="Lecteur PDF"
            >
              <PdfViewerPane
                document={activeDocument}
                documents={documents}
                selectedRagDocIds={selectedRagDocIds}
                activeCitation={activeCitation}
                onDismissCitation={() => setActiveCitation(null)}
                onSelectDocument={(id) => {
                  setActiveDocumentId(id);
                  setActiveCitation(null);
                }}
                onRetryDocument={handleRetryDocument}
                onReindexDocument={handleReindexDocument}
                onReplaceFailedDocument={handleReplaceFailedDocument}
                onDeleteDocument={handleDeleteDocument}
                onBulkDeleteDocuments={handleBulkDeleteDocuments}
                onUploadFiles={handleUploadFiles}
                onRestoreDocument={handleRestoreDocumentById}
                isUploading={isUploading}
              />
            </section>

            <section
              className={`lg:col-span-6 h-full min-h-0 ${
                mobileTab === 'conversation' ? 'block' : 'hidden lg:block'
              }`}
              aria-label="Conversation"
            >
              <ChatPane
                activeDocument={activeDocument}
                allDocuments={documents}
                selectedRagDocIds={selectedRagDocIds}
                onToggleRagDoc={handleToggleRagDoc}
                onSelectAllRagDocs={handleSelectAllRagDocs}
                onRetryDocument={handleRetryDocument}
                conversations={conversations}
                activeConversationId={activeConversationId}
                onSelectConversation={(id) => setActiveConversationId(id)}
                onCreateConversation={handleCreateConversation}
                messages={messages}
                onSendMessage={handleSendMessage}
                onSelectCitation={handleSelectCitation}
                isSending={isSending}
                preservedQuestion={questionInput}
                onChangeQuestion={setQuestionInput}
                technicalError={technicalError}
                onRetryLastFailed={handleRetryLastFailed}
                onRestoreDocument={handleRestoreDocumentById}
                onReplaceFailedDocument={handleReplaceFailedDocument}
              />
            </section>
          </div>
        )}
      </div>
        </>
      )}

      <GeminiStatusFooter />
    </div>
  );
}
