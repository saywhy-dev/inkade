import {
  stripLeadingDuplicateTitle,
  type AdeThreadBinding,
  type AuditBatchId,
  type BatchRollbackConflict,
  type DocumentId,
  type DocumentRecord,
  type HighlightId,
  type OutlineNodeId,
} from "@inkade/core";
import type { MarginaliaStatusFilter } from "@inkade/editor";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { tinykeys } from "tinykeys";
import { hasActiveOverlayInDom, isEditableEventTarget, isImeEvent } from "../../lib/shortcuts.ts";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import { dispatchOrOpenThreadDialog, openBindingInHostOrTab } from "../shell/embed-host-bridge.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { readStoredNewDocDraft } from "../shell/new-doc-draft.ts";
import { usePreferencesStore, useUserPreferences } from "../shell/preferences-store.ts";
import type { InspectorOpenTarget } from "../shell/route-meta.ts";
import { useScopedFindShortcut } from "../shell/useScopedFindShortcut.ts";
import { useWorkspaceShellStore } from "../shell/workspace-shell-store.ts";
import type { DocumentConflictState } from "./useDocumentDetailMutations.ts";

export interface UseDocumentUiStateOptions {
  readonly mode?: "read" | "edit" | undefined;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly focusHighlightId?: HighlightId | undefined;
  readonly isDraftRoute: boolean;
  readonly isReadOnly: boolean;
  readonly activeDraftKey: string;
  readonly workspaceScope: string;
}

export function useDocumentUiState({
  mode,
  focusNodeId,
  focusHighlightId,
  isDraftRoute,
  isReadOnly,
  activeDraftKey,
  workspaceScope,
}: UseDocumentUiStateOptions) {
  const { preferences: userPrefs, updatePreferences } = useUserPreferences();
  const [viewModeOverride, setViewModeOverride] = useState<"edit" | "read" | null>(mode ?? null);
  const [editorMode, setEditorMode] = useState<"rich" | "source">("rich");
  const showFormatBar = userPrefs.layout.showFormatBar;
  const setShowFormatBar = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const current = usePreferencesStore.getState().preferences.layout.showFormatBar;
      updatePreferences({ layout: { showFormatBar: typeof next === "function" ? next(current) : next } });
    },
    [updatePreferences],
  );

  const [findOpen, setFindOpen] = useState(false);
  const [highlightedNodeId, setHighlightedNodeId] = useState<OutlineNodeId | null>(focusNodeId ?? null);
  const [activeHighlightId, setActiveHighlightId] = useState<HighlightId | null>(focusHighlightId ?? null);
  const [highlightStatusFilter, setHighlightStatusFilter] = useState<MarginaliaStatusFilter>("all");
  const [shareViewerContext, setShareViewerContext] = useState(false);
  const [selectedReaderQuote, setSelectedReaderQuote] = useState<string | null>(null);
  const [showAgentDiff, setShowAgentDiff] = useState(false);
  const [reviewMode, setReviewMode] = useState<"inline" | "diff">("inline");
  const [pendingReviewHighlightIds, setPendingReviewHighlightIds] = useState<readonly HighlightId[]>([]);
  const [undoBatchConflict, setUndoBatchConflict] = useState<{
    readonly batchId: AuditBatchId;
    readonly conflicts: readonly BatchRollbackConflict[];
  } | null>(null);
  const [quietSessionDocKey, setQuietSessionDocKey] = useState<string | null>(null);
  const [conflict, setConflict] = useState<DocumentConflictState | null>(null);
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [mobileTocOpen, setMobileTocOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [presentationOpen, setPresentationOpen] = useState(false);
  const [typographyOpen, setTypographyOpen] = useState(false);

  const [initialMarkdown] = useState(() =>
    isDraftRoute ? (readStoredNewDocDraft(workspaceScope, activeDraftKey)?.contentMarkdown ?? "") : "",
  );
  const [draftMarkdown, setDraftMarkdown] = useState(initialMarkdown);
  const latestDraftRef = useRef(initialMarkdown);
  const [isDirty, setIsDirty] = useState(false);
  const [autosaveStatus, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">("idle");
  const [syncBacklinks, setSyncBacklinks] = useState(true);

  const openDispatch = useCallback(
    (target: DispatchAdeTarget) => {
      if (!isReadOnly) dispatchOrOpenThreadDialog(target, setDispatchTarget);
    },
    [isReadOnly],
  );
  const openBindingTarget = useCallback((binding: AdeThreadBinding) => openBindingInHostOrTab(binding), []);
  const openInspectorTarget = useCallback(
    (target: InspectorOpenTarget = "properties") => useWorkspaceShellStore.getState().openInspectorTab(target),
    [],
  );
  const handleOpenThreadsTab = useCallback(() => openInspectorTarget("threads"), [openInspectorTarget]);

  return {
    viewModeOverride, setViewModeOverride, editorMode, setEditorMode, showFormatBar, setShowFormatBar,
    findOpen, setFindOpen, highlightedNodeId, setHighlightedNodeId, activeHighlightId, setActiveHighlightId,
    highlightStatusFilter, setHighlightStatusFilter, shareViewerContext, setShareViewerContext,
    selectedReaderQuote, setSelectedReaderQuote, showAgentDiff, setShowAgentDiff, reviewMode, setReviewMode,
    pendingReviewHighlightIds, setPendingReviewHighlightIds, undoBatchConflict, setUndoBatchConflict,
    quietSessionDocKey, setQuietSessionDocKey, conflict, setConflict, dispatchTarget, setDispatchTarget,
    mobileTocOpen, setMobileTocOpen, shareOpen, setShareOpen, presentationOpen, setPresentationOpen,
    typographyOpen, setTypographyOpen, draftMarkdown, setDraftMarkdown, latestDraftRef,
    isDirty, setIsDirty, autosaveStatus, setAutosaveStatus, syncBacklinks, setSyncBacklinks,
    openDispatch, openBindingTarget, openInspectorTarget, handleOpenThreadsTab,
  };
}

export function useDocumentReviewActions(options: {
  readonly doc: DocumentRecord | null;
  readonly conflict: DocumentConflictState | null;
  readonly queryClient: QueryClient;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly pendingReviewHighlightIds: readonly HighlightId[];
  readonly saveMutate: (payload: { readonly targetDocId: DocumentId; readonly markdown: string; readonly expectedVersion: number }, callbacks?: { readonly onSuccess?: () => void }) => void;
  readonly resolveHighlightMutate: (payload: { readonly highlightId: HighlightId; readonly documentId: DocumentId }) => void;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<"idle" | "saving" | "saved" | "unsaved">>;
  readonly setShowAgentDiff: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setPendingReviewHighlightIds: React.Dispatch<React.SetStateAction<readonly HighlightId[]>>;
}) {
  const { doc, conflict, queryClient, t, latestDraftRef, pendingReviewHighlightIds, saveMutate, resolveHighlightMutate, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus, setShowAgentDiff, setPendingReviewHighlightIds } = options;

  const acceptServerConflict = useCallback(() => {
    const serverDoc = conflict?.serverDoc;
    if (!serverDoc) return;
    const nextBody = stripLeadingDuplicateTitle(serverDoc.contentMarkdown, serverDoc.title);
    queryClient.setQueryData(inkadeQueryKeys.document(serverDoc.id), serverDoc);
    latestDraftRef.current = nextBody;
    setDraftMarkdown(nextBody);
    setIsDirty(false);
    setConflict(null);
    setAutosaveStatus("saved");
  }, [conflict?.serverDoc, latestDraftRef, queryClient, setAutosaveStatus, setConflict, setDraftMarkdown, setIsDirty]);

  const applyResolvedDiff = useCallback((resolved: string) => {
    if (!doc) return;
    const toResolve = pendingReviewHighlightIds;
    saveMutate(
      { targetDocId: doc.id, markdown: resolved, expectedVersion: doc.version },
      {
        onSuccess: () => {
          setShowAgentDiff(false);
          if (toResolve.length > 0) {
            setPendingReviewHighlightIds([]);
            for (const hlId of toResolve) resolveHighlightMutate({ highlightId: hlId, documentId: doc.id });
          }
          inkadeNotifier.success(t("document.reviewApplySuccess"));
        },
      },
    );
  }, [doc, pendingReviewHighlightIds, resolveHighlightMutate, saveMutate, setPendingReviewHighlightIds, setShowAgentDiff, t]);

  return { acceptServerConflict, applyResolvedDiff };
}

export function useDocumentUiAndShortcuts(options: {
  readonly doc: DocumentRecord | null;
  readonly effectiveDocumentId: DocumentId | undefined;
  readonly isDraftRoute: boolean;
  readonly isReadOnly: boolean;
  readonly isDirty: boolean;
  readonly hasConflict: boolean;
  readonly showAgentDiff: boolean;
  readonly silentAckDelayMs: number;
  readonly silentMarkReadMutate: () => void;
  readonly setQuietSessionDocKey: React.Dispatch<React.SetStateAction<string | null>>;
  readonly setFindOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setViewModeOverride: React.Dispatch<React.SetStateAction<"edit" | "read" | null>>;
}): void {
  const {
    doc,
    effectiveDocumentId,
    isDraftRoute,
    isReadOnly,
    isDirty,
    hasConflict,
    showAgentDiff,
    silentAckDelayMs,
    silentMarkReadMutate,
    setQuietSessionDocKey,
    setFindOpen,
    setViewModeOverride,
  } = options;
  const quietAutoAckKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!effectiveDocumentId || !doc || !doc.unreadAgentUpdate) return;
    const versionKey = `${doc.id}:${doc.version}`;
    setQuietSessionDocKey((prev) => (prev === versionKey ? prev : versionKey));
    if (isReadOnly || showAgentDiff || isDirty || hasConflict || quietAutoAckKeyRef.current === versionKey) {
      return;
    }
    const timer = window.setTimeout(() => {
      quietAutoAckKeyRef.current = versionKey;
      silentMarkReadMutate();
    }, silentAckDelayMs);
    return () => window.clearTimeout(timer);
  }, [doc, effectiveDocumentId, hasConflict, isDirty, isReadOnly, setQuietSessionDocKey, showAgentDiff, silentAckDelayMs, silentMarkReadMutate]);

  useScopedFindShortcut({
    scope: "primary",
    enabled: Boolean(doc && !(doc.kind === "outline" && doc.dailyDate)),
    onOpen: () => setFindOpen(true),
  });

  useEffect(() => {
    const kindSpec = doc ? DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities : null;
    if (!doc || !kindSpec?.supportsDirectMarkdownEdit || isReadOnly || (isDraftRoute && !effectiveDocumentId)) {
      return;
    }
    return tinykeys(window, {
      e: (event) => {
        if (event.defaultPrevented || hasActiveOverlayInDom() || isImeEvent(event) || isEditableEventTarget(event.target)) {
          return;
        }
        event.preventDefault();
        setViewModeOverride((prev) => {
          const currentlyEditing = prev !== null ? prev === "edit" : kindSpec.supportsYjs;
          return currentlyEditing ? "read" : "edit";
        });
      },
    });
  }, [doc, effectiveDocumentId, isDraftRoute, isReadOnly, setViewModeOverride]);
}
