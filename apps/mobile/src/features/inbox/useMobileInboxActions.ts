import {
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type AuditBatchId,
  type DocumentSummary,
  type Space,
  type ThreadBindingId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useApproveThreadBindingMutation,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstTrashRestoreDocument,
  useRollbackAuditBatchMutation,
  useUndoThreadApprovalMutation,
} from "@inkade/sdk/react";
import { useCallback } from "react";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerImpactHaptic, triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore, type MobileToastTone } from "../../store/app-store.ts";
import { useThreadBindingLifecycleActions } from "../threads/useThreadBindingLifecycleActions.ts";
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

const MOBILE_INBOX_UNDO_DURATION_MS = 5000;

async function runUndoableInboxAction(
  spec: UndoableActionSpec,
  hapticsEnabled: boolean,
  showToast: ShowToastFn,
): Promise<boolean> {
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
      MOBILE_INBOX_UNDO_DURATION_MS,
    );
    return true;
  } catch {
    void triggerOutcomeHaptic(hapticsEnabled, "error");
    showToast({ message: spec.errorMessage, tone: "error" });
    return false;
  }
}

export interface UseMobileInboxActionsOptions {
  readonly onOpenArchiveNote?: ((doc: DocumentSummary) => void) | undefined;
  readonly onApprovalChanged?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onApprovalUndone?: ((bindingId: ThreadBindingId) => void) | undefined;
}

/**
 * Local-first Inbox triage mutations (`archive`, `snoozeForLater`, `unsnooze`, `moveToSpace`,
 * `trash`), inline ADE approval/retry/archive actions, and digest `undoBatch` — all with tactile
 * haptics and a 5-second working Undo toast.
 */
export function useMobileInboxActions(options?: UseMobileInboxActionsOptions) {
  const { t } = useInkadeTranslation();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const patchDocMeta = useLocalFirstPatchDocumentMeta();
  const trashRestore = useLocalFirstTrashRestoreDocument();
  const approveBindingMutation = useApproveThreadBindingMutation();
  const undoApprovalMutation = useUndoThreadApprovalMutation();
  const rollbackBatchMutation = useRollbackAuditBatchMutation();
  const threadLifecycle = useThreadBindingLifecycleActions();
  const onOpenArchiveNote = options?.onOpenArchiveNote;
  const onApprovalChanged = options?.onApprovalChanged;
  const onApprovalUndone = options?.onApprovalUndone;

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
      const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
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
          successMessage: t("mobile.inbox.snoozedToast", { title }),
          successTone: "default",
          errorMessage: t("inbox.snoozeFailed"),
        },
        hapticsEnabled,
        showToast,
      );
    },
    [hapticsEnabled, patchDocMeta, showToast, t],
  );

  const unsnoozeDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      const prevSnoozedUntil = getDocumentInboxSnoozedUntil(doc);
      await runUndoableInboxAction(
        {
          haptic: "light",
          execute: () =>
            patchDocMeta.mutateAsync({ documentId: doc.id, triagePatch: { snoozedUntil: null } }),
          undo: () =>
            patchDocMeta.mutateAsync({
              documentId: doc.id,
              triagePatch: { snoozedUntil: prevSnoozedUntil },
            }),
          successMessage: t("inbox.wokenToast"),
          successTone: "success",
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

  const decideBindingApproval = useCallback(
    async (binding: AdeThreadBinding, decision: "approved" | "denied"): Promise<void> => {
      const approval = binding.pendingApproval;
      if (!approval) return;
      const successMessage = t(
        decision === "approved" ? "mobile.threads.approvalApplied" : "mobile.threads.approvalRejected",
      );
      const decided = await runUndoableInboxAction(
        {
          haptic: "light",
          execute: () =>
            approveBindingMutation.mutateAsync({
              bindingId: binding.id,
              input: { approvalId: approval.id, decision },
            }),
          undo: () => undoApprovalMutation.mutateAsync(binding),
          successMessage,
          successTone: decision === "approved" ? "success" : "warning",
          errorMessage: t("agentControl.approvalFailedToast"),
        },
        hapticsEnabled,
        showToast,
      );
      if (decided) onApprovalChanged?.(binding.id);
    },
    [
      approveBindingMutation,
      hapticsEnabled,
      onApprovalChanged,
      showToast,
      t,
      undoApprovalMutation,
    ],
  );

  const approveBinding = useCallback(
    (binding: AdeThreadBinding): Promise<void> => decideBindingApproval(binding, "approved"),
    [decideBindingApproval],
  );

  const rejectBinding = useCallback(
    (binding: AdeThreadBinding): Promise<void> => decideBindingApproval(binding, "denied"),
    [decideBindingApproval],
  );

  const undoBindingApproval = useCallback(
    async (binding: AdeThreadBinding): Promise<void> => {
      try {
        await undoApprovalMutation.mutateAsync(binding);
        void triggerOutcomeHaptic(hapticsEnabled, "success");
        showToast({ message: t("agentControl.approvalUndoToast"), tone: "success" });
        onApprovalUndone?.(binding.id);
      } catch (error) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: formatErrorMessage(error, t), tone: "error" });
      }
    },
    [hapticsEnabled, onApprovalUndone, showToast, t, undoApprovalMutation],
  );

  const retryBinding = useCallback(
    (binding: AdeThreadBinding): Promise<void> => threadLifecycle.retryBinding(binding.id),
    [threadLifecycle],
  );

  const archiveBinding = useCallback(
    (binding: AdeThreadBinding): Promise<void> => threadLifecycle.archiveBinding(binding.id),
    [threadLifecycle],
  );

  const undoDigestBatch = useCallback(
    async (batchId: AuditBatchId, options?: { readonly force?: boolean | undefined }): Promise<void> => {
      const runRollback = async (force: boolean): Promise<void> => {
        try {
          const result = await rollbackBatchMutation.mutateAsync({
            batchId,
            input: force ? { force: true } : undefined,
          });
          if (result.conflicts.length > 0 && !force) {
            showToast({
              message: t("inbox.undoBatchConflictTitle"),
              tone: "warning",
              actionLabel: t("inbox.undoBatchForceConfirm"),
              onAction: () => {
                void runRollback(true);
              },
            });
            return;
          }
          void triggerOutcomeHaptic(hapticsEnabled, "success");
          showToast({
            message: t("inbox.undoBatchSuccess", { count: result.rolledBackCount }),
            tone: "success",
            haptic: "none",
          });
        } catch (error) {
          void triggerOutcomeHaptic(hapticsEnabled, "error");
          showToast({ message: formatErrorMessage(error, t), tone: "error" });
        }
      };
      await runRollback(options?.force ?? false);
    },
    [hapticsEnabled, rollbackBatchMutation, showToast, t],
  );

  return {
    archiveDoc,
    snoozeForLater,
    unsnoozeDoc,
    moveToSpace,
    trashDoc,
    saveArchiveNote,
    approveBinding,
    rejectBinding,
    undoBindingApproval,
    retryBinding,
    archiveBinding,
    undoDigestBatch,
  };
}
