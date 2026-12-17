import { asDocumentId, type DocumentId, type SavedView, type Space, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import {
  useInfiniteInkadeDocuments,
  useInkadeEntityLinks,
  useInkadeSavedViews,
  useInkadeSpaces,
  useInkadeThreadBindings,
} from "@inkade/sdk/react";
import { router } from "expo-router";
import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { MobileSegmentedOption } from "../../components/native/index.ts";
import { selectActiveSpaces } from "../../lib/view-models.ts";
import { buildMobileTasksTabRoutePath } from "../../shell/deep-link-mapper.ts";
import { setActiveLibraryView } from "../../shell/tab-fab-visibility.ts";
import {
  readReadingProgressMap,
  subscribeReadingProgress,
} from "../../storage/reading-progress.ts";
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

interface LibraryFilterUiState {
  readonly sortMode: LibrarySortMode;
  readonly kindFilter: LibraryKindFilter;
  readonly viewSheetOpen: boolean;
}

function useLibraryRelationIds(enabled: boolean) {
  const threadsQuery = useInkadeThreadBindings({}, { enabled });
  const commentsFeed = useMobileHighlightsFeed({ enabled });
  const taskToDocLinksQuery = useInkadeEntityLinks({ srcType: "task", dstType: "document" }, { enabled });
  const docToTaskLinksQuery = useInkadeEntityLinks({ srcType: "document", dstType: "task" }, { enabled });

  const linkedThreadDocIds = useMemo(() => {
    const ids = new Set<DocumentId>();
    for (const binding of threadsQuery.data ?? []) {
      if (binding.target.entityType === "document") {
        ids.add(asDocumentId(binding.target.entityId));
      }
    }
    return ids;
  }, [threadsQuery.data]);

  const highlightedDocIds = useMemo(() => {
    const ids = new Set<DocumentId>();
    for (const item of commentsFeed.items) {
      if (item.targetType === "document") {
        ids.add(asDocumentId(item.targetId));
      }
    }
    return ids;
  }, [commentsFeed.items]);

  const taskDocIds = useMemo(() => {
    const ids = new Set<DocumentId>();
    for (const link of taskToDocLinksQuery.data ?? []) {
      if (link.dstType === "document" && link.dstId) {
        ids.add(asDocumentId(link.dstId));
      }
    }
    for (const link of docToTaskLinksQuery.data ?? []) {
      if (link.srcType === "document") {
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
  const { t } = useInkadeTranslation();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const rawViewParam = typeof params.view === "string" ? params.view : params.view?.[0];
  const normalizedViewParam = rawViewParam?.trim().toLowerCase() ?? "";
  const [viewMode, setViewMode] = useState<LibraryViewMode>(
    () => parseLibraryViewParam(params.view) ?? "documents",
  );
  const [selectedSpaceId, setSelectedSpaceId] = useState<SpaceId | null>(() =>
    parseLibrarySpaceIdParam(params.spaceId),
  );
  const [filterUi, setFilterUi] = useState<LibraryFilterUiState>({
    sortMode: "updated",
    kindFilter: "all",
    viewSheetOpen: false,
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
    if (nextSpaceId) setSelectedSpaceId(nextSpaceId);
  }, [normalizedViewParam, params.spaceId, params.view]);

  useEffect(() => {
    setActiveLibraryView(viewMode);
  }, [viewMode]);

  const handleSelectViewMode = useCallback((next: LibraryViewMode) => {
    setViewMode(next);
    setActiveLibraryView(next);
    router.setParams({ view: next });
  }, []);

  const docsEnabled = isConnected && viewMode === "documents";
  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const savedViewsQuery = useInkadeSavedViews({ enabled: isConnected });
  const docsQuery = useInfiniteInkadeDocuments(
    {
      ...(selectedSpaceId ? { spaceId: selectedSpaceId } : {}),
      ...(filterUi.kindFilter !== "all" ? { kind: filterUi.kindFilter } : {}),
    },
    { enabled: docsEnabled },
  );
  const relations = useLibraryRelationIds(docsEnabled);

  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data ?? []),
    [spacesQuery.data],
  );
  const spaceById = useMemo(
    () => new Map<SpaceId, Space>(activeSpaces.map((sp) => [sp.id, sp])),
    [activeSpaces],
  );
  const documents = useMemo(
    () =>
      filterAndSortLibraryDocuments(docsQuery.documents, {
        spaceId: selectedSpaceId,
        kind: filterUi.kindFilter,
        sort: filterUi.sortMode,
        trashed: false,
        untitledFallback: t("document.untitledPlaceholder"),
      }),
    [docsQuery.documents, filterUi.kindFilter, filterUi.sortMode, selectedSpaceId, t],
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
      if (action.kind === "tasks") {
        router.push(buildMobileTasksTabRoutePath({ projectId: action.projectId }));
        return;
      }
      if (action.kind === "projects") {
        setSelectedSpaceId(action.spaceId);
        handleSelectViewMode("projects");
        return;
      }
      setSelectedSpaceId(action.spaceId);
      setFilterUi((prev) => ({
        ...prev,
        kindFilter: action.kindFilter,
        sortMode: action.sortMode,
      }));
      handleSelectViewMode("documents");
    },
    [handleSelectViewMode],
  );

  return {
    viewMode,
    handleSelectViewMode,
    selectedSpaceId,
    setSelectedSpaceId,
    sortMode: filterUi.sortMode,
    setSortMode: (sortMode: LibrarySortMode) => setFilterUi((p) => ({ ...p, sortMode })),
    kindFilter: filterUi.kindFilter,
    setKindFilter: (kindFilter: LibraryKindFilter) => setFilterUi((p) => ({ ...p, kindFilter })),
    viewSheetOpen: filterUi.viewSheetOpen,
    setViewSheetOpen: (viewSheetOpen: boolean) => setFilterUi((p) => ({ ...p, viewSheetOpen })),
    hasActiveFilter: filterUi.kindFilter !== "all" || filterUi.sortMode !== "updated",
    refreshing,
    hapticsEnabled,
    readingProgressMap,
    activeSpaces,
    spaceById,
    savedViews: savedViewsQuery.data ?? [],
    documents,
    viewSegmentOptions,
    docsQuery,
    handleRefreshDocs,
    handleApplySavedView,
    ...relations,
  };
}
