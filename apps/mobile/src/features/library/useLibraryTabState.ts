import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  SAVED_VIEW_TARGETS,
  type DocumentId,
  type DocumentSummary,
  type EntityLinkRecord,
  type PaginatedDocumentListResponse,
  type SavedView,
  type SortDirection,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeThreadBindings, type WorkspaceDataAdapter } from "@inkade/client-runtime";
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";
import { useRouter } from "expo-router";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { MobileSegmentedOption } from "../../components/native/index.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import { navigateToTab } from "../../navigation/mobile-navigation.ts";
import { buildMobileTasksTabRoutePath } from "../../shell/deep-link-mapper.ts";
import { setActiveLibraryView } from "../../shell/tab-fab-visibility.ts";
import {
  readReadingProgressMap,
  subscribeReadingProgress,
} from "../../storage/reading-progress.ts";
import {
  useMobileWorkspaceDataAdapter,
  useWorkspaceAdapterValue,
} from "../../providers/workspace-data-adapter-context.ts";
import { getWorkspaceAdapterEpoch, useIsLocalVaultMode } from "../../shell/local-only-capability-ui.ts";
import { isMobileWorkspaceQueryEnabled } from "../../shell/mobile-session-mode.ts";
import { useAppStore } from "../../store/app-store.ts";
import {
  filterAndSortLibraryDocuments,
  parseLibrarySpaceIdParam,
  parseLibraryViewParam,
  resolveSavedViewAction,
  type LibraryKindFilter,
  type LibrarySortMode,
  type LibraryViewMode,
} from "./library-helpers.ts";
import { useMobileHighlightsFeed } from "./useMobileHighlightsFeed.ts";

export interface ActiveSavedViewFilter {
  readonly viewName: string;
  readonly tag?: string | undefined;
  readonly pinnedOnly?: boolean | undefined;
  readonly unreadOnly?: boolean | undefined;
  readonly query?: string | undefined;
  readonly sortDir?: SortDirection | undefined;
  readonly hasPartialSupport: boolean;
}

interface LibraryFilterUiState {
  readonly sortMode: LibrarySortMode;
  readonly kindFilter: LibraryKindFilter;
  readonly viewSheetOpen: boolean;
  readonly savedViewFilter: ActiveSavedViewFilter | null;
}

const EMPTY_SPACES: readonly Space[] = [];
const EMPTY_SAVED_VIEWS: readonly SavedView[] = [];
const EMPTY_LINKS: readonly EntityLinkRecord[] = [];
const LIBRARY_DOCS_PAGE_SIZE = 50;

function useLibraryRelationIds(
  adapter: WorkspaceDataAdapter | null,
  enabled: boolean,
  remoteCollabEnabled: boolean,
) {
  const threadsQuery = useInkadeThreadBindings({}, { enabled: remoteCollabEnabled });
  const commentsFeed = useMobileHighlightsFeed({ enabled: remoteCollabEnabled });
  const taskToDocLinksQuery = useWorkspaceAdapterValue(
    adapter,
    enabled,
    (activeAdapter) =>
      activeAdapter.links.list({
        srcType: CORE_ENTITY_TYPES.byKey.Task,
        dstType: CORE_ENTITY_TYPES.byKey.Document,
      }),
    EMPTY_LINKS,
    "library-links-task-doc",
  );
  const docToTaskLinksQuery = useWorkspaceAdapterValue(
    adapter,
    enabled,
    (activeAdapter) =>
      activeAdapter.links.list({
        srcType: CORE_ENTITY_TYPES.byKey.Document,
        dstType: CORE_ENTITY_TYPES.byKey.Task,
      }),
    EMPTY_LINKS,
    "library-links-doc-task",
  );

  const linkedThreadDocIds = useMemo(() => {
    const ids = new Set<DocumentId>();
    for (const binding of threadsQuery.data ?? []) {
      if (binding.target.entityType === CORE_ENTITY_TYPES.byKey.Document) {
        ids.add(asDocumentId(binding.target.entityId));
      }
    }
    return ids;
  }, [threadsQuery.data]);

  const highlightedDocIds = useMemo(() => {
    const ids = new Set<DocumentId>();
    for (const item of commentsFeed.items) {
      if (item.targetType === CORE_ENTITY_TYPES.byKey.Document) {
        ids.add(asDocumentId(item.targetId));
      }
    }
    return ids;
  }, [commentsFeed.items]);

  const taskDocIds = useMemo(() => {
    const ids = new Set<DocumentId>();
    for (const link of taskToDocLinksQuery.data) {
      if (link.dstType === CORE_ENTITY_TYPES.byKey.Document && link.dstId) {
        ids.add(asDocumentId(link.dstId));
      }
    }
    for (const link of docToTaskLinksQuery.data) {
      if (link.srcType === CORE_ENTITY_TYPES.byKey.Document) {
        ids.add(asDocumentId(link.srcId));
      }
    }
    return ids;
  }, [docToTaskLinksQuery.data, taskToDocLinksQuery.data]);

  return { linkedThreadDocIds, highlightedDocIds, taskDocIds };
}

export function useLibraryTabState(params: {
  readonly view?: string | string[] | undefined;
  readonly spaceId?: string | string[] | undefined;
}) {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const queryClient = useQueryClient();
  const adapter = useMobileWorkspaceDataAdapter();
  const isLocalVaultMode = useIsLocalVaultMode();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const rawViewParam = typeof params.view === "string" ? params.view : params.view?.[0];
  const normalizedViewParam = rawViewParam?.trim().toLowerCase() ?? "";
  const [viewMode, setViewMode] = useState<LibraryViewMode>(
    () => parseLibraryViewParam(params.view) ?? "documents",
  );
  const [selectedSpaceId, setSelectedSpaceId] = useState<SpaceId | null>(() =>
    parseLibrarySpaceIdParam(params.spaceId),
  );
  const prevSpaceParamRef = useRef<SpaceId | null>(parseLibrarySpaceIdParam(params.spaceId));
  const selectedSpaceIdRef = useRef<SpaceId | null>(selectedSpaceId);
  useLayoutEffect(() => {
    selectedSpaceIdRef.current = selectedSpaceId;
  }, [selectedSpaceId]);
  const [filterUi, setFilterUi] = useState<LibraryFilterUiState>({
    sortMode: "updated",
    kindFilter: "all",
    viewSheetOpen: false,
    savedViewFilter: null,
  });
  const [refreshing, setRefreshing] = useState(false);

  const readingProgressMap = useSyncExternalStore(
    subscribeReadingProgress,
    readReadingProgressMap,
    readReadingProgressMap,
  );

  useEffect(() => {
    if (normalizedViewParam === "tasks") {
      router.replace(buildMobileTasksTabRoutePath());
      return;
    }
    const nextView = parseLibraryViewParam(params.view);
    if (nextView) setViewMode(nextView);
    const nextSpaceId = parseLibrarySpaceIdParam(params.spaceId);
    if (nextSpaceId !== prevSpaceParamRef.current) {
      prevSpaceParamRef.current = nextSpaceId;
      setSelectedSpaceId(nextSpaceId);
    }
  }, [router, normalizedViewParam, params.spaceId, params.view]);

  useEffect(() => {
    setActiveLibraryView(viewMode);
  }, [viewMode]);

  const handleSelectSpaceId = useCallback((next: SpaceId | null) => {
    selectedSpaceIdRef.current = next;
    setSelectedSpaceId(next);
    router.setParams({ spaceId: next ?? "" });
  }, [router]);

  const handleSelectViewMode = useCallback((next: LibraryViewMode) => {
    setViewMode(next);
    setActiveLibraryView(next);
    router.setParams({ view: next, spaceId: selectedSpaceIdRef.current ?? "" });
  }, [router]);

  const docsEnabled = isQueryEnabled && adapter !== null && viewMode === "documents";
  const remoteCollabEnabled = !isLocalVaultMode && isConnected && docsEnabled;
  const spacesQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled,
    (activeAdapter) => activeAdapter.spaces.list({ includeArchived: false }),
    EMPTY_SPACES,
    "library-spaces",
  );
  const savedViewsQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled,
    (activeAdapter) => activeAdapter.savedViews.list(),
    EMPTY_SAVED_VIEWS,
    "library-saved-views",
  );
  const savedFilter = filterUi.savedViewFilter;
  const adapterEpoch = getWorkspaceAdapterEpoch(adapter);
  const docsFilterKey = JSON.stringify([
    selectedSpaceId,
    filterUi.kindFilter,
    savedFilter?.tag,
    savedFilter?.pinnedOnly,
    savedFilter?.unreadOnly,
    savedFilter?.query,
  ]);
  const docsQueryKey = useMemo(
    () =>
      [
        "workspace-adapter-library-docs",
        adapter ? adapter.mode : "none",
        adapterEpoch,
        docsFilterKey,
      ] as const,
    [adapter, adapterEpoch, docsFilterKey],
  );
  const docsQuery = useInfiniteQuery<PaginatedDocumentListResponse, Error>({
    queryKey: docsQueryKey,
    enabled: docsEnabled,
    initialPageParam: null as string | null,
    staleTime: 0,
    gcTime: 0,
    queryFn: ({ pageParam }) => {
      if (!adapter) {
        return Promise.resolve({ documents: [], total: 0, hasMore: false, nextCursor: null });
      }
      const cursor = typeof pageParam === "string" && pageParam.length > 0 ? pageParam : null;
      return adapter.documents.listPage(
        {
          trashedOnly: false,
          ...(selectedSpaceId ? { spaceId: selectedSpaceId } : {}),
          ...(filterUi.kindFilter !== "all" ? { kind: filterUi.kindFilter } : {}),
          ...(savedFilter?.tag ? { tag: savedFilter.tag } : {}),
          ...(savedFilter?.pinnedOnly ? { pinnedOnly: true } : {}),
          ...(savedFilter?.unreadOnly ? { unreadOnly: true } : {}),
          ...(savedFilter?.query ? { q: savedFilter.query } : {}),
        },
        cursor,
        LIBRARY_DOCS_PAGE_SIZE,
      );
    },
    getNextPageParam: (lastPage) =>
      lastPage.hasMore && lastPage.nextCursor ? lastPage.nextCursor : undefined,
  });
  useEffect(() => {
    if (!docsEnabled || !adapter) return;
    return adapter.subscribe(() => {
      void queryClient.invalidateQueries({ queryKey: docsQueryKey });
    });
  }, [adapter, docsEnabled, docsQueryKey, queryClient]);
  const relations = useLibraryRelationIds(adapter, docsEnabled, remoteCollabEnabled);

  const activeSpaces = useMemo(() => selectActiveSpaces(spacesQuery.data), [spacesQuery.data]);
  const spaceById = useMemo(
    () => new Map<SpaceId, Space>(activeSpaces.map((sp) => [sp.id, sp])),
    [activeSpaces],
  );
  const sourceDocuments = useMemo(() => {
    const out: DocumentSummary[] = [];
    for (const page of docsQuery.data?.pages ?? []) out.push(...page.documents);
    return out;
  }, [docsQuery.data]);
  const documents = useMemo(
    () =>
      filterAndSortLibraryDocuments(sourceDocuments, {
        spaceId: selectedSpaceId,
        kind: filterUi.kindFilter,
        tag: savedFilter?.tag ?? null,
        pinnedOnly: savedFilter?.pinnedOnly,
        unreadOnly: savedFilter?.unreadOnly,
        query: savedFilter?.query,
        sort: filterUi.sortMode,
        sortDir: savedFilter?.sortDir,
        trashed: false,
        untitledFallback: t("document.untitledPlaceholder"),
      }),
    [
      filterUi.kindFilter,
      filterUi.sortMode,
      savedFilter?.pinnedOnly,
      savedFilter?.query,
      savedFilter?.sortDir,
      savedFilter?.tag,
      savedFilter?.unreadOnly,
      selectedSpaceId,
      sourceDocuments,
      t,
    ],
  );

  const viewSegmentOptions = useMemo<readonly MobileSegmentedOption<LibraryViewMode>[]>(
    () => [
      { value: "documents", label: t("mobile.library.viewDocuments"), testID: "library-seg-documents" },
      { value: "projects", label: t("mobile.library.viewProjects"), testID: "library-seg-projects" },
      { value: "highlights", label: t("mobile.library.viewHighlights"), testID: "library-seg-highlights" },
      { value: "trash", label: t("mobile.library.viewTrash"), testID: "library-seg-trash" },
    ],
    [t],
  );

  const handleRefreshDocs = useCallback(() => {
    setRefreshing(true);
    void docsQuery.refetch().finally(() => setRefreshing(false));
  }, [docsQuery]);

  const handleApplySavedView = useCallback(
    (view: SavedView) => {
      const action = resolveSavedViewAction(view);
      if (action.kind === SAVED_VIEW_TARGETS.byKey.Tasks) {
        if (action.hasPartialSupport) {
          showToast({ message: t("mobile.library.savedViewPartialNotice"), tone: "warning" });
        }
        navigateToTab(router, "tasks", { projectId: action.projectId });
        return;
      }
      if (action.kind === SAVED_VIEW_TARGETS.byKey.Projects) {
        if (action.hasPartialSupport) {
          showToast({ message: t("mobile.library.savedViewPartialNotice"), tone: "warning" });
        }
        setFilterUi((prev) => ({ ...prev, savedViewFilter: null }));
        handleSelectSpaceId(action.spaceId);
        handleSelectViewMode("projects");
        return;
      }
      handleSelectSpaceId(action.spaceId);
      setFilterUi((prev) => ({
        ...prev,
        kindFilter: action.kindFilter,
        sortMode: action.sortMode,
        savedViewFilter:
          action.tag ||
          action.pinnedOnly ||
          action.unreadOnly ||
          action.query ||
          action.sortDir ||
          action.hasPartialSupport
            ? {
                viewName: view.name,
                tag: action.tag,
                pinnedOnly: action.pinnedOnly,
                unreadOnly: action.unreadOnly,
                query: action.query,
                sortDir: action.sortDir,
                hasPartialSupport: Boolean(action.hasPartialSupport),
              }
            : null,
      }));
      handleSelectViewMode("documents");
    },
    [router, handleSelectSpaceId, handleSelectViewMode, showToast, t],
  );

  const handleClearSavedViewFilter = useCallback(() => {
    handleSelectSpaceId(null);
    setFilterUi((prev) => ({
      ...prev,
      kindFilter: "all",
      sortMode: "updated",
      savedViewFilter: null,
    }));
  }, [handleSelectSpaceId]);

  return {
    viewMode,
    handleSelectViewMode,
    selectedSpaceId,
    setSelectedSpaceId: handleSelectSpaceId,
    sortMode: filterUi.sortMode,
    setSortMode: (sortMode: LibrarySortMode) => setFilterUi((p) => ({ ...p, sortMode })),
    kindFilter: filterUi.kindFilter,
    setKindFilter: (kindFilter: LibraryKindFilter) => setFilterUi((p) => ({ ...p, kindFilter })),
    viewSheetOpen: filterUi.viewSheetOpen,
    setViewSheetOpen: (viewSheetOpen: boolean) => setFilterUi((p) => ({ ...p, viewSheetOpen })),
    activeSavedView: filterUi.savedViewFilter,
    handleClearSavedViewFilter,
    hasActiveFilter:
      filterUi.kindFilter !== "all" ||
      filterUi.sortMode !== "updated" ||
      Boolean(filterUi.savedViewFilter),
    refreshing,
    hapticsEnabled,
    readingProgressMap,
    activeSpaces,
    spaceById,
    savedViews: savedViewsQuery.data,
    documents,
    viewSegmentOptions,
    docsQuery: {
      documents: sourceDocuments,
      isPending: docsQuery.isPending,
      isError: docsQuery.isError,
      hasNextPage: docsQuery.hasNextPage,
      isFetchingNextPage: docsQuery.isFetchingNextPage,
      fetchNextPage: docsQuery.fetchNextPage,
      refetch: docsQuery.refetch,
    },
    handleRefreshDocs,
    handleApplySavedView,
    ...relations,
  };
}
