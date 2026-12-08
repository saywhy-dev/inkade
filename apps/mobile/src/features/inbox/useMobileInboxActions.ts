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
import { useCallback, useState } from "react";
import { triggerImpactHaptic, triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { computeTomorrowMorningIso, getDocumentInboxSnoozedUntil } from "./inbox-helpers.ts";

export interface InboxUndoState {
  readonly message: string;
  readonly tone: "default" | "success" | "warning" | "error";
  readonly onUndo?: (() => void | Promise<void>) | undefined;
}

interface UndoableActionSpec {
  readonly haptic: "light" | "medium";
  readonly execute: () => Promise<unknown>;
  readonly undo: () => Promise<unknown>;
  readonly successMessage: string;
  readonly successTone: InboxUndoState["tone"];
  readonly errorMessage: string;
}

async function runUndoableInboxAction(
  spec: UndoableActionSpec,
  hapticsEnabled: boolean,
  setUndoToast: (state: InboxUndoState | null) => void,
): Promise<void> {
  void triggerImpactHaptic(hapticsEnabled, spec.haptic);
  try {
    await spec.execute();
    setUndoToast({
      message: spec.successMessage,
      tone: spec.successTone,
      onUndo: () => {
        setUndoToast(null);
        void spec.undo().catch(() => {
          void triggerOutcomeHaptic(hapticsEnabled, "error");
        });
      },
    });
  } catch {
    void triggerOutcomeHaptic(hapticsEnabled, "error");
    setUndoToast({ message: spec.errorMessage, tone: "error" });
  }
}

/**
 * Local-first Inbox swipe triage mutations (`archive`, `snoozeForLater`, `moveToSpace`, `trash`)
 * with tactile haptics and 5-second working Undo actions.
 */
export function useMobileInboxActions() {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const patchDocMeta = useLocalFirstPatchDocumentMeta();
  const trashRestore = useLocalFirstTrashRestoreDocument();
  const [undoToast, setUndoToast] = useState<InboxUndoState | null>(null);

  const dismissUndoToast = useCallback(() => {
    setUndoToast(null);
  }, []);

  const archiveDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      const prevUnread = doc.triage?.markedUnread ?? doc.unreadAgentUpdate;
      await runUndoableInboxAction(
        {
          haptic: "light",
          execute: () =>
            patchDocMeta.mutateAsync({
              documentId: doc.id,
              triagePatch: { archived: true, markedUnread: false },
            }),
          undo: () =>
            patchDocMeta.mutateAsync({
              documentId: doc.id,
              triagePatch: { archived: false, markedUnread: prevUnread },
            }),
          successMessage: t("mobile.inbox.archivedUndo"),
          successTone: "success",
          errorMessage: t("document.actionFailed"),
        },
        hapticsEnabled,
        setUndoToast,
      );
    },
    [hapticsEnabled, patchDocMeta, t],
  );

  const moveToSpace = useCallback(
    async (doc: DocumentSummary, targetSpace: Space): Promise<void> => {
      const prevSpaceId = doc.spaceId;
      if (prevSpaceId === targetSpace.id) return;
      await runUndoableInboxAction(
        {
          haptic: "light",
          execute: () => patchDocMeta.mutateAsync({ documentId: doc.id, spaceId: targetSpace.id }),
          undo: () => patchDocMeta.mutateAsync({ documentId: doc.id, spaceId: prevSpaceId }),
          successMessage: t("mobile.inbox.movedToSpace", { space: targetSpace.name }),
          successTone: "success",
          errorMessage: t("document.moveSpaceFailed"),
        },
        hapticsEnabled,
        setUndoToast,
      );
    },
    [hapticsEnabled, patchDocMeta, t],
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
        setUndoToast,
      );
    },
    [hapticsEnabled, patchDocMeta, t],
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
        setUndoToast,
      );
    },
    [hapticsEnabled, t, trashRestore],
  );

  return {
    undoToast,
    dismissUndoToast,
    archiveDoc,
    snoozeForLater,
    moveToSpace,
    trashDoc,
  };
}
