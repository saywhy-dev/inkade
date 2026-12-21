import { formatSyncMutationLabel } from "@inkade/core/pure";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  readDiscardPreviewStaleFromError,
  type BlockedMutationDetail,
} from "@inkade/sync-engine";
import {
  Badge,
  Button,
  resolveUserFacingError,
  SettingRow,
  SettingsGroup,
} from "@inkade/ui";
import { AlertTriangleIcon, RotateCcwIcon, TrashIcon } from "@inkade/ui/icons";
import type React from "react";
import { useState } from "react";
import { inkadeNotifier } from "../../../features/shell/notifier.ts";
import {
  runSyncCallback,
  type OfflineSyncControlProps,
} from "../../../features/sync/index.ts";
import {
  DeadLetterDiscardDialog,
  type DiscardDialogState,
} from "./DeadLetterDiscardDialog.tsx";

export function SyncBlockedMutationsCard({
  blockedMutations,
  syncProps,
}: {
  readonly blockedMutations: readonly BlockedMutationDetail[];
  readonly syncProps: OfflineSyncControlProps | undefined;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [previewingId, setPreviewingId] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DiscardDialogState | null>(null);

  if (blockedMutations.length === 0) return null;

  const requestDiscard = async (mutationId: string): Promise<void> => {
    if (previewingId !== null || dialog?.submitting) return;
    if (!syncProps?.onPreviewDiscardBlockedMutation) {
      setDialog({
        mutationId,
        preview: null,
        dependentAction: "drop",
        stale: false,
        submitting: false,
        errorMessage: null,
      });
      return;
    }
    setPreviewingId(mutationId);
    try {
      const preview = await syncProps.onPreviewDiscardBlockedMutation(mutationId);
      setDialog({
        mutationId,
        preview,
        dependentAction: "drop",
        stale: false,
        submitting: false,
        errorMessage: null,
      });
    } catch (error) {
      inkadeNotifier.error(t("sync.settingsDeadLetterDiscardPreviewFailed"), error);
    } finally {
      setPreviewingId(null);
    }
  };

  const confirmDiscard = async (): Promise<void> => {
    if (!dialog || dialog.submitting || !syncProps?.onDiscardBlockedMutation) return;
    setDialog({ ...dialog, submitting: true, errorMessage: null });
    try {
      const options = dialog.preview
        ? {
            dependentAction: dialog.preview.isAtomicGroup ? "drop" : dialog.dependentAction,
            expectedAffectedIds: dialog.preview.affectedMutationIds,
          }
        : undefined;
      await syncProps.onDiscardBlockedMutation(dialog.mutationId, options);
      setDialog(null);
    } catch (error) {
      const staleInfo = readDiscardPreviewStaleFromError(error);
      if (staleInfo.isStale) {
        let refreshedPreview = staleInfo.latestPreview;
        if (!refreshedPreview && syncProps.onPreviewDiscardBlockedMutation) {
          try {
            refreshedPreview = await syncProps.onPreviewDiscardBlockedMutation(dialog.mutationId);
          } catch (refreshError) {
            setDialog({
              ...dialog,
              submitting: false,
              stale: true,
              errorMessage: resolveUserFacingError(refreshError).description,
            });
            return;
          }
        }
        if (refreshedPreview) {
          setDialog({
            mutationId: dialog.mutationId,
            preview: refreshedPreview,
            dependentAction: refreshedPreview.isAtomicGroup ? "drop" : dialog.dependentAction,
            stale: true,
            submitting: false,
            errorMessage: null,
          });
          return;
        }
      }
      setDialog({
        ...dialog,
        submitting: false,
        errorMessage: resolveUserFacingError(error).description,
      });
    }
  };

  const discardPending = Boolean(
    dialog?.submitting ||
      (dialog !== null && syncProps?.busyBlockedMutationId === dialog.mutationId),
  );

  return (
    <>
      <SettingsGroup
        description={t("sync.settingsBlockedDesc")}
        title={t("sync.settingsBlockedTitle", { count: blockedMutations.length })}
      >
        {blockedMutations.map((detail) => {
          const mutId = detail.mutation.mutationId;
          const itemBusy =
            syncProps?.busyBlockedMutationId === mutId ||
            previewingId === mutId ||
            (dialog?.mutationId === mutId && dialog.submitting);
          const blockerIds = [
            ...detail.deadLetterBlockerIds,
            ...detail.conflictBlockerIds,
          ];
          const canRetry =
            detail.canRetryDirectly &&
            detail.allowedActions.includes("retry") &&
            Boolean(syncProps?.onRetryBlockedMutation);
          return (
            <div data-testid={`blocked-mutation-row-${mutId}`} key={mutId}>
              <SettingRow
                badge={
                  <Badge size="sm" variant={detail.canRetryDirectly ? "outline" : "warning"}>
                    {detail.canRetryDirectly
                      ? t("sync.settingsBlockedReadyBadge")
                      : t("sync.settingsBlockedWaitingBadge")}
                  </Badge>
                }
                description={
                  blockerIds.length > 0
                    ? t("sync.settingsBlockedSourcesLabel", { ids: blockerIds.join(", ") })
                    : t("sync.settingsBlockedNoUpstreamHint")
                }
                title={
                  <span className="inline-flex items-center gap-1.5 font-mono text-xs">
                    <AlertTriangleIcon className="size-3.5 text-warning-text" />
                    <span>{formatSyncMutationLabel(detail.mutation.op)}</span>
                  </span>
                }
              >
                <div className="flex shrink-0 items-center gap-1.5">
                  {canRetry ? (
                    <Button
                      data-testid={`blocked-mutation-retry-${mutId}`}
                      disabled={itemBusy}
                      loading={itemBusy}
                      onClick={() =>
                        runSyncCallback(
                          () => syncProps?.onRetryBlockedMutation?.(mutId),
                          t("sync.settingsBlockedRetryFailed"),
                        )
                      }
                      size="xs"
                      variant="outline"
                    >
                      <RotateCcwIcon className="size-3.5" />
                      <span>{t("sync.settingsBlockedRetry")}</span>
                    </Button>
                  ) : null}
                  {syncProps?.onDiscardBlockedMutation ? (
                    <Button
                      data-testid={`blocked-mutation-discard-${mutId}`}
                      disabled={itemBusy}
                      onClick={() => {
                        void requestDiscard(mutId);
                      }}
                      size="xs"
                      variant="ghost"
                    >
                      <TrashIcon className="size-3.5" />
                      <span>{t("sync.settingsBlockedDiscard")}</span>
                    </Button>
                  ) : null}
                </div>
              </SettingRow>
            </div>
          );
        })}
      </SettingsGroup>
      <DeadLetterDiscardDialog
        dialog={dialog}
        kind="blocked_mutation"
        onConfirm={() => {
          void confirmDiscard();
        }}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setDialog(null);
        }}
        onSelectAction={(action) => {
          if (dialog) setDialog({ ...dialog, dependentAction: action });
        }}
        pending={discardPending}
      />
    </>
  );
}
