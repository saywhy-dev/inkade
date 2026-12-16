import {
  resolveDocumentDisplayTitle,
  type DocumentSummary,
  type Space,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useLocalFirstPatchDocumentMeta,
  useLocalFirstTrashRestoreDocument,
} from "@inkade/sdk/react";
import { useCallback } from "react";
import { triggerImpactHaptic, triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore, type MobileToastTone } from "../../store/app-store.ts";
import { computeTomorrowMorningIso, getDocumentInboxSnoozedUntil } from "./inbox-helpers.ts";

type ShowToastFn = ReturnType<typeof useAppStore.getState>["showToast"];

interface UndoableActionSpec {
  readonly haptic: "light" | "medium";
  readonly execute: () => Promise<unknown>;
  readonly undo: () => Promise<unknown>;
  readonly successMessage: string;
  readonly successTone: MobileToastTone;
  readonly errorMessage: string;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void | Promise<void>) | undefined;
}

async function runUndoableInboxAction(
  spec: UndoableActionSpec,
  hapticsEnabled: boolean,
  showToast: ShowToastFn,
): Promise<void> {
  void triggerImpactHaptic(hapticsEnabled, spec.haptic);
  try {
    await spec.execute();
    showToast(
      {
        message: spec.successMessage,
        tone: spec.successTone,
        haptic: "none",
        actionLabel: spec.actionLabel,
        onAction: spec.onAction,
        onUndo: () => {
          void spec.undo().catch(() => {
            void triggerOutcomeHaptic(hapticsEnabled, "error");
          });
        },
      },
      5000,
    );
  } catch {
    void triggerOutcomeHaptic(hapticsEnabled, "error");
    showToast({ message: spec.errorMessage, tone: "error" });
  }
}

export interface UseMobileInboxActionsOptions {
  readonly onOpenArchiveNote?: ((doc: DocumentSummary) => void) | undefined;
}

/**
 * Local-first Inbox swipe triage mutations (`archive`, `snoozeForLater`, `moveToSpace`, `trash`)
 * with tactile haptics, 5-second working Undo actions, and optional archive retention memo.
 */
export function useMobileInboxActions(options?: UseMobileInboxActionsOptions) {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const patchDocMeta = useLocalFirstPatchDocumentMeta();
  const trashRestore = useLocalFirstTrashRestoreDocument();
  const onOpenArchiveNote = options?.onOpenArchiveNote;

  const archiveDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      const prevArchived = doc.triage?.archived ?? false;
      await runUndoableInboxAction(
        {
          haptic: "light",
          execute: () =>
            patchDocMeta.mutateAsync({
              documentId: doc.id,
              triagePatch: { archived: true },
            }),
          undo: () =>
            patchDocMeta.mutateAsync({
              documentId: doc.id,
              triagePatch: { archived: prevArchived },
            }),
          successMessage: t("mobile.inbox.archivedUndo"),
          successTone: "success",
          errorMessage: t("document.actionFailed"),
          actionLabel: onOpenArchiveNote ? t("inbox.archiveLeaveNoteAction") : undefined,
          onAction: onOpenArchiveNote ? () => onOpenArchiveNote(doc) : undefined,
        },
        hapticsEnabled,
        showToast,
      );
    },
    [hapticsEnabled, onOpenArchiveNote, patchDocMeta, showToast, t],
  );

  const moveToSpace = useCallback(
    async (doc: DocumentSummary, targetSpace: Space): Promise<void> => {
      const prevSpaceId = doc.spaceId;
      const prevArchived = doc.triage?.archived ?? false;
      if (targetSpace.archivedAt !== null) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: t("inbox.moveTargetInvalid"), tone: "error" });
        return;
      }
      if (prevSpaceId === targetSpace.id && prevArchived) return;
      await runUndoableInboxAction(
        {
          haptic: "light",
          execute: () =>
            patchDocMeta.mutateAsync({
              documentId: doc.id,
              spaceId: targetSpace.id,
              triagePatch: { archived: true },
            }),
          undo: () =>
            patchDocMeta.mutateAsync({
              documentId: doc.id,
              spaceId: prevSpaceId,
              triagePatch: { archived: prevArchived },
            }),
          successMessage: t("mobile.inbox.movedToSpace", { space: targetSpace.name }),
          successTone: "success",
          errorMessage: t("document.moveSpaceFailed"),
        },
        hapticsEnabled,
        showToast,
      );
    },
    [hapticsEnabled, patchDocMeta, showToast, t],
  );

  const snoozeForLater = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      const prevSnoozedUntil = getDocumentInboxSnoozedUntil(doc);
      const snoozedUntil = computeTomorrowMorningIso();
      await runUndoableInboxAction(
        {
          haptic: "light",
          execute: () =>
            patchDocMeta.mutateAsync({ documentId: doc.id, triagePatch: { snoozedUntil } }),
          undo: () =>
            patchDocMeta.mutateAsync({
              documentId: doc.id,
              triagePatch: { snoozedUntil: prevSnoozedUntil },
            }),
          successMessage: t("inbox.snoozedToast", { until: t("inbox.snoozeTomorrowMorning") }),
          successTone: "default",
          errorMessage: t("inbox.snoozeFailed"),
        },
        hapticsEnabled,
        showToast,
      );
    },
    [hapticsEnabled, patchDocMeta, showToast, t],
  );

  const trashDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
      await runUndoableInboxAction(
        {
          haptic: "medium",
          execute: () => trashRestore.mutateAsync({ documentId: doc.id, action: "trash" }),
          undo: () => trashRestore.mutateAsync({ documentId: doc.id, action: "restore" }),
          successMessage: t("document.trashedToast", { title }),
          successTone: "warning",
          errorMessage: t("document.trashFailed"),
        },
        hapticsEnabled,
        showToast,
      );
    },
    [hapticsEnabled, showToast, t, trashRestore],
  );

  const saveArchiveNote = useCallback(
    async (doc: DocumentSummary, noteMarkdown: string | null): Promise<boolean> => {
      try {
        await patchDocMeta.mutateAsync({
          documentId: doc.id,
          triagePatch: { noteMarkdown },
        });
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("document.saved"), tone: "success", haptic: "none" });
        return true;
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: t("document.actionFailed"), tone: "error" });
        return false;
      }
    },
    [hapticsEnabled, patchDocMeta, showToast, t],
  );

  return {
    archiveDoc,
    snoozeForLater,
    moveToSpace,
    trashDoc,
    saveArchiveNote,
  };
}
