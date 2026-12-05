import {
  resolveDocumentDisplayTitle,
  stripLeadingDuplicateTitle,
  type AdeThreadBinding,
  type AuditBatchId,
  type BatchRollbackConflict,
  type DocumentRecord,
  type HighlightId,
  type OutlineBatchOperation,
  type OutlineNodeId,
  type Space,
  type SpaceId,
  type TemplateId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { isRetryableOfflineStatus } from "@inkade/sdk/offline";
import { useInkadeClient, useInkadeWhoami } from "@inkade/sdk/react";
import type {
  ArticleEditorHandle,
  MarginaliaStatusFilter,
  ProseMirrorOutlineEditorHandle,
} from "@inkade/editor";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "usehooks-ts";
import { tinykeys } from "tinykeys";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import type { InlineDocumentTitleHandle } from "../shell/InlineDocumentTitle.tsx";
import {
  dispatchOrOpenThreadDialog,
  openBindingInHostOrTab,
  useReadOnlyMode,
  useShellEnvironment,
} from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import type { InspectorOpenTarget } from "../shell/route-meta.ts";
import {
  allowNextDraftMaterializationNavigation,
  useWorkspaceShellStore,
} from "../shell/workspace-shell-store.ts";
import { useWorkspaceTabsStore } from "../shell/workspace-tabs-store.ts";
import { getTodayDailyDate } from "../shell/dates.ts";
import {
  usePreferencesStore,
  useReaderTypography,
  useResolvedColorScheme,
  useUserPreferences,
} from "../shell/preferences-store.ts";
import { hasActiveOverlayInDom, isEditableEventTarget, isImeEvent } from "../../lib/shortcuts.ts";
import { useScopedFindShortcut } from "../shell/useScopedFindShortcut.ts";
import {
  buildCreateDocumentInputFromDraft,
  clearStoredNewDocDraft,
  createLocalDraftDocumentRecord,
  enqueueOfflineCreateDocumentDraft,
  extractOutlineDraftMarkdownFromOps,
  hasNonEmptyNewDocDraftContent,
  readStoredNewDocDraft,
  resolveDefaultWritableSpaceId,
  resolveNewDocWorkspaceScope,
  writeStoredNewDocDraft,
} from "../shell/new-doc-draft.ts";
import { createActiveHeadingStore, type DocumentDetailViewProps } from "./types.ts";
import { useDocumentDetailMutations } from "./useDocumentDetailMutations.ts";
import { useDocumentDraftAndAutosave } from "./useDocumentDraftAndAutosave.ts";
import { useDocumentMirrorAndLinks } from "./useDocumentMirrorAndLinks.ts";
import { useDocumentPdfStudy } from "./useDocumentPdfStudy.ts";
import { useDocumentSecondaryQueries } from "./useDocumentSecondaryQueries.ts";
import { useDocumentSplitAndPromote } from "../shell/useDocumentSplitAndPromote.tsx";
import { useDocumentTocAndScroll } from "./useDocumentTocAndScroll.ts";
import { inkadeNotifier } from "../shell/notifier.ts";

interface LocalDraftState {
  readonly key: string;
  readonly kind: "article" | "outline";
  readonly spaceId: SpaceId;
  readonly spaceExplicit: boolean;
  readonly title: string;
  readonly contentMarkdown: string;
  readonly tags: readonly string[];
  readonly properties: Record<string, unknown> | null;
  readonly hasUserInput: boolean;
  readonly restoredFromStorage: boolean;
}

function buildInitialDraftState(params: {
  readonly key: string;
  readonly workspaceScope: string;
  readonly spaces: readonly Space[];
  readonly principalSpaceIds?: readonly string[] | null;
  readonly seedSpaceId?: SpaceId | undefined;
  readonly seedKind?: "article" | "outline" | undefined;
}): LocalDraftState {
  const stored = readStoredNewDocDraft(params.workspaceScope, params.key);
  if (stored) {
    const hasContent = hasNonEmptyNewDocDraftContent(stored);
    return {
      key: params.key,
      kind: params.seedKind ?? stored.kind,
      spaceId: resolveDefaultWritableSpaceId(
        params.spaces,
        params.principalSpaceIds,
        params.seedSpaceId ?? stored.spaceId,
      ),
      spaceExplicit: true,
      title: stored.title,
      contentMarkdown: stored.contentMarkdown,
      tags: stored.tags,
      properties: stored.properties,
      hasUserInput: hasContent,
      restoredFromStorage: hasContent,
    };
  }
  return {
    key: params.key,
    kind: params.seedKind ?? "article",
    spaceId: resolveDefaultWritableSpaceId(
      params.spaces,
      params.principalSpaceIds,
      params.seedSpaceId,
    ),
    spaceExplicit: Boolean(params.seedSpaceId),
    title: "",
    contentMarkdown: "",
    tags: [],
    properties: null,
    hasUserInput: false,
    restoredFromStorage: false,
  };
}

export function useDocumentDetailState({
  documentId: documentIdProp,
  isDraftRoute: isDraftRouteProp = false,
  draftSeed,
  editorSessionKey: editorSessionKeyProp,
  onDraftMaterialized,
  mode,
  focusNodeId,
  focusHeading,
  focusHighlightId,
  focusPage,
  focusAnnotationId,
  readonly: readonlyProp,
  hideHeaderActions = false,
  embeddedInList = false,
  suppressEmbeddedDailyHeader = false,
  listPaneHidden = false,
  onToggleListPane,
  onBackToList,
  spaces: spacesProp,
  workspaceDocs: workspaceDocsProp,
}: DocumentDetailViewProps, hookOptions?: { readonly silentAckDelayMs?: number | undefined }) {
  const silentAckDelayMs = hookOptions?.silentAckDelayMs ?? 1500;
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const isReadOnly = useReadOnlyMode(readonlyProp);
  const whoamiQuery = useInkadeWhoami();
  const activeRightRail = useWorkspaceShellStore((s) => s.activeRightRail);
  const inspectorOpen = activeRightRail === "inspector";
  const anyRightRailOpen = activeRightRail !== null;
  const effectiveTheme = useResolvedColorScheme(environment.effectiveTheme);
  const queryClient = useQueryClient();
  const { preferences: userPrefs, updatePreferences } = useUserPreferences();
  const { typography: typographyPrefs, setTypography: handleTypographyChange } =
    useReaderTypography();
  const readerFont = typographyPrefs.fontFamily;
  const readerMeasure = typographyPrefs.measure;
  const isLgUp = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const isXlUp = useMediaQuery(INKADE_MEDIA_QUERIES.xl);

  const isDraftRoute = Boolean(isDraftRouteProp && !documentIdProp);
  const activeDraftKey = draftSeed?.draftKey?.trim() || "default";
  const editorSessionKey =
    editorSessionKeyProp ?? (isDraftRoute ? activeDraftKey : (documentIdProp ?? "draft"));
  const workspaceScope = useMemo(
    () => resolveNewDocWorkspaceScope(client.getConnectionConfig().baseUrl),
    [client],
  );
  const scopeSpaceIds = whoamiQuery.data?.scope?.spaceIds;
  const principalSpaceIds = useMemo(
    () => (Array.isArray(scopeSpaceIds) ? scopeSpaceIds : null),
    [scopeSpaceIds],
  );
  const currentWorkspaceId = whoamiQuery.data?.workspaceId;

  const [materializedDoc, setMaterializedDoc] = useState<DocumentRecord | null>(null);
  const materializedDocRef = useRef<DocumentRecord | null>(null);
  const materializePromiseRef = useRef<Promise<DocumentRecord | null> | null>(null);
  const [starterBusy, setStarterBusy] = useState(false);

  const [localDraft, setLocalDraft] = useState<LocalDraftState>(() =>
    buildInitialDraftState({
      key: activeDraftKey,
      workspaceScope,
      spaces: spacesProp ?? [],
      principalSpaceIds,
      seedSpaceId: draftSeed?.spaceId,
      seedKind: draftSeed?.kind,
    }),
  );
  const localDraftRef = useRef(localDraft);
  localDraftRef.current = localDraft;
  const draftTitleRef = useRef(localDraft.title);
  const outlineDraftMarkdownRef = useRef("");
  const keepaliveFiredRef = useRef(false);
  const restoredToastKeyRef = useRef<string | null>(null);
  const appliedSeedTemplateKeyRef = useRef<string | null>(null);

  // Reset local draft state cleanly if the user navigates directly to a fresh /docs/new?draftKey=...
  useEffect(() => {
    if (!isDraftRoute) {
      materializedDocRef.current = null;
      materializePromiseRef.current = null;
      keepaliveFiredRef.current = false;
      setMaterializedDoc(null);
      return;
    }
    if (localDraftRef.current.key === activeDraftKey) return;
    materializedDocRef.current = null;
    materializePromiseRef.current = null;
    keepaliveFiredRef.current = false;
    outlineDraftMarkdownRef.current = "";
    setMaterializedDoc(null);
    const nextDraft = buildInitialDraftState({
      key: activeDraftKey,
      workspaceScope,
      spaces: spacesProp ?? [],
      principalSpaceIds,
      seedSpaceId: draftSeed?.spaceId,
      seedKind: draftSeed?.kind,
    });
    draftTitleRef.current = nextDraft.title;
    setLocalDraft(nextDraft);
  }, [
    activeDraftKey,
    draftSeed?.kind,
    draftSeed?.spaceId,
    isDraftRoute,
    principalSpaceIds,
    spacesProp,
    workspaceScope,
  ]);

  const effectiveDocumentId = documentIdProp ?? materializedDoc?.id;

  const [viewModeOverride, setViewModeOverride] = useState<"edit" | "read" | null>(mode ?? null);
  const [editorMode, setEditorMode] = useState<"rich" | "source">("rich");
  const showFormatBar = userPrefs.layout.showFormatBar;
  const setShowFormatBar = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const current = usePreferencesStore.getState().preferences.layout.showFormatBar;
      const resolved = typeof next === "function" ? next(current) : next;
      updatePreferences({ layout: { showFormatBar: resolved } });
    },
    [updatePreferences],
  );
  const [findOpen, setFindOpen] = useState(false);
  const [highlightedNodeId, setHighlightedNodeId] = useState<OutlineNodeId | null>(
    focusNodeId ?? null,
  );
  const [activeHighlightId, setActiveHighlightId] = useState<HighlightId | null>(
    focusHighlightId ?? null,
  );
  const [highlightStatusFilter, setHighlightStatusFilter] =
    useState<MarginaliaStatusFilter>("all");
  const [shareViewerContext, setShareViewerContext] = useState(false);
  const [selectedReaderQuote, setSelectedReaderQuote] = useState<string | null>(null);
  const [showAgentDiff, setShowAgentDiff] = useState(false);
  const [reviewMode, setReviewMode] = useState<"inline" | "diff">("inline");
  const [pendingReviewHighlightIds, setPendingReviewHighlightIds] = useState<readonly HighlightId[]>(
    [],
  );
  const [undoBatchConflict, setUndoBatchConflict] = useState<{
    readonly batchId: AuditBatchId;
    readonly conflicts: readonly BatchRollbackConflict[];
  } | null>(null);
  const [quietSessionDocKey, setQuietSessionDocKey] = useState<string | null>(null);
  const quietAutoAckKeyRef = useRef<string | null>(null);
  const [hasConflict, setHasConflict] = useState(false);
  const [conflictServerDoc, setConflictServerDoc] = useState<DocumentRecord | null>(null);
  const [dispatchTarget, setDispatchTarget] = useState<DispatchAdeTarget | null>(null);
  const [mobileTocOpen, setMobileTocOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [presentationOpen, setPresentationOpen] = useState(false);
  const [typographyOpen, setTypographyOpen] = useState(false);
  const primaryScrollRef = useRef<HTMLDivElement>(null);
  const primaryContentRef = useRef<HTMLDivElement>(null);
  const editorRef = useRef<ArticleEditorHandle>(null);
  const outlineEditorRef = useRef<ProseMirrorOutlineEditorHandle>(null);
  const titleRef = useRef<InlineDocumentTitleHandle>(null);
  const tocJumpLockUntilRef = useRef<number>(0);
  const activeHeadingStore = useMemo(() => createActiveHeadingStore(), []);

  const [draftMarkdown, setDraftMarkdown] = useState(() =>
    isDraftRoute ? localDraft.contentMarkdown : "",
  );
  const latestDraftRef = useRef(isDraftRoute ? localDraft.contentMarkdown : "");
  const [isDirty, setIsDirty] = useState(false);
  const [autosaveStatus, setAutosaveStatus] = useState<"idle" | "saving" | "saved" | "unsaved">(
    "idle",
  );
  const editorHostRef = useRef<HTMLDivElement>(null);
  const [syncBacklinks, setSyncBacklinks] = useState(true);
  const onSaveSuccessRef = useRef<((updated: DocumentRecord) => void) | null>(null);

  const syntheticDraftDoc = useMemo(() => {
    if (!isDraftRoute) return null;
    if (materializedDoc) return materializedDoc;
    return createLocalDraftDocumentRecord({
      draftKey: activeDraftKey,
      spaceId: localDraft.spaceId,
      kind: localDraft.kind,
      title: localDraft.title,
      contentMarkdown: localDraft.contentMarkdown,
      tags: localDraft.tags,
      properties: localDraft.properties,
    });
  }, [activeDraftKey, isDraftRoute, localDraft, materializedDoc]);

  const today = useMemo(() => getTodayDailyDate(), []);
  const pdfStudy = useDocumentPdfStudy({
    documentId: effectiveDocumentId,
    focusPage,
    focusAnnotationId,
  });
  const secondary = useDocumentSecondaryQueries({
    documentId: effectiveDocumentId,
    draftDoc: syntheticDraftDoc,
    today,
    isReadOnly,
    viewModeOverride,
    showAgentDiff,
    shareOpen,
    spacesProp,
    workspaceDocsProp,
  });
  const { spaces, workspaceDocs, doc, editing, activeHighlights } = secondary;
  const spacesRef = useRef(spaces);
  spacesRef.current = spaces;
  const docRef = useRef(doc);
  docRef.current = doc;

  // Keep local draft space snapped to a real writable space once spaces load
  useEffect(() => {
    if (!isDraftRoute || materializedDoc || spaces.length === 0) return;
    if (localDraftRef.current.spaceExplicit) return;
    const resolved = resolveDefaultWritableSpaceId(
      spaces,
      principalSpaceIds,
      draftSeed?.spaceId,
    );
    if (resolved !== localDraftRef.current.spaceId) {
      setLocalDraft((prev) => (prev.spaceExplicit ? prev : { ...prev, spaceId: resolved }));
    }
  }, [draftSeed?.spaceId, isDraftRoute, materializedDoc, principalSpaceIds, spaces]);

  // Notify & seed draft markdown once if local offline draft was restored for this key
  useEffect(() => {
    if (!isDraftRoute || !localDraft.restoredFromStorage) return;
    if (restoredToastKeyRef.current === activeDraftKey) return;
    restoredToastKeyRef.current = activeDraftKey;
    if (localDraft.contentMarkdown) {
      latestDraftRef.current = localDraft.contentMarkdown;
      setDraftMarkdown(localDraft.contentMarkdown);
    }
    inkadeNotifier.success(t("document.starterOfflineDraftRestored"));
  }, [
    activeDraftKey,
    isDraftRoute,
    localDraft.contentMarkdown,
    localDraft.restoredFromStorage,
    t,
  ]);

  const persistCurrentDraftSnapshot = useCallback(
    (overrides?: {
      readonly title?: string | undefined;
      readonly contentMarkdown?: string | undefined;
      readonly kind?: "article" | "outline" | undefined;
    }) => {
      if (!isDraftRoute || materializedDocRef.current) return;
      const cur = localDraftRef.current;
      const kind = overrides?.kind ?? cur.kind;
      const title = overrides?.title ?? draftTitleRef.current ?? cur.title;
      const contentMarkdown =
        overrides?.contentMarkdown ??
        (kind === "outline" ? outlineDraftMarkdownRef.current : latestDraftRef.current);
      writeStoredNewDocDraft(workspaceScope, {
        draftKey: activeDraftKey,
        kind,
        spaceId: cur.spaceId,
        title,
        contentMarkdown,
        tags: cur.tags,
        properties: cur.properties,
        updatedAt: new Date().toISOString(),
      });
    },
    [activeDraftKey, isDraftRoute, workspaceScope],
  );

  const finalizeCreatedDocument = useCallback(
    (created: DocumentRecord, currentLiveMarkdown?: string) => {
      materializedDocRef.current = created;
      setMaterializedDoc(created);
      queryClient.setQueryData(inkadeQueryKeys.document(created.id), created);
      void queryClient.invalidateQueries({ queryKey: [...inkadeQueryKeys.all, "documents"] });
      void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.workspaceSummary() });

      const currentPath =
        typeof window !== "undefined"
          ? `${window.location.pathname}${window.location.search}`
          : `/docs/new?draftKey=${activeDraftKey}`;
      useWorkspaceTabsStore.getState().promoteDraftTabToDoc(currentPath, {
        path: `/docs/${created.id}`,
        routeKind: "doc",
        docId: created.id,
        kind: created.kind,
        title: resolveDocumentDisplayTitle(created, t("tabs.untitled")),
      });

      const liveMd =
        currentLiveMarkdown ??
        (created.kind === "article"
          ? (editorRef.current?.flushMarkdown() ?? latestDraftRef.current)
          : "");
      const createdBody = stripLeadingDuplicateTitle(created.contentMarkdown, created.title);
      if (created.kind === "article" && liveMd !== createdBody) {
        setIsDirty(true);
        setAutosaveStatus("saving");
        void client.documents
          .update(created.id, {
            contentMarkdown: liveMd,
            expectedVersion: created.version,
          })
          .then((updated) => {
            materializedDocRef.current = updated;
            onSaveSuccessRef.current?.(updated);
            queryClient.setQueryData(inkadeQueryKeys.document(updated.id), updated);
            clearStoredNewDocDraft(workspaceScope, activeDraftKey);
            if (latestDraftRef.current === liveMd) {
              setIsDirty(false);
              setAutosaveStatus("saved");
            }
          })
          .catch(() => undefined);
      } else {
        clearStoredNewDocDraft(workspaceScope, activeDraftKey);
        if (created.kind === "article") {
          setIsDirty(false);
          setAutosaveStatus("saved");
        }
      }

      onDraftMaterialized?.(activeDraftKey, created);
      allowNextDraftMaterializationNavigation(created.id);
      navigation.openDocument(created.id, { replace: true });
    },
    [
      activeDraftKey,
      client.documents,
      navigation,
      onDraftMaterialized,
      queryClient,
      t,
      workspaceScope,
    ],
  );

  const ensureMaterializedDoc = useCallback(
    async (overrides?: {
      readonly kind?: "article" | "outline" | undefined;
      readonly title?: string | undefined;
      readonly contentMarkdown?: string | undefined;
    }): Promise<DocumentRecord | null> => {
      if (documentIdProp) {
        return docRef.current;
      }
      if (materializedDocRef.current) {
        return materializedDocRef.current;
      }
      if (materializePromiseRef.current) {
        return materializePromiseRef.current;
      }
      if (isReadOnly) return null;

      const cur = localDraftRef.current;
      const targetKind = overrides?.kind ?? cur.kind;
      const targetTitle = overrides?.title ?? draftTitleRef.current ?? cur.title;
      const targetMarkdown = overrides?.contentMarkdown ?? latestDraftRef.current;
      const targetSpaceId = resolveDefaultWritableSpaceId(
        spacesRef.current,
        principalSpaceIds,
        cur.spaceId,
      );

      const createInput = buildCreateDocumentInputFromDraft({
        spaceId: targetSpaceId,
        kind: targetKind,
        title: targetTitle,
        contentMarkdown: targetMarkdown,
        tags: cur.tags,
        properties: cur.properties,
      });

      const runPromise = (async (): Promise<DocumentRecord | null> => {
        if (typeof navigator !== "undefined" && navigator.onLine === false) {
          persistCurrentDraftSnapshot({
            kind: targetKind,
            title: targetTitle,
            contentMarkdown:
              targetKind === "outline" ? outlineDraftMarkdownRef.current : targetMarkdown,
          });
          await enqueueOfflineCreateDocumentDraft(
            workspaceScope,
            activeDraftKey,
            {
              ...createInput,
              contentMarkdown:
                targetKind === "outline"
                  ? outlineDraftMarkdownRef.current
                  : createInput.contentMarkdown,
            },
            currentWorkspaceId,
          );
          inkadeNotifier.success(t("document.starterOfflineCreateQueued"));
          return null;
        }
        try {
          const created = await client.documents.create(createInput);
          finalizeCreatedDocument(created);
          return created;
        } catch (err) {
          const status =
            err && typeof err === "object" && "status" in err && typeof err.status === "number"
              ? err.status
              : 0;
          if (status === 0 || isRetryableOfflineStatus(status)) {
            persistCurrentDraftSnapshot({
              kind: targetKind,
              title: targetTitle,
              contentMarkdown:
                targetKind === "outline" ? outlineDraftMarkdownRef.current : targetMarkdown,
            });
            await enqueueOfflineCreateDocumentDraft(
              workspaceScope,
              activeDraftKey,
              {
                ...createInput,
                contentMarkdown:
                  targetKind === "outline"
                    ? outlineDraftMarkdownRef.current
                    : createInput.contentMarkdown,
              },
              currentWorkspaceId,
            );
            inkadeNotifier.success(t("document.starterOfflineCreateQueued"));
            return null;
          }
          inkadeNotifier.error(t("document.createDocFailed"), err);
          return null;
        }
      })();

      materializePromiseRef.current = runPromise.finally(() => {
        materializePromiseRef.current = null;
      });
      return materializePromiseRef.current;
    },
    [
      activeDraftKey,
      client.documents,
      currentWorkspaceId,
      documentIdProp,
      finalizeCreatedDocument,
      isReadOnly,
      persistCurrentDraftSnapshot,
      principalSpaceIds,
      t,
      workspaceScope,
    ],
  );

  // Item 3: synchronous localStorage snapshot + best-effort keepalive POST on unload for unmaterialized non-empty drafts
  useEffect(() => {
    if (!isDraftRoute || isReadOnly || typeof window === "undefined") return;
    const handleUnloadDraft = (): void => {
      if (documentIdProp || materializedDocRef.current || keepaliveFiredRef.current) return;
      const cur = localDraftRef.current;
      const liveTitle = draftTitleRef.current ?? cur.title;
      const liveBody =
        cur.kind === "article"
          ? (editorRef.current?.flushMarkdown() ?? latestDraftRef.current)
          : outlineDraftMarkdownRef.current;
      if (
        !hasNonEmptyNewDocDraftContent({
          title: liveTitle,
          contentMarkdown: liveBody,
          tags: cur.tags,
          properties: cur.properties,
        })
      ) {
        return;
      }
      persistCurrentDraftSnapshot({
        title: liveTitle,
        contentMarkdown: liveBody,
      });
      if (typeof navigator === "undefined" || navigator.onLine !== false) {
        keepaliveFiredRef.current = true;
        const input = buildCreateDocumentInputFromDraft({
          spaceId: cur.spaceId,
          kind: cur.kind,
          title: liveTitle,
          contentMarkdown: liveBody,
          tags: cur.tags,
          properties: cur.properties,
        });
        void client.documents
          .create(
            {
              ...input,
              contentMarkdown:
                cur.kind === "outline" ? outlineDraftMarkdownRef.current : input.contentMarkdown,
            },
            { keepalive: true },
          )
          .then(() => {
            clearStoredNewDocDraft(workspaceScope, activeDraftKey);
          })
          .catch(() => {
            void enqueueOfflineCreateDocumentDraft(
              workspaceScope,
              activeDraftKey,
              input,
              currentWorkspaceId,
            );
          });
      }
    };
    window.addEventListener("beforeunload", handleUnloadDraft);
    window.addEventListener("pagehide", handleUnloadDraft);
    return () => {
      window.removeEventListener("beforeunload", handleUnloadDraft);
      window.removeEventListener("pagehide", handleUnloadDraft);
    };
  }, [
    activeDraftKey,
    client.documents,
    currentWorkspaceId,
    documentIdProp,
    isDraftRoute,
    isReadOnly,
    persistCurrentDraftSnapshot,
    workspaceScope,
  ]);

  const handleUpdateDraftMeta = useCallback(
    (patch: {
      readonly title?: string | undefined;
      readonly spaceId?: SpaceId | undefined;
      readonly tags?: readonly string[] | undefined;
      readonly properties?: Record<string, unknown> | null | undefined;
    }) => {
      if (patch.title !== undefined) {
        draftTitleRef.current = patch.title;
      }
      setLocalDraft((prev) => {
        const next: LocalDraftState = {
          ...prev,
          ...(patch.title !== undefined ? { title: patch.title } : {}),
          ...(patch.spaceId !== undefined ? { spaceId: patch.spaceId, spaceExplicit: true } : {}),
          ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
          ...(patch.properties !== undefined ? { properties: patch.properties } : {}),
          hasUserInput:
            prev.hasUserInput ||
            Boolean(patch.title?.trim()) ||
            Boolean(patch.tags && patch.tags.length > 0) ||
            Boolean(patch.properties && Object.keys(patch.properties).length > 0),
        };
        localDraftRef.current = next;
        persistCurrentDraftSnapshot();
        return next;
      });
    },
    [persistCurrentDraftSnapshot],
  );

  const handleDraftTitleChange = useCallback(
    (nextTitle: string) => {
      if (!isDraftRoute || materializedDocRef.current) return;
      draftTitleRef.current = nextTitle;
      setLocalDraft((prev) => ({
        ...prev,
        title: nextTitle,
        hasUserInput: prev.hasUserInput || nextTitle.trim().length > 0,
      }));
      persistCurrentDraftSnapshot({ title: nextTitle });
    },
    [isDraftRoute, persistCurrentDraftSnapshot],
  );

  const handleDraftMarkdownChange = useCallback(
    (nextMarkdown: string) => {
      latestDraftRef.current = nextMarkdown;
      setDraftMarkdown(nextMarkdown);
      const serverDoc = materializedDocRef.current ?? (!isDraftRoute ? docRef.current : null);
      const cleanCanonical = serverDoc
        ? stripLeadingDuplicateTitle(serverDoc.contentMarkdown, serverDoc.title)
        : nextMarkdown;
      setIsDirty(serverDoc ? nextMarkdown !== cleanCanonical : false);
      if (isDraftRoute && !materializedDocRef.current) {
        const nonEmpty = nextMarkdown.trim().length > 0;
        if (nonEmpty) {
          setLocalDraft((prev) =>
            prev.hasUserInput && prev.contentMarkdown === nextMarkdown
              ? prev
              : { ...prev, contentMarkdown: nextMarkdown, hasUserInput: true },
          );
        } else {
          setLocalDraft((prev) => ({ ...prev, contentMarkdown: nextMarkdown }));
        }
        persistCurrentDraftSnapshot({ contentMarkdown: nextMarkdown });
        if (nonEmpty) {
          void ensureMaterializedDoc({ kind: "article", contentMarkdown: nextMarkdown });
        }
      }
    },
    [
      ensureMaterializedDoc,
      isDraftRoute,
      persistCurrentDraftSnapshot,
    ],
  );

  const handleOutlineDraftSnapshot = useCallback(
    (operations: readonly OutlineBatchOperation[]) => {
      const md = extractOutlineDraftMarkdownFromOps(operations);
      outlineDraftMarkdownRef.current = md;
      setLocalDraft((prev) => ({ ...prev, hasUserInput: true, kind: "outline" }));
      persistCurrentDraftSnapshot({ kind: "outline", contentMarkdown: md });
    },
    [persistCurrentDraftSnapshot],
  );

  const handleKeepaliveCreateDraft = useCallback(
    (title: string) => {
      if (documentIdProp || materializedDocRef.current || keepaliveFiredRef.current) return;
      const cur = localDraftRef.current;
      const liveBody =
        cur.kind === "article" ? latestDraftRef.current : outlineDraftMarkdownRef.current;
      if (
        !hasNonEmptyNewDocDraftContent({
          title,
          contentMarkdown: liveBody,
          tags: cur.tags,
          properties: cur.properties,
        })
      ) {
        return;
      }
      keepaliveFiredRef.current = true;
      const input = buildCreateDocumentInputFromDraft({
        spaceId: cur.spaceId,
        kind: cur.kind,
        title,
        contentMarkdown: liveBody,
        tags: cur.tags,
        properties: cur.properties,
      });
      void client.documents.create(input, { keepalive: true }).catch(() => undefined);
    },
    [client.documents, documentIdProp],
  );

  // Starter actions
  const handleStarterSelectBlankArticle = useCallback(() => {
    setLocalDraft((prev) => ({ ...prev, kind: "article" }));
    window.requestAnimationFrame(() => editorRef.current?.focusStart());
  }, []);

  const handleStarterSelectOutline = useCallback(() => {
    setLocalDraft((prev) => ({ ...prev, kind: "outline" }));
    window.requestAnimationFrame(() => outlineEditorRef.current?.focusStart());
  }, []);

  const handleStarterApplyTemplate = useCallback(
    async (templateId: TemplateId) => {
      if (isReadOnly || starterBusy || materializePromiseRef.current) return;
      setStarterBusy(true);
      try {
        const spaceId = resolveDefaultWritableSpaceId(
          spacesRef.current,
          principalSpaceIds,
          localDraftRef.current.spaceId,
        );
        const res = await client.templates.apply(templateId, { spaceId });
        if (res.nodes) {
          queryClient.setQueryData(inkadeQueryKeys.outlineNodes(res.document.id), res.nodes);
        }
        finalizeCreatedDocument(res.document, res.document.contentMarkdown);
      } catch (err) {
        inkadeNotifier.error(t("document.createDocFailed"), err);
      } finally {
        setStarterBusy(false);
      }
    },
    [
      client.templates,
      finalizeCreatedDocument,
      isReadOnly,
      principalSpaceIds,
      queryClient,
      starterBusy,
      t,
    ],
  );

  useEffect(() => {
    if (!isDraftRoute || !draftSeed?.templateId || isReadOnly || materializedDocRef.current) return;
    const seedKey = `${activeDraftKey}:${draftSeed.templateId}`;
    if (appliedSeedTemplateKeyRef.current === seedKey) return;
    appliedSeedTemplateKeyRef.current = seedKey;
    void handleStarterApplyTemplate(draftSeed.templateId);
  }, [activeDraftKey, draftSeed?.templateId, handleStarterApplyTemplate, isDraftRoute, isReadOnly]);

  const handleStarterClipUrl = useCallback(
    async (rawUrl: string) => {
      if (isReadOnly || starterBusy || materializePromiseRef.current) return;
      const trimmed = rawUrl.trim();
      if (!trimmed) return;
      setStarterBusy(true);
      try {
        const spaceId = resolveDefaultWritableSpaceId(
          spacesRef.current,
          principalSpaceIds,
          localDraftRef.current.spaceId,
        );
        const res = await client.clips.ingestUrl({ url: trimmed, spaceId });
        finalizeCreatedDocument(res.document, res.document.contentMarkdown);
      } catch (err) {
        inkadeNotifier.error(t("document.createDocFailed"), err);
      } finally {
        setStarterBusy(false);
      }
    },
    [client.clips, finalizeCreatedDocument, isReadOnly, principalSpaceIds, starterBusy, t],
  );

  const handleStarterImportFile = useCallback(
    async (file: File) => {
      if (isReadOnly || starterBusy || materializePromiseRef.current) return;
      const lower = file.name.toLowerCase();
      const spaceId = resolveDefaultWritableSpaceId(
        spacesRef.current,
        principalSpaceIds,
        localDraftRef.current.spaceId,
      );
      setStarterBusy(true);
      try {
        if (lower.endsWith(".pdf") || file.type === "application/pdf") {
          const res = await client.pdf.upload({
            file,
            filename: file.name,
            spaceId,
          });
          inkadeNotifier.success(
            t("document.starterImportSuccess", {
              title: resolveDocumentDisplayTitle(res.document, file.name),
            }),
          );
          finalizeCreatedDocument(res.document, res.document.contentMarkdown);
          return;
        }
        if (lower.endsWith(".docx")) {
          const res = await client.documents.importDocx({
            file,
            filename: file.name,
            spaceId,
          });
          inkadeNotifier.success(
            t("document.starterImportSuccess", {
              title: resolveDocumentDisplayTitle(res.document, file.name),
            }),
          );
          finalizeCreatedDocument(res.document, res.document.contentMarkdown);
          return;
        }
        if (lower.endsWith(".md") || lower.endsWith(".markdown")) {
          const rawText = await file.text();
          const lines = rawText.replace(/\r\n/g, "\n").split("\n");
          const firstHeadingMatch = lines[0]?.match(/^#\s+(.+)$/);
          const extractedTitle = firstHeadingMatch?.[1]?.trim() ?? file.name.replace(/\.(md|markdown)$/i, "");
          const body = firstHeadingMatch ? lines.slice(1).join("\n").replace(/^\n+/, "") : rawText;
          const created = await client.documents.create({
            spaceId,
            kind: "article",
            title: extractedTitle,
            contentMarkdown: extractedTitle ? `# ${extractedTitle}\n\n${body}` : body,
          });
          inkadeNotifier.success(
            t("document.starterImportSuccess", {
              title: resolveDocumentDisplayTitle(created, extractedTitle),
            }),
          );
          finalizeCreatedDocument(created, body);
          return;
        }
        inkadeNotifier.error(t("document.starterImportUnsupported"));
      } catch (err) {
        inkadeNotifier.error(t("document.starterImportFailed"), err);
      } finally {
        setStarterBusy(false);
      }
    },
    [
      client.documents,
      client.pdf,
      finalizeCreatedDocument,
      isReadOnly,
      principalSpaceIds,
      starterBusy,
      t,
    ],
  );

  const mirrorAndLinks = useDocumentMirrorAndLinks({
    documentId: effectiveDocumentId,
    workspaceDocs,
    isLgUp,
    setHighlightedNodeId,
  });
  const { splitMode, splitDocId } = mirrorAndLinks;

  const { promoteOutlineNode, extractArticleSelectionToDoc } = useDocumentSplitAndPromote(spaces);

  const openDispatch = useCallback(
    (target: DispatchAdeTarget) => {
      if (isReadOnly) return;
      dispatchOrOpenThreadDialog(target, setDispatchTarget);
    },
    [isReadOnly],
  );

  const openBindingTarget = useCallback((binding: AdeThreadBinding) => {
    openBindingInHostOrTab(binding);
  }, []);

  const mutations = useDocumentDetailMutations({
    t,
    documentId: effectiveDocumentId,
    doc,
    ensureMaterializedDoc,
    onUpdateDraftMeta: handleUpdateDraftMeta,
    onOutlineDraftSnapshot: handleOutlineDraftSnapshot,
    onKeepaliveCreateDraft: handleKeepaliveCreateDraft,
    today,
    spaces,
    splitDocId,
    effectiveTheme,
    typographyPrefs,
    latestDraftRef,
    primaryContentRef,
    setHasConflict,
    setConflictServerDoc,
    setIsDirty,
    setAutosaveStatus,
    setShowAgentDiff,
    setReviewMode,
    onBatchRevisionReady: ({ updatedDocument, matchedHighlightIds }) => {
      const nextBody = stripLeadingDuplicateTitle(
        updatedDocument.contentMarkdown,
        updatedDocument.title,
      );
      latestDraftRef.current = nextBody;
      setDraftMarkdown(nextBody);
      setIsDirty(false);
      setAutosaveStatus("saved");
      setPendingReviewHighlightIds(matchedHighlightIds);
    },
    onSaveSuccess: (updated) => onSaveSuccessRef.current?.(updated),
    setUndoBatchConflict,
  });

  const silentAckMutate = mutations.acknowledgeSilentMutation.mutate;
  useEffect(() => {
    if (!effectiveDocumentId || !doc || !doc.unreadAgentUpdate) return;
    const versionKey = `${doc.id}:${doc.version}`;
    setQuietSessionDocKey((prev) => (prev === versionKey ? prev : versionKey));
    if (isReadOnly || showAgentDiff || isDirty || hasConflict) return;
    if (quietAutoAckKeyRef.current === versionKey) return;
    const timer = window.setTimeout(() => {
      quietAutoAckKeyRef.current = versionKey;
      silentAckMutate();
    }, silentAckDelayMs);
    return () => window.clearTimeout(timer);
  }, [
    doc,
    effectiveDocumentId,
    hasConflict,
    isDirty,
    isReadOnly,
    showAgentDiff,
    silentAckDelayMs,
    silentAckMutate,
  ]);

  useScopedFindShortcut({
    scope: "primary",
    enabled: Boolean(doc && !(doc.kind === "outline" && doc.dailyDate)),
    onOpen: () => setFindOpen(true),
  });

  useEffect(() => {
    if (!doc || doc.kind === "outline" || isReadOnly || (isDraftRoute && !effectiveDocumentId)) {
      return;
    }
    const unsubscribe = tinykeys(window, {
      e: (event) => {
        if (
          event.defaultPrevented ||
          hasActiveOverlayInDom() ||
          isImeEvent(event) ||
          isEditableEventTarget(event.target)
        ) {
          return;
        }
        event.preventDefault();
        setViewModeOverride((prev) => {
          const currentlyEditing = prev !== null ? prev === "edit" : doc.kind === "article";
          return currentlyEditing ? "read" : "edit";
        });
      },
    });
    return unsubscribe;
  }, [doc, effectiveDocumentId, isDraftRoute, isReadOnly]);

  const draftAndAutosave = useDocumentDraftAndAutosave({
    documentId: effectiveDocumentId,
    editorSessionKey,
    mode,
    doc,
    editing,
    isReadOnly,
    draftMarkdown,
    setDraftMarkdown,
    latestDraftRef,
    isDirty,
    setIsDirty,
    setAutosaveStatus,
    hasConflict,
    setHasConflict,
    conflictServerDoc,
    setConflictServerDoc,
    setViewModeOverride,
    setEditorMode,
    setFindOpen,
    setSelectedReaderQuote,
    setShowAgentDiff,
    primaryScrollRef,
    editorRef,
    editorHostRef,
    activeHighlights,
    readerFont,
    readerMeasure,
    tocJumpLockUntilRef,
    activeHeadingStore,
    saveMutation: mutations.saveMutation,
    onSaveAckRef: onSaveSuccessRef,
  });

  const tocAndScroll = useDocumentTocAndScroll({
    documentId: effectiveDocumentId,
    doc,
    editing,
    isReadOnly,
    isDirty,
    autosaveStatus,
    draftMarkdown,
    focusNodeId,
    focusHeading,
    focusHighlightId,
    activeHighlights,
    highlightedNodeId,
    setHighlightedNodeId,
    activeHighlightId,
    setActiveHighlightId,
    shareViewerContext,
    selectedReaderQuote,
    showAgentDiff,
    primaryScrollRef,
    tocJumpLockUntilRef,
    activeHeadingStore,
  });

  const openInspectorTarget = useCallback((target: InspectorOpenTarget = "properties") => {
    useWorkspaceShellStore.getState().openInspectorTab(target);
  }, []);

  const handleOpenThreadsTab = useCallback(() => {
    openInspectorTarget("threads");
  }, [openInspectorTarget]);

  const isSplitOpen = isLgUp && splitMode !== "closed";
  const isMaterializedDraft = Boolean(effectiveDocumentId);
  const showStarterStrip =
    isDraftRoute && !isMaterializedDraft && !isReadOnly && !localDraft.hasUserInput;

  return {
    t,
    client,
    navigation,
    environment,
    queryClient,
    documentId: effectiveDocumentId,
    editorSessionKey,
    isDraftRoute,
    isMaterializedDraft,
    draftKind: localDraft.kind,
    initialStarterAction: draftSeed?.starterAction,
    showStarterStrip,
    starterBusy,
    ensureMaterializedDoc,
    handleDraftTitleChange,
    handleDraftMarkdownChange,
    handleStarterSelectBlankArticle,
    handleStarterSelectOutline,
    handleStarterApplyTemplate,
    handleStarterClipUrl,
    handleStarterImportFile,
    promoteOutlineNode,
    extractArticleSelectionToDoc,
    isReadOnly,
    hideHeaderActions,
    embeddedInList: Boolean(embeddedInList),
    listPaneHidden: Boolean(listPaneHidden),
    onToggleListPane,
    inspectorOpen,
    anyRightRailOpen,
    effectiveTheme,
    typographyPrefs,
    handleTypographyChange,
    readerFont,
    readerMeasure,
    isLgUp,
    isXlUp,
    viewModeOverride,
    setViewModeOverride,
    editorMode,
    setEditorMode,
    showFormatBar,
    setShowFormatBar,
    findOpen,
    setFindOpen,
    activeHighlightId,
    setActiveHighlightId,
    highlightStatusFilter,
    setHighlightStatusFilter,
    shareViewerContext,
    setShareViewerContext,
    selectedReaderQuote,
    setSelectedReaderQuote,
    showAgentDiff,
    setShowAgentDiff,
    reviewMode,
    setReviewMode,
    pendingReviewHighlightIds,
    setPendingReviewHighlightIds,
    undoBatchConflict,
    setUndoBatchConflict,
    quietSessionDocKey,
    hasConflict,
    setHasConflict,
    conflictServerDoc,
    setConflictServerDoc,
    dispatchTarget,
    setDispatchTarget,
    mobileTocOpen,
    setMobileTocOpen,
    shareOpen,
    setShareOpen,
    presentationOpen,
    setPresentationOpen,
    typographyOpen,
    setTypographyOpen,
    primaryScrollRef,
    primaryContentRef,
    editorRef,
    outlineEditorRef,
    titleRef,
    activeHeadingStore,
    draftMarkdown,
    setDraftMarkdown,
    latestDraftRef,
    isDirty,
    setIsDirty,
    autosaveStatus,
    setAutosaveStatus,
    editorHostRef,
    syncBacklinks,
    setSyncBacklinks,
    openInspectorTarget,
    today,
    ...secondary,
    ...pdfStudy,
    ...mirrorAndLinks,
    ...tocAndScroll,
    ...draftAndAutosave,
    isSplitOpen,
    suppressEmbeddedDailyHeader,
    onBackToList,
    openDispatch,
    openBindingTarget,
    highlightedNodeId,
    handleOpenThreadsTab,
    ...mutations,
  };
}

export type DocumentDetailState = ReturnType<typeof useDocumentDetailState>;
