import { asDocumentId, formatHostDisplayName } from "@inkade/core";
import { t } from "@inkade/i18n";
import { withOfflineFallback } from "../../core/offline-fallback.ts";
import { flushOfflineQueue } from "../../core/offline-queue.ts";
import { createClipperSdkClient } from "../../core/connection.ts";
import { dispatchClipToAde } from "../../core/sync.ts";
import type { DispatchAdeOfflinePayload } from "../../shared/storage/types.ts";
import { resolveWebAppDocUrl } from "../../shared/storage/settings.ts";
import type { BackgroundRuntimeMessage, SendRuntimeResponse } from "../types.ts";
import {
  broadcastClipperStateChanged,
  extractBundleFromTab,
  loadSettingsWithI18n,
} from "../utils.ts";

export function handleAdeAndOfflineMessage(
  msg: BackgroundRuntimeMessage,
  senderTabId: number | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (msg.type === "INKADE_UI_DISPATCH_ADE" && msg.url && msg.anchor) {
    const url = msg.url;
    const title = msg.title ?? url;
    const existingDocumentId = msg.documentId ? asDocumentId(msg.documentId) : undefined;
    const anchor = msg.anchor;
    const customPrompt = msg.prompt?.trim();
    const tabId = msg.tabId ?? senderTabId;
    void (async () => {
      const settings = await loadSettingsWithI18n();
      const bundle = !existingDocumentId && tabId ? await extractBundleFromTab(tabId) : null;
      const adePayload: DispatchAdeOfflinePayload = {
        url,
        title,
        existingDocumentId,
        spaceId: settings.defaultSpaceId || undefined,
        tags: [...settings.defaultTags],
        extracted: bundle?.article,
        adeKind: settings.defaultAdeKind,
        prompt: customPrompt || anchor.quote,
        selectionAnchor: anchor,
        appendToDaily: settings.defaultAppendToDaily,
      };
      const dispatch = async (): Promise<void> => {
        const client = createClipperSdkClient(settings);
        const res = await dispatchClipToAde(client, adePayload);
        broadcastClipperStateChanged({
          tabId,
          url,
          documentId: res.document.id,
          reason: "dispatch-ade",
        });
        sendResponse({
          ok: true,
          message: t("clipper.sidePanelAdeDispatched", {
            ade: formatHostDisplayName(settings.defaultAdeKind, t("clipper.adeAny")),
          }),
          openUrl: resolveWebAppDocUrl(settings, res.document.id),
        });
      };

      try {
        await withOfflineFallback(
          dispatch,
          { kind: "dispatch-ade", label: title, payload: adePayload },
          (message) => sendResponse({ ok: true, queued: true, message }),
        );
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  if (msg.type === "INKADE_FLUSH_OFFLINE_QUEUE") {
    void (async () => {
      try {
        const settings = await loadSettingsWithI18n();
        if (!settings.serverUrl || !settings.token) {
          sendResponse({ ok: false, error: t("clipper.setupPromptTitle") });
          return;
        }
        const client = createClipperSdkClient(settings);
        const res = await flushOfflineQueue(client);
        broadcastClipperStateChanged({ reason: "offline-flushed" });
        sendResponse({ ok: true, ...res });
      } catch (err) {
        sendResponse({ ok: false, error: err instanceof Error ? err.message : String(err) });
      }
    })();
    return true;
  }

  return false;
}
