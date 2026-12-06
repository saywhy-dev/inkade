import type { ExtractedHighlightAnchor, PageExtractionBundle } from "@inkade/clipper-core/extractor";
import { BUILTIN_CLIPPER_TEMPLATES, matchTemplateForPage } from "@inkade/clipper-core/templates";
import { useInkadeLocale } from "@inkade/i18n";
import { useCallback, useEffect, useRef, type MutableRefObject } from "react";
import {
  createClipperSdkClient,
  lookupClipState,
  resolveClipperConnection,
} from "../../core/connection.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { loadOfflineQueueItems } from "../../shared/storage/offline-queue.ts";
import { loadAdeDraft } from "../../shared/storage/popup-draft.ts";
import { loadClipperSettings } from "../../shared/storage/settings.ts";
import {
  loadCachedWorkspaceTags,
  saveCachedWorkspaceTags,
} from "../../shared/storage/tag-cache.ts";
import { loadStoredClipperTemplates } from "../../shared/storage/templates.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import {
  formatErrorMessage,
  getWebExt,
  isRestrictedTabUrl,
  resolveTargetTab,
  sendMessageEnsuringScript,
} from "../../shared/webext.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { syncAppearanceFromServer } from "../theme.ts";

export function useSidePanelContextSync(
  dirtyNoteIdsRef: MutableRefObject<Set<string>>,
  flushPendingNotesRef?: MutableRefObject<(() => void) | null>,
) {
  const { setLocale } = useInkadeLocale();
  const setSettings = useClipperSettingsStore((s) => s.setSettings);
  const setSettingsLoaded = useClipperSettingsStore((s) => s.setSettingsLoaded);
  const setOfflineQueueSnapshot = useClipperSettingsStore((s) => s.setOfflineQueueSnapshot);
  const patch = useSidePanelStore((s) => s.patch);

  const activeTabIdRef = useRef<number | null>(null);
  const activeTabUrlRef = useRef<string>("");

  const refreshContext = useCallback(
    async (overrideSettings?: ClipperSettings, options?: { readonly lookupOnly?: boolean }) => {
      patch({ refreshing: true });
      try {
        const cfg = overrideSettings ?? (await loadClipperSettings());
        setSettings(cfg);
        setLocale(cfg.locale);
        setSettingsLoaded(true);

        const [queue, storedTemplates, cachedTags] = await Promise.all([
          loadOfflineQueueItems(),
          loadStoredClipperTemplates(),
          loadCachedWorkspaceTags(),
        ]);
        setOfflineQueueSnapshot(queue);
        if (cachedTags?.tags && useSidePanelStore.getState().tagSuggestions.length === 0) {
          patch({ tagSuggestions: cachedTags.tags });
        }

        const tab = await resolveTargetTab();
        const urlChanged = Boolean(tab?.url && tab.url !== activeTabUrlRef.current);
        if (urlChanged) {
          flushPendingNotesRef?.current?.();
        }
        activeTabIdRef.current = tab?.id ?? null;
        activeTabUrlRef.current = tab?.url ?? "";
        patch({ activeTab: tab });

        if (!tab?.id || isRestrictedTabUrl(tab.url)) {
          patch({
            extracted: null,
            selection: null,
            lookup: null,
            connectionStatus: cfg.serverUrl && cfg.token ? useSidePanelStore.getState().connectionStatus : "idle",
          });
          return;
        }

        if (urlChanged) {
          dirtyNoteIdsRef.current.clear();
          const restoredAdeDraft = tab.url ? await loadAdeDraft(tab.url) : "";
          patch({
            noteSaveStates: {},
            driftedHighlightIds: [],
            relatedQueryEdited: false,
            adePrompt: restoredAdeDraft,
            adeUndoPreviousPrompt: null,
            selectionHighlightNote: "",
          });
        }

        const templates =
          storedTemplates && storedTemplates.length > 0 ? storedTemplates : BUILTIN_CLIPPER_TEMPLATES;

        if (!options?.lookupOnly) {
          const bundle = await sendMessageEnsuringScript<PageExtractionBundle>(
            tab.id,
            "content-extractor.js",
            { type: CLIPPER_MESSAGES.extractBundle },
          );
          if (bundle) {
            const matched = matchTemplateForPage(templates, {
              url: bundle.article.url,
              schemaTypes: bundle.article.meta.schemaTypes,
            });
            patch({
              extracted: bundle.article,
              selection: bundle.selection,
              matchedTemplateName: matched.template?.name ?? "",
            });
          } else {
            patch({ extracted: null, selection: null, matchedTemplateName: "" });
          }
        }

        if (cfg.serverUrl && cfg.token && tab.url) {
          patch({ connectionStatus: "connecting", connectionError: "" });
          try {
            const client = createClipperSdkClient(cfg);
            const spacesEmpty = useSidePanelStore.getState().spaces.length === 0;
            const [res, conn] = await Promise.all([
              lookupClipState(client, tab.url),
              spacesEmpty
                ? resolveClipperConnection(client).catch((err) => {
                    console.warn("[Inkade Clipper] Failed to load spaces in sidepanel:", err);
                    return null;
                  })
                : Promise.resolve(null),
            ]);
            const prevDrafts = useSidePanelStore.getState().noteDrafts;
            const currentSpaceId = useSidePanelStore.getState().spaceId;
            const nextDrafts: Record<string, string> = {};
            for (const hl of res.highlights) {
              nextDrafts[hl.id] = dirtyNoteIdsRef.current.has(hl.id)
                ? (prevDrafts[hl.id] ?? hl.noteMarkdown)
                : hl.noteMarkdown;
            }
            const nextSpaces = conn
              ? conn.visibleSpaces.filter((s) => s.archivedAt === null)
              : undefined;
            const fallbackSpaceId =
              !currentSpaceId && conn && !cfg.defaultSpaceId && conn.defaultSpaceId
                ? conn.defaultSpaceId
                : !currentSpaceId && res.found && res.document
                  ? res.document.spaceId
                  : undefined;

            patch({
              connectionStatus: "connected",
              connectionError: "",
              lookup: res,
              noteDrafts: nextDrafts,
              ...(res.found && res.document
                ? {
                    clipTitleDraft: res.document.title,
                    clipTagsDraft: [...res.document.tags],
                  }
                : {}),
              ...(nextSpaces ? { spaces: nextSpaces } : {}),
              ...(fallbackSpaceId ? { spaceId: fallbackSpaceId } : {}),
            });

            void client.workspace
              .summary()
              .then((sum) =>
                saveCachedWorkspaceTags(sum.tags).then(() => patch({ tagSuggestions: sum.tags })),
              )
              .catch((err) => {
                console.warn("[Inkade Clipper] Failed to refresh workspace tags in sidepanel:", err);
              });

            if (cfg.followMainAppAppearance) {
              void syncAppearanceFromServer(client, cfg)
                .then((synced) => {
                  if (synced.synced) setSettings(synced.settings);
                })
                .catch((err) => {
                  console.warn("[Inkade Clipper] Failed to sync appearance in sidepanel:", err);
                });
            }
          } catch (err) {
            console.warn("[Inkade Clipper] Failed to lookup sidepanel URL state:", err);
            patch({
              lookup: null,
              connectionStatus: "error",
              connectionError: formatErrorMessage(err),
            });
          }
        } else {
          patch({ lookup: null, connectionStatus: "idle", connectionError: "" });
        }
      } finally {
        patch({ refreshing: false });
      }
    },
    [
      dirtyNoteIdsRef,
      flushPendingNotesRef,
      patch,
      setLocale,
      setOfflineQueueSnapshot,
      setSettings,
      setSettingsLoaded,
    ],
  );

  useEffect(() => {
    void (async () => {
      const cfg = await loadClipperSettings();
      patch({
        adeKind: cfg.defaultAdeKind,
        appendToDaily: cfg.defaultAppendToDaily,
        adeAppendDaily: cfg.defaultAppendToDaily,
        spaceId: cfg.defaultSpaceId,
        selectionHighlightColor: cfg.highlightColor,
      });
      await refreshContext(cfg);
    })();

    const ext = getWebExt();
    const onActivated = (info: { readonly tabId: number }) => {
      if (activeTabIdRef.current !== null && info.tabId === activeTabIdRef.current) return;
      void refreshContext();
    };
    const onUpdated = (
      tabId: number,
      changeInfo: { readonly status?: string; readonly url?: string },
    ) => {
      if (activeTabIdRef.current !== null && tabId !== activeTabIdRef.current) return;
      if (changeInfo.url || changeInfo.status === "complete") {
        void refreshContext(undefined, {
          lookupOnly: !changeInfo.url && changeInfo.status === "complete",
        });
      }
    };
    const onRuntimeMessage = (message: unknown) => {
      if (!message || typeof message !== "object") return false;
      const msg = message as {
        readonly type?: string;
        readonly tabId?: number;
        readonly url?: string;
        readonly selection?: ExtractedHighlightAnchor | null;
      };
      if (msg.type === CLIPPER_MESSAGES.clipperStateChanged) {
        if (
          msg.tabId === undefined ||
          msg.tabId === activeTabIdRef.current ||
          (msg.url && msg.url === activeTabUrlRef.current)
        ) {
          void refreshContext(undefined, { lookupOnly: true });
        }
      } else if (msg.type === CLIPPER_MESSAGES.selectionChanged) {
        if (msg.tabId === undefined || msg.tabId === activeTabIdRef.current) {
          patch({ selection: msg.selection ?? null });
        }
      }
      return false;
    };

    ext?.tabs?.onActivated?.addListener(onActivated);
    ext?.tabs?.onUpdated?.addListener(onUpdated);
    ext?.runtime?.onMessage?.addListener(onRuntimeMessage);

    return () => {
      ext?.tabs?.onActivated?.removeListener?.(onActivated);
      ext?.tabs?.onUpdated?.removeListener?.(onUpdated);
      ext?.runtime?.onMessage?.removeListener?.(onRuntimeMessage);
    };
  }, [patch, refreshContext]);

  return { refreshContext };
}
