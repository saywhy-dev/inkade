import {
  stripLeadingDuplicateTitle,
  type DocumentId,
  type DocumentRecord,
  type HighlightId,
  type OutlineNodeId,
} from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import type { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useRef } from "react";
import { tinykeys } from "tinykeys";
import { hasActiveOverlayInDom, isEditableEventTarget, isImeEvent } from "../../lib/shortcuts.ts";
import { DOCUMENT_KIND_UI_REGISTRY } from "../shell/document-kind-ui-registry.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { clearStoredEmergencyArticleDraft } from "../shell/unload-draft-persistence.ts";
import { useScopedFindShortcut } from "../shell/useScopedFindShortcut.ts";
import { clearConflictedEmergencyDraftMarker } from "./emergency-draft-markers.ts";
import type { DocumentConflictState } from "./useDocumentDetailMutations.ts";
import { useDocumentEditorViewState } from "./useDocumentEditorViewState.ts";
import { useDocumentHighlightFocusState } from "./useDocumentHighlightFocusState.ts";
import { useDocumentOverlayState } from "./useDocumentOverlayState.ts";
import { useDocumentReviewState } from "./useDocumentReviewState.ts";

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
  const editorView = useDocumentEditorViewState({ mode, isDraftRoute, activeDraftKey, workspaceScope });
  const highlightFocus = useDocumentHighlightFocusState({ focusNodeId, focusHighlightId });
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
  const { doc, conflict, workspaceScope, queryClient, t, latestDraftRef, pendingReviewHighlightIds, saveMutate, resolveHighlightMutate, setDraftMarkdown, setIsDirty, setConflict, setAutosaveStatus, setShowAgentDiff, setPendingReviewHighlightIds } = options;

  const acceptServerConflict = useCallback(() => {
    const serverDoc = conflict?.serverDoc;
    if (!serverDoc) return;
    const nextBody = stripLeadingDuplicateTitle(serverDoc.contentMarkdown, serverDoc.title);
    // Clear both persisted halves of the conflicted draft before repainting the server body:
    // recovery effects would otherwise reload the discarded draft and reopen the conflict UI.
    clearStoredEmergencyArticleDraft(workspaceScope, serverDoc.id);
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
    doc, effectiveDocumentId, isDraftRoute, isReadOnly, isDirty, hasConflict,
    showAgentDiff, silentAckDelayMs, silentMarkReadMutate, setQuietSessionDocKey,
    setFindOpen, setViewModeOverride,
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
