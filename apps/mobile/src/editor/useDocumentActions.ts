import {
  asDocumentId,
  isSafeExternalUrl,
  type DocumentRecord,
  type DocumentSummary,
  type EntityCommentId,
  type EntityCommentRecord,
  type MobileSelectionIntent,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeInvalidations } from "@inkade/sdk";
import {
  useLocalFirstEntityCommentMutations,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstTrashRestoreDocument,
} from "@inkade/sdk/react";
import { useQueryClient } from "@tanstack/react-query";
import * as Clipboard from "expo-clipboard";
import { router } from "expo-router";
import { useCallback, useRef, useState } from "react";
import { Linking } from "react-native";
import { triggerOutcomeHaptic, triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { findMobileWorkspaceDocByTarget } from "./editor-canvas-mappers.ts";
import { formatMobileWikilinkTarget } from "./document-wikilink-target.ts";

export interface UseDocumentActionsParams {
  readonly document: DocumentRecord | undefined;
  readonly displayTitle: string;
  readonly workspaceDocs: readonly DocumentSummary[];
  readonly onNavigateBack: () => void;
}

function useDocumentMetaAndTrashActions({
  document,
  displayTitle,
  onNavigateBack,
}: Pick<UseDocumentActionsParams, "document" | "displayTitle" | "onNavigateBack">) {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [trashToastMessage, setTrashToastMessage] = useState<string | null>(null);
  const trashedPendingExitRef = useRef(false);

  const patchMetaMutation = useLocalFirstPatchDocumentMeta();
  const trashRestoreMutation = useLocalFirstTrashRestoreDocument();

  const handleChangeSpace = useCallback(
    async (spaceId: SpaceId): Promise<void> => {
      if (!document) return;
      try {
        await patchMetaMutation.mutateAsync({ documentId: document.id, spaceId });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("document.movedSpace"), tone: "success" });
      } catch {
        showToast({ message: t("document.moveSpaceFailed"), tone: "error" });
      }
    },
    [document, hapticsEnabled, patchMetaMutation, showToast, t],
  );

  const handleTogglePin = useCallback(async (): Promise<void> => {
    if (!document) return;
    const nextPinned = !document.pinned;
    try {
      await patchMetaMutation.mutateAsync({ documentId: document.id, pinned: nextPinned });
      void triggerOutcomeHaptic(hapticsEnabled, "success");
      showToast({
        message: nextPinned ? t("document.pinnedToast") : t("document.unpinnedToast"),
        tone: "success",
      });
    } catch {
      showToast({ message: t("document.pinFailed"), tone: "error" });
    }
  }, [document, hapticsEnabled, patchMetaMutation, showToast, t]);

  const handleTrashDocument = useCallback(async (): Promise<void> => {
    if (!document) return;
    try {
      await trashRestoreMutation.mutateAsync({ documentId: document.id, action: "trash" });
      trashedPendingExitRef.current = true;
      setTrashToastMessage(t("document.trashedToast", { title: displayTitle }));
    } catch {
      showToast({ message: t("document.trashFailed"), tone: "error" });
    }
  }, [displayTitle, document, showToast, t, trashRestoreMutation]);

  const handleUndoTrash = useCallback(async (): Promise<void> => {
    if (!document) return;
    trashedPendingExitRef.current = false;
    setTrashToastMessage(null);
    try {
      await trashRestoreMutation.mutateAsync({ documentId: document.id, action: "restore" });
      showToast({ message: t("document.restoredToast"), tone: "success" });
    } catch {
      showToast({ message: t("common.undoFailed"), tone: "error" });
    }
  }, [document, showToast, t, trashRestoreMutation]);

  const handleDismissTrashToast = useCallback((): void => {
    setTrashToastMessage(null);
    if (trashedPendingExitRef.current) {
      trashedPendingExitRef.current = false;
      onNavigateBack();
    }
  }, [onNavigateBack]);

  return {
    trashToastMessage,
    handleChangeSpace,
    handleTogglePin,
    handleTrashDocument,
    handleUndoTrash,
    handleDismissTrashToast,
  };
}

function useDocumentSelectionAndCommentActions(
  document: DocumentRecord | undefined,
  displayTitle: string,
) {
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const commentMutations = useLocalFirstEntityCommentMutations();

  const handleDispatchSelection = useCallback(
    (payload: {
      readonly documentId: string;
      readonly quote: string;
      readonly intent?: MobileSelectionIntent | undefined;
    }): void => {
      const cleanQuote = payload.quote.trim();
      if (!cleanQuote) return;

      if (payload.intent === "highlight") {
        const targetDocId = asDocumentId(payload.documentId);
        commentMutations.create.mutate(
          {
            ...(document ? { spaceId: document.spaceId } : {}),
            input: {
              targetType: "document",
              targetId: targetDocId,
              anchorKind: "text_quote",
              color: "amber",
              anchor: { quote: cleanQuote },
              bodyMarkdown: "",
            },
          },
          {
            onSuccess: () => {
              void Promise.all(
                inkadeInvalidations.entityCommentChanged(queryClient, {
                  targetType: "document",
                  targetId: targetDocId,
                }),
              );
              void triggerOutcomeHaptic(hapticsEnabled, "success");
              showToast({ message: t("document.highlightCreated"), tone: "success" });
            },
            onError: () => showToast({ message: t("document.highlightFailed"), tone: "error" }),
          },
        );
        return;
      }

      void triggerSelectionHaptic(hapticsEnabled);
      const backlink = document
        ? formatMobileWikilinkTarget(document, t("common.untitled"))
        : displayTitle;
      router.push({
        pathname: "/capture",
        params: {
          target: "inbox",
          title: displayTitle,
          text: `> ${cleanQuote}\n\n${backlink}`,
        },
      });
    },
    [commentMutations.create, displayTitle, document, hapticsEnabled, queryClient, showToast, t],
  );

  const handleToggleResolveComment = useCallback(
    (comment: EntityCommentRecord): void => {
      if (!document) return;
      const nextStatus = comment.status === "resolved" ? "open" : "resolved";
      commentMutations.update.mutate(
        { commentId: comment.id, patch: { status: nextStatus }, baseVersion: comment.version },
        {
          onSuccess: () =>
            showToast({
              message:
                nextStatus === "resolved"
                  ? t("document.threadResolved")
                  : t("document.threadReopened"),
              tone: "success",
            }),
          onError: () => showToast({ message: t("document.highlightFailed"), tone: "error" }),
        },
      );
    },
    [commentMutations.update, document, showToast, t],
  );

  const handleDeleteComment = useCallback(
    (commentId: EntityCommentId): void => {
      if (!document) return;
      commentMutations.remove.mutate(
        { commentId, targetType: "document", targetId: document.id },
        {
          onSuccess: () => showToast({ message: t("document.highlightDeleted"), tone: "success" }),
          onError: () => showToast({ message: t("document.highlightFailed"), tone: "error" }),
        },
      );
    },
    [commentMutations.remove, document, showToast, t],
  );

  return { handleDispatchSelection, handleToggleResolveComment, handleDeleteComment };
}

/**
 * Manages wikilink navigation, external/ADE links, clipboard copy, selection highlight/capture
 * dispatch, space/pin/trash mutations, and embedded library view jumps.
 */
export function useDocumentActions({
  document,
  displayTitle,
  workspaceDocs,
  onNavigateBack,
}: UseDocumentActionsParams) {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const metaActions = useDocumentMetaAndTrashActions({ document, displayTitle, onNavigateBack });
  const commentActions = useDocumentSelectionAndCommentActions(document, displayTitle);

  const handleNavigateWikilink = useCallback(
    (target: string): void => {
      const matched = findMobileWorkspaceDocByTarget(workspaceDocs, target);
      if (matched) {
        void triggerSelectionHaptic(hapticsEnabled);
        router.push(`/doc/${encodeURIComponent(matched.id)}`);
        return;
      }
      showToast({ message: t("document.referencedDocNotFound", { target }), tone: "warning" });
    },
    [hapticsEnabled, showToast, t, workspaceDocs],
  );

  const handleOpenExternalUrl = useCallback((url: string): void => {
    if (!isSafeExternalUrl(url)) return;
    void Linking.openURL(url).catch(() => {
      /* External URL handler unavailable on device. */
    });
  }, []);

  const handleOpenAdeBinding = useCallback(
    (payload: { readonly bindingId: string; readonly deepLink?: string | null | undefined }): void => {
      if (payload.deepLink && isSafeExternalUrl(payload.deepLink)) {
        void Linking.openURL(payload.deepLink).catch(() => {
          /* Best-effort external ADE deep link open. */
        });
      }
    },
    [],
  );

  const handleCopyText = useCallback(
    (text: string): void => {
      void Clipboard.setStringAsync(text)
        .then(() => {
          void triggerSelectionHaptic(hapticsEnabled);
          showToast({ message: t("common.copied"), tone: "success" });
        })
        .catch(() => showToast({ message: t("document.actionFailed"), tone: "error" }));
    },
    [hapticsEnabled, showToast, t],
  );

  const handleOpenLibraryView = useCallback(
    (payload: {
      readonly viewId?: string | undefined;
      readonly spaceId?: string | undefined;
      readonly query?: string | undefined;
    }): void => {
      void triggerSelectionHaptic(hapticsEnabled);
      const params: Record<string, string> = {};
      if (payload.spaceId?.trim()) params.spaceId = payload.spaceId.trim();
      if (payload.viewId?.trim()) params.view = payload.viewId.trim();
      if (payload.query?.trim()) params.query = payload.query.trim();
      router.push({
        pathname: "/(tabs)/library",
        ...(Object.keys(params).length > 0 ? { params } : {}),
      });
    },
    [hapticsEnabled],
  );

  return {
    ...metaActions,
    ...commentActions,
    handleNavigateWikilink,
    handleOpenExternalUrl,
    handleOpenAdeBinding,
    handleCopyText,
    handleOpenLibraryView,
  };
}
