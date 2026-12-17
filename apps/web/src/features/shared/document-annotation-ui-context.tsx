"use client";

import type { DocumentRecord, EntityCommentId, EntityCommentRecord } from "@inkade/core";
import type { MarginaliaDeliveryReceipt, MarginaliaStatusFilter } from "@inkade/editor/core";
import type React from "react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type AnnotationEditingSurface = "rail" | "inspector";

export interface DocumentAnnotationUiState {
  readonly activeCommentId: EntityCommentId | null;
  readonly setActiveCommentId: React.Dispatch<React.SetStateAction<EntityCommentId | null>>;
  readonly editingSurface: AnnotationEditingSurface | null;
  readonly editingCommentId: EntityCommentId | null;
  readonly beginEditing: (commentId: EntityCommentId, surface: AnnotationEditingSurface) => void;
  readonly endEditing: (surface?: AnnotationEditingSurface) => void;
  readonly claimEditingSurface: (surface: AnnotationEditingSurface) => void;
  readonly releaseEditingSurface: (surface: AnnotationEditingSurface) => void;
  readonly expandedIds: ReadonlySet<string>;
  readonly toggleExpandedId: (commentId: EntityCommentId, currentlyExpanded: boolean) => void;
  readonly bodyDraftsById: Readonly<Record<string, string>>;
  readonly setBodyDraft: (commentId: EntityCommentId, next: string) => void;
  readonly clearBodyDraft: (commentId: EntityCommentId) => void;
  readonly replyDraftsById: Readonly<Record<string, string>>;
  readonly setReplyDraft: (commentId: EntityCommentId, next: string) => void;
  readonly selectedIds: ReadonlySet<EntityCommentId>;
  readonly setSelectedIds: React.Dispatch<React.SetStateAction<ReadonlySet<EntityCommentId>>>;
  readonly deliveryReceipts: Readonly<Record<string, MarginaliaDeliveryReceipt>>;
  readonly setDeliveryReceipts: React.Dispatch<
    React.SetStateAction<Readonly<Record<string, MarginaliaDeliveryReceipt>>>
  >;
  readonly setShowAgentDiff?: React.Dispatch<React.SetStateAction<boolean>> | undefined;
  readonly onBatchRevisionReady?:
    | ((input: {
        readonly updatedDocument: DocumentRecord;
        readonly matchedCommentIds: readonly EntityCommentId[];
      }) => void)
    | undefined;
  readonly onAskFromComment?: ((comment: EntityCommentRecord) => void) | undefined;
  readonly statusFilter: MarginaliaStatusFilter;
  readonly setStatusFilter: React.Dispatch<React.SetStateAction<MarginaliaStatusFilter>>;
}

interface AnnotationEditingSnapshot {
  readonly documentId: string | null;
  readonly editingSurface: AnnotationEditingSurface | null;
  readonly editingCommentId: EntityCommentId | null;
  readonly expandedIds: ReadonlySet<string>;
  readonly selectedIds: ReadonlySet<EntityCommentId>;
  readonly deliveryReceipts: Readonly<Record<string, MarginaliaDeliveryReceipt>>;
  readonly bodyDraftsById: Readonly<Record<string, string>>;
  readonly replyDraftsById: Readonly<Record<string, string>>;
}

function createEditingSnapshot(documentId: string | null): AnnotationEditingSnapshot {
  return {
    documentId,
    editingSurface: null,
    editingCommentId: null,
    expandedIds: new Set<string>(),
    selectedIds: new Set<EntityCommentId>(),
    deliveryReceipts: {},
    bodyDraftsById: {},
    replyDraftsById: {},
  };
}

function withoutKey(
  record: Readonly<Record<string, string>>,
  key: string,
): Readonly<Record<string, string>> {
  if (!(key in record)) return record;
  const next = { ...record };
  delete next[key];
  return next;
}

export function useDocumentAnnotationUiState(options: {
  readonly documentId: string | null;
  readonly activeCommentId: EntityCommentId | null;
  readonly setActiveCommentId: React.Dispatch<React.SetStateAction<EntityCommentId | null>>;
  readonly statusFilter: MarginaliaStatusFilter;
  readonly setStatusFilter: React.Dispatch<React.SetStateAction<MarginaliaStatusFilter>>;
}): DocumentAnnotationUiState {
  const { documentId, activeCommentId, setActiveCommentId, statusFilter, setStatusFilter } = options;
  const [snapshot, setSnapshot] = useState<AnnotationEditingSnapshot>(() =>
    createEditingSnapshot(documentId),
  );
  const documentIdRef = useRef(documentId);
  useLayoutEffect(() => {
    documentIdRef.current = documentId;
  }, [documentId]);
  const editing = useMemo(
    () => (snapshot.documentId === documentId ? snapshot : createEditingSnapshot(documentId)),
    [documentId, snapshot],
  );

  const updateEditing = useCallback(
    (
      expectedDocumentId: string | null,
      updater: (prev: AnnotationEditingSnapshot) => AnnotationEditingSnapshot,
    ): void => {
      // Drop callbacks whose originating document is no longer active (e.g. an
      // in-flight save from document A resolving after the user opened B).
      if (documentIdRef.current !== expectedDocumentId) return;
      setSnapshot((prev) => {
        const activeDocumentId = documentIdRef.current;
        const base =
          prev.documentId === activeDocumentId ? prev : createEditingSnapshot(activeDocumentId);
        return updater(base);
      });
    },
    [],
  );

  useEffect(() => {
    // Reset on document identity change so A -> B -> A never resurrects old drafts.
    setSnapshot(createEditingSnapshot(documentId));
    setStatusFilter("all");
  }, [documentId, setStatusFilter]);

  const beginEditing = useCallback(
    (commentId: EntityCommentId, surface: AnnotationEditingSurface): void => {
      setActiveCommentId(commentId);
      updateEditing(documentId, (prev) => ({
        ...prev,
        editingSurface: surface,
        editingCommentId: commentId,
      }));
    },
    [documentId, setActiveCommentId, updateEditing],
  );

  const endEditing = useCallback(
    (surface?: AnnotationEditingSurface): void => {
      updateEditing(documentId, (prev) => {
        if (!prev.editingCommentId) return prev;
        if (surface && prev.editingSurface !== surface) return prev;
        return { ...prev, editingSurface: null, editingCommentId: null };
      });
    },
    [documentId, updateEditing],
  );

  const claimEditingSurface = useCallback(
    (surface: AnnotationEditingSurface): void => {
      updateEditing(documentId, (prev) => {
        if (!prev.editingCommentId || prev.editingSurface === surface) return prev;
        return { ...prev, editingSurface: surface };
      });
    },
    [documentId, updateEditing],
  );

  const releaseEditingSurface = useCallback(
    (surface: AnnotationEditingSurface): void => {
      updateEditing(documentId, (prev) =>
        prev.editingSurface === surface ? { ...prev, editingSurface: null } : prev,
      );
    },
    [documentId, updateEditing],
  );

  const toggleExpandedId = useCallback(
    (commentId: EntityCommentId, currentlyExpanded: boolean): void => {
      updateEditing(documentId, (prev) => {
        const next = new Set(prev.expandedIds);
        if (currentlyExpanded) next.delete(commentId);
        else next.add(commentId);
        return { ...prev, expandedIds: next };
      });
    },
    [documentId, updateEditing],
  );

  const setBodyDraft = useCallback(
    (commentId: EntityCommentId, next: string): void => {
      updateEditing(documentId, (prev) => {
        if (prev.bodyDraftsById[commentId] === next) return prev;
        return { ...prev, bodyDraftsById: { ...prev.bodyDraftsById, [commentId]: next } };
      });
    },
    [documentId, updateEditing],
  );

  const clearBodyDraft = useCallback(
    (commentId: EntityCommentId): void => {
      updateEditing(documentId, (prev) => {
        const bodyDraftsById = withoutKey(prev.bodyDraftsById, commentId);
        return bodyDraftsById === prev.bodyDraftsById ? prev : { ...prev, bodyDraftsById };
      });
    },
    [documentId, updateEditing],
  );

  const setReplyDraft = useCallback(
    (commentId: EntityCommentId, next: string): void => {
      updateEditing(documentId, (prev) => {
        if ((prev.replyDraftsById[commentId] ?? "") === next) return prev;
        const replyDraftsById = next
          ? { ...prev.replyDraftsById, [commentId]: next }
          : withoutKey(prev.replyDraftsById, commentId);
        return { ...prev, replyDraftsById };
      });
    },
    [documentId, updateEditing],
  );

  const setSelectedIds = useCallback<React.Dispatch<React.SetStateAction<ReadonlySet<EntityCommentId>>>>(
    (next) => {
      updateEditing(documentId, (prev) => {
        const resolved = typeof next === "function" ? next(prev.selectedIds) : next;
        if (resolved === prev.selectedIds) return prev;
        return { ...prev, selectedIds: resolved };
      });
    },
    [documentId, updateEditing],
  );

  const setDeliveryReceipts = useCallback<
    React.Dispatch<React.SetStateAction<Readonly<Record<string, MarginaliaDeliveryReceipt>>>>
  >(
    (next) => {
      updateEditing(documentId, (prev) => {
        const resolved = typeof next === "function" ? next(prev.deliveryReceipts) : next;
        if (resolved === prev.deliveryReceipts) return prev;
        return { ...prev, deliveryReceipts: resolved };
      });
    },
    [documentId, updateEditing],
  );

  return useMemo(
    () => ({
      activeCommentId,
      setActiveCommentId,
      editingSurface: editing.editingSurface,
      editingCommentId: editing.editingCommentId,
      beginEditing,
      endEditing,
      claimEditingSurface,
      releaseEditingSurface,
      expandedIds: editing.expandedIds,
      toggleExpandedId,
      bodyDraftsById: editing.bodyDraftsById,
      setBodyDraft,
      clearBodyDraft,
      replyDraftsById: editing.replyDraftsById,
      setReplyDraft,
      selectedIds: editing.selectedIds,
      setSelectedIds,
      deliveryReceipts: editing.deliveryReceipts,
      setDeliveryReceipts,
      statusFilter,
      setStatusFilter,
    }),
    [
      activeCommentId,
      beginEditing,
      claimEditingSurface,
      clearBodyDraft,
      editing.bodyDraftsById,
      editing.deliveryReceipts,
      editing.editingCommentId,
      editing.editingSurface,
      editing.expandedIds,
      editing.replyDraftsById,
      editing.selectedIds,
      endEditing,
      releaseEditingSurface,
      setActiveCommentId,
      setBodyDraft,
      setDeliveryReceipts,
      setReplyDraft,
      setSelectedIds,
      setStatusFilter,
      statusFilter,
      toggleExpandedId,
    ],
  );
}

/** Standalone Inspector/tests fallback when no document-detail provider is mounted. */
export function useFallbackDocumentAnnotationUiState(): DocumentAnnotationUiState {
  const [activeCommentId, setActiveCommentId] = useState<EntityCommentId | null>(null);
  const [statusFilter, setStatusFilter] = useState<MarginaliaStatusFilter>("all");
  return useDocumentAnnotationUiState({
    documentId: null,
    activeCommentId,
    setActiveCommentId,
    statusFilter,
    setStatusFilter,
  });
}

const DocumentAnnotationUiContext = createContext<DocumentAnnotationUiState | null>(null);

export function DocumentAnnotationUiProvider({
  value,
  children,
}: {
  readonly value: DocumentAnnotationUiState;
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <DocumentAnnotationUiContext.Provider value={value}>
      {children}
    </DocumentAnnotationUiContext.Provider>
  );
}

export function useOptionalDocumentAnnotationUi(): DocumentAnnotationUiState | null {
  return useContext(DocumentAnnotationUiContext);
}

export function useDocumentAnnotationUi(): DocumentAnnotationUiState {
  const value = useContext(DocumentAnnotationUiContext);
  if (!value) {
    throw new Error("useDocumentAnnotationUi must be used within DocumentAnnotationUiProvider");
  }
  return value;
}
