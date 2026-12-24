import type { ExtractedArticle, ExtractedHighlightAnchor } from "@inkade/clipper-core/extractor";
import type { OutboundConfirmationMeta } from "../core/offline-action-registry.ts";
import type { OfflineEnqueueRequest } from "../core/offline-queue/types.ts";
import type { ClipperConnectionDisposition } from "../core/connection-gate.ts";
import type { ClipperTemplateBehavior, CommentColor } from "@inkade/core/clipper-lite";
import type { ClipExtractionMode } from "./storage/types.ts";

export const CLIPPER_MESSAGES = {
  pageReady: "INKADE_PAGE_READY",
  pingLoader: "INKADE_PING_LOADER",
  extractBundle: "INKADE_EXTRACT_BUNDLE",
  extractSelection: "INKADE_EXTRACT_SELECTION",
  proxyFetch: "INKADE_PROXY_FETCH",
  selectionChanged: "INKADE_SELECTION_CHANGED",
  uiOpenDoc: "INKADE_UI_OPEN_DOC",
  uiExtractForReader: "INKADE_UI_EXTRACT_FOR_READER",
  completePairing: "INKADE_COMPLETE_PAIRING",
  bgClipPage: "INKADE_BG_CLIP_PAGE",
  uiClipArticle: "INKADE_UI_CLIP_ARTICLE",
  uiCreateHighlight: "INKADE_UI_CREATE_HIGHLIGHT",
  bgSyncHighlight: "INKADE_BG_SYNC_HIGHLIGHT",
  uiRestoreHighlight: "INKADE_UI_RESTORE_HIGHLIGHT",
  uiUpdateHighlight: "INKADE_UI_UPDATE_HIGHLIGHT",
  uiDeleteHighlight: "INKADE_UI_DELETE_HIGHLIGHT",
  uiClipSelection: "INKADE_UI_CLIP_SELECTION",
  bgClipSelection: "INKADE_BG_CLIP_SELECTION",
  uiDispatchAde: "INKADE_UI_DISPATCH_ADE",
  flushOfflineQueue: "INKADE_FLUSH_OFFLINE_QUEUE",
  retryOfflineQueueItem: "INKADE_RETRY_OFFLINE_QUEUE_ITEM",
  enqueueOfflineAction: "INKADE_ENQUEUE_OFFLINE_ACTION",
  clearOfflineQueue: "INKADE_CLEAR_OFFLINE_QUEUE",
  removeOfflineQueueItem: "INKADE_REMOVE_OFFLINE_QUEUE_ITEM",
  offlineQueueSnapshot: "INKADE_OFFLINE_QUEUE_SNAPSHOT",
  connectionChange: "INKADE_CHANGE_CONNECTION",
  quarantineList: "INKADE_QUARANTINE_LIST",
  quarantineExport: "INKADE_QUARANTINE_EXPORT",
  quarantineDelete: "INKADE_QUARANTINE_DELETE",
  quarantineRecover: "INKADE_QUARANTINE_RECOVER",
  showToast: "INKADE_SHOW_TOAST",
  renderHighlights: "INKADE_RENDER_HIGHLIGHTS",
  scrollToHighlight: "INKADE_SCROLL_TO_HIGHLIGHT",
  startRegionPicker: "INKADE_START_REGION_PICKER",
  toggleReader: "INKADE_TOGGLE_READER",
  clipperStateChanged: "INKADE_CLIPPER_STATE_CHANGED",
  pairingResponse: "INKADE_CLIPPER_PAIRING_RESPONSE",
  pairingAck: "INKADE_CLIPPER_PAIRING_ACK",
} as const;

export type TabUiTriggerMessageType =
  | typeof CLIPPER_MESSAGES.startRegionPicker
  | typeof CLIPPER_MESSAGES.toggleReader;

export interface HighlightSyncMessageFields {
  readonly tabId?: number | undefined;
  readonly url?: string | undefined;
  readonly title?: string | undefined;
  readonly article?: ExtractedArticle | undefined;
  readonly existingDocumentId?: string | undefined;
  readonly spaceId?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly mirrorImages?: boolean | undefined;
  readonly saveHtmlSnapshot?: boolean | undefined;
  readonly anchor: ExtractedHighlightAnchor;
  readonly color?: CommentColor | undefined;
  readonly bodyMarkdown?: string | undefined;
}

export interface SelectionClipMessageFields {
  readonly tabId?: number | undefined;
  readonly url: string;
  readonly title?: string | undefined;
  readonly selectionMarkdown: string;
  readonly spaceId?: string | undefined;
  readonly tags?: readonly string[] | undefined;
}

export interface BgClipPageMessageFields {
  readonly tabId?: number | undefined;
  readonly article?: ExtractedArticle | undefined;
  readonly extracted?: ExtractedArticle | undefined;
  readonly spaceId?: string | undefined;
  readonly title?: string | undefined;
  readonly markdownOverride?: string | undefined;
  readonly personalNote?: string | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly properties?: Record<string, unknown> | null | undefined;
  readonly existingDocumentId?: string | undefined;
  readonly ingestedDocumentId?: string | undefined;
  readonly updateMetadataOnly?: boolean | undefined;
  readonly dedupeByUrl?: boolean | undefined;
  readonly preserveExistingTags?: boolean | undefined;
  readonly mode?: ClipExtractionMode | undefined;
  readonly mirrorImages?: boolean | undefined;
  readonly saveHtmlSnapshot?: boolean | undefined;
  readonly appendToDaily?: boolean | undefined;
  readonly dailyLineOverride?: string | undefined;
  readonly templateBehavior?: ClipperTemplateBehavior | undefined;
  readonly templateIdOverride?: string | undefined;
}

/** Discriminated union of all runtime messages dispatched by the background worker. */
export type ClipperBackgroundMessage =
  | { readonly type: typeof CLIPPER_MESSAGES.pageReady; readonly url: string }
  | {
      readonly type: typeof CLIPPER_MESSAGES.selectionChanged;
      readonly tabId?: number | undefined;
      readonly selection: ExtractedHighlightAnchor | null;
      readonly selectionMarkdown?: string | undefined;
    }
  | {
      readonly type: typeof CLIPPER_MESSAGES.proxyFetch;
      readonly url: string;
      readonly method?: string | undefined;
    }
  | { readonly type: typeof CLIPPER_MESSAGES.uiOpenDoc; readonly documentId: string }
  | { readonly type: typeof CLIPPER_MESSAGES.uiExtractForReader }
  | {
      readonly type: typeof CLIPPER_MESSAGES.completePairing;
      readonly nonce: string;
      readonly serverUrl: string;
      readonly webAppUrl?: string | undefined;
      readonly token: string;
    }
  | ({ readonly type: typeof CLIPPER_MESSAGES.bgClipPage } & BgClipPageMessageFields)
  | {
      readonly type: typeof CLIPPER_MESSAGES.uiClipArticle;
      readonly article: ExtractedArticle;
      readonly spaceId?: string | undefined;
      /**
       * `true` (default) collapses the save onto an existing clip of the same URL.
       * Region clips must pass `false`: their `article.markdown` only holds the picked
       * region, so deduping would overwrite the stored full-article body.
       */
      readonly dedupeByUrl?: boolean | undefined;
    }
  | ({ readonly type: typeof CLIPPER_MESSAGES.uiCreateHighlight } & HighlightSyncMessageFields)
  | ({ readonly type: typeof CLIPPER_MESSAGES.bgSyncHighlight } & HighlightSyncMessageFields)
  | {
      readonly type: typeof CLIPPER_MESSAGES.uiRestoreHighlight;
      readonly tabId?: number | undefined;
      readonly documentId: string;
      readonly anchor: ExtractedHighlightAnchor;
      readonly color?: CommentColor | undefined;
      readonly bodyMarkdown?: string | undefined;
    }
  | {
      readonly type: typeof CLIPPER_MESSAGES.uiUpdateHighlight;
      readonly commentId: string;
      readonly patch: { readonly color?: CommentColor; readonly bodyMarkdown?: string };
    }
  | {
      readonly type: typeof CLIPPER_MESSAGES.uiDeleteHighlight;
      readonly tabId?: number | undefined;
      readonly commentId: string;
      readonly documentId?: string | undefined;
    }
  | ({ readonly type: typeof CLIPPER_MESSAGES.uiClipSelection } & SelectionClipMessageFields)
  | ({ readonly type: typeof CLIPPER_MESSAGES.bgClipSelection } & SelectionClipMessageFields)
  | {
      readonly type: typeof CLIPPER_MESSAGES.uiDispatchAde;
      readonly tabId?: number | undefined;
      readonly url: string;
      readonly title?: string | undefined;
      readonly documentId?: string | undefined;
      readonly anchor: ExtractedHighlightAnchor;
      readonly prompt?: string | undefined;
    }
  | { readonly type: typeof CLIPPER_MESSAGES.flushOfflineQueue }
  | {
      readonly type: typeof CLIPPER_MESSAGES.retryOfflineQueueItem;
      readonly id: string;
      readonly confirmOutbound?: OutboundConfirmationMeta | undefined;
    }
  | ({ readonly type: typeof CLIPPER_MESSAGES.enqueueOfflineAction } & OfflineEnqueueRequest)
  | { readonly type: typeof CLIPPER_MESSAGES.clearOfflineQueue }
  | { readonly type: typeof CLIPPER_MESSAGES.removeOfflineQueueItem; readonly id: string }
  | { readonly type: typeof CLIPPER_MESSAGES.offlineQueueSnapshot }
  | {
      readonly type: typeof CLIPPER_MESSAGES.connectionChange;
      readonly serverUrl: string;
      readonly webAppUrl?: string | undefined;
      readonly token: string;
      readonly disposition?: ClipperConnectionDisposition | undefined;
    }
  | { readonly type: typeof CLIPPER_MESSAGES.quarantineList }
  | { readonly type: typeof CLIPPER_MESSAGES.quarantineExport; readonly scopeKey: string }
  | { readonly type: typeof CLIPPER_MESSAGES.quarantineDelete; readonly scopeKey: string }
  | { readonly type: typeof CLIPPER_MESSAGES.quarantineRecover; readonly scopeKey: string };

export type ClipperBackgroundMessageType = ClipperBackgroundMessage["type"];

export interface BackgroundQueuedActionReply {
  readonly ok: true;
  readonly queued: true;
  readonly message: string;
  readonly authRequired?: boolean | undefined;
  readonly snapshot?: unknown;
}

export type SendRuntimeResponse = (response: unknown) => void;
