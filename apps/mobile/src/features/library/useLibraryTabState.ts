import {
  asDocumentId,
  CORE_ENTITY_TYPES,
  SAVED_VIEW_TARGETS,
  type DocumentId,
  type SavedView,
  type SortDirection,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInfiniteInkadeDocuments,
  useInkadeEntityLinks,
  useInkadeSavedViews,
  useInkadeSpaces,
  useInkadeThreadBindings,
} from "@inkade/client-runtime";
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
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import {
  readLocalVaultDocuments,
  readLocalVaultSavedViews,
  readLocalVaultSpaces,
  useLocalVaultReplicaValue,
} from "../../shell/local-vault-queries.ts";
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

function useLibraryRelationIds(enabled: boolean) {
  const threadsQuery = useInkadeThreadBindings({}, { enabled });
  const commentsFeed = useMobileHighlightsFeed({ enabled });
  const taskToDocLinksQuery = useInkadeEntityLinks({ srcType: CORE_ENTITY_TYPES.byKey.Task, dstType: CORE_ENTITY_TYPES.byKey.Document }, { enabled });
  const docToTaskLinksQuery = useInkadeEntityLinks({ srcType: CORE_ENTITY_TYPES.byKey.Document, dstType: CORE_ENTITY_TYPES.byKey.Task }, { enabled });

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
    for (const link of taskToDocLinksQuery.data ?? []) {
      if (link.dstType === CORE_ENTITY_TYPES.byKey.Document && link.dstId) {
        ids.add(asDocumentId(link.dstId));
      }
    }
    for (const link of docToTaskLinksQuery.data ?? []) {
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
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const remoteEnabled = !isLocalOnly && isConnected;
  const localVaultSession = useOptionalLocalVaultSession();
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

  const docsEnabled = remoteEnabled && viewMode === "documents";
  const spacesQuery = useInkadeSpaces({ enabled: remoteEnabled });
  const savedViewsQuery = useInkadeSavedViews({ enabled: remoteEnabled });
  const savedFilter = filterUi.savedViewFilter;
  const docsQuery = useInfiniteInkadeDocuments(
    {
      ...(selectedSpaceId ? { spaceId: selectedSpaceId } : {}),
      ...(filterUi.kindFilter !== "all" ? { kind: filterUi.kindFilter } : {}),
      ...(savedFilter?.tag ? { tag: savedFilter.tag } : {}),
      ...(savedFilter?.pinnedOnly ? { pinnedOnly: true } : {}),
      ...(savedFilter?.unreadOnly ? { unreadOnly: true } : {}),
      ...(savedFilter?.query ? { q: savedFilter.query } : {}),
    },
    { enabled: docsEnabled },
  );
  const relations = useLibraryRelationIds(docsEnabled);

  const localSpacesReader = useCallback(
    (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) =>
      readLocalVaultSpaces(replica, { includeArchived: false }),
    [],
  );
  const localSavedViewsReader = useCallback(
    (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) =>
      readLocalVaultSavedViews(replica),
    [],
  );
  const localDocsReader = useCallback(
    (replica: NonNullable<typeof localVaultSession>["observedReplicaStore"]) =>
      readLocalVaultDocuments(replica, {
        trashedOnly: false,
        ...(selectedSpaceId ? { spaceId: selectedSpaceId } : {}),
        ...(filterUi.kindFilter !== "all" ? { kind: filterUi.kindFilter } : {}),
        ...(savedFilter?.tag ? { tag: savedFilter.tag } : {}),
        ...(savedFilter?.pinnedOnly ? { pinnedOnly: true } : {}),
        ...(savedFilter?.unreadOnly ? { unreadOnly: true } : {}),
        ...(savedFilter?.query ? { q: savedFilter.query } : {}),
      }),
    [
      filterUi.kindFilter,
      savedFilter?.pinnedOnly,
      savedFilter?.query,
      savedFilter?.tag,
      savedFilter?.unreadOnly,
      selectedSpaceId,
    ],
  );
  const localSpaces = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localSpacesReader,
    [],
    "spaces",
  );
  const localSavedViews = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled,
    localSavedViewsReader,
    [],
    "savedViews",
  );
  const localDocs = useLocalVaultReplicaValue(
    localVaultSession,
    isLocalOnly && isQueryEnabled && viewMode === "documents",
    localDocsReader,
    [],
    [selectedSpaceId, filterUi.kindFilter, savedFilter?.tag, savedFilter?.query].join(":"),
  );

  const activeSpaces = useMemo(
    () => selectActiveSpaces(isLocalOnly ? localSpaces.data : (spacesQuery.data ?? [])),
    [isLocalOnly, localSpaces.data, spacesQuery.data],
  );
  const spaceById = useMemo(
    () => new Map<SpaceId, Space>(activeSpaces.map((sp) => [sp.id, sp])),
    [activeSpaces],
  );
  const sourceDocuments = isLocalOnly ? localDocs.data : docsQuery.documents;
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
    const task = isLocalOnly ? localDocs.refetch() : docsQuery.refetch();
    void task.finally(() => setRefreshing(false));
  }, [docsQuery, isLocalOnly, localDocs]);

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
    savedViews: isLocalOnly ? localSavedViews.data : (savedViewsQuery.data ?? []),
    documents,
    viewSegmentOptions,
    docsQuery: isLocalOnly
      ? {
          ...docsQuery,
          documents: localDocs.data,
          isPending: localDocs.isPending,
          isError: false,
          hasNextPage: false,
          isFetchingNextPage: false,
          refetch: localDocs.refetch,
        }
      : docsQuery,
    handleRefreshDocs,
    handleApplySavedView,
    ...relations,
  };
}
