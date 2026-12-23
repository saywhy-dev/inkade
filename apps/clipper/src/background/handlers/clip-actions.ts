import { t } from "@inkade/i18n/clipper";
import { createClipperSdkClient } from "../../core/connection.ts";
import { saveImageClipToInkade } from "../../core/sync.ts";
import {
  buildResolvedClipPlanPayload,
  executeUnifiedClip,
  resolveTemplatePlanForArticle,
} from "../../core/unified-clip.ts";
import { resolveWebAppDocUrl } from "../../shared/storage/settings.ts";
import type { ClipPageOfflinePayload } from "../../shared/storage/types.ts";
import {
  getWebExt,
  isRestrictedTabUrl,
  type WebExtTab,
} from "../../shared/webext.ts";
import { SEMANTIC_BADGE_ERROR, SEMANTIC_BADGE_SUCCESS } from "../types.ts";
import {
  awaitTrackedBackgroundTasks,
  broadcastClipperStateChanged,
  extractBundleFromTab,
  formatClipSuccessMessage,
  loadActiveTemplates,
  loadSettingsWithI18n,
  notifyTabToast,
  runBackgroundSyncAction,
  setTransientBadge,
  trackBackgroundTask,
} from "../utils.ts";

export async function handleClipPageAction(
  tab: WebExtTab | undefined,
  usePointerTarget = false,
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

  const bundle = await extractBundleFromTab(tab.id, usePointerTarget);
  if (!bundle) {
    await setTransientBadge(tab.id, "!", SEMANTIC_BADGE_ERROR);
    await notifyTabToast(tab.id, "error", t("clipper.clipExtractFailedToast"));
    return;
  }

  const templates = await loadActiveTemplates();
  let offlinePayload: ClipPageOfflinePayload = {
    extracted: bundle.article,
    spaceId: settings.defaultSpaceId || undefined,
    tags: [...settings.defaultTags],
    mode: settings.clipMode,
    mirrorImages: settings.mirrorImages,
    compressWebp: settings.compressImagesToWebp,
    saveHtmlSnapshot: settings.saveHtmlSnapshot,
    appendToDaily: settings.defaultAppendToDaily,
    dedupeByUrl: true,
    preserveExistingTags: true,
  };
  const offlineAction = {
    kind: "clip-page" as const,
    label: bundle.article.title,
    get payload(): ClipPageOfflinePayload {
      return offlinePayload;
    },
  };

  await runBackgroundSyncAction({
    delivery: { mode: "toast", tabId: tab.id, errorKey: "clipper.clipFailed" },
    offlineAction,
    queuedMessage:
      offlinePayload.mode === "server-ingest"
        ? t("clipper.clipQueuedAwaitConfirm", { title: bundle.article.title })
        : undefined,
    run: async () => {
      const client = createClipperSdkClient(settings);
      const resolvedPlan = await resolveTemplatePlanForArticle({
        article: bundle.article,
        templates,
        aiProvider: settings.aiProvider,
        client,
        selection: bundle.selection,
        selectionMarkdown: bundle.selectionMarkdown,
      });
      const planned = buildResolvedClipPlanPayload({
        extractedTitle: bundle.article.title,
        base: offlinePayload,
        template: resolvedPlan.template,
        plan: resolvedPlan.plan,
        preferTemplateDefaults: true,
      });
      offlinePayload = {
        ...offlinePayload,
        title: planned.title,
        markdownOverride: planned.markdownOverride,
        tags: planned.tags,
        properties: planned.properties,
        dailyLineOverride: planned.dailyLineOverride,
        appendToDaily: planned.appendToDaily,
        mirrorImages: planned.mirrorImages,
        saveHtmlSnapshot: planned.saveHtmlSnapshot,
        spaceId: planned.spaceId,
        templateBehavior: planned.templateBehavior,
      };
      const res = await executeUnifiedClip(client, {
        ...offlinePayload,
        aiProvider: settings.aiProvider,
        selection: bundle.selection,
        selectionMarkdown: bundle.selectionMarkdown,
        asyncMirror: settings.autoMirrorImagesAsync,
        onBackgroundTasks: trackBackgroundTask,
      });
      const docId = res.document?.id;
      const docTitle = res.document?.title ?? bundle.article.title;
      const openUrl = docId ? resolveWebAppDocUrl(settings, docId) : undefined;
      await setTransientBadge(
        tab.id,
        "✓",
        SEMANTIC_BADGE_SUCCESS,
        res.document ? { found: true, comments: [] } : null,
      );
      await notifyTabToast(tab.id, "success", formatClipSuccessMessage(res, docTitle), openUrl);
      broadcastClipperStateChanged({
        tabId: tab.id,
        url: bundle.article.url,
        documentId: docId,
        reason: "clip",
      });
    },
  });
  await awaitTrackedBackgroundTasks();
}

export async function handleClipLinkAction(
  linkUrl: string,
  tab: WebExtTab | undefined,
): Promise<void> {
  const settings = await loadSettingsWithI18n();
  if (!settings.serverUrl || !settings.token) {
    await getWebExt()?.runtime?.openOptionsPage?.();
    return;
  }

  const defaultSpaceId = settings.defaultSpaceId || undefined;
  const ingestPayload = {
    url: linkUrl,
    ...(defaultSpaceId ? { spaceId: defaultSpaceId } : {}),
    tags: [...settings.defaultTags],
    mirrorImages: settings.mirrorImages,
    saveHtmlSnapshot: settings.saveHtmlSnapshot,
  };

  await runBackgroundSyncAction({
    delivery: { mode: "toast", tabId: tab?.id, errorKey: "clipper.clipFailed" },
    offlineAction: { kind: "ingest-url", label: linkUrl, payload: ingestPayload },
    queuedMessage: t("clipper.clipLinkQueuedOffline", { title: linkUrl }),
    run: async () => {
      const client = createClipperSdkClient(settings);
      const res = await client.clips.ingestUrl(ingestPayload);
      await setTransientBadge(tab?.id, "✓", SEMANTIC_BADGE_SUCCESS);
      await notifyTabToast(
        tab?.id,
        "success",
        t("clipper.linkClippedNotice", { title: res.document.title }),
        resolveWebAppDocUrl(settings, res.document.id),
      );
      broadcastClipperStateChanged({
        tabId: tab?.id,
        url: linkUrl,
        documentId: res.document.id,
        reason: "clip-link",
      });
    },
  });
}

export async function handleSaveImageAction(
  srcUrl: string,
  tab: WebExtTab | undefined,
): Promise<void> {
  const settings = await loadSettingsWithI18n();
  if (!settings.serverUrl || !settings.token) {
    await getWebExt()?.runtime?.openOptionsPage?.();
    return;
  }

  await runBackgroundSyncAction({
    delivery: { mode: "toast", tabId: tab?.id, errorKey: "clipper.clipFailed" },
    run: async () => {
      const client = createClipperSdkClient(settings);
      const res = await saveImageClipToInkade(client, {
        imageUrl: srcUrl,
        pageUrl: tab?.url ?? srcUrl,
        pageTitle: tab?.title,
        spaceId: settings.defaultSpaceId || undefined,
        tags: settings.defaultTags,
      });
      await setTransientBadge(tab?.id, "✓", SEMANTIC_BADGE_SUCCESS);
      await notifyTabToast(
        tab?.id,
        "success",
        t("clipper.imageClippedNotice", { title: res.document.title }),
        resolveWebAppDocUrl(settings, res.document.id),
      );
      broadcastClipperStateChanged({
        tabId: tab?.id,
        url: tab?.url,
        documentId: res.document.id,
        reason: "clip-image",
      });
    },
  });
}
