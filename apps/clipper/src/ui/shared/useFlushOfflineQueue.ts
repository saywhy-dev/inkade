import { useInkadeTranslation } from "@inkade/i18n";
import { useCallback } from "react";
import { flushOfflineQueue } from "../../core/offline-queue.ts";
import { createClipperSdkClient } from "../../core/connection.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import type { ClipperUiStatus } from "./clipper-ui-helpers.ts";
import { statusError, statusSuccess } from "./clipper-status.ts";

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
  const refreshOfflineCount = useClipperSettingsStore((s) => s.refreshOfflineCount);
  const { serverUrl, token } = settings;

  return useCallback(async () => {
    if (!serverUrl || !token) return;
    patch({ flushingOffline: true });
    try {
      const res = await flushOfflineQueue(createClipperSdkClient(settings));
      await refreshOfflineCount();
      const text = t("clipper.offlineQueueFlushed", {
        synced: res.synced,
        remaining: res.remaining,
      });
      patch({
        status: res.remaining > 0 && res.lastError ? statusError(text) : statusSuccess(text),
      });
    } finally {
      patch({ flushingOffline: false });
    }
  }, [patch, refreshOfflineCount, serverUrl, settings, t, token]);
}
