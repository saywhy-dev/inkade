import { installImageRefererRules } from "../core/dnr-rules.ts";
import { reconcileClipperScopeState } from "../core/connection-gate.ts";
import { OFFLINE_QUEUE_RETRY_ALARM_NAME } from "../core/offline-queue/retry-alarm.ts";
import { ensureClipperStorageMigrated } from "../core/offline-queue/storage-migration.ts";
import { CLIPPER_STORAGE_KEY } from "../shared/storage/area.ts";
import { getWebExt, isRestrictedTabUrl } from "../shared/webext.ts";
import { registerCommandListener } from "./commands.ts";
import {
  registerContextMenuClickListener,
  registerContextMenus,
} from "./context-menus.ts";
import { handlePageReady } from "./handlers/page-and-pairing.ts";
import { dispatchBackgroundMessage } from "./router.ts";
import {
  handleBadgeRestoreAlarm,
  trackBackgroundTask,
  tryFlushOfflineQueue,
} from "./utils.ts";

const spaRouteTimers = new Map<number, ReturnType<typeof setTimeout>>();

function clearSpaRouteTimer(tabId: number): void {
  const timer = spaRouteTimers.get(tabId);
  if (timer) {
    clearTimeout(timer);
    spaRouteTimers.delete(tabId);
  }
}

/**
 * Worker start / extension reload maintenance: heal a half-finished connection change first
 * (restore the active scope's sealed slot, seal foreign leftovers), then flush the active queue.
 */
async function runBackgroundMaintenance(): Promise<void> {
  await ensureClipperStorageMigrated();
  try {
    await reconcileClipperScopeState();
  } catch {
    // intentional-fallback: a failed reconcile must not stop queue flushing; the next boot retries.
  }
  await tryFlushOfflineQueue();
}

function bootstrapBackground(): void {
  const ext = getWebExt();
  if (!ext) return;

  ext.runtime?.onInstalled?.addListener(() => {
    trackBackgroundTask(registerContextMenus());
    trackBackgroundTask(installImageRefererRules());
    trackBackgroundTask(runBackgroundMaintenance());
  });

  ext.runtime?.onStartup?.addListener(() => {
    trackBackgroundTask(registerContextMenus());
    trackBackgroundTask(installImageRefererRules());
    trackBackgroundTask(runBackgroundMaintenance());
  });

  ext.storage?.onChanged?.addListener((changes, areaName) => {
    if ((areaName === "sync" || areaName === "local") && CLIPPER_STORAGE_KEY in changes) {
      void registerContextMenus();
    }
  });

  // SPA navigation route-change highlight restoration
  ext.tabs?.onUpdated?.addListener((tabId, changeInfo) => {
    if (!changeInfo.url || isRestrictedTabUrl(changeInfo.url)) return;
    const targetUrl = changeInfo.url;
    clearSpaRouteTimer(tabId);
    const timer = setTimeout(() => {
      spaRouteTimers.delete(tabId);
      trackBackgroundTask(handlePageReady(tabId, targetUrl));
    }, 350);
    spaRouteTimers.set(tabId, timer);
  });

  ext.tabs?.onRemoved?.addListener((tabId) => {
    clearSpaRouteTimer(tabId);
  });

  ext.alarms?.onAlarm?.addListener((alarm) => {
    if (alarm.name === OFFLINE_QUEUE_RETRY_ALARM_NAME) {
      trackBackgroundTask(tryFlushOfflineQueue());
      return;
    }
    trackBackgroundTask(handleBadgeRestoreAlarm(alarm.name));
  });

  registerContextMenuClickListener();
  registerCommandListener();

  ext.runtime?.onMessage?.addListener((message, sender, sendResponse) =>
    dispatchBackgroundMessage(
      message,
      {
        tabId: sender.tab?.id,
        tabUrl: sender.tab?.url,
        tabTitle: sender.tab?.title,
      },
      sendResponse,
    ),
  );

  // Every worker wake re-checks the scope boundary so a reload can never surface (or deliver)
  // another identity's sealed queue.
  trackBackgroundTask(runBackgroundMaintenance());
}

bootstrapBackground();
