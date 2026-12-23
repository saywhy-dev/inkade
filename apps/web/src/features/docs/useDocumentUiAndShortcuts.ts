import {
  DOCUMENT_KINDS,
  stripLeadingDuplicateTitle,
  type DocumentId,
  type DocumentRecord,
  type EntityCommentId,
  type OutlineNodeId,
  type DocumentAutosaveStatus,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useLayoutEffect, useRef } from "react";
import { useAppHotkeys } from "@tanstack/react-hotkeys";
import { useInkadeHotkey } from "../../lib/shortcuts.ts";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { WEB_DOC_VIEW_MODES, type WebDocViewMode } from "../shell/navigation.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { clearWebArticleEmergencyDraft } from "../shell/web-draft-safety-store.ts";
import { useScopedFindShortcut } from "../shell/useScopedFindShortcut.ts";
import { clearConflictedEmergencyDraftMarker } from "./emergency-draft-markers.ts";
import type { DocumentConflictState } from "./useDocumentDetailMutations.ts";
import { useDocumentEditorViewState } from "./useDocumentEditorViewState.ts";
import { useDocumentHighlightFocusState } from "./useDocumentHighlightFocusState.ts";
import { useDocumentOverlayState } from "./useDocumentOverlayState.ts";
import { useDocumentReviewState } from "./useDocumentReviewState.ts";

export interface UseDocumentUiStateOptions {
  readonly mode?: WebDocViewMode | undefined;
  readonly focusNodeId?: OutlineNodeId | undefined;
  readonly focusCommentId?: EntityCommentId | undefined;
  readonly isDraftRoute: boolean;
  readonly isReadOnly: boolean;
  readonly activeDraftKey: string;
  readonly workspaceScope: string;
}

export function useDocumentUiState({
  mode,
  focusNodeId,
  focusCommentId,
  isDraftRoute,
  isReadOnly,
  activeDraftKey,
  workspaceScope,
}: UseDocumentUiStateOptions) {
  const editorView = useDocumentEditorViewState({ mode, isDraftRoute, activeDraftKey, workspaceScope });
  const highlightFocus = useDocumentHighlightFocusState({ focusNodeId, focusCommentId });
  const reviewState = useDocumentReviewState();
  const overlayState = useDocumentOverlayState(isReadOnly);

  return {
    ...editorView,
    ...highlightFocus,
    ...reviewState,
    ...overlayState,
  };
}

export function useDocumentReviewActions(options: {
  readonly doc: DocumentRecord | null;
  readonly conflict: DocumentConflictState | null;
  readonly workspaceScope: string;
  readonly queryClient: QueryClient;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly latestDraftRef: React.MutableRefObject<string>;
  readonly pendingReviewCommentIds: readonly EntityCommentId[];
  readonly saveMutate: (payload: { readonly targetDocId: DocumentId; readonly markdown: string; readonly expectedVersion: number }, callbacks?: { readonly onSuccess?: () => void }) => void;
  readonly resolveCommentMutate: (payload: { readonly commentId: EntityCommentId; readonly documentId: DocumentId }) => void;
  readonly setDraftMarkdown: React.Dispatch<React.SetStateAction<string>>;
  readonly setIsDirty: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setConflict: React.Dispatch<React.SetStateAction<DocumentConflictState | null>>;
  readonly setAutosaveStatus: React.Dispatch<React.SetStateAction<DocumentAutosaveStatus>>;
  readonly setShowAgentDiff: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setPendingReviewCommentIds: React.Dispatch<React.SetStateAction<readonly EntityCommentId[]>>;
}) {
  const { doc, conflict, workspaceScope, queryClient, t, latestDraftRef, pendingReviewCommentIds, saveMutate, resolveCommentMutate, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus, setShowAgentDiff, setPendingReviewCommentIds } = options;

  const acceptServerConflict = useCallback(() => {
    const serverDoc = conflict?.serverDoc;
    if (!serverDoc) return;
    const nextBody = stripLeadingDuplicateTitle(serverDoc.contentMarkdown, serverDoc.title);
    // Clear both persisted halves of the conflicted draft before repainting the server body:
    // recovery effects would otherwise reload the discarded draft and reopen the conflict UI.
    clearWebArticleEmergencyDraft(workspaceScope, serverDoc.id);
    clearConflictedEmergencyDraftMarker(workspaceScope, serverDoc.id);
    queryClient.setQueryData(inkadeQueryKeys.document(serverDoc.id), serverDoc);
    latestDraftRef.current = nextBody;
    setDraftMarkdown(nextBody);
    setIsDirty(false);
    setConflict(null);
    setAutosaveStatus("saved");
  }, [conflict?.serverDoc, workspaceScope, latestDraftRef, queryClient, setAutosaveStatus, setConflict, setDraftMarkdown, setIsDirty]);

  const applyResolvedDiff = useCallback((resolved: string) => {
    if (!doc) return;
    const toResolve = pendingReviewCommentIds;
    saveMutate(
      { targetDocId: doc.id, markdown: resolved, expectedVersion: doc.version },
      {
        onSuccess: () => {
          setShowAgentDiff(false);
          if (toResolve.length > 0) {
            setPendingReviewCommentIds([]);
            for (const commentId of toResolve) resolveCommentMutate({ commentId, documentId: doc.id });
          }
          inkadeNotifier.success(t("document.reviewApplySuccess"));
        },
      },
    );
  }, [doc, pendingReviewCommentIds, resolveCommentMutate, saveMutate, setPendingReviewCommentIds, setShowAgentDiff, t]);

  return { acceptServerConflict, applyResolvedDiff };
}

export function useDocumentUiAndShortcuts(options: {
  readonly doc: DocumentRecord | null;
  readonly effectiveDocumentId: DocumentId | undefined;
  readonly isDraftRoute: boolean;
  readonly isReadOnly: boolean;
  readonly overlayOwnerId?: string | undefined;
  readonly viewModeOverride?: WebDocViewMode | null | undefined;
  readonly onBeforeSwitchToRead?: (() => void) | undefined;
  readonly setFindOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setViewModeOverride: React.Dispatch<React.SetStateAction<WebDocViewMode | null>>;
}): void {
  const {
    doc, effectiveDocumentId, isDraftRoute, isReadOnly, overlayOwnerId,
    viewModeOverride = null, onBeforeSwitchToRead, setFindOpen, setViewModeOverride,
  } = options;
  const viewModeOverrideRef = useRef(viewModeOverride);
  const onBeforeSwitchToReadRef = useRef(onBeforeSwitchToRead);
  useLayoutEffect(() => {
    viewModeOverrideRef.current = viewModeOverride;
    onBeforeSwitchToReadRef.current = onBeforeSwitchToRead;
  }, [onBeforeSwitchToRead, viewModeOverride]);

  useScopedFindShortcut({
    scope: "primary",
    enabled: Boolean(doc && !(doc.kind === DOCUMENT_KINDS.byKey.Outline && doc.dailyDate)),
    overlayOwnerId,
    onOpen: () => setFindOpen(true),
  });

  const kindSpec = doc ? DOCUMENT_KIND_UI_REGISTRY[doc.kind].capabilities : null;
  const canToggleEditMode = Boolean(
    doc && kindSpec?.supportsDirectMarkdownEdit && !isReadOnly && !(isDraftRoute && !effectiveDocumentId),
  );
  const handleToggleEditShortcut = useCallback(
    (event: KeyboardEvent) => {
      if (!kindSpec) return;
      event.preventDefault();
      const currentlyEditing =
        viewModeOverrideRef.current !== null ? viewModeOverrideRef.current === WEB_DOC_VIEW_MODES.byKey.Edit : kindSpec.supportsYjs;
      if (currentlyEditing) onBeforeSwitchToReadRef.current?.();
      setViewModeOverride(currentlyEditing ? "read" : "edit");
    },
    [kindSpec, setViewModeOverride],
  );

  const appHotkeys = useAppHotkeys();
  const toggleHotkey =
    overlayOwnerId === "side-peek-drawer"
      ? appHotkeys["editor-toggle-peek"]
      : appHotkeys["editor-toggle"];

  useInkadeHotkey(toggleHotkey, handleToggleEditShortcut, {
    enabled: canToggleEditMode,
    guardMode: "editable",
    ignoreWhenOverlayOpen: true,
    overlayOwnerId,
    ignoreDefaultPrevented: true,
    shouldHandle: (event) => !event.metaKey && !event.ctrlKey && !event.altKey,
  });
}
