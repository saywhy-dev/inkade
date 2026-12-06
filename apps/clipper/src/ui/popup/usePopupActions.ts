import type { ExtractedArticle } from "@inkade/clipper-core/extractor";
import type { ClipLookupResult, ClipperTemplate } from "@inkade/core";
import { setInkadeLocale, useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import { generateAiSummaryAndTags, isAiInterpreterReady } from "../../core/interpreter.ts";
import type { TabUiTriggerMessageType } from "../../shared/runtime-protocol.ts";
import {
  formatErrorMessage,
  requestHostOriginPermission,
  sendMessageEnsuringScript,
  type WebExtTab,
} from "../../shared/webext.ts";
import { statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { usePopupClipActions } from "./usePopupClipActions.ts";
import { usePopupHighlightActions } from "./usePopupHighlightActions.ts";

export function usePopupActions(deps: {
  readonly userEditedFormRef: MutableRefObject<boolean>;
  readonly markUserEdited: () => void;
  readonly discardDraft: () => void;
  readonly flushPendingTags?: (() => string[]) | undefined;
  readonly applyTemplatePreview: (
    tpl: ClipperTemplate,
    article: ExtractedArticle,
    baseTags: readonly string[],
    hlList?: ClipLookupResult["highlights"],
  ) => void;
  readonly extractFromTab: (
    tab: WebExtTab,
    catalog: readonly ClipperTemplate[],
    baseTags: readonly string[],
  ) => Promise<unknown>;
}) {
  const { t } = useInkadeTranslation();
  const { locale, setLocale } = useInkadeLocale();
  const settings = useClipperSettingsStore((s) => s.settings);
  const saveSettingsPatch = useClipperSettingsStore((s) => s.saveSettingsPatch);
  const patch = usePopupStore((s) => s.patch);

  const autoCloseTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (autoCloseTimerRef.current !== null) {
        window.clearTimeout(autoCloseTimerRef.current);
      }
    };
  }, []);

  const scheduleAutoCloseIfEnabled = useCallback(() => {
    if (!settings.autoClosePopupOnClip || typeof window === "undefined") return;
    autoCloseTimerRef.current = window.setTimeout(() => window.close(), 1200);
  }, [settings.autoClosePopupOnClip]);

  const handleToggleLocale = useCallback(async () => {
    const nextLocale = locale === "zh-CN" ? "en-US" : "zh-CN";
    const saved = await saveSettingsPatch({ locale: nextLocale });
    setInkadeLocale(saved.locale);
    setLocale(saved.locale);
  }, [locale, saveSettingsPatch, setLocale]);

  const handleGrantOriginPermission = useCallback(async () => {
    const activeTab = usePopupStore.getState().activeTab;
    if (!activeTab?.url) return;
    const granted = await requestHostOriginPermission(activeTab.url);
    patch({
      missingHostPermission: !granted,
      status: granted
        ? statusSuccess(t("clipper.hostPermGranted", { origin: new URL(activeTab.url).origin }))
        : statusError(t("clipper.hostPermDenied")),
    });
    if (granted && activeTab.id) {
      void deps.extractFromTab(activeTab, usePopupStore.getState().templates, settings.defaultTags);
    }
  }, [deps, patch, settings.defaultTags, t]);

  const handleTriggerTabUi = useCallback(async (messageType: TabUiTriggerMessageType) => {
    const tabId = usePopupStore.getState().activeTab?.id;
    if (!tabId) return;
    await sendMessageEnsuringScript(tabId, "content-page-ui.js", { type: messageType });
    if (typeof window !== "undefined") window.close();
  }, []);

  const handleSelectTemplate = useCallback(
    (templateId: string) => {
      const state = usePopupStore.getState();
      patch({ selectedTemplateId: templateId });
      const tpl = state.templates.find((item) => item.id === templateId);
      if (tpl && state.extraction.status === "ready") {
        deps.applyTemplatePreview(
          tpl,
          state.extraction.article,
          settings.defaultTags,
          state.existingLookup?.highlights,
        );
        deps.markUserEdited();
      }
    },
    [deps, patch, settings.defaultTags],
  );

  const handleRunAiEnrich = useCallback(async () => {
    const state = usePopupStore.getState();
    if (state.extraction.status !== "ready") return;
    const serverConn =
      settings.serverUrl.trim() && settings.token.trim()
        ? { serverUrl: settings.serverUrl.trim(), token: settings.token.trim() }
        : undefined;
    if (!isAiInterpreterReady(settings.aiProvider, serverConn)) {
      patch({ status: statusError(t("clipper.aiNotConfiguredHint")) });
      return;
    }
    patch({ aiEnriching: true, status: null });
    try {
      const res = await generateAiSummaryAndTags(
        settings.aiProvider,
        state.extraction.article,
        undefined,
        serverConn,
      );
      const existingLower = new Set(state.tagsList.map((tag) => tag.toLowerCase()));
      const additions = res.tags.filter((tag) => !existingLower.has(tag.toLowerCase()));
      deps.markUserEdited();
      patch({
        ...(additions.length > 0 ? { tagsList: [...state.tagsList, ...additions] } : {}),
        ...(res.summary ? { aiSummaryText: res.summary } : {}),
        status: statusSuccess(t("clipper.aiEnrichSuccess")),
      });
    } catch (error) {
      patch({
        status: statusError(
          t("clipper.aiEnrichFailed", { error: formatErrorMessage(error, t("common.unknownError")) }),
        ),
      });
    } finally {
      patch({ aiEnriching: false });
    }
  }, [deps, patch, settings.aiProvider, settings.serverUrl, settings.token, t]);

  const handleClipPage = usePopupClipActions({
    discardDraft: deps.discardDraft,
    scheduleAutoCloseIfEnabled,
    flushPendingTags: deps.flushPendingTags,
  });
  const highlightActions = usePopupHighlightActions({
    discardDraft: deps.discardDraft,
    scheduleAutoCloseIfEnabled,
  });

  return {
    handleToggleLocale,
    handleGrantOriginPermission,
    handleTriggerTabUi,
    handleSelectTemplate,
    handleRunAiEnrich,
    handleClipPage,
    ...highlightActions,
  };
}
