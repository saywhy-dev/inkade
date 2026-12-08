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
import { computeTomorrowMorningIso } from "./inbox-helpers.ts";

export interface InboxUndoState {
  readonly message: string;
  readonly tone: "default" | "success" | "warning" | "error";
  readonly onUndo?: (() => void | Promise<void>) | undefined;
}

/**
 * Local-first Inbox swipe triage mutations (`archive`, `moveToSpace`, `trash`)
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
      void triggerImpactHaptic(hapticsEnabled, "light");
      try {
        await patchDocMeta.mutateAsync({
          documentId: doc.id,
          triagePatch: { archived: true, markedUnread: false },
        });
        setUndoToast({
          message: t("mobile.inbox.archivedUndo"),
          tone: "success",
          onUndo: () => {
            setUndoToast(null);
            void patchDocMeta
              .mutateAsync({
                documentId: doc.id,
                triagePatch: { archived: false, markedUnread: prevUnread },
              })
              .catch(() => {
                void triggerOutcomeHaptic(hapticsEnabled, "error");
              });
          },
        });
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setUndoToast({
          message: t("document.actionFailed"),
          tone: "error",
        });
      }
    },
    [hapticsEnabled, patchDocMeta, t],
  );

  const moveToSpace = useCallback(
    async (doc: DocumentSummary, targetSpace: Space): Promise<void> => {
      const prevSpaceId = doc.spaceId;
      if (prevSpaceId === targetSpace.id) return;
      void triggerImpactHaptic(hapticsEnabled, "light");
      try {
        await patchDocMeta.mutateAsync({
          documentId: doc.id,
          spaceId: targetSpace.id,
        });
        setUndoToast({
          message: t("mobile.inbox.movedToSpace", { space: targetSpace.name }),
          tone: "success",
          onUndo: () => {
            setUndoToast(null);
            void patchDocMeta
              .mutateAsync({
                documentId: doc.id,
                spaceId: prevSpaceId,
              })
              .catch(() => {
                void triggerOutcomeHaptic(hapticsEnabled, "error");
              });
          },
        });
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setUndoToast({
          message: t("document.moveSpaceFailed"),
          tone: "error",
        });
      }
    },
    [hapticsEnabled, patchDocMeta, t],
  );

  const snoozeForLater = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      const prevSnoozedUntil = doc.triage?.snoozedUntil ?? null;
      const snoozedUntil = computeTomorrowMorningIso();
      void triggerImpactHaptic(hapticsEnabled, "light");
      try {
        await patchDocMeta.mutateAsync({
          documentId: doc.id,
          triagePatch: { snoozedUntil },
        });
        setUndoToast({
          message: t("inbox.snoozedToast", { until: t("inbox.snoozeTomorrowMorning") }),
          tone: "default",
          onUndo: () => {
            setUndoToast(null);
            void patchDocMeta
              .mutateAsync({
                documentId: doc.id,
                triagePatch: { snoozedUntil: prevSnoozedUntil },
              })
              .catch(() => {
                void triggerOutcomeHaptic(hapticsEnabled, "error");
              });
          },
        });
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setUndoToast({
          message: t("inbox.snoozeFailed"),
          tone: "error",
        });
      }
    },
    [hapticsEnabled, patchDocMeta, t],
  );

  const trashDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
      void triggerImpactHaptic(hapticsEnabled, "medium");
      try {
        await trashRestore.mutateAsync({ documentId: doc.id, action: "trash" });
        setUndoToast({
          message: t("document.trashedToast", { title }),
          tone: "warning",
          onUndo: () => {
            setUndoToast(null);
            void trashRestore
              .mutateAsync({ documentId: doc.id, action: "restore" })
              .catch(() => {
                void triggerOutcomeHaptic(hapticsEnabled, "error");
              });
          },
        });
      } catch {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        setUndoToast({
          message: t("document.trashFailed"),
          tone: "error",
        });
      }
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
