import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import { loadAdeDraft } from "../../shared/storage/popup-draft.ts";
import { loadClipperSettings } from "../../shared/storage/settings.ts";
import { loadCachedWorkspaceTags } from "../../shared/storage/tag-cache.ts";
import { loadStoredClipperTemplates } from "../../shared/storage/templates.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import { isRestrictedTabUrl, resolveTargetTab } from "../../shared/webext.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import {
  buildContextSwitchPatch,
  buildHydratedLookupPatch,
  extractTabBundleForSidePanel,
  fetchSidePanelLookupHydration,
} from "./sidepanel-context-helpers.ts";
import {
  buildSidePanelContextIdentity,
  createEmptyCaptureDraft,
  resolveSidePanelScopeKey,
} from "./sidepanel-draft-isolation.ts";
import { useSidePanelDraftActions } from "./useSidePanelDraftActions.ts";
import { useSidePanelTabSyncEffect } from "./useSidePanelTabSyncEffect.ts";

export interface SidePanelRefreshOptions {
  readonly lookupOnly?: boolean | undefined;
  readonly preferredTabId?: number | null | undefined;
}

export function useSidePanelContextSync(
  dirtyNoteIdsRef: MutableRefObject<Set<string>>,
  flushPendingNotesRef?: MutableRefObject<((contextKey?: string) => void) | null>,
  activeContextKeyRef?: MutableRefObject<string>,
  commitBeforeSwitchRef?: MutableRefObject<(() => void) | null>,
  onContextSwitchRef?: MutableRefObject<(() => void) | null>,
  sharedScopeKeyRef?: MutableRefObject<string>,
) {
  const { setLocale } = useInkadeLocale();
  const { t } = useInkadeTranslation();
  const tRef = useRef(t);
  useLayoutEffect(() => {
    tRef.current = t;
  }, [t]);
  const setSettings = useClipperSettingsStore((s) => s.setSettings);
  const setSettingsLoaded = useClipperSettingsStore((s) => s.setSettingsLoaded);
  const refreshOfflineQueueSnapshot = useClipperSettingsStore(
    (s) => s.refreshOfflineQueueSnapshot,
  );
  const patch = useSidePanelStore((s) => s.patch);

  const [switching, setSwitching] = useState(false);
  const localContextKeyRef = useRef("");
  const contextKeyRef = activeContextKeyRef ?? localContextKeyRef;
  const activeTabIdRef = useRef<number | null>(null);
  const activeTabUrlRef = useRef<string>("");
  const localScopeKeyRef = useRef<string>("");
  const activeScopeKeyRef = sharedScopeKeyRef ?? localScopeKeyRef;
  const contextSeqRef = useRef(0);
  const lookupAbortRef = useRef<AbortController | null>(null);

  const draftActions = useSidePanelDraftActions(dirtyNoteIdsRef, contextKeyRef);
  const { draftStoreRef, editedFlagsRef, persistCurrentDraft } = draftActions;

  useEffect(() => () => lookupAbortRef.current?.abort(), []);

  const applyContextIdentity = useCallback(
    async (params: {
      readonly seq: number;
      readonly cfg: ClipperSettings;
      readonly scopeKey: string;
      readonly tab: Awaited<ReturnType<typeof resolveTargetTab>>;
      readonly nextIdentity: ReturnType<typeof buildSidePanelContextIdentity>;
    }): Promise<boolean> => {
      const { seq, cfg, scopeKey, tab, nextIdentity } = params;
      const prevKey = contextKeyRef.current;
      const contextChanged = prevKey !== nextIdentity.key;
      const scopeChanged = Boolean(activeScopeKeyRef.current && activeScopeKeyRef.current !== scopeKey);
      if (!contextChanged) {
        activeTabIdRef.current = nextIdentity.tabId;
        activeTabUrlRef.current = nextIdentity.url;
        activeScopeKeyRef.current = scopeKey;
        patch({ activeTab: tab });
        return true;
      }
      if (prevKey) {
        persistCurrentDraft(prevKey);
        if (!scopeChanged) flushPendingNotesRef?.current?.(prevKey);
        commitBeforeSwitchRef?.current?.();
      }
      const restoredDraft =
        draftStoreRef.current.get(nextIdentity.key) ??
        createEmptyCaptureDraft({
          spaceId: cfg.defaultSpaceId,
          appendToDaily: cfg.defaultAppendToDaily,
          highlightColor: cfg.highlightColor,
        });
      const restoredAdeDraft =
        tab?.url && !isRestrictedTabUrl(tab.url) ? await loadAdeDraft(tab.url) : "";
      if (seq !== contextSeqRef.current) return false;

      activeTabIdRef.current = nextIdentity.tabId;
      activeTabUrlRef.current = nextIdentity.url;
      activeScopeKeyRef.current = scopeKey;
      contextKeyRef.current = nextIdentity.key;
      onContextSwitchRef?.current?.();
      setSwitching(true);
      editedFlagsRef.current = {
        titleEdited: restoredDraft.titleEdited,
        tagsEdited: restoredDraft.tagsEdited,
        spaceEdited: restoredDraft.spaceEdited,
        appendEdited: restoredDraft.appendEdited,
      };
      dirtyNoteIdsRef.current.clear();
      for (const id of restoredDraft.dirtyNoteIds) dirtyNoteIdsRef.current.add(id);
      patch(buildContextSwitchPatch(tab, restoredDraft, restoredAdeDraft, scopeChanged));
      return true;
    },
    [
      activeScopeKeyRef,
      commitBeforeSwitchRef,
      contextKeyRef,
      dirtyNoteIdsRef,
      draftStoreRef,
      editedFlagsRef,
      flushPendingNotesRef,
      onContextSwitchRef,
      patch,
      persistCurrentDraft,
    ],
  );

  const hydrateLookupForActiveTab = useCallback(
    async (params: {
      readonly cfg: ClipperSettings;
      readonly tabUrl: string;
      readonly scopeKey: string;
      readonly isStale: () => boolean;
    }): Promise<void> => {
      const { cfg, tabUrl, scopeKey, isStale } = params;
      patch({ connectionStatus: "connecting", connectionError: "" });
      try {
        const hydrated = await fetchSidePanelLookupHydration({
          cfg,
          tabUrl,
          dirtyNoteIds: dirtyNoteIdsRef.current,
          spaceEdited: editedFlagsRef.current.spaceEdited,
          isStale,
          scopeKey,
          activeScopeKeyRef,
          patch,
        });
        if (!hydrated) return;
        patch(buildHydratedLookupPatch(hydrated, editedFlagsRef.current));
      } catch (err) {
        if (isStale()) return;
        console.warn("[Inkade Clipper] Failed to lookup sidepanel URL state:", err);
        patch({
          lookup: null,
          connectionStatus: "error",
          connectionError: formatLocalizedClipperError(err, {
            fallback: tRef.current("common.unknownError"),
            t: tRef.current,
          }),
        });
      }
    },
    [activeScopeKeyRef, dirtyNoteIdsRef, editedFlagsRef, patch],
  );

  const refreshContext = useCallback(
    async (overrideSettings?: ClipperSettings, options?: SidePanelRefreshOptions) => {
      const seq = ++contextSeqRef.current;
      lookupAbortRef.current?.abort();
      const lookupController = new AbortController();
      lookupAbortRef.current = lookupController;

      patch({ refreshing: true });
      try {
        const cfg = overrideSettings ?? (await loadClipperSettings());
        if (seq !== contextSeqRef.current) return;
        setSettings(cfg);
        setLocale(cfg.locale);
        setSettingsLoaded(true);

        const scopeKey = resolveSidePanelScopeKey(cfg.serverUrl, cfg.token);
        const [storedTemplates, cachedTags, tab] = await Promise.all([
          loadStoredClipperTemplates(),
          loadCachedWorkspaceTags(),
          resolveTargetTab(options?.preferredTabId),
        ]);
        if (seq !== contextSeqRef.current) return;
        await refreshOfflineQueueSnapshot();
        if (seq !== contextSeqRef.current) return;

        if (cachedTags?.tags && useSidePanelStore.getState().tagSuggestions.length === 0) {
          patch({ tagSuggestions: cachedTags.tags });
        }

        const nextIdentity = buildSidePanelContextIdentity({
          scopeKey,
          tabId: tab?.id !== undefined ? tab.id : null,
          url: tab?.url ? tab.url : "",
        });
        const applied = await applyContextIdentity({ seq, cfg, scopeKey, tab, nextIdentity });
        if (!applied) return;

        if (!tab?.id || isRestrictedTabUrl(tab.url)) {
          patch({
            extracted: null,
            selection: null,
            lookup: null,
            connectionStatus:
              cfg.serverUrl && cfg.token ? useSidePanelStore.getState().connectionStatus : "idle",
          });
          return;
        }
        if (!options?.lookupOnly) {
          const extractedBundle = await extractTabBundleForSidePanel(tab.id, storedTemplates);
          if (seq !== contextSeqRef.current || contextKeyRef.current !== nextIdentity.key) return;
          patch(extractedBundle);
        }
        if (!cfg.serverUrl || !cfg.token || !tab.url) {
          patch({ lookup: null, connectionStatus: "idle", connectionError: "" });
          return;
        }
        const isStale = () =>
          seq !== contextSeqRef.current ||
          lookupController.signal.aborted ||
          contextKeyRef.current !== nextIdentity.key;
        await hydrateLookupForActiveTab({ cfg, tabUrl: tab.url, scopeKey, isStale });
      } finally {
        if (seq === contextSeqRef.current) {
          patch({ refreshing: false });
          setSwitching(false);
        }
      }
    },
    [
      applyContextIdentity,
      contextKeyRef,
      hydrateLookupForActiveTab,
      patch,
      refreshOfflineQueueSnapshot,
      setLocale,
      setSettings,
      setSettingsLoaded,
    ],
  );

  useSidePanelTabSyncEffect({ activeTabIdRef, activeTabUrlRef, refreshContext });

  return {
    refreshContext,
    switching,
    updateTitleDraft: draftActions.updateTitleDraft,
    updateTagsDraft: draftActions.updateTagsDraft,
    updateSpaceDraft: draftActions.updateSpaceDraft,
    updateAppendDailyDraft: draftActions.updateAppendDailyDraft,
    updateSelectionNoteDraft: draftActions.updateSelectionNoteDraft,
    updateSelectionColorDraft: draftActions.updateSelectionColorDraft,
    clearSavedCaptureDraft: draftActions.clearSavedCaptureDraft,
    retainFailedNoteDraft: draftActions.retainFailedNoteDraft,
    persistCurrentDraft: draftActions.persistCurrentDraft,
  };
}
