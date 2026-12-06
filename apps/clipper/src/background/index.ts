import { installImageRefererRules } from "../core/dnr-rules.ts";
import { CLIPPER_STORAGE_KEY } from "../shared/storage/area.ts";
import { getWebExt, isRestrictedTabUrl } from "../shared/webext.ts";
import { registerCommandListener } from "./commands.ts";
import {
  registerContextMenuClickListener,
  registerContextMenus,
} from "./context-menus.ts";
import { handlePageReady } from "./handlers/page-and-pairing.ts";
import { dispatchBackgroundMessage } from "./router.ts";
import { tryFlushOfflineQueue } from "./utils.ts";

const spaRouteTimers = new Map<number, ReturnType<typeof setTimeout>>();

function clearSpaRouteTimer(tabId: number): void {
  const timer = spaRouteTimers.get(tabId);
  if (timer) {
    clearTimeout(timer);
    spaRouteTimers.delete(tabId);
  }
}

function bootstrapBackground(): void {
  const ext = getWebExt();
  if (!ext) return;

  ext.runtime?.onInstalled?.addListener(() => {
    void registerContextMenus();
    void installImageRefererRules();
    void tryFlushOfflineQueue();
  });

  ext.runtime?.onStartup?.addListener(() => {
    void registerContextMenus();
    void installImageRefererRules();
    void tryFlushOfflineQueue();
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
      void handlePageReady(tabId, targetUrl);
    }, 350);
    spaRouteTimers.set(tabId, timer);
  });

  ext.tabs?.onRemoved?.addListener((tabId) => {
    clearSpaRouteTimer(tabId);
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
}

bootstrapBackground();
