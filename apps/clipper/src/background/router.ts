import {
  CLIPPER_MESSAGES,
  type ClipperBackgroundMessage,
  type ClipperBackgroundMessageType,
  type SendRuntimeResponse,
} from "../shared/runtime-protocol.ts";
import {
  handleClearOfflineQueueMessage,
  handleEnqueueOfflineActionMessage,
  handleFlushOfflineQueueMessage,
  handleRemoveOfflineQueueItemMessage,
  handleRetryOfflineQueueItemMessage,
  handleUiDispatchAdeMessage,
} from "./handlers/ade-and-offline.ts";
import {
  handleBgClipPageMessage,
  handleUiClipArticleMessage,
} from "./handlers/clip-messages.ts";
import {
  handleConnectionChangeMessage,
  handleOfflineQueueSnapshotMessage,
  handleQuarantineDeleteMessage,
  handleQuarantineExportMessage,
  handleQuarantineListMessage,
  handleQuarantineRecoverMessage,
} from "./handlers/connection.ts";
import {
  handleClipSelectionMessage,
  handleCreateHighlightMessage,
  handleDeleteHighlightMessage,
  handleRestoreHighlightMessage,
  handleUpdateHighlightMessage,
} from "./handlers/highlight-messages.ts";
import {
  handleCompletePairingMessage,
  handlePageReadyMessage,
  handleSelectionChangedMessage,
  handleUiExtractForReaderMessage,
  handleUiOpenDocMessage,
} from "./handlers/page-and-pairing.ts";
import { handleProxyFetchMessage } from "./handlers/proxy-fetch.ts";

export interface BackgroundSenderContext {
  readonly tabId?: number | undefined;
  readonly tabUrl?: string | undefined;
  readonly tabTitle?: string | undefined;
}

type BackgroundRouteHandler<K extends ClipperBackgroundMessageType> = (
  msg: Extract<ClipperBackgroundMessage, { readonly type: K }>,
  sender: BackgroundSenderContext,
  sendResponse: SendRuntimeResponse,
) => boolean;

/** Compile-time exhaustive dispatch table over every background runtime message type. */
export const BACKGROUND_MESSAGE_ROUTES: {
  readonly [K in ClipperBackgroundMessageType]: BackgroundRouteHandler<K>;
} = {
  [CLIPPER_MESSAGES.pageReady]: (msg, sender, sendResponse) =>
    handlePageReadyMessage(msg, sender.tabId, sendResponse),
  [CLIPPER_MESSAGES.selectionChanged]: (msg, sender, sendResponse) =>
    handleSelectionChangedMessage(msg, sender.tabId, sendResponse),
  [CLIPPER_MESSAGES.proxyFetch]: (msg, _sender, sendResponse) =>
    handleProxyFetchMessage(msg, sendResponse),
  [CLIPPER_MESSAGES.uiOpenDoc]: (msg, _sender, sendResponse) =>
    handleUiOpenDocMessage(msg, sendResponse),
  [CLIPPER_MESSAGES.uiExtractForReader]: (_msg, sender, sendResponse) =>
    handleUiExtractForReaderMessage(sender.tabId, sendResponse),
  [CLIPPER_MESSAGES.completePairing]: (msg, sender, sendResponse) =>
    handleCompletePairingMessage(msg, sender.tabUrl, sendResponse),
  [CLIPPER_MESSAGES.bgClipPage]: (msg, sender, sendResponse) =>
    handleBgClipPageMessage(msg, sender.tabId, sendResponse),
  [CLIPPER_MESSAGES.uiClipArticle]: (msg, sender, sendResponse) =>
    handleUiClipArticleMessage(msg, sender.tabId, sendResponse),
  [CLIPPER_MESSAGES.uiCreateHighlight]: (msg, sender, sendResponse) =>
    handleCreateHighlightMessage(msg, sender.tabId, sender.tabUrl, sender.tabTitle, sendResponse),
  [CLIPPER_MESSAGES.bgSyncHighlight]: (msg, sender, sendResponse) =>
    handleCreateHighlightMessage(msg, sender.tabId, sender.tabUrl, sender.tabTitle, sendResponse),
  [CLIPPER_MESSAGES.uiRestoreHighlight]: (msg, sender, sendResponse) =>
    handleRestoreHighlightMessage(msg, sender.tabId, sendResponse),
  [CLIPPER_MESSAGES.uiUpdateHighlight]: (msg, sender, sendResponse) =>
    handleUpdateHighlightMessage(msg, sender.tabId, sendResponse),
  [CLIPPER_MESSAGES.uiDeleteHighlight]: (msg, sender, sendResponse) =>
    handleDeleteHighlightMessage(msg, sender.tabId, sendResponse),
  [CLIPPER_MESSAGES.uiClipSelection]: (msg, sender, sendResponse) =>
    handleClipSelectionMessage(msg, sender.tabId, sendResponse),
  [CLIPPER_MESSAGES.bgClipSelection]: (msg, sender, sendResponse) =>
    handleClipSelectionMessage(msg, sender.tabId, sendResponse),
  [CLIPPER_MESSAGES.uiDispatchAde]: (msg, sender, sendResponse) =>
    handleUiDispatchAdeMessage(msg, sender.tabId, sendResponse),
  [CLIPPER_MESSAGES.flushOfflineQueue]: (_msg, _sender, sendResponse) =>
    handleFlushOfflineQueueMessage(sendResponse),
  [CLIPPER_MESSAGES.retryOfflineQueueItem]: (msg, _sender, sendResponse) =>
    handleRetryOfflineQueueItemMessage(msg, sendResponse),
  [CLIPPER_MESSAGES.enqueueOfflineAction]: (msg, _sender, sendResponse) =>
    handleEnqueueOfflineActionMessage(msg, sendResponse),
  [CLIPPER_MESSAGES.clearOfflineQueue]: (_msg, _sender, sendResponse) =>
    handleClearOfflineQueueMessage(sendResponse),
  [CLIPPER_MESSAGES.removeOfflineQueueItem]: (msg, _sender, sendResponse) =>
    handleRemoveOfflineQueueItemMessage(msg, sendResponse),
  [CLIPPER_MESSAGES.offlineQueueSnapshot]: (_msg, _sender, sendResponse) =>
    handleOfflineQueueSnapshotMessage(sendResponse),
  [CLIPPER_MESSAGES.connectionChange]: (msg, _sender, sendResponse) =>
    handleConnectionChangeMessage(msg, sendResponse),
  [CLIPPER_MESSAGES.quarantineList]: (_msg, _sender, sendResponse) =>
    handleQuarantineListMessage(sendResponse),
  [CLIPPER_MESSAGES.quarantineExport]: (msg, _sender, sendResponse) =>
    handleQuarantineExportMessage(msg, sendResponse),
  [CLIPPER_MESSAGES.quarantineDelete]: (msg, _sender, sendResponse) =>
    handleQuarantineDeleteMessage(msg, sendResponse),
  [CLIPPER_MESSAGES.quarantineRecover]: (msg, _sender, sendResponse) =>
    handleQuarantineRecoverMessage(msg, sendResponse),
};

export function dispatchBackgroundMessage(
  message: unknown,
  sender: BackgroundSenderContext,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!message || typeof message !== "object") return false;
  const candidate = message as { readonly type?: unknown };
  if (typeof candidate.type !== "string" || !Object.hasOwn(BACKGROUND_MESSAGE_ROUTES, candidate.type)) {
    return false;
  }
  const type = candidate.type as ClipperBackgroundMessageType;
  const handler = BACKGROUND_MESSAGE_ROUTES[type] as BackgroundRouteHandler<typeof type>;
  return handler(message as Extract<ClipperBackgroundMessage, { readonly type: typeof type }>, sender, sendResponse);
}
