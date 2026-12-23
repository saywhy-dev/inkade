import type { ExtractedArticle } from "@inkade/clipper-core/utils";
import type { ClipLookupResult, ClipperTemplate } from "@inkade/core";
import { setInkadeLocale, useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { generateAiSummaryAndTags, isAiInterpreterReady } from "../../core/interpreter.ts";
import type { TabUiTriggerMessageType } from "../../shared/runtime-protocol.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import {
  requestHostOriginPermission,
  sendMessageEnsuringScript,
  type WebExtTab,
} from "../../shared/webext.ts";
import { statusError, statusSuccess } from "../shared/clipper-ui-helpers.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { usePopupClipActions } from "./usePopupClipActions.ts";
import { usePopupHighlightActions } from "./usePopupHighlightActions.ts";
import { SUPPORTED_LOCALES } from "@inkade/core";

interface PopupActionDeps {
  readonly userEditedFormRef: MutableRefObject<boolean>;
  readonly markUserEdited: () => void;
  readonly discardDraft: () => void;
  readonly flushPendingTags?: (() => string[]) | undefined;
  readonly applyTemplatePreview: (
    tpl: ClipperTemplate,
    article: ExtractedArticle,
    baseTags: readonly string[],
    commentList?: ClipLookupResult["comments"],
    options?: { readonly forceReplace?: boolean | undefined },
  ) => Promise<void> | void;
  readonly extractFromTab: (
    tab: WebExtTab,
    catalog: readonly ClipperTemplate[],
    baseTags: readonly string[],
    options?: { readonly forceReplace?: boolean | undefined },
  ) => Promise<unknown>;
}

/** Owns the auto-close timer lifecycle and exposes the post-clip scheduling callback. */
function useAutoCloseScheduler(): () => void {
  const autoCloseEnabled = useClipperSettingsStore((s) => s.settings.autoClosePopupOnClip);
  const autoCloseTimerRef = useRef<number | null>(null);
  useEffect(() => {
    return () => {
      if (autoCloseTimerRef.current !== null) {
        window.clearTimeout(autoCloseTimerRef.current);
      }
    };
  }, []);

  return useCallback(() => {
    if (!autoCloseEnabled || typeof window === "undefined") return;
    if (autoCloseTimerRef.current !== null) {
      window.clearTimeout(autoCloseTimerRef.current);
    }
    autoCloseTimerRef.current = window.setTimeout(() => {
      autoCloseTimerRef.current = null;
      window.close();
    }, 1200);
  }, [autoCloseEnabled]);
}

/** Toggles between the two shipped locales and persists the choice to settings. */
function useLocaleToggleAction(): () => Promise<void> {
  const { locale, setLocale } = useInkadeLocale();
  const saveSettingsPatch = useClipperSettingsStore((s) => s.saveSettingsPatch);

  return useCallback(async () => {
    const nextLocale = locale === SUPPORTED_LOCALES.byKey.ZhCn ? "en-US" : "zh-CN";
    const saved = await saveSettingsPatch({ locale: nextLocale });
    setInkadeLocale(saved.locale);
    setLocale(saved.locale);
  }, [locale, saveSettingsPatch, setLocale]);
}

/** Requests host-origin permission for the active tab and retries extraction when granted. */
function useGrantOriginPermissionAction(deps: PopupActionDeps): () => Promise<void> {
  const { t } = useInkadeTranslation();
  const defaultTags = useClipperSettingsStore((s) => s.settings.defaultTags);
  const patch = usePopupStore((s) => s.patch);

  return useCallback(async () => {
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
      void deps.extractFromTab(activeTab, usePopupStore.getState().templates, defaultTags);
    }
  }, [deps, patch, defaultTags, t]);
}

/** Triggers one of the in-page tab UI actions, then closes the popup. */
function useTriggerTabUiAction(): (messageType: TabUiTriggerMessageType) => Promise<void> {
  return useCallback(async (messageType: TabUiTriggerMessageType) => {
    const tabId = usePopupStore.getState().activeTab?.id;
    if (!tabId) return;
    await sendMessageEnsuringScript(tabId, "content-page-ui.js", { type: messageType });
    if (typeof window !== "undefined") window.close();
  }, []);
}

/** Selects a template and guards dirty edits before overwriting form content. */
function useSelectTemplateAction(deps: PopupActionDeps): {
  readonly handleSelectTemplate: (templateId: string) => void;
  readonly pendingReplaceKind: "template" | "reextract" | null;
  readonly handleRequestReextract: () => void;
  readonly handleKeepEdits: () => void;
  readonly handleConfirmReplace: () => void;
} {
  const { t } = useInkadeTranslation();
  const patch = usePopupStore((s) => s.patch);
  const defaultTags = useClipperSettingsStore((s) => s.settings.defaultTags);
  const [pendingTemplateId, setPendingTemplateId] = useState<string | null>(null);
  const [pendingReplaceKind, setPendingReplaceKind] = useState<"template" | "reextract" | null>(
    null,
  );

  const applyTemplateNow = useCallback(
    async (
      templateId: string,
      options?: { readonly forceReplace?: boolean | undefined },
    ): Promise<boolean> => {
      const state = usePopupStore.getState();
      const previousTemplateId = state.selectedTemplateId;
      const tpl = state.templates.find((item) => item.id === templateId);
      patch({ selectedTemplateId: templateId });
      if (tpl && state.extraction.status === "ready") {
        try {
          await deps.applyTemplatePreview(
            tpl,
            state.extraction.article,
            defaultTags,
            state.existingLookup?.comments,
            options,
          );
        } catch (error) {
          patch({
            selectedTemplateId: previousTemplateId,
            status: statusError(
              t("clipper.templateApplyFailed", {
                error: formatLocalizedClipperError(error, {
                  fallback: t("common.unknownError"),
                  t,
                }),
              }),
            ),
          });
          return false;
        }
      }
      return true;
    },
    [deps, patch, defaultTags, t],
  );

  const handleSelectTemplate = useCallback(
    (templateId: string) => {
      const state = usePopupStore.getState();
      if (state.selectedTemplateId === templateId) return;
      if (deps.userEditedFormRef.current || state.bodyEditedManually) {
        setPendingTemplateId(templateId);
        setPendingReplaceKind("template");
        return;
      }
      void applyTemplateNow(templateId);
    },
    [applyTemplateNow, deps],
  );

  const handleRequestReextract = useCallback(() => {
    const state = usePopupStore.getState();
    if (!state.activeTab) return;
    if (deps.userEditedFormRef.current || state.bodyEditedManually) {
      setPendingReplaceKind("reextract");
      return;
    }
    void deps.extractFromTab(state.activeTab, state.templates, defaultTags);
  }, [defaultTags, deps]);

  const handleKeepEdits = useCallback(() => {
    setPendingTemplateId(null);
    setPendingReplaceKind(null);
  }, []);

  const handleConfirmReplace = useCallback(() => {
    const state = usePopupStore.getState();
    const kind = pendingReplaceKind;
    const templateId = pendingTemplateId;
    if (kind === "template" && templateId) {
      const previousEdited = deps.userEditedFormRef.current;
      deps.userEditedFormRef.current = false;
      void (async () => {
        const applied = await applyTemplateNow(templateId, { forceReplace: true });
        if (!applied) {
          deps.userEditedFormRef.current = previousEdited;
          return;
        }
        setPendingTemplateId(null);
        setPendingReplaceKind(null);
      })();
      return;
    }
    if (kind === "reextract" && state.activeTab) {
      const activeTab = state.activeTab;
      const previousEdited = deps.userEditedFormRef.current;
      deps.userEditedFormRef.current = false;
      void (async () => {
        try {
          const result = await deps.extractFromTab(activeTab, state.templates, defaultTags, {
            forceReplace: true,
          });
          if (result === null) {
            deps.userEditedFormRef.current = previousEdited;
            return;
          }
          deps.discardDraft();
          setPendingTemplateId(null);
          setPendingReplaceKind(null);
        } catch (error) {
          deps.userEditedFormRef.current = previousEdited;
          patch({
            status: statusError(
              formatLocalizedClipperError(error, {
                fallback: t("common.unknownError"),
                t,
              }),
            ),
          });
        }
      })();
      return;
    }
    setPendingTemplateId(null);
    setPendingReplaceKind(null);
  }, [applyTemplateNow, defaultTags, deps, patch, pendingReplaceKind, pendingTemplateId, t]);

  return {
    handleSelectTemplate,
    pendingReplaceKind,
    handleRequestReextract,
    handleKeepEdits,
    handleConfirmReplace,
  };
}

/** Runs the AI summary/tag enrichment against the current extraction. */
function useRunAiEnrichAction(deps: PopupActionDeps): () => Promise<void> {
  const { t } = useInkadeTranslation();
  const settings = useClipperSettingsStore((s) => s.settings);
  const patch = usePopupStore((s) => s.patch);

  return useCallback(async () => {
    const state = usePopupStore.getState();
    if (state.aiEnriching || state.extraction.status !== "ready") return;
    const startedUrl = state.extraction.article.url;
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
      const latestState = usePopupStore.getState();
      if (
        latestState.extraction.status !== "ready" ||
        latestState.extraction.article.url !== startedUrl
      ) {
        return;
      }
      // Re-read the live tag list after await so user tag edits made during enrichment survive.
      const existingLower = new Set(latestState.tagsList.map((tag) => tag.toLowerCase()));
      const additions = res.tags.filter((tag) => !existingLower.has(tag.toLowerCase()));
      deps.markUserEdited();
      patch({
        ...(additions.length > 0 ? { tagsList: [...latestState.tagsList, ...additions] } : {}),
        ...(res.summary ? { aiSummaryText: res.summary } : {}),
        status: statusSuccess(t("clipper.aiEnrichSuccess")),
      });
    } catch (error) {
      patch({
        status: statusError(
          t("clipper.aiEnrichFailed", { error: formatLocalizedClipperError(error, { fallback: t("common.unknownError"), t }) }),
        ),
      });
    } finally {
      patch({ aiEnriching: false });
    }
  }, [deps, patch, settings.aiProvider, settings.serverUrl, settings.token, t]);
}

export function usePopupActions(deps: PopupActionDeps) {
  const scheduleAutoCloseIfEnabled = useAutoCloseScheduler();
  const handleToggleLocale = useLocaleToggleAction();
  const handleGrantOriginPermission = useGrantOriginPermissionAction(deps);
  const handleTriggerTabUi = useTriggerTabUiAction();
  const templateReplace = useSelectTemplateAction(deps);
  const handleRunAiEnrich = useRunAiEnrichAction(deps);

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
    ...templateReplace,
    handleRunAiEnrich,
    handleClipPage,
    ...highlightActions,
  };
}
