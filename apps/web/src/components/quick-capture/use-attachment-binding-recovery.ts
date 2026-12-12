import type { EntityRef, SpaceId } from "@inkade/core";
import type { InkadeClient } from "@inkade/sdk";
import type { LocalReplicaStore, SyncEngine } from "@inkade/sync-engine";
import type { QueryClient } from "@tanstack/react-query";
import { useCallback, useState } from "react";
import { uploadQuickCaptureAttachment } from "../../features/capture/quick-capture-core.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  bindQuickCaptureAttachments,
  type AttachmentBindOutcome,
  type PendingAttachmentRecovery,
  type ReadyComposerAttachment,
  type RecoverableAttachmentBinding,
} from "./quick-capture-types.ts";
import { reuploadAndRebindAttachments } from "./attachment-recovery.ts";

const EMPTY_OUTCOME: AttachmentBindOutcome = { boundLocalIds: [], failures: [] };

function toRecoverableBindings(
  readyAttachments: readonly ReadyComposerAttachment[],
  outcome: AttachmentBindOutcome,
): readonly RecoverableAttachmentBinding[] {
  const byLocalId = new Map(readyAttachments.map((item) => [item.localId, item]));
  return outcome.failures.map((failure) => {
    const ready = byLocalId.get(failure.localId);
    return {
      localId: failure.localId,
      attachmentId: ready?.attachmentId ?? failure.attachmentId,
      filename: ready?.filename ?? "attachment",
      mimeType: ready?.mimeType ?? "application/octet-stream",
      byteSize: ready?.byteSize ?? 0,
      downloadUrl: ready?.downloadUrl ?? "",
      insertedInline: ready?.insertedInline ?? false,
      requiresReupload: failure.requiresReupload,
    };
  });
}

export interface UseAttachmentBindingRecoveryParams {
  readonly client: Pick<InkadeClient, "entityAttachments" | "attachments">;
  readonly syncEngine: SyncEngine | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly queryClient: QueryClient;
  readonly getReadyAttachments: () => readonly ReadyComposerAttachment[];
  readonly getOriginalFile: (localId: string) => File | null;
  readonly onItemReuploaded: (localId: string, uploaded: ReadyComposerAttachment) => void;
  readonly onMissingOriginals: (localIds: readonly string[]) => void;
  /** Called after every binding reached its terminal state; clears the draft and closes the drawer. */
  readonly onRecovered: () => void;
}

/**
 * Owns the attachment binding lifecycle for QuickCapture: failed binds retain their local originals
 * and expose a one-click re-upload & bind recovery instead of silently dropping the bytes (P0-06).
 */
export function useAttachmentBindingRecovery(params: UseAttachmentBindingRecoveryParams) {
  const { t } = useInkadeTranslation();
  const [pendingBindRecovery, setPendingBindRecovery] = useState<PendingAttachmentRecovery | null>(null);
  const [rebindingAttachments, setRebindingAttachments] = useState(false);

  const bind = useCallback(
    (attachments: readonly ReadyComposerAttachment[], target: EntityRef, spaceId?: SpaceId) =>
      bindQuickCaptureAttachments(params.client, target, attachments, {
        syncEngine: params.syncEngine,
        replicaStore: params.replicaStore,
        queryClient: params.queryClient,
        spaceId,
      }),
    [params.client, params.queryClient, params.replicaStore, params.syncEngine],
  );

  const bindReadyAttachments = useCallback(
    async (
      target: EntityRef,
      readyAttachments?: readonly ReadyComposerAttachment[],
      spaceId?: SpaceId,
    ): Promise<AttachmentBindOutcome> => {
      const list = readyAttachments ?? params.getReadyAttachments();
      if (list.length === 0) return EMPTY_OUTCOME;
      const outcome = await bind(list, target, spaceId);
      setPendingBindRecovery(
        outcome.failures.length > 0
          ? {
              target,
              ...(spaceId !== undefined ? { spaceId } : {}),
              failures: toRecoverableBindings(list, outcome),
            }
          : null,
      );
      return outcome;
    },
    [bind, params],
  );

  const clearRecovery = useCallback(() => setPendingBindRecovery(null), []);

  const retryAttachmentBind = useCallback(async (): Promise<void> => {
    const recovery = pendingBindRecovery;
    if (!recovery || rebindingAttachments) return;
    setRebindingAttachments(true);
    try {
      const result = await reuploadAndRebindAttachments({
        failures: recovery.failures,
        target: recovery.target,
        ...(recovery.spaceId !== undefined ? { spaceId: recovery.spaceId } : {}),
        getOriginalFile: params.getOriginalFile,
        upload: async (file, localId) => {
          const uploaded = await uploadQuickCaptureAttachment(params.client, file);
          const ready: ReadyComposerAttachment = {
            localId,
            attachmentId: uploaded.attachment.id,
            filename: uploaded.attachment.filename,
            mimeType: uploaded.attachment.mimeType,
            byteSize: uploaded.attachment.byteSize,
            downloadUrl: uploaded.downloadUrl,
            insertedInline: false,
          };
          params.onItemReuploaded(localId, ready);
          return ready;
        },
        bind,
      });

      if (result.missingOriginalLocalIds.length > 0) {
        params.onMissingOriginals(result.missingOriginalLocalIds);
      }
      if (result.status === "recovered") {
        clearRecovery();
        inkadeNotifier.success(t("composer.attachmentBindRetrySuccess"));
        params.onRecovered();
        return;
      }
      const remaining = toRecoverableBindings(recovery.failures, {
        boundLocalIds: result.reboundLocalIds,
        failures: result.failures,
      });
      setPendingBindRecovery(remaining.length > 0 ? { ...recovery, failures: remaining } : null);
      inkadeNotifier.error(
        t("composer.attachmentBindRetryFailed"),
        result.failures[0] ? new Error(result.failures[0].message) : undefined,
      );
    } finally {
      setRebindingAttachments(false);
    }
  }, [bind, clearRecovery, params, pendingBindRecovery, rebindingAttachments, t]);

  return {
    pendingBindRecovery,
    rebindingAttachments,
    bindReadyAttachments,
    retryAttachmentBind,
    clearRecovery,
  };
}
