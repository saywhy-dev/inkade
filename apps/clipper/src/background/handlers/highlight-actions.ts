import type { EntityCommentRecord } from "@inkade/core/clipper-lite";
import { t } from "@inkade/i18n/clipper";
import { createClipperSdkClient } from "../../core/connection.ts";
import { syncHighlightToInkade, syncSelectionClipToInkade } from "../../core/sync.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { resolveWebAppDocUrl } from "../../shared/storage/settings.ts";
import type { SaveHighlightOfflinePayload } from "../../shared/storage/types.ts";
import {
  getWebExt,
  isRestrictedTabUrl,
  type WebExtTab,
} from "../../shared/webext.ts";
import { SEMANTIC_BADGE_ERROR, SEMANTIC_BADGE_SUCCESS } from "../types.ts";
import {
  broadcastClipperStateChanged,
  buildSelectionFallbackArticle,
  ensureScriptInjected,
  extractBundleFromTab,
  loadSettingsWithI18n,
  notifyTabToast,
  runBackgroundSyncAction,
  setTransientBadge,
  updateTabClipBadge,
} from "../utils.ts";
import { CORE_ENTITY_TYPES } from "@inkade/core/pure";

export async function pushHighlightsToTab(
  tabId: number | undefined,
  documentId: string,
  comments: readonly EntityCommentRecord[],
  injectContentUi: boolean,
): Promise<void> {
  if (tabId === undefined) return;
  if (injectContentUi) {
    await ensureScriptInjected(tabId, "content-page-ui.js");
  }
  await getWebExt()?.tabs
    ?.sendMessage(tabId, {
      type: CLIPPER_MESSAGES.renderHighlights,
      documentId,
      comments,
    })
    .catch(() => { /* tab content receiver may have been torn down */ });
  await updateTabClipBadge(tabId, { found: true, comments });
}

export async function handleSaveHighlightAction(
  tab: WebExtTab | undefined,
  fallbackSelectionText?: string,
): Promise<void> {
  if (!tab?.id || isRestrictedTabUrl(tab.url)) {
    await setTransientBadge(tab?.id, "!", SEMANTIC_BADGE_ERROR);
    await notifyTabToast(tab?.id, "error", t("clipper.clipRestrictedPageToast"));
    return;
  }

  const settings = await loadSettingsWithI18n();
  if (!settings.serverUrl || !settings.token) {
    await getWebExt()?.runtime?.openOptionsPage?.();
    return;
  }

  const bundle = await extractBundleFromTab(tab.id);
  const selection =
    bundle?.selection ??
    (fallbackSelectionText?.trim()
      ? {
          url: tab.url ?? "",
          title: tab.title ?? tab.url ?? "",
          quote: fallbackSelectionText.trim(),
          prefixContext: "",
          suffixContext: "",
        }
      : null);

  if (!selection) {
    await setTransientBadge(tab.id, "!", SEMANTIC_BADGE_ERROR);
    await notifyTabToast(tab.id, "error", t("clipper.clipNoSelectionToast"));
    return;
  }

  const hlPayload: SaveHighlightOfflinePayload = {
    url: selection.url || tab.url || "",
    title: bundle?.article.title ?? selection.title ?? tab.title,
    spaceId: settings.defaultSpaceId || undefined,
    tags: [...settings.defaultTags],
    extracted: bundle?.article,
    mirrorImages: settings.mirrorImages,
    saveHtmlSnapshot: settings.saveHtmlSnapshot,
    compressWebp: settings.compressImagesToWebp,
    anchor: {
      quote: selection.quote,
      prefixContext: selection.prefixContext,
      suffixContext: selection.suffixContext,
    },
    color: settings.highlightColor,
  };

  await runBackgroundSyncAction({
    delivery: { mode: "toast", tabId: tab.id, errorKey: "clipper.highlightFailed" },
    offlineAction: {
      kind: "save-highlight",
      label: hlPayload.title || selection.quote.slice(0, 48),
      payload: hlPayload,
    },
    run: async () => {
      const client = createClipperSdkClient(settings);
      const res = await syncHighlightToInkade(client, hlPayload);
      const allComments = await client.comments
        .list({ targetType: CORE_ENTITY_TYPES.byKey.Document, targetId: res.document.id })
        .catch(() => [res.comment]);
      await pushHighlightsToTab(tab.id, res.document.id, allComments, true);
      await notifyTabToast(
        tab.id,
        "success",
        res.createdClip
          ? t("clipper.highlightSuccessCreated", { title: res.document.title })
          : t("clipper.highlightSuccess", { title: res.document.title }),
        resolveWebAppDocUrl(settings, res.document.id),
      );
      broadcastClipperStateChanged({
        tabId: tab.id,
        url: hlPayload.url,
        documentId: res.document.id,
        reason: "highlight-create",
      });
    },
  });
}

export async function handleClipSelectionOnlyAction(
  tab: WebExtTab | undefined,
  fallbackSelectionText?: string,
): Promise<void> {
  if (!tab?.id || isRestrictedTabUrl(tab.url)) {
    await setTransientBadge(tab?.id, "!", SEMANTIC_BADGE_ERROR);
    await notifyTabToast(tab?.id, "error", t("clipper.clipRestrictedPageToast"));
    return;
  }
  const settings = await loadSettingsWithI18n();
  if (!settings.serverUrl || !settings.token) {
    await getWebExt()?.runtime?.openOptionsPage?.();
    return;
  }

  const bundle = await extractBundleFromTab(tab.id);
  const selectionMd = bundle?.selectionMarkdown?.trim() || fallbackSelectionText?.trim();
  if (!selectionMd) {
    await setTransientBadge(tab.id, "!", SEMANTIC_BADGE_ERROR);
    await notifyTabToast(tab.id, "error", t("clipper.clipNoSelectionToast"));
    return;
  }

  const title = bundle?.article.title ?? tab.title ?? tab.url ?? "Selection Clip";
  const url = tab.url ?? "";

  await runBackgroundSyncAction({
    delivery: { mode: "toast", tabId: tab.id, errorKey: "clipper.clipFailed" },
    offlineAction: {
      kind: "clip-page",
      label: title,
      payload: {
        extracted: buildSelectionFallbackArticle(url, title, selectionMd),
        spaceId: settings.defaultSpaceId || undefined,
        tags: [...settings.defaultTags],
        mode: "client-dom",
        mirrorImages: false,
        saveHtmlSnapshot: false,
      },
    },
    queuedMessage: t("clipper.selectionClipQueuedOffline", { title }),
    run: async () => {
      const client = createClipperSdkClient(settings);
      const doc = await syncSelectionClipToInkade(client, {
        url,
        title,
        selectionMarkdown: selectionMd,
        spaceId: settings.defaultSpaceId || undefined,
        tags: settings.defaultTags,
      });
      await setTransientBadge(tab.id, "✓", SEMANTIC_BADGE_SUCCESS);
      await notifyTabToast(
        tab.id,
        "success",
        t("clipper.selectionClipSuccess", { title: doc.title }),
        resolveWebAppDocUrl(settings, doc.id),
      );
      broadcastClipperStateChanged({
        tabId: tab.id,
        url,
        documentId: doc.id,
        reason: "clip-selection",
      });
    },
  });
}
