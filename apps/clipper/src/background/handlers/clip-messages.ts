import { asDocumentId, asSpaceId } from "@inkade/core/clipper-lite";
import { t } from "@inkade/i18n/clipper";
import { createClipperSdkClient } from "../../core/connection.ts";
import {
  buildResolvedClipPlanPayload,
  executeUnifiedClip,
  resolveTemplatePlanForArticle,
} from "../../core/unified-clip.ts";
import type {
  CLIPPER_MESSAGES,
  ClipperBackgroundMessage,
  SendRuntimeResponse,
} from "../../shared/runtime-protocol.ts";
import { resolveWebAppDocUrl } from "../../shared/storage/settings.ts";
import type { ClipPageOfflinePayload } from "../../shared/storage/types.ts";
import {
  awaitTrackedBackgroundTasks,
  broadcastClipperStateChanged,
  formatClipSuccessMessage,
  loadActiveTemplates,
  loadSettingsWithI18n,
  runBackgroundSyncAction,
  trackBackgroundTask,
  updateTabClipBadge,
} from "../utils.ts";

export function handleBgClipPageMessage(
  msg: Extract<ClipperBackgroundMessage, { readonly type: typeof CLIPPER_MESSAGES.bgClipPage }>,
  senderTabId: number | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  const article = msg.article ?? msg.extracted;
  if (!article) return false;

  const targetTabId = msg.tabId ?? senderTabId;
  void (async () => {
    const settings = await loadSettingsWithI18n();
    if (!settings.serverUrl || !settings.token) {
      sendResponse({ ok: false, error: t("clipper.setupPromptTitle") });
      return;
    }
    const templates = msg.markdownOverride === undefined ? await loadActiveTemplates() : undefined;
    let offlinePayload: ClipPageOfflinePayload = {
      extracted: article,
      spaceId:
        (msg.spaceId ? asSpaceId(msg.spaceId) : undefined) ?? (settings.defaultSpaceId || undefined),
      title: msg.title,
      markdownOverride: msg.markdownOverride,
      personalNote: msg.personalNote,
      tags: msg.tags ? [...msg.tags] : [...settings.defaultTags],
      properties: msg.properties,
      existingDocumentId: msg.existingDocumentId ? asDocumentId(msg.existingDocumentId) : undefined,
      updateMetadataOnly: msg.updateMetadataOnly,
      mode: msg.mode ?? settings.clipMode,
      mirrorImages: msg.mirrorImages ?? settings.mirrorImages,
      compressWebp: settings.compressImagesToWebp,
      saveHtmlSnapshot: msg.saveHtmlSnapshot ?? settings.saveHtmlSnapshot,
      appendToDaily: msg.appendToDaily ?? settings.defaultAppendToDaily,
      dailyLineOverride: msg.dailyLineOverride,
      templateBehavior: msg.templateBehavior,
      dedupeByUrl: msg.dedupeByUrl ?? false,
      preserveExistingTags: msg.preserveExistingTags ?? false,
    };
    const offlineAction = {
      kind: "clip-page" as const,
      label: msg.title || article.title,
      get payload(): ClipPageOfflinePayload {
        return offlinePayload;
      },
    };

    await runBackgroundSyncAction({
      delivery: { mode: "reply", sendResponse },
      offlineAction,
      run: async () => {
        const client = createClipperSdkClient(settings);
        if (templates) {
          const resolvedPlan = await resolveTemplatePlanForArticle({
            article,
            templates,
            aiProvider: settings.aiProvider,
            client,
            templateIdOverride: msg.templateIdOverride,
          });
          const planned = buildResolvedClipPlanPayload({
            extractedTitle: article.title,
            base: offlinePayload,
            template: resolvedPlan.template,
            plan: resolvedPlan.plan,
            preferTemplateDefaults: msg.markdownOverride === undefined,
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
        } else if (msg.templateBehavior) {
          offlinePayload = { ...offlinePayload, templateBehavior: msg.templateBehavior };
        }
        const res = await executeUnifiedClip(client, {
          ...offlinePayload,
          ...(msg.ingestedDocumentId
            ? { ingestedDocumentId: asDocumentId(msg.ingestedDocumentId) }
            : {}),
          aiProvider: settings.aiProvider,
          asyncMirror: settings.autoMirrorImagesAsync,
          fastAsyncRaceMs: 1500,
          onBackgroundTasks: trackBackgroundTask,
        });
        const docId = res.document?.id;
        const docTitle = res.document?.title ?? article.title;
        if (targetTabId !== undefined && res.document) {
          await updateTabClipBadge(targetTabId, { found: true, comments: [] });
        }
        broadcastClipperStateChanged({
          tabId: targetTabId,
          url: article.url,
          documentId: docId,
          reason: "clip",
        });
        await awaitTrackedBackgroundTasks();
        sendResponse({
          ok: true,
          document: res.document,
          mirroredImages: res.mirroredImages,
          mirrorPending: res.mirrorPending,
          dailyOnly: res.dailyOnly,
          message: msg.updateMetadataOnly
            ? t("clipper.sidePanelMetaSaved")
            : formatClipSuccessMessage(res, docTitle),
          openUrl: docId ? resolveWebAppDocUrl(settings, docId) : undefined,
        });
      },
    });
  })();
  return true;
}

export function handleUiClipArticleMessage(
  msg: Extract<ClipperBackgroundMessage, { readonly type: typeof CLIPPER_MESSAGES.uiClipArticle }>,
  senderTabId: number | undefined,
  sendResponse: SendRuntimeResponse,
): boolean {
  if (!msg.article) return false;

  const article = msg.article;
  void (async () => {
    const settings = await loadSettingsWithI18n();
    if (!settings.serverUrl || !settings.token) {
      sendResponse({ ok: false, error: t("clipper.setupPromptTitle") });
      return;
    }
    const templates = await loadActiveTemplates();
    let clipPayload: ClipPageOfflinePayload = {
      extracted: article,
      spaceId:
        (msg.spaceId ? asSpaceId(msg.spaceId) : undefined) ?? (settings.defaultSpaceId || undefined),
      tags: [...settings.defaultTags],
      mode: "client-dom",
      mirrorImages: settings.mirrorImages,
      asyncMirror: settings.autoMirrorImagesAsync,
      compressWebp: settings.compressImagesToWebp,
      saveHtmlSnapshot: settings.saveHtmlSnapshot,
      appendToDaily: settings.defaultAppendToDaily,
      // Reader "Save" collapses onto the existing clip; region clips opt out so a picked
      // fragment can never replace a previously captured full-article body.
      dedupeByUrl: msg.dedupeByUrl ?? true,
      preserveExistingTags: true,
    };
    const offlineAction = {
      kind: "clip-page" as const,
      label: article.title,
      get payload(): ClipPageOfflinePayload {
        return clipPayload;
      },
    };

    await runBackgroundSyncAction({
      delivery: { mode: "reply", sendResponse },
      offlineAction,
      run: async () => {
        const client = createClipperSdkClient(settings);
        const resolvedPlan = await resolveTemplatePlanForArticle({
          article,
          templates,
          aiProvider: settings.aiProvider,
          client,
        });
        const planned = buildResolvedClipPlanPayload({
          extractedTitle: article.title,
          base: clipPayload,
          template: resolvedPlan.template,
          plan: resolvedPlan.plan,
          preferTemplateDefaults: true,
        });
        clipPayload = {
          ...clipPayload,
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
          ...clipPayload,
          aiProvider: settings.aiProvider,
          fastAsyncRaceMs: 1500,
          onBackgroundTasks: trackBackgroundTask,
        });
        const docId = res.document?.id;
        const docTitle = res.document?.title ?? article.title;
        if (senderTabId !== undefined && res.document) {
          await updateTabClipBadge(senderTabId, { found: true, comments: [] });
        }
        broadcastClipperStateChanged({
          tabId: senderTabId,
          url: article.url,
          documentId: docId,
          reason: "clip",
        });
        await awaitTrackedBackgroundTasks();
        sendResponse({
          ok: true,
          message: formatClipSuccessMessage(res, docTitle),
          openUrl: docId ? resolveWebAppDocUrl(settings, docId) : undefined,
        });
      },
    });
  })();
  return true;
}
