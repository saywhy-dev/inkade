import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useState } from "react";
import {
  discardClipperDeadLetterItem,
  formatClipperQueueItemAsMarkdown,
  retryClipperDeadLetterItem,
  retryOfflineQueueItem,
} from "../../core/offline-queue.ts";
import { createClipperSdkClient } from "../../core/connection.ts";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import type { ClipperUiStatus } from "./clipper-ui-helpers.ts";
import { statusError, statusSuccess } from "./clipper-status.ts";

export function useOfflineDeadLetterActions(options: {
  readonly serverUrl: string;
  readonly token: string;
  readonly isConfigured: boolean;
  readonly onStatus: (status: ClipperUiStatus) => void;
}) {
  const { t } = useInkadeTranslation();
  const refreshOfflineCount = useClipperSettingsStore((s) => s.refreshOfflineCount);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);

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
          await refreshOfflineCount();
          const text = res.synced
            ? t("clipper.offlineQueueFlushed", { synced: 1, remaining: res.remaining })
            : res.error || t("common.unknownError");
          options.onStatus(res.synced ? statusSuccess(text) : statusError(text));
        } else {
          await refreshOfflineCount();
        }
      } catch (err) {
        options.onStatus(
          statusError(err instanceof Error ? err.message : t("common.unknownError")),
        );
      } finally {
        setBusyId(null);
      }
    },
    [options, refreshOfflineCount, t],
  );

  const handleCopyDeadLetterMarkdown = useCallback(
    async (item: ClipperOfflineQueueItem) => {
      const markdown = formatClipperQueueItemAsMarkdown(item);
      try {
        await navigator.clipboard.writeText(markdown);
        setCopiedId(item.id);
        setTimeout(() => {
          setCopiedId((prev) => (prev === item.id ? null : prev));
        }, 1600);
      } catch (err) {
        options.onStatus(
          statusError(err instanceof Error ? err.message : t("common.unknownError")),
        );
      }
    },
    [options, t],
  );

  const handleDiscardDeadLetter = useCallback(
    async (id: string) => {
      setBusyId(id);
      try {
        await discardClipperDeadLetterItem(id);
        await refreshOfflineCount();
      } catch (err) {
        options.onStatus(
          statusError(err instanceof Error ? err.message : t("common.unknownError")),
        );
      } finally {
        setBusyId(null);
      }
    },
    [options, refreshOfflineCount, t],
  );

  return {
    busyId,
    copiedId,
    handleRetryDeadLetter,
    handleCopyDeadLetterMarkdown,
    handleDiscardDeadLetter,
  };
}
