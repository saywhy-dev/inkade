import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback } from "react";
import { createClipperSdkClient } from "../../core/connection.ts";
import { flushOfflineQueueViaBackground } from "../../core/offline-queue.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { statusError, statusSuccess, type ClipperUiStatus } from "./clipper-ui-helpers.ts";

/**
 * Shared "flush the offline queue" action for the Popup and SidePanel controllers.
 * Reads the connection from the clipper settings store so both surfaces behave alike.
 */
export function useFlushOfflineQueue(
  patch: (next: {
    readonly flushingOffline?: boolean;
    readonly status?: ClipperUiStatus | null;
  }) => void,
): () => Promise<void> {
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const applyOfflineQueueSnapshotAck = useClipperSettingsStore(
    (s) => s.applyOfflineQueueSnapshotAck,
  );
  const refreshOfflineQueueSnapshot = useClipperSettingsStore(
    (s) => s.refreshOfflineQueueSnapshot,
  );
  const { serverUrl, token } = settings;

  return useCallback(async () => {
    if (!serverUrl || !token) return;
    patch({ flushingOffline: true });
    try {
      // Flush through the background worker so this realm never writes a queue snapshot over an
      // enqueue that just landed in the single-writer worker.
      const res = await flushOfflineQueueViaBackground(createClipperSdkClient(settings));
      // Project the authoritative post-flush snapshot instead of recomputing a count locally.
      if (res.snapshot) {
        applyOfflineQueueSnapshotAck(res.snapshot);
      } else {
        await refreshOfflineQueueSnapshot();
      }
      const text = t("clipper.offlineQueueFlushed", {
        synced: res.synced,
        remaining: res.remaining,
      });
      patch({
        status: res.remaining > 0 && res.lastError ? statusError(text) : statusSuccess(text),
      });
    } catch (err) {
      patch({
        status: statusError(
          formatLocalizedClipperError(err, {
            fallback: t("common.unknownError"),
            isWriteOperation: true,
            t,
          }),
        ),
      });
    } finally {
      patch({ flushingOffline: false });
    }
  }, [
    applyOfflineQueueSnapshotAck,
    patch,
    refreshOfflineQueueSnapshot,
    serverUrl,
    settings,
    t,
    token,
  ]);
}
