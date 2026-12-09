import { asDocumentId, asHighlightId, asSpaceId } from "@inkade/core";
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
      url: anchor.url || senderTabUrl || article?.url || "",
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
      noteMarkdown: msg.noteMarkdown ?? "",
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
        const highlights = await client.highlights.list(res.document.id).catch(() => [res.highlight]);
        await pushHighlightsToTab(tabId, res.document.id, highlights, true);
        broadcastClipperStateChanged({
          tabId,
          url: hlPayload.url,
          documentId: res.document.id,
          reason: "highlight-create",
        });
        sendResponse({
          ok: true,
          documentId: res.document.id,
          highlights,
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
      const highlight = await client.highlights.create(docId, {
        quote: msg.anchor.quote,
        prefixContext: msg.anchor.prefixContext ?? "",
        suffixContext: msg.anchor.suffixContext ?? "",
        color: msg.color ?? "amber",
        noteMarkdown: msg.noteMarkdown ?? "",
      });
      const highlights = await client.highlights.list(docId).catch(() => [highlight]);
      await pushHighlightsToTab(tabId, docId, highlights, false);
      broadcastClipperStateChanged({ tabId, documentId: docId, reason: "highlight-restore" });
      sendResponse({ ok: true, highlight, highlights });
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
  if (!msg.highlightId || !msg.patch) return false;
  const highlightId = asHighlightId(msg.highlightId);
  void (async () => {
    try {
      const settings = await loadClipperSettings();
      const client = createClipperSdkClient(settings);
      const highlight = await client.highlights.update(highlightId, msg.patch);
      broadcastClipperStateChanged({
        tabId: senderTabId,
        documentId: highlight.documentId,
        reason: "highlight-update",
      });
      sendResponse({ ok: true, highlight });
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
  if (!msg.highlightId) return false;
  const highlightId = asHighlightId(msg.highlightId);
  const tabId = msg.tabId ?? senderTabId;
  const docId = msg.documentId ? asDocumentId(msg.documentId) : undefined;
  void (async () => {
    try {
      const settings = await loadClipperSettings();
      const client = createClipperSdkClient(settings);
      await client.highlights.delete(highlightId);
      if (tabId !== undefined && docId) {
        const highlights = await client.highlights.list(docId).catch(() => []);
        await updateTabClipBadge(tabId, { found: true, highlights });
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
          message: t("clipper.clipSuccess", { title: doc.title, images: 0 }),
          openUrl: resolveWebAppDocUrl(settings, doc.id),
        });
      },
    });
  })();
  return true;
}
