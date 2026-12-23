import { asDocumentId, formatHostDisplayName } from "@inkade/core/clipper-lite";
import { t } from "@inkade/i18n/clipper";
import { createClipperSdkClient } from "../../core/connection.ts";
import { readClipperQueueSnapshot } from "../../core/connection-gate.ts";
import {
  flushOfflineQueue,
  retryOfflineQueueItem,
} from "../../core/offline-queue.ts";
import type { EnqueueOfflineActionInput } from "../../core/offline-queue/types.ts";
import {
  clearOfflineQueue,
  enqueueOfflineAction,
  removeOfflineQueueItem,
} from "../../core/offline-queue/storage.ts";
import { dispatchClipToAde } from "../../core/sync.ts";
import type {
  CLIPPER_MESSAGES,
  ClipperBackgroundMessage,
  SendRuntimeResponse,
} from "../../shared/runtime-protocol.ts";
import { resolveWebAppDocUrl } from "../../shared/storage/settings.ts";
import type { DispatchAdeOfflinePayload } from "../../shared/storage/types.ts";
import { formatErrorMessage } from "../../shared/webext.ts";
import {
  broadcastClipperStateChanged,
  extractBundleFromTab,
  loadSettingsWithI18n,
  runBackgroundSyncAction,
} from "../utils.ts";

export function handleUiDispatchAdeMessage(
  msg: Extract<ClipperBackgroundMessage, { readonly type: typeof CLIPPER_MESSAGES.uiDispatchAde }>,
  senderTabId: number | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.url || !msg.anchor) return false;
  const title = msg.title ?? msg.url;
  const existingDocumentId = msg.documentId ? asDocumentId(msg.documentId) : undefined;
  const tabId = msg.tabId ?? senderTabId;
  void (async () => {
    const settings = await loadSettingsWithI18n();
    const bundle = !existingDocumentId && tabId ? await extractBundleFromTab(tabId) : null;
    const adePayload: DispatchAdeOfflinePayload = {
      url: msg.url,
      title,
      existingDocumentId,
      spaceId: settings.defaultSpaceId || undefined,
      tags: [...settings.defaultTags],
      extracted: bundle?.article,
      adeKind: settings.defaultAdeKind,
      prompt: msg.prompt?.trim() || msg.anchor.quote,
      selectionAnchor: msg.anchor,
      appendToDaily: settings.defaultAppendToDaily,
    };

    await runBackgroundSyncAction({
      delivery: { mode: "reply", sendResponse },
      offlineAction: { kind: "dispatch-ade", label: title, payload: adePayload },
      queuedMessage: t("clipper.clipActionQueuedAwaitConfirmAde"),
      run: async () => {
        const client = createClipperSdkClient(settings);
        const res = await dispatchClipToAde(client, adePayload);
        broadcastClipperStateChanged({
          tabId,
          url: msg.url,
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
      },
    });
  })();
  return true;
}

/**
 * Single writer for the offline queue: the popup and side panel send their enqueues here instead
 * of doing a read-modify-write on `chrome.storage.local` from their own realm, which used to let a
 * background flush snapshot overwrite a freshly captured item.
 */
export function handleEnqueueOfflineActionMessage(
  msg: Extract<
    ClipperBackgroundMessage,
    { readonly type: typeof CLIPPER_MESSAGES.enqueueOfflineAction }
  >,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.kind || !msg.payload) return false;
  void (async () => {
    try {
      await enqueueOfflineAction({
        kind: msg.kind,
        payload: msg.payload,
        label: msg.label,
        initialError: msg.initialError,
        ...(msg.syncMeta ? { syncMeta: msg.syncMeta } : {}),
      } as EnqueueOfflineActionInput);
      // The acknowledgement ships the authoritative, scope-filtered snapshot so the requesting
      // surface never derives the badge itself (P2-23).
      const snapshot = await readClipperQueueSnapshot();
      broadcastClipperStateChanged({ reason: "offline-queued" });
      sendResponse({ ok: true, snapshot });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

export function handleFlushOfflineQueueMessage(sendResponse: SendRuntimeResponse): boolean {
  void (async () => {
    try {
      const settings = await loadSettingsWithI18n();
      if (!settings.serverUrl || !settings.token) {
        sendResponse({ ok: false, error: t("clipper.setupPromptTitle") });
        return;
      }
      const client = createClipperSdkClient(settings);
      const res = await flushOfflineQueue(client);
      const snapshot = await readClipperQueueSnapshot();
      broadcastClipperStateChanged({ reason: "offline-flushed" });
      sendResponse({ ok: true, ...res, snapshot });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

export function handleRetryOfflineQueueItemMessage(
  msg: Extract<
    ClipperBackgroundMessage,
    { readonly type: typeof CLIPPER_MESSAGES.retryOfflineQueueItem }
  >,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.id) return false;
  void (async () => {
    try {
      const settings = await loadSettingsWithI18n();
      if (!settings.serverUrl || !settings.token) {
        sendResponse({ ok: false, error: t("clipper.setupPromptTitle") });
        return;
      }
      const client = createClipperSdkClient(settings);
      const res = await retryOfflineQueueItem(client, msg.id, {
        resetDeadLetter: true,
        ...(msg.confirmOutbound ? { confirmOutbound: msg.confirmOutbound } : {}),
      });
      const snapshot = await readClipperQueueSnapshot();
      broadcastClipperStateChanged({ reason: "offline-flushed" });
      sendResponse({ ok: true, ...res, snapshot });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

export function handleClearOfflineQueueMessage(sendResponse: SendRuntimeResponse): boolean {
  void (async () => {
    try {
      // `clearOfflineQueue` runs inside `withOfflineQueueLock`, serializing with enqueue/flush.
      await clearOfflineQueue();
      const snapshot = await readClipperQueueSnapshot();
      broadcastClipperStateChanged({ reason: "offline-queue-cleared" });
      sendResponse({ ok: true, snapshot });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

export function handleRemoveOfflineQueueItemMessage(
  msg: Extract<
    ClipperBackgroundMessage,
    { readonly type: typeof CLIPPER_MESSAGES.removeOfflineQueueItem }
  >,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.id) return false;
  void (async () => {
    try {
      // `removeOfflineQueueItem` runs inside `withOfflineQueueLock`, serializing with enqueue/flush.
      await removeOfflineQueueItem(msg.id);
      const snapshot = await readClipperQueueSnapshot();
      broadcastClipperStateChanged({ reason: "offline-queue-removed" });
      sendResponse({ ok: true, snapshot });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}
