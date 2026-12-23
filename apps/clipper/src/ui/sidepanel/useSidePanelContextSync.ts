import { matchTemplateForPage } from "@inkade/clipper-core/templates/matcher";
import { BUILTIN_CLIPPER_TEMPLATES } from "@inkade/clipper-core/templates/presets";
import type { ExtractedHighlightAnchor, PageExtractionBundle } from "@inkade/clipper-core/utils";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type MutableRefObject } from "react";
import {
  createClipperSdkClient,
  lookupClipState,
  resolveClipperConnection,
} from "../../core/connection.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { loadAdeDraft } from "../../shared/storage/popup-draft.ts";
import { loadClipperSettings } from "../../shared/storage/settings.ts";
import {
  loadCachedWorkspaceTags,
  saveCachedWorkspaceTags,
} from "../../shared/storage/tag-cache.ts";
import { loadStoredClipperTemplates } from "../../shared/storage/templates.ts";
import type { ClipperSettings } from "../../shared/storage/types.ts";
import { formatLocalizedClipperError } from "../../shared/error-format.ts";
import {
  getWebExt,
  isRestrictedTabUrl,
  resolveTargetTab,
  sendMessageEnsuringScript,
} from "../../shared/webext.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import type { CommentColor, SpaceId } from "@inkade/core";
import {
  buildSidePanelContextIdentity,
  createEmptyCaptureDraft,
  createSidePanelDraftStore,
  hasEditedCaptureDraft,
  normalizeSidePanelUrl,
  resolveSidePanelScopeKey,
  type SidePanelCaptureDraft,
} from "./sidepanel-draft-isolation.ts";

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
  const draftStoreRef = useRef(createSidePanelDraftStore(30));
  const localContextKeyRef = useRef("");
  const contextKeyRef = activeContextKeyRef ?? localContextKeyRef;
  const activeTabIdRef = useRef<number | null>(null);
  const activeTabUrlRef = useRef<string>("");
  const localScopeKeyRef = useRef<string>("");
  const activeScopeKeyRef = sharedScopeKeyRef ?? localScopeKeyRef;
  const contextSeqRef = useRef(0);
  const lookupAbortRef = useRef<AbortController | null>(null);
  const editedFlagsRef = useRef({
    titleEdited: false,
    tagsEdited: false,
    spaceEdited: false,
    appendEdited: false,
  });

  const persistCurrentDraft = useCallback(
    (key: string) => {
      if (!key) return;
      const state = useSidePanelStore.getState();
      const dirtyNotes: Record<string, string> = {};
      const dirtyIds: string[] = [];
      for (const id of dirtyNoteIdsRef.current) {
        if (id in state.noteDrafts) {
          const draftText = state.noteDrafts[id];
          dirtyNotes[id] = draftText === undefined ? "" : draftText;
          dirtyIds.push(id);
        }
      }
      const snapshot: SidePanelCaptureDraft = {
        titleDraft: state.clipTitleDraft,
        titleEdited: editedFlagsRef.current.titleEdited,
        tagsDraft: [...state.clipTagsDraft],
        tagsEdited: editedFlagsRef.current.tagsEdited,
        spaceId: state.spaceId,
        spaceEdited: editedFlagsRef.current.spaceEdited,
        appendToDaily: state.appendToDaily,
        appendEdited: editedFlagsRef.current.appendEdited,
        selectionHighlightNote: state.selectionHighlightNote,
        selectionHighlightColor: state.selectionHighlightColor,
        noteDrafts: dirtyNotes,
        dirtyNoteIds: dirtyIds,
        updatedAt: Date.now(),
      };
      if (hasEditedCaptureDraft(snapshot)) {
        draftStoreRef.current.set(key, snapshot);
      } else {
        draftStoreRef.current.delete(key);
      }
    },
    [dirtyNoteIdsRef],
  );

  const updateTitleDraft = useCallback(
    (value: string) => {
      editedFlagsRef.current.titleEdited = true;
      patch({ clipTitleDraft: value });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const updateTagsDraft = useCallback(
    (tags: string[]) => {
      editedFlagsRef.current.tagsEdited = true;
      patch({ clipTagsDraft: tags });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const updateSpaceDraft = useCallback(
    (spaceId: SpaceId | "") => {
      editedFlagsRef.current.spaceEdited = true;
      patch({ spaceId });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const updateAppendDailyDraft = useCallback(
    (appendToDaily: boolean) => {
      editedFlagsRef.current.appendEdited = true;
      patch({ appendToDaily });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const updateSelectionNoteDraft = useCallback(
    (note: string) => {
      patch({ selectionHighlightNote: note });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const updateSelectionColorDraft = useCallback(
    (color: CommentColor) => {
      patch({ selectionHighlightColor: color });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const clearSavedCaptureDraft = useCallback(
    (targetKey: string, mode: "clip" | "meta" | "highlight") => {
      if (!targetKey) return;
      if (targetKey === contextKeyRef.current) {
        if (mode === "meta") {
          editedFlagsRef.current.titleEdited = false;
          editedFlagsRef.current.tagsEdited = false;
          editedFlagsRef.current.spaceEdited = false;
        } else if (mode === "clip") {
          editedFlagsRef.current.appendEdited = false;
        }
        persistCurrentDraft(targetKey);
        return;
      }
      const existing = draftStoreRef.current.get(targetKey);
      if (!existing) return;
      let next: SidePanelCaptureDraft;
      if (mode === "meta") {
        next = {
          ...existing,
          titleEdited: false,
          tagsEdited: false,
          spaceEdited: false,
          updatedAt: Date.now(),
        };
      } else if (mode === "highlight") {
        next = {
          ...existing,
          selectionHighlightNote: "",
          updatedAt: Date.now(),
        };
      } else {
        next = {
          ...existing,
          appendEdited: false,
          updatedAt: Date.now(),
        };
      }
      if (hasEditedCaptureDraft(next)) {
        draftStoreRef.current.set(targetKey, next);
      } else {
        draftStoreRef.current.delete(targetKey);
      }
    },
    [contextKeyRef, persistCurrentDraft],
  );

  const retainFailedNoteDraft = useCallback(
    (targetKey: string, highlightId: string, bodyMarkdown: string) => {
      if (!targetKey || targetKey === contextKeyRef.current) return;
      const cfg = useClipperSettingsStore.getState().settings;
      const existing =
        draftStoreRef.current.get(targetKey) ??
        createEmptyCaptureDraft({
          spaceId: cfg.defaultSpaceId,
          appendToDaily: cfg.defaultAppendToDaily,
          highlightColor: cfg.highlightColor,
        });
      const nextDirtyIds = existing.dirtyNoteIds.includes(highlightId)
        ? [...existing.dirtyNoteIds]
        : [...existing.dirtyNoteIds, highlightId];
      draftStoreRef.current.set(targetKey, {
        ...existing,
        noteDrafts: { ...existing.noteDrafts, [highlightId]: bodyMarkdown },
        dirtyNoteIds: nextDirtyIds,
        updatedAt: Date.now(),
      });
    },
    [contextKeyRef],
  );

  useEffect(() => {
    return () => {
      lookupAbortRef.current?.abort();
    };
  }, []);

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

        // The badge is a pure projection of the background's authoritative queue snapshot.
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
        const prevKey = contextKeyRef.current;
        const contextChanged = prevKey !== nextIdentity.key;
        const scopeChanged = Boolean(activeScopeKeyRef.current && activeScopeKeyRef.current !== scopeKey);

        if (contextChanged) {
          if (prevKey) {
            persistCurrentDraft(prevKey);
            if (!scopeChanged) {
              flushPendingNotesRef?.current?.(prevKey);
            }
            commitBeforeSwitchRef?.current?.();
          }
          const restoredDraft =
            draftStoreRef.current.get(nextIdentity.key) ??
            createEmptyCaptureDraft({
              spaceId: cfg.defaultSpaceId,
              appendToDaily: cfg.defaultAppendToDaily,
              highlightColor: cfg.highlightColor,
            });
          const restoredNoteIds = [...restoredDraft.dirtyNoteIds];
          const restoredAdeDraft =
            tab?.url && !isRestrictedTabUrl(tab.url) ? await loadAdeDraft(tab.url) : "";
          if (seq !== contextSeqRef.current) return;

          // Commit the new context refs and store state atomically only after the async ADE
          // draft load settled for the still-current sequence; never expose a half-switched key.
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
          for (const id of restoredNoteIds) {
            dirtyNoteIdsRef.current.add(id);
          }

          patch({
            activeTab: tab,
            extracted: null,
            selection: null,
            lookup: null,
            matchedTemplateName: "",
            clipping: false,
            savingMeta: false,
            creatingHighlight: false,
            adeSubmitting: false,
            busyHlId: null,
            pendingDeleteHl: null,
            noteDrafts: { ...restoredDraft.noteDrafts },
            noteSaveStates: {},
            driftedHighlightIds: [],
            clipTitleDraft: restoredDraft.titleDraft,
            clipTagsDraft: [...restoredDraft.tagsDraft],
            spaceId: restoredDraft.spaceId,
            appendToDaily: restoredDraft.appendToDaily,
            selectionHighlightNote: restoredDraft.selectionHighlightNote,
            selectionHighlightColor: restoredDraft.selectionHighlightColor,
            relatedQuery: "",
            relatedQueryEdited: false,
            relatedHits: [],
            relatedLoading: false,
            relatedError: "",
            adePrompt: restoredAdeDraft,
            adeUndoPreviousPrompt: null,
            status: null,
            ...(scopeChanged ? { spaces: [], tagSuggestions: [] } : {}),
          });
        } else {
          activeTabIdRef.current = nextIdentity.tabId;
          activeTabUrlRef.current = nextIdentity.url;
          activeScopeKeyRef.current = scopeKey;
          patch({ activeTab: tab });
        }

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

        const templates =
          storedTemplates && storedTemplates.length > 0 ? storedTemplates : BUILTIN_CLIPPER_TEMPLATES;

        if (!options?.lookupOnly) {
          const bundle = await sendMessageEnsuringScript<PageExtractionBundle>(
            tab.id,
            "content-extractor.js",
            { type: CLIPPER_MESSAGES.extractBundle },
          );
          if (seq !== contextSeqRef.current || contextKeyRef.current !== nextIdentity.key) return;
          if (bundle?.article) {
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
            if (
              seq !== contextSeqRef.current ||
              lookupController.signal.aborted ||
              contextKeyRef.current !== nextIdentity.key
            ) {
              return;
            }
            const prevDrafts = useSidePanelStore.getState().noteDrafts;
            const currentSpaceId = useSidePanelStore.getState().spaceId;
            const nextDrafts: Record<string, string> = {};
            for (const hl of res.comments) {
              nextDrafts[hl.id] = dirtyNoteIdsRef.current.has(hl.id)
                ? (prevDrafts[hl.id] ?? hl.bodyMarkdown)
                : hl.bodyMarkdown;
            }
            const nextSpaces = conn
              ? conn.visibleSpaces.filter((s) => s.archivedAt === null)
              : undefined;
            let fallbackSpaceId: SpaceId | undefined;
            if (!editedFlagsRef.current.spaceEdited && !currentSpaceId) {
              if (conn && !cfg.defaultSpaceId && conn.defaultSpaceId) {
                fallbackSpaceId = conn.defaultSpaceId;
              } else if (res.found && res.document) {
                fallbackSpaceId = res.document.spaceId;
              }
            }

            patch({
              connectionStatus: "connected",
              connectionError: "",
              lookup: res,
              noteDrafts: nextDrafts,
              ...(res.found && res.document && !editedFlagsRef.current.titleEdited
                ? { clipTitleDraft: res.document.title }
                : {}),
              ...(res.found && res.document && !editedFlagsRef.current.tagsEdited
                ? { clipTagsDraft: [...res.document.tags] }
                : {}),
              ...(nextSpaces ? { spaces: nextSpaces } : {}),
              ...(fallbackSpaceId ? { spaceId: fallbackSpaceId } : {}),
            });

            void client.workspace
              .summary()
              .then((sum) => {
                if (activeScopeKeyRef.current !== scopeKey) return;
                return saveCachedWorkspaceTags(sum.tags).then(() => {
                  if (activeScopeKeyRef.current !== scopeKey) return;
                  patch({ tagSuggestions: sum.tags });
                });
              })
              .catch((err) => {
                console.warn("[Inkade Clipper] Failed to refresh workspace tags in sidepanel:", err);
              });
          } catch (err) {
            if (
              seq !== contextSeqRef.current ||
              lookupController.signal.aborted ||
              contextKeyRef.current !== nextIdentity.key
            ) {
              return;
            }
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
        } else {
          patch({ lookup: null, connectionStatus: "idle", connectionError: "" });
        }
      } finally {
        if (seq === contextSeqRef.current) {
          patch({ refreshing: false });
          setSwitching(false);
        }
      }
    },
    [
      commitBeforeSwitchRef,
      contextKeyRef,
      activeScopeKeyRef,
      onContextSwitchRef,
      dirtyNoteIdsRef,
      flushPendingNotesRef,
      patch,
      persistCurrentDraft,
      refreshOfflineQueueSnapshot,
      setLocale,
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
      void refreshContext(undefined, { preferredTabId: info.tabId });
    };
    const onUpdated = (
      tabId: number,
      changeInfo: { readonly status?: string; readonly url?: string },
    ) => {
      if (activeTabIdRef.current !== null && tabId !== activeTabIdRef.current) return;
      if (changeInfo.url || changeInfo.status === "complete") {
        void refreshContext(undefined, {
          preferredTabId: tabId,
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
        let matchesTab = false;
        if (msg.tabId !== undefined) {
          matchesTab = msg.tabId === activeTabIdRef.current;
        } else if (msg.url) {
          matchesTab =
            normalizeSidePanelUrl(msg.url) === normalizeSidePanelUrl(activeTabUrlRef.current);
        }
        if (matchesTab) {
          void refreshContext(undefined, {
            preferredTabId: activeTabIdRef.current,
            lookupOnly: true,
          });
        }
      } else if (msg.type === CLIPPER_MESSAGES.selectionChanged) {
        const matchesSelectionTab =
          msg.tabId !== undefined
            ? msg.tabId === activeTabIdRef.current
            : activeTabIdRef.current === null;
        if (matchesSelectionTab) {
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

  return {
    refreshContext,
    switching,
    updateTitleDraft,
    updateTagsDraft,
    updateSpaceDraft,
    updateAppendDailyDraft,
    updateSelectionNoteDraft,
    updateSelectionColorDraft,
    clearSavedCaptureDraft,
    retainFailedNoteDraft,
    persistCurrentDraft,
  };
}
