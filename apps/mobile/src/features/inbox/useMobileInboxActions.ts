import {
  AGENT_APPROVAL_DECISIONS,
  resolveDocumentDisplayTitle,
  type AdeThreadBinding,
  type AgentApprovalDecision,
  type AuditBatchId,
  type DocumentSummary,
  type Space,
  type ThreadBindingId,
  SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useApproveThreadBindingMutation,
  useLocalFirstPatchDocumentMeta,
  useLocalFirstTrashRestoreDocument,
  useRollbackAuditBatchMutation,
  useUndoThreadApprovalMutation,
} from "@inkade/client-runtime";
import { useCallback } from "react";
import { formatErrorMessage } from "../../lib/errors.ts";
import { triggerImpactHaptic, triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { useAppStore, type MobileToastTone } from "../../store/app-store.ts";
import { useThreadBindingLifecycleActions } from "../../components/threads/useThreadBindingLifecycleActions.ts";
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

type PatchDocMetaHook = ReturnType<typeof useLocalFirstPatchDocumentMeta>;
type PatchDocMetaPayload = Omit<
  Parameters<PatchDocMetaHook["mutateAsync"]>[0],
  "documentId" | "expectedVersion" | "followUpMutationId"
>;

async function executeUndoableMetaPatch(params: {
  readonly doc: DocumentSummary;
  readonly patch: PatchDocMetaPayload;
  readonly undoPatch: PatchDocMetaPayload;
  readonly patchDocMeta: PatchDocMetaHook;
  readonly hapticsEnabled: boolean;
  readonly showToast: ShowToastFn;
  readonly successMessage: string;
  readonly successTone: MobileToastTone;
  readonly errorMessage: string;
  readonly actionLabel?: string | undefined;
  readonly onAction?: (() => void | Promise<void>) | undefined;
}): Promise<void> {
  let nextExpectedVersion = params.doc.version;
  let followUpMutationId: string | null = null;
  await runUndoableInboxAction(
    {
      haptic: "light",
      execute: async () => {
        const res = await params.patchDocMeta.mutateAsync({
          documentId: params.doc.id,
          ...params.patch,
          expectedVersion: params.doc.version,
        });
        nextExpectedVersion = res.document?.version ?? params.doc.version;
        followUpMutationId = res.mutationId;
      },
      undo: () =>
        params.patchDocMeta.mutateAsync({
          documentId: params.doc.id,
          ...params.undoPatch,
          expectedVersion: nextExpectedVersion,
          followUpMutationId,
        }),
      successMessage: params.successMessage,
      successTone: params.successTone,
      errorMessage: params.errorMessage,
      actionLabel: params.actionLabel,
      onAction: params.onAction,
    },
    params.hapticsEnabled,
    params.showToast,
  );
}

export interface UseMobileInboxActionsOptions {
  readonly isOperatorReadOnly?: boolean | undefined;
  readonly onOpenArchiveNote?: ((doc: DocumentSummary) => void) | undefined;
  readonly onApprovalChanged?: ((bindingId: ThreadBindingId) => void) | undefined;
  readonly onApprovalUndone?: ((bindingId: ThreadBindingId) => void) | undefined;
}

/**
 * Local-first Inbox triage mutations (`archive`, `snoozeForLater`, `unsnooze`, `moveToSpace`,
 * `trash`), inline ADE approval/adjust/cancel/retry/remove actions, and digest `undoBatch` — all
 * with fail-closed operator write gating, tactile haptics, and a 5-second working Undo toast.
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
  const isOperatorReadOnly = Boolean(options?.isOperatorReadOnly);
  const onOpenArchiveNote = options?.onOpenArchiveNote;
  const onApprovalChanged = options?.onApprovalChanged;
  const onApprovalUndone = options?.onApprovalUndone;

  const archiveDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      if (isOperatorReadOnly) return;
      const prevArchived = doc.triage?.archived ?? false;
      await executeUndoableMetaPatch({
        doc,
        patch: { triagePatch: { archived: true } },
        undoPatch: { triagePatch: { archived: prevArchived } },
        patchDocMeta,
        hapticsEnabled,
        showToast,
        successMessage: t("mobile.inbox.archivedUndo"),
        successTone: "success",
        errorMessage: t("document.actionFailed"),
        actionLabel: onOpenArchiveNote ? t("inbox.archiveLeaveNoteAction") : undefined,
        onAction: onOpenArchiveNote ? () => onOpenArchiveNote(doc) : undefined,
      });
    },
    [hapticsEnabled, isOperatorReadOnly, onOpenArchiveNote, patchDocMeta, showToast, t],
  );

  const moveToSpace = useCallback(
    async (doc: DocumentSummary, targetSpace: Space): Promise<void> => {
      if (isOperatorReadOnly) return;
      const prevSpaceId = doc.spaceId;
      const prevArchived = doc.triage?.archived ?? false;
      if (targetSpace.archivedAt !== null) {
        void triggerOutcomeHaptic(hapticsEnabled, "error");
        showToast({ message: t("inbox.moveTargetInvalid"), tone: "error" });
        return;
      }
      if (prevSpaceId === targetSpace.id && prevArchived) return;
      await executeUndoableMetaPatch({
        doc,
        patch: { spaceId: targetSpace.id, triagePatch: { archived: true } },
        undoPatch: { spaceId: prevSpaceId, triagePatch: { archived: prevArchived } },
        patchDocMeta,
        hapticsEnabled,
        showToast,
        successMessage: t("mobile.inbox.movedToSpace", { space: targetSpace.name }),
        successTone: "success",
        errorMessage: t("document.moveSpaceFailed"),
      });
    },
    [hapticsEnabled, isOperatorReadOnly, patchDocMeta, showToast, t],
  );

  const snoozeForLater = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      if (isOperatorReadOnly) return;
      const prevSnoozedUntil = getDocumentInboxSnoozedUntil(doc);
      const snoozedUntil = computeTomorrowMorningIso();
      const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
      await executeUndoableMetaPatch({
        doc,
        patch: { triagePatch: { snoozedUntil } },
        undoPatch: { triagePatch: { snoozedUntil: prevSnoozedUntil } },
        patchDocMeta,
        hapticsEnabled,
        showToast,
        successMessage: t("mobile.inbox.snoozedToast", { title }),
        successTone: "default",
        errorMessage: t("inbox.snoozeFailed"),
      });
    },
    [hapticsEnabled, isOperatorReadOnly, patchDocMeta, showToast, t],
  );

  const unsnoozeDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      if (isOperatorReadOnly) return;
      const prevSnoozedUntil = getDocumentInboxSnoozedUntil(doc);
      await executeUndoableMetaPatch({
        doc,
        patch: { triagePatch: { snoozedUntil: null } },
        undoPatch: { triagePatch: { snoozedUntil: prevSnoozedUntil } },
        patchDocMeta,
        hapticsEnabled,
        showToast,
        successMessage: t("inbox.wokenToast"),
        successTone: "success",
        errorMessage: t("inbox.snoozeFailed"),
      });
    },
    [hapticsEnabled, isOperatorReadOnly, patchDocMeta, showToast, t],
  );

  const trashDoc = useCallback(
    async (doc: DocumentSummary): Promise<void> => {
      if (isOperatorReadOnly) return;
      const title = resolveDocumentDisplayTitle(doc, t("document.untitledPlaceholder"));
      await runUndoableInboxAction(
        {
          haptic: "medium",
          execute: () => trashRestore.mutateAsync({ documentId: doc.id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Trash }),
          undo: () => trashRestore.mutateAsync({ documentId: doc.id, action: SYNC_LIFECYCLE_TRANSITIONS.byKey.Restore }),
          successMessage: t("document.trashedToast", { title }),
          successTone: "warning",
          errorMessage: t("document.trashFailed"),
        },
        hapticsEnabled,
        showToast,
      );
    },
    [hapticsEnabled, isOperatorReadOnly, showToast, t, trashRestore],
  );

  const saveArchiveNote = useCallback(
    async (doc: DocumentSummary, noteMarkdown: string | null): Promise<boolean> => {
      if (isOperatorReadOnly) return false;
      try {
        await patchDocMeta.mutateAsync({
          documentId: doc.id,
          triagePatch: { noteMarkdown },
          expectedVersion: doc.version,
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
    [hapticsEnabled, isOperatorReadOnly, patchDocMeta, showToast, t],
  );

  const decideBindingApproval = useCallback(
    async (
      binding: AdeThreadBinding,
      decision: AgentApprovalDecision,
      note?: string,
    ): Promise<void> => {
      if (isOperatorReadOnly) return;
      const approval = binding.pendingApproval;
      if (!approval) return;
      if (approval.expiresAt && Date.parse(approval.expiresAt) <= Date.now()) {
        void triggerOutcomeHaptic(hapticsEnabled, "warning");
        showToast({ message: t("agentControl.approvalExpired"), tone: "warning" });
        return;
      }
      const trimmedNote = note?.trim();
      if (decision === AGENT_APPROVAL_DECISIONS.byKey.Adjusted && !trimmedNote) return;

      let successKey:
        | "mobile.threads.approvalApplied"
        | "agentControl.resolvedAdjusted"
        | "mobile.threads.approvalRejected" = "mobile.threads.approvalApplied";
      if (decision === AGENT_APPROVAL_DECISIONS.byKey.Adjusted) successKey = "agentControl.resolvedAdjusted";
      else if (decision === AGENT_APPROVAL_DECISIONS.byKey.Denied) successKey = "mobile.threads.approvalRejected";
      const successMessage = t(successKey);

      const decided = await runUndoableInboxAction(
        {
          haptic: "light",
          execute: () =>
            approveBindingMutation.mutateAsync({
              bindingId: binding.id,
              input: {
                approvalId: approval.id,
                decision,
                ...(trimmedNote ? { note: trimmedNote } : {}),
              },
            }),
          undo: () => undoApprovalMutation.mutateAsync(binding),
          successMessage,
          successTone: decision === AGENT_APPROVAL_DECISIONS.byKey.Denied ? "warning" : "success",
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
      isOperatorReadOnly,
      onApprovalChanged,
      showToast,
      t,
      undoApprovalMutation,
    ],
  );

  const approveBinding = useCallback(
    (binding: AdeThreadBinding, note?: string): Promise<void> =>
      decideBindingApproval(binding, "approved", note),
    [decideBindingApproval],
  );

  const adjustBinding = useCallback(
    (binding: AdeThreadBinding, note: string): Promise<void> =>
      decideBindingApproval(binding, "adjusted", note),
    [decideBindingApproval],
  );

  const rejectBinding = useCallback(
    (binding: AdeThreadBinding): Promise<void> => decideBindingApproval(binding, "denied"),
    [decideBindingApproval],
  );

  const undoBindingApproval = useCallback(
    async (binding: AdeThreadBinding): Promise<void> => {
      if (isOperatorReadOnly) return;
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
    [hapticsEnabled, isOperatorReadOnly, onApprovalUndone, showToast, t, undoApprovalMutation],
  );

  const retryBinding = useCallback(
    async (binding: AdeThreadBinding): Promise<void> => {
      if (isOperatorReadOnly) return;
      await threadLifecycle.retryBinding(binding.id);
    },
    [isOperatorReadOnly, threadLifecycle],
  );

  const archiveBinding = useCallback(
    async (binding: AdeThreadBinding): Promise<void> => {
      if (isOperatorReadOnly) return;
      await threadLifecycle.archiveBinding(binding.id);
    },
    [isOperatorReadOnly, threadLifecycle],
  );

  const cancelBinding = useCallback(
    async (binding: AdeThreadBinding): Promise<void> => {
      if (isOperatorReadOnly) return;
      await threadLifecycle.cancelBinding(binding.id);
    },
    [isOperatorReadOnly, threadLifecycle],
  );

  const undoDigestBatch = useCallback(
    async (batchId: AuditBatchId, options?: { readonly force?: boolean | undefined }): Promise<void> => {
      if (isOperatorReadOnly) return;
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
    [hapticsEnabled, isOperatorReadOnly, rollbackBatchMutation, showToast, t],
  );

  return {
    archiveDoc,
    snoozeForLater,
    unsnoozeDoc,
    moveToSpace,
    trashDoc,
    saveArchiveNote,
    approveBinding,
    adjustBinding,
    rejectBinding,
    undoBindingApproval,
    retryBinding,
    archiveBinding,
    cancelBinding,
    undoDigestBatch,
  };
}
