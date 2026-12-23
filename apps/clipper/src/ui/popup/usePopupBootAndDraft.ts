import { matchTemplateForPage } from "@inkade/clipper-core/templates/matcher";
import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import {
  parseArticleSnapshotDocument,
  type ExtractedArticle,
  type PageExtractionBundle,
} from "@inkade/clipper-core/utils";
import type { ClipLookupResult, ClipperTemplate } from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  createClipperSdkClient,
  lookupClipState,
  resolveClipperConnection,
} from "../../core/connection.ts";
import { commentsToTemplateHighlights } from "../../shared/comment-helpers.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { loadPopupDraft } from "../../shared/storage/popup-draft.ts";
import { loadClipperSettings, parseTagsCsv } from "../../shared/storage/settings.ts";
import {
  loadCachedWorkspaceTags,
  saveCachedWorkspaceTags,
} from "../../shared/storage/tag-cache.ts";
import { loadStoredClipperTemplates } from "../../shared/storage/templates.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import {
  getWebExt,
  hasHostOriginPermission,
  isRestrictedTabUrl,
  resolveTargetTab,
  sendMessageEnsuringScript,
  type WebExtTab,
} from "../../shared/webext.ts";
import { statusError } from "../shared/clipper-ui-helpers.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { usePopupDraftPersistence } from "./usePopupDraftPersistence.ts";

export function usePopupBootAndDraft() {
  const { setLocale } = useInkadeLocale();
  const { t } = useInkadeTranslation();
  const tRef = useRef(t);
  useLayoutEffect(() => {
    tRef.current = t;
  }, [t]);
  const settingsLoaded = useClipperSettingsStore((s) => s.settingsLoaded);
  const setSettings = useClipperSettingsStore((s) => s.setSettings);
  const setSettingsLoaded = useClipperSettingsStore((s) => s.setSettingsLoaded);
  const refreshOfflineQueueSnapshot = useClipperSettingsStore(
    (s) => s.refreshOfflineQueueSnapshot,
  );

  const store = usePopupStore();
  const { patch } = store;

  const userEditedFormRef = useRef(false);
  const [draftRestored, setDraftRestored] = useState(false);
  const [lookupFailed, setLookupFailed] = useState(false);

  const extractedUrl = store.extraction.status === "ready" ? store.extraction.article.url : undefined;
  const { discardDraft, resumeDraftSaving } = usePopupDraftPersistence({
    enabled: settingsLoaded && Boolean(extractedUrl),
    url: extractedUrl,
    title: store.title,
    tagsList: store.tagsList,
    spaceId: store.spaceId,
    highlightNote: store.highlightNote,
    aiSummaryText: store.aiSummaryText,
    personalNote: store.personalNote,
    bodyOverride: store.bodyOverride,
  });

  const applyTemplatePreview = useCallback(
    async (
      tpl: ClipperTemplate,
      article: ExtractedArticle,
      baseTags: readonly string[],
      commentList?: ClipLookupResult["comments"],
      options?: { readonly forceReplace?: boolean | undefined },
    ) => {
      if (!options?.forceReplace && userEditedFormRef.current) return;
      const { renderClipTemplate } = await import("@inkade/clipper-core/templates");
      // Re-check after the async template module import so edits made mid-load are never clobbered.
      if (!options?.forceReplace && userEditedFormRef.current) return;
      const plan = renderClipTemplate(tpl, {
        article,
        doc: parseArticleSnapshotDocument(article.htmlSnapshot),
        highlights: commentsToTemplateHighlights(commentList),
      });
      patch({
        title: plan.title || article.title,
        tagsList: [...new Set([...baseTags, ...plan.tags])],
        mirrorImages: plan.mirrorImages,
        saveSnapshot: plan.saveHtmlSnapshot,
        appendToDaily: plan.appendToDaily,
        bodyOverride: "",
        bodyEditedManually: false,
        ...(plan.targetSpaceId ? { spaceId: plan.targetSpaceId } : {}),
      });
    },
    [patch],
  );

  const connectToServer = useCallback(
    async (cfg: ClipperSettings) => {
      if (!cfg.serverUrl || !cfg.token) {
        patch({ connection: { status: "idle" } });
        return null;
      }
      patch({ connection: { status: "connecting" } });
      try {
        const client = createClipperSdkClient(cfg);
        const conn = await resolveClipperConnection(client);
        const currentSpaceId = usePopupStore.getState().spaceId;
        patch({
          spaces: conn.visibleSpaces.filter((s) => s.archivedAt === null),
          connection: { status: "connected" },
          ...(!cfg.defaultSpaceId && conn.defaultSpaceId && !currentSpaceId
            ? { spaceId: conn.defaultSpaceId }
            : {}),
        });
        void client.workspace
          .summary()
          .then((sum) => saveCachedWorkspaceTags(sum.tags).then(() => patch({ tagSuggestions: sum.tags })))
          .catch((err) => console.warn("[Inkade Clipper] Failed to load workspace tags:", err));
        return client;
      } catch (err) {
        patch({
          connection: {
            status: "error",
            error: formatLocalizedClipperError(err, {
              fallback: tRef.current("common.unknownError"),
              t: tRef.current,
            }),
          },
        });
        return null;
      }
    },
    [patch],
  );

  const extractFromTab = useCallback(
    async (
      tab: WebExtTab,
      catalog: readonly ClipperTemplate[],
      baseTags: readonly string[],
      options?: { readonly forceReplace?: boolean | undefined },
    ): Promise<PageExtractionBundle | null> => {
      if (!tab.id) return null;
      const forceReplace = options?.forceReplace === true;
      patch({ extraction: { status: "extracting" } });
      resumeDraftSaving();
      try {
        const [hasPerm, bundle, draft] = await Promise.all([
          tab.url ? hasHostOriginPermission(tab.url) : Promise.resolve(true),
          sendMessageEnsuringScript<PageExtractionBundle>(tab.id, "content-extractor.js", {
            type: CLIPPER_MESSAGES.extractBundle,
          }),
          !forceReplace && tab.url ? loadPopupDraft(tab.url) : Promise.resolve(null),
        ]);
        patch({ missingHostPermission: !hasPerm });

        if (!bundle) {
          patch({ extraction: { status: "failed" } });
          return null;
        }

        const hasSelection = Boolean(bundle.selection && bundle.selection.quote.trim().length >= 2);
        patch({
          extraction: { status: "ready", article: bundle.article },
          selection: bundle.selection,
          selectionMarkdown: bundle.selectionMarkdown ?? "",
          activeMode: hasSelection ? "highlight" : "clip",
        });

        const matched = matchTemplateForPage(catalog, {
          url: bundle.article.url,
          schemaTypes: bundle.article.meta.schemaTypes,
        });
        if (forceReplace || !userEditedFormRef.current) {
          if (matched.template) {
            patch({
              selectedTemplateId: matched.template.id,
              ...(matched.autoMatched ? { autoMatchedTemplateId: matched.template.id } : {}),
            });
            await applyTemplatePreview(
              matched.template,
              bundle.article,
              baseTags,
              undefined,
              forceReplace ? { forceReplace: true } : undefined,
            );
          } else {
            patch({
              title: bundle.article.title,
              tagsList: [...baseTags],
              ...(forceReplace ? { bodyOverride: "", bodyEditedManually: false } : {}),
            });
          }
        } else if (matched.template) {
          patch({
            selectedTemplateId: matched.template.id,
            ...(matched.autoMatched ? { autoMatchedTemplateId: matched.template.id } : {}),
          });
        }

        if (draft) {
          setDraftRestored(true);
          userEditedFormRef.current = true;
          patch({
            ...(draft.title ? { title: draft.title } : {}),
            ...(draft.tagsCsv ? { tagsList: parseTagsCsv(draft.tagsCsv) } : {}),
            ...(draft.spaceId ? { spaceId: draft.spaceId } : {}),
            ...(draft.highlightNote ? { highlightNote: draft.highlightNote } : {}),
            ...(draft.aiSummary ? { aiSummaryText: draft.aiSummary } : {}),
            ...(draft.personalNote ? { personalNote: draft.personalNote } : {}),
            ...(draft.bodyOverride
              ? { bodyOverride: draft.bodyOverride, bodyEditedManually: true }
              : {}),
          });
        }
        return bundle;
      } catch (err) {
        console.warn("[Inkade Clipper] Failed to extract popup tab:", err);
        patch({ extraction: { status: "failed" } });
        return null;
      }
    },
    [applyTemplatePreview, patch, resumeDraftSaving],
  );

  useEffect(() => {
    void (async () => {
      try {
        const [loaded, storedTemplates, cachedTags] = await Promise.all([
          loadClipperSettings(),
          loadStoredClipperTemplates(),
          loadCachedWorkspaceTags(),
        ]);
        setSettings(loaded);
        setLocale(loaded.locale);
        setSettingsLoaded(true);
        // The badge is a pure projection of the background's authoritative queue snapshot.
        await refreshOfflineQueueSnapshot();
        const catalog = storedTemplates?.length ? storedTemplates : BUILTIN_CLIPPER_TEMPLATES;
        patch({
          spaceId: loaded.defaultSpaceId,
          tagsList: [...loaded.defaultTags],
          clipMode: loaded.clipMode,
          mirrorImages: loaded.mirrorImages,
          saveSnapshot: loaded.saveHtmlSnapshot,
          appendToDaily: loaded.defaultAppendToDaily,
          highlightColor: loaded.highlightColor,
          templates: catalog,
          ...(cachedTags?.tags ? { tagSuggestions: cachedTags.tags } : {}),
        });

        const ext = getWebExt();
        const connectionPromise = connectToServer(loaded);
        const active = ext?.tabs ? await resolveTargetTab() : null;
        if (!active?.id || isRestrictedTabUrl(active.url)) {
          patch({ extraction: { status: "restricted" } });
          await connectionPromise;
          return;
        }
        patch({ activeTab: active });
        if (active.title && !userEditedFormRef.current && !usePopupStore.getState().title) {
          patch({ title: active.title });
        }

        const lookupPromise =
          loaded.serverUrl && loaded.token && active.url
            ? lookupClipState(createClipperSdkClient(loaded), active.url)
                .then((res) => ({ ok: true as const, value: res }))
                .catch((err) => {
                  console.warn("[Inkade Clipper] Failed to look up existing clip:", err);
                  return { ok: false as const };
                })
            : Promise.resolve(null);

        const [, , lookupRes] = await Promise.allSettled([
          connectionPromise,
          extractFromTab(active, catalog, loaded.defaultTags),
          lookupPromise,
        ]);

        if (lookupRes.status === "fulfilled" && lookupRes.value) {
          if (!lookupRes.value.ok) {
            setLookupFailed(true);
          } else {
            setLookupFailed(false);
            const lookupVal = lookupRes.value.value;
            patch({ existingLookup: lookupVal });
            if (lookupVal.found && lookupVal.document && !userEditedFormRef.current) {
              const prevTags = usePopupStore.getState().tagsList;
              patch({
                spaceId: lookupVal.document.spaceId,
                tagsList: [...new Set([...lookupVal.document.tags, ...prevTags])],
              });
            }
          }
        }
      } catch (err) {
        console.warn("[Inkade Clipper] Popup bootstrap failed:", err);
        setSettingsLoaded(true);
        patch({
          extraction: { status: "failed" },
          status: statusError(
            formatLocalizedClipperError(err, {
              fallback: tRef.current("common.unknownError"),
              t: tRef.current,
            }),
          ),
        });
      }
    })();
  }, [
    connectToServer,
    extractFromTab,
    patch,
    refreshOfflineQueueSnapshot,
    setLocale,
    setSettings,
    setSettingsLoaded,
  ]);

  const markUserEdited = useCallback(() => {
    userEditedFormRef.current = true;
    resumeDraftSaving();
  }, [resumeDraftSaving]);

  const retryLookup = useCallback(async () => {
    const active = usePopupStore.getState().activeTab;
    const loaded = useClipperSettingsStore.getState().settings;
    if (!loaded.serverUrl || !loaded.token || !active?.url) return;
    try {
      const lookupVal = await lookupClipState(createClipperSdkClient(loaded), active.url);
      setLookupFailed(false);
      patch({ existingLookup: lookupVal });
      if (lookupVal.found && lookupVal.document && !userEditedFormRef.current) {
        const prevTags = usePopupStore.getState().tagsList;
        patch({
          spaceId: lookupVal.document.spaceId,
          tagsList: [...new Set([...lookupVal.document.tags, ...prevTags])],
        });
      }
    } catch (err) {
      console.warn("[Inkade Clipper] Retry clip lookup failed:", err);
      setLookupFailed(true);
    }
  }, [patch]);

  return {
    draftRestored,
    lookupFailed,
    retryLookup,
    userEditedFormRef,
    markUserEdited,
    discardDraft,
    applyTemplatePreview,
    connectToServer,
    extractFromTab,
  };
}
