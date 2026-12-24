import { asDocumentId, asEntityCommentId, asSpaceId } from "@inkade/core/clipper-lite";
import { PROTOCOL_LITE_CLASS_A_ENTITY_TYPES } from "@inkade/core/protocol-lite";
import { t } from "@inkade/i18n/clipper";
import { createClipperSdkClient } from "../../core/connection.ts";
import { syncHighlightToInkade, syncSelectionClipToInkade } from "../../core/sync.ts";
import type {
  CLIPPER_MESSAGES,
  ClipperBackgroundMessage,
  SendRuntimeResponse,
} from "../../shared/runtime-protocol.ts";
import { loadClipperSettings, resolveWebAppDocUrl } from "../../shared/storage/settings.ts";
import type { SaveHighlightOfflinePayload } from "../../shared/storage/types.ts";
import { formatErrorMessage } from "../../shared/webext.ts";
import {
  broadcastClipperStateChanged,
  buildSelectionFallbackArticle,
  extractBundleFromTab,
  loadSettingsWithI18n,
  runBackgroundSyncAction,
  updateTabClipBadge,
} from "../utils.ts";
import { pushHighlightsToTab } from "./highlight-actions.ts";
import { COMMENT_ANCHOR_KINDS, CORE_ENTITY_TYPES } from "@inkade/core/pure";

export function handleCreateHighlightMessage(
  msg: Extract<
    ClipperBackgroundMessage,
    {
      readonly type:
        | typeof CLIPPER_MESSAGES.uiCreateHighlight
        | typeof CLIPPER_MESSAGES.bgSyncHighlight;
    }
  >,
  senderTabId: number | undefined,
  senderTabUrl: string | undefined,
  senderTabTitle: string | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.anchor) return false;
  const anchor = msg.anchor;
  const tabId = msg.tabId ?? senderTabId;
  void (async () => {
    const settings = await loadSettingsWithI18n();
    if (!settings.serverUrl || !settings.token) {
      sendResponse({ ok: false, error: t("clipper.setupPromptTitle") });
      return;
    }
    const article =
      msg.article ?? (tabId ? (await extractBundleFromTab(tabId))?.article : undefined);
    const hlPayload: SaveHighlightOfflinePayload = {
      url: anchor.url || msg.url || article?.url || senderTabUrl || "",
      title: msg.title ?? article?.title ?? anchor.title ?? senderTabTitle,
      spaceId:
        (msg.spaceId ? asSpaceId(msg.spaceId) : undefined) ?? (settings.defaultSpaceId || undefined),
      tags: msg.tags ? [...msg.tags] : [...settings.defaultTags],
      extracted: article,
      existingDocumentId: msg.existingDocumentId ? asDocumentId(msg.existingDocumentId) : undefined,
      mirrorImages: msg.mirrorImages ?? settings.mirrorImages,
      saveHtmlSnapshot: msg.saveHtmlSnapshot ?? settings.saveHtmlSnapshot,
      compressWebp: settings.compressImagesToWebp,
      anchor,
      color: msg.color ?? settings.highlightColor,
      bodyMarkdown: msg.bodyMarkdown ?? "",
    };

    await runBackgroundSyncAction({
      delivery: { mode: "reply", sendResponse },
      offlineAction: {
        kind: "save-highlight",
        label: hlPayload.title || anchor.quote.slice(0, 48),
        payload: hlPayload,
      },
      run: async () => {
        const client = createClipperSdkClient(settings);
        const res = await syncHighlightToInkade(client, hlPayload);
        const comments = await client.comments
          .list({ targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: res.document.id })
          .catch(() => [res.comment]);
        await pushHighlightsToTab(tabId, res.document.id, comments, true);
        broadcastClipperStateChanged({
          tabId,
          url: hlPayload.url,
          documentId: res.document.id,
          reason: "highlight-create",
        });
        sendResponse({
          ok: true,
          documentId: res.document.id,
          comment: res.comment,
          comments,
          createdClip: res.createdClip,
          message: res.createdClip
            ? t("clipper.highlightSuccessCreated", { title: res.document.title })
            : t("clipper.highlightSuccess", { title: res.document.title }),
          openUrl: resolveWebAppDocUrl(settings, res.document.id),
        });
      },
    });
  })();
  return true;
}

export function handleRestoreHighlightMessage(
  msg: Extract<
    ClipperBackgroundMessage,
    { readonly type: typeof CLIPPER_MESSAGES.uiRestoreHighlight }
  >,
  senderTabId: number | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.documentId || !msg.anchor) return false;
  const docId = asDocumentId(msg.documentId);
  const tabId = msg.tabId ?? senderTabId;
  void (async () => {
    try {
      const settings = await loadClipperSettings();
      const client = createClipperSdkClient(settings);
      const comment = await client.comments.create({
        targetType: CORE_ENTITY_TYPES.byKey.Document,
        targetId: docId,
        anchorKind: COMMENT_ANCHOR_KINDS.byKey.TextQuote,
        anchor: {
          quote: msg.anchor.quote,
          prefixContext: msg.anchor.prefixContext ?? "",
          suffixContext: msg.anchor.suffixContext ?? "",
        },
        color: msg.color ?? "amber",
        bodyMarkdown: msg.bodyMarkdown ?? "",
      });
      const comments = await client.comments
        .list({ targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: docId })
        .catch(() => [comment]);
      await pushHighlightsToTab(tabId, docId, comments, false);
      broadcastClipperStateChanged({ tabId, documentId: docId, reason: "highlight-restore" });
      sendResponse({ ok: true, comment, comments });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

export function handleUpdateHighlightMessage(
  msg: Extract<
    ClipperBackgroundMessage,
    { readonly type: typeof CLIPPER_MESSAGES.uiUpdateHighlight }
  >,
  senderTabId: number | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.commentId || !msg.patch) return false;
  const commentId = asEntityCommentId(msg.commentId);
  void (async () => {
    try {
      const settings = await loadClipperSettings();
      const client = createClipperSdkClient(settings);
      const comment = await client.comments.update(commentId, msg.patch);
      broadcastClipperStateChanged({
        tabId: senderTabId,
        documentId:
          comment.targetType === PROTOCOL_LITE_CLASS_A_ENTITY_TYPES.byKey.Document
            ? comment.targetId
            : undefined,
        reason: "highlight-update",
      });
      sendResponse({ ok: true, comment });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

export function handleDeleteHighlightMessage(
  msg: Extract<
    ClipperBackgroundMessage,
    { readonly type: typeof CLIPPER_MESSAGES.uiDeleteHighlight }
  >,
  senderTabId: number | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.commentId) return false;
  const commentId = asEntityCommentId(msg.commentId);
  const tabId = msg.tabId ?? senderTabId;
  const docId = msg.documentId ? asDocumentId(msg.documentId) : undefined;
  void (async () => {
    try {
      const settings = await loadClipperSettings();
      const client = createClipperSdkClient(settings);
      await client.comments.delete(commentId);
      if (tabId !== undefined && docId) {
        const comments = await client.comments
          .list({ targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: docId })
          .catch((err: unknown) => {
            console.warn(
              "[inkade-clipper] failed refreshing highlight badge after delete; keeping existing badge",
              { tabId, documentId: docId, err },
            );
            return null;
          });
        if (comments !== null) {
          await updateTabClipBadge(tabId, { found: true, comments });
        }
      }
      broadcastClipperStateChanged({ tabId, documentId: docId, reason: "highlight-delete" });
      sendResponse({ ok: true });
    } catch (err) {
      sendResponse({ ok: false, error: formatErrorMessage(err) });
    }
  })();
  return true;
}

export function handleClipSelectionMessage(
  msg: Extract<
    ClipperBackgroundMessage,
    {
      readonly type:
        | typeof CLIPPER_MESSAGES.uiClipSelection
        | typeof CLIPPER_MESSAGES.bgClipSelection;
    }
  >,
  senderTabId: number | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.url || !msg.selectionMarkdown) return false;
  const title = msg.title ?? msg.url;
  const spaceId = msg.spaceId ? asSpaceId(msg.spaceId) : undefined;
  const tabId = msg.tabId ?? senderTabId;
  void (async () => {
    const settings = await loadSettingsWithI18n();
    if (!settings.serverUrl || !settings.token) {
      sendResponse({ ok: false, error: t("clipper.setupPromptTitle") });
      return;
    }
    const effectiveSpace = spaceId ?? (settings.defaultSpaceId || undefined);
    const effectiveTags = msg.tags ? [...msg.tags] : [...settings.defaultTags];

    await runBackgroundSyncAction({
      delivery: { mode: "reply", sendResponse },
      offlineAction: {
        kind: "clip-page",
        label: title,
        payload: {
          extracted: buildSelectionFallbackArticle(msg.url, title, msg.selectionMarkdown),
          spaceId: effectiveSpace,
          tags: effectiveTags,
          mode: "client-dom",
          mirrorImages: false,
          saveHtmlSnapshot: false,
        },
      },
      queuedMessage: t("clipper.selectionClipQueuedOffline", { title }),
      run: async () => {
        const client = createClipperSdkClient(settings);
        const doc = await syncSelectionClipToInkade(client, {
          url: msg.url,
          title,
          selectionMarkdown: msg.selectionMarkdown,
          spaceId: effectiveSpace,
          tags: effectiveTags,
        });
        broadcastClipperStateChanged({
          tabId,
          url: msg.url,
          documentId: doc.id,
          reason: "clip-selection",
        });
        sendResponse({
          ok: true,
          documentId: doc.id,
          message: t("clipper.selectionClipSuccess", { title: doc.title }),
          openUrl: resolveWebAppDocUrl(settings, doc.id),
        });
      },
    });
  })();
  return true;
}
