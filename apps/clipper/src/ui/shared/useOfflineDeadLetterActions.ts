import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useState } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { formatClipperQueueItemAsMarkdown } from "../../core/offline-action-registry.ts";
import {
  discardClipperDeadLetterItem,
  retryClipperDeadLetterItem,
  retryOfflineQueueItem,
} from "../../core/offline-queue.ts";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { useTransientFlag } from "../../shared/useTransientFlag.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { statusError, statusSuccess, type ClipperUiStatus } from "./clipper-ui-helpers.ts";

export function useOfflineDeadLetterActions(options: {
  readonly serverUrl: string;
  readonly token: string;
  readonly isConfigured: boolean;
  readonly onStatus: (status: ClipperUiStatus) => void;
}) {
  const { t } = useInkadeTranslation();
  const refreshOfflineQueueSnapshot = useClipperSettingsStore(
    (s) => s.refreshOfflineQueueSnapshot,
  );
  const [busyId, setBusyId] = useState<string | null>(null);
  const copiedFlag = useTransientFlag<string>(1600);

  const handleRetryDeadLetter = useCallback(
    async (id: string) => {
      setBusyId(id);
      try {
        await retryClipperDeadLetterItem(id);
        if (options.isConfigured) {
          const client = createClipperSdkClient({
            serverUrl: options.serverUrl,
            token: options.token,
          });
          const res = await retryOfflineQueueItem(client, id);
          await refreshOfflineQueueSnapshot();
          const text = res.synced
            ? t("clipper.offlineQueueFlushed", { synced: 1, remaining: res.remaining })
            : formatLocalizedClipperError(res.error, {
                fallback: t("common.unknownError"),
                isWriteOperation: true,
                t,
              });
          options.onStatus(res.synced ? statusSuccess(text) : statusError(text));
        } else {
          await refreshOfflineQueueSnapshot();
        }
      } catch (err) {
        options.onStatus(
          statusError(
            formatLocalizedClipperError(err, {
              fallback: t("common.unknownError"),
              isWriteOperation: true,
              t,
            }),
          ),
        );
      } finally {
        setBusyId(null);
      }
    },
    [options, refreshOfflineQueueSnapshot, t],
  );

  const handleCopyDeadLetterMarkdown = useCallback(
    async (item: ClipperOfflineQueueItem) => {
      const markdown = formatClipperQueueItemAsMarkdown(item);
      try {
        await navigator.clipboard.writeText(markdown);
        copiedFlag.trigger(item.id);
      } catch (err) {
        options.onStatus(
          statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
        );
      }
    },
    [copiedFlag, options, t],
  );

  const handleDiscardDeadLetter = useCallback(
    async (id: string) => {
      setBusyId(id);
      try {
        await discardClipperDeadLetterItem(id);
        await refreshOfflineQueueSnapshot();
      } catch (err) {
        options.onStatus(
          statusError(formatLocalizedClipperError(err, { fallback: t("common.unknownError"), t })),
        );
      } finally {
        setBusyId(null);
      }
    },
    [options, refreshOfflineQueueSnapshot, t],
  );

  return {
    busyId,
    copiedId: copiedFlag.value,
    handleRetryDeadLetter,
    handleCopyDeadLetterMarkdown,
    handleDiscardDeadLetter,
  };
}
