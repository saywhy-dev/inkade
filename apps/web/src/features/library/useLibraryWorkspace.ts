import type {
  AdeThreadBinding,
  DocumentId,
  DocumentKind,
  DocumentSummary,
  LibrarySortField,
  LibraryViewMode,
  PaginatedDocumentListResponse,
  PropertyFieldDefinition,
  SavedViewDisplayMode,
  SavedViewFilter,
  SavedViewId,
  SavedViewSortRule,
  SortDirection,
  Space,
  SpaceId,
  SpacePropertySchema,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys, type ListDocumentsParams } from "@inkade/sdk";
import {
  useInkadeClient,
  useInkadeSavedViews,
  useInkadeSpaces,
  useInkadeSpaceSchemas,
  useInkadeThreadBindings,
  useInkadeWorkspaceSummary,
} from "@inkade/sdk/react";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { keepPreviousData, useInfiniteQuery } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEventListener, useMediaQuery } from "usehooks-ts";
import { useShellEnvironment } from "../shell/embed-host-bridge.ts";
import { useAppNavigation } from "../shell/navigation.ts";
import {
  getUnsavedNavigationBlocker,
  useWorkspaceShellStore,
} from "../shell/workspace-shell-store.ts";
import { useUserPreferences } from "../shell/preferences-store.ts";
import { isEditableEventTarget, isImeEvent } from "../shell/shortcuts.ts";
import { tagMatchesFilter } from "../shell/super-command-parser.ts";
import { type DocumentSortField, sortDocuments } from "../shell/typed-properties.ts";
import {
  type DocumentListViewProps,
  isEmptyDailyDocument,
  LIBRARY_PAGE_SIZE,
  type LibraryDisplayOptions,
  type LibraryViewUrlState,
} from "./types.ts";
import { useLibraryMutations } from "./useLibraryMutations.ts";

function isDocSummaryArray(
  page: PaginatedDocumentListResponse | readonly DocumentSummary[],
): page is readonly DocumentSummary[] {
  return Array.isArray(page);
}

export interface UseLibraryWorkspaceOptions extends DocumentListViewProps {
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
}

export function useLibraryWorkspace({
  spaceId,
  initialSpaceId,
  initialTag,
  initialKind,
  initialPinnedOnly,
  initialUnreadOnly,
  activeViewId,
  readonly: readonlyProp,
  urlState,
  onUrlStateChange,
  onSelectDocument,
  scrollToDocIdRef,
}: UseLibraryWorkspaceOptions) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const navigation = useAppNavigation();
  const environment = useShellEnvironment();
  const { preferences: globalPrefs, updatePreferences } = useUserPreferences();
  const canvasWidth = globalPrefs.layout.workspaceCanvasWidth;
  const isReadOnly = readonlyProp ?? environment.readonly ?? false;
  const isMdUp = useMediaQuery(INKADE_MEDIA_QUERIES.min768);
  const isLgUp = useMediaQuery(INKADE_MEDIA_QUERIES.lg);
  const is2xlUp = useMediaQuery(INKADE_MEDIA_QUERIES["2xl"]);

  const [savedViewOverrides, setSavedViewOverrides] = useState<{
    readonly viewMode?: LibraryViewMode | undefined;
    readonly sortBy?: DocumentSortField | undefined;
    readonly sortDir?: SortDirection | undefined;
  } | null>(null);
  const [boardGroupByField, setBoardGroupByField] = useState<string | null>(null);
  const [tableVisibleColumns, setTableVisibleColumns] = useState<readonly string[] | null>(null);
  const [tableColumnWidths, setTableColumnWidths] = useState<Readonly<Record<string, number>> | null>(
    null,
  );
  const [tableSortRules, setTableSortRules] = useState<readonly SavedViewSortRule[] | null>(null);

  const isSavedViewSession = Boolean(activeViewId);
  const viewMode: LibraryViewMode =
    (isSavedViewSession ? savedViewOverrides?.viewMode : urlState?.view) ??
    globalPrefs.library.viewMode;
  const displayOptions: LibraryDisplayOptions = globalPrefs.library.displayOptions;
  const [displayPopoverOpen, setDisplayPopoverOpen] = useState(false);
  const sortBy: DocumentSortField =
    (isSavedViewSession ? savedViewOverrides?.sortBy : urlState?.sort) ??
    globalPrefs.library.sortBy;
  const sortDir: SortDirection =
    (isSavedViewSession ? savedViewOverrides?.sortDir : urlState?.dir) ??
    globalPrefs.library.sortDir;

  const setViewMode = useCallback(
    (next: LibraryViewMode) => {
      if (isSavedViewSession) {
        setSavedViewOverrides((prev) => ({ ...prev, viewMode: next }));
        return;
      }
      updatePreferences({ library: { viewMode: next } });
      onUrlStateChange?.({ view: next });
    },
    [isSavedViewSession, onUrlStateChange, updatePreferences],
  );

  const setSortBy = useCallback(
    (next: DocumentSortField) => {
      if (isSavedViewSession) {
        setSavedViewOverrides((prev) => ({ ...prev, sortBy: next }));
        return;
      }
      updatePreferences({ library: { sortBy: next } });
      onUrlStateChange?.({ sort: next });
    },
    [isSavedViewSession, onUrlStateChange, updatePreferences],
  );

  const setSortDir = useCallback(
    (updater: SortDirection | ((prev: SortDirection) => SortDirection)) => {
      const next = typeof updater === "function" ? updater(sortDir) : updater;
      if (isSavedViewSession) {
        setSavedViewOverrides((prev) => ({ ...prev, sortDir: next }));
        return;
      }
      updatePreferences({ library: { sortDir: next } });
      onUrlStateChange?.({ dir: next });
    },
    [isSavedViewSession, onUrlStateChange, sortDir, updatePreferences],
  );

  const isUrlSearchControlled = Boolean(onUrlStateChange) && !isSavedViewSession;
  const [localSelectedDocId, setLocalSelectedDocId] = useState<DocumentId | null>(
    () => urlState?.doc ?? null,
  );
  const selectedDocId = isUrlSearchControlled
    ? (urlState?.doc ?? localSelectedDocId)
    : localSelectedDocId;
  const setSelectedDocId = useCallback(
    (next: DocumentId | null) => {
      const blocker = getUnsavedNavigationBlocker();
      if (
        blocker.shouldBlock &&
        isUrlSearchControlled &&
        urlState?.doc !== (next ?? undefined)
      ) {
        onUrlStateChange?.({ doc: next ?? undefined });
        return;
      }
      setLocalSelectedDocId(next);
      if (isUrlSearchControlled) {
        onUrlStateChange?.({ doc: next ?? undefined });
      }
    },
    [isUrlSearchControlled, onUrlStateChange, urlState?.doc],
  );

  const [activeCursorDocId, setActiveCursorDocId] = useState<DocumentId | null>(null);
  const [selectedDocIds, setSelectedDocIds] = useState<ReadonlySet<DocumentId>>(() => new Set());
  const [bulkTagPopoverOpen, setBulkTagPopoverOpen] = useState(false);
  const [bulkTagDraft, setBulkTagDraft] = useState("");
  const [openTagEditorDocId, setOpenTagEditorDocId] = useState<DocumentId | null>(null);
  const [inlineTagDraft, setInlineTagDraft] = useState("");
  const [openPriorityEditorDocId, setOpenPriorityEditorDocId] = useState<DocumentId | null>(null);
  const [studioDocId, setStudioDocId] = useState<DocumentId | null>(() =>
    viewMode !== "list" ? (urlState?.doc ?? null) : null,
  );
  const prevUrlDocRef = useRef<DocumentId | undefined>(urlState?.doc);

  useEffect(() => {
    const prevUrlDoc = prevUrlDocRef.current;
    prevUrlDocRef.current = urlState?.doc;
    if (!isUrlSearchControlled) return;
    if (prevUrlDoc === urlState?.doc) return;
    setLocalSelectedDocId(urlState?.doc ?? null);
    if (viewMode !== "list") {
      setStudioDocId(urlState?.doc ?? null);
    }
  }, [isUrlSearchControlled, urlState?.doc, viewMode]);
  const [splitDocId, setSplitDocId] = useState<DocumentId | null>(null);
  const [localKindFilter, setLocalKindFilter] = useState<"all" | DocumentKind>(
    () => initialKind ?? urlState?.kind ?? "all",
  );
  useEffect(() => {
    setLocalKindFilter(initialKind ?? "all");
  }, [initialKind]);
  const kindFilter: "all" | DocumentKind = isUrlSearchControlled
    ? (urlState && "kind" in urlState ? (urlState.kind ?? "all") : (initialKind ?? "all"))
    : localKindFilter;
  const setKindFilter = useCallback(
    (next: "all" | DocumentKind) => {
      setLocalKindFilter(next);
      if (isUrlSearchControlled) {
        onUrlStateChange?.({ kind: next === "all" ? undefined : next });
      }
    },
    [isUrlSearchControlled, onUrlStateChange],
  );
  const [localSearchText, setLocalSearchText] = useState<string>(() => urlState?.q ?? "");
  const searchText = isUrlSearchControlled ? (urlState?.q ?? "") : localSearchText;
  const setSearchText = useCallback(
    (next: string) => {
      setLocalSearchText(next);
      if (isUrlSearchControlled) {
        onUrlStateChange?.({ q: next.length > 0 ? next : undefined });
      }
    },
    [isUrlSearchControlled, onUrlStateChange],
  );
  const [tagFilter, setTagFilterState] = useState<string | null>(initialTag ?? null);
  const setTagFilter = useCallback(
    (next: string | null) => {
      setTagFilterState(next);
      if (onUrlStateChange) {
        onUrlStateChange({ tag: next ?? undefined } as Partial<LibraryViewUrlState>);
      }
    },
    [onUrlStateChange],
  );
  const [spaceFilterId, setSpaceFilterId] = useState<SpaceId | undefined>(
    spaceId ?? initialSpaceId,
  );
  const [pinnedOnly, setPinnedOnly] = useState(Boolean(initialPinnedOnly));
  const [unreadOnly, setUnreadOnly] = useState(Boolean(initialUnreadOnly));
  const [debouncedSearchText, setDebouncedSearchText] = useState<string>(() => searchText.trim());
  useEffect(() => {
    const trimmed = searchText.trim();
    if (trimmed === debouncedSearchText) return;
    if (trimmed.length === 0) {
      setDebouncedSearchText("");
      return;
    }
    const timer = window.setTimeout(() => {
      setDebouncedSearchText(trimmed);
    }, 250);
    return () => {
      window.clearTimeout(timer);
    };
  }, [debouncedSearchText, searchText]);
  const lastAppliedViewRef = useRef<SavedViewId | null>(null);
  const itemRefs = useRef<Map<DocumentId, HTMLElement>>(new Map());

  const [listPaneCollapsed, setListPaneCollapsed] = useState(false);
  const listPaneAutoCollapsed =
    isMdUp && !is2xlUp && Boolean(environment.activeRightRail) && Boolean(selectedDocId);
  const listPaneHidden =
    isMdUp && Boolean(selectedDocId) && (listPaneCollapsed || listPaneAutoCollapsed);
  const handleToggleListPane = useCallback(() => {
    if (listPaneAutoCollapsed) {
      useWorkspaceShellStore.getState().setActiveRightRail(null);
      setListPaneCollapsed(false);
      return;
    }
    setListPaneCollapsed((prev) => !prev);
  }, [listPaneAutoCollapsed]);

  const kindLabels: Readonly<Record<DocumentKind, string>> = {
    outline: t("common.kindOutline"),
    article: t("common.kindArticle"),
    clip: t("common.kindClip"),
  };

  useEffect(() => {
    setTagFilterState(initialTag ?? null);
  }, [initialTag]);

  useEffect(() => {
    setSpaceFilterId(spaceId ?? initialSpaceId);
  }, [spaceId, initialSpaceId]);

  useEffect(() => {
    setPinnedOnly(Boolean(initialPinnedOnly));
  }, [initialPinnedOnly]);

  useEffect(() => {
    setUnreadOnly(Boolean(initialUnreadOnly));
  }, [initialUnreadOnly]);

  const updateDisplayOptions = useCallback(
    (patch: Partial<LibraryDisplayOptions>) => {
      const next = { ...displayOptions, ...patch };
      updatePreferences({ library: { displayOptions: next } });
    },
    [displayOptions, updatePreferences],
  );

  const spacesQuery = useInkadeSpaces();
  const spaceSchemasQuery = useInkadeSpaceSchemas();
  const hasServerFilterActive = Boolean(
    spaceFilterId ||
      kindFilter !== "all" ||
      tagFilter ||
      pinnedOnly ||
      unreadOnly ||
      debouncedSearchText,
  );
  const summaryQuery = useInkadeWorkspaceSummary({ enabled: hasServerFilterActive });

  const spaces = useMemo(() => spacesQuery.data ?? [], [spacesQuery.data]);
  const activeSpaces = useMemo(
    () => spaces.filter((s) => s.archivedAt === null),
    [spaces],
  );

  const matchingSpaceIds = useMemo(() => {
    if (!spaceFilterId) return null;
    const result = new Set<SpaceId>([spaceFilterId]);
    let changed = true;
    while (changed) {
      changed = false;
      for (const s of spaces) {
        if (s.parentId && result.has(s.parentId) && !result.has(s.id)) {
          result.add(s.id);
          changed = true;
        }
      }
    }
    return result;
  }, [spaceFilterId, spaces]);

  const serverFilter = useMemo<ListDocumentsParams>(() => {
    const canPushSpaceId =
      Boolean(spaceFilterId) && (!matchingSpaceIds || matchingSpaceIds.size <= 1);
    return {
      ...(canPushSpaceId && spaceFilterId ? { spaceId: spaceFilterId } : {}),
      ...(kindFilter !== "all" ? { kind: kindFilter } : {}),
      ...(tagFilter ? { tag: tagFilter } : {}),
      ...(pinnedOnly ? { pinnedOnly: true } : {}),
      ...(unreadOnly ? { unreadOnly: true } : {}),
      ...(debouncedSearchText ? { q: debouncedSearchText } : {}),
    };
  }, [
    debouncedSearchText,
    kindFilter,
    matchingSpaceIds,
    pinnedOnly,
    spaceFilterId,
    tagFilter,
    unreadOnly,
  ]);

  const docsQuery = useInfiniteQuery<
    PaginatedDocumentListResponse | readonly DocumentSummary[],
    Error
  >({
    queryKey: [...inkadeQueryKeys.documents(serverFilter), "infinite"] as const,
    initialPageParam: 0,
    placeholderData: keepPreviousData,
    queryFn: ({ pageParam }) =>
      client.documents.listPage({
        ...serverFilter,
        limit: LIBRARY_PAGE_SIZE,
        offset: Number(pageParam ?? 0),
      }),
    getNextPageParam: (lastPage, allPages) => {
      const items = isDocSummaryArray(lastPage) ? lastPage : lastPage.documents;
      const hasMore = isDocSummaryArray(lastPage)
        ? items.length >= LIBRARY_PAGE_SIZE
        : lastPage.hasMore;
      if (!hasMore) return undefined;
      return allPages.reduce(
        (sum, page) => sum + (isDocSummaryArray(page) ? page.length : page.documents.length),
        0,
      );
    },
  });

  const bindingsQuery = useInkadeThreadBindings({});

  const savedViewsQuery = useInkadeSavedViews({
    enabled: Boolean(activeViewId),
  });

  const allDocs = useMemo(() => {
    const pages = docsQuery.data?.pages ?? [];
    const deduped = new Map<DocumentId, DocumentSummary>();
    for (const page of pages) {
      const items = isDocSummaryArray(page) ? page : page.documents;
      for (const doc of items) {
        if (!deduped.has(doc.id)) {
          deduped.set(doc.id, doc);
        }
      }
    }
    return [...deduped.values()];
  }, [docsQuery.data]);

  const bindingsByDocId = useMemo(() => {
    const map = new Map<DocumentId, AdeThreadBinding[]>();
    for (const binding of bindingsQuery.data ?? []) {
      const existing = map.get(binding.documentId);
      if (existing) {
        existing.push(binding);
      } else {
        map.set(binding.documentId, [binding]);
      }
    }
    return map;
  }, [bindingsQuery.data]);

  const activeSavedView = useMemo(
    () =>
      activeViewId
        ? ((savedViewsQuery.data ?? []).find((v) => v.id === activeViewId) ?? null)
        : null,
    [activeViewId, savedViewsQuery.data],
  );

  useEffect(() => {
    if (!activeViewId) {
      lastAppliedViewRef.current = null;
      setSavedViewOverrides(null);
      setBoardGroupByField(null);
      setTableVisibleColumns(null);
      setTableColumnWidths(null);
      setTableSortRules(null);
      return;
    }
    if (!activeSavedView) return;
    if (lastAppliedViewRef.current === activeSavedView.id) return;
    lastAppliedViewRef.current = activeSavedView.id;

    const filter = activeSavedView.filter;
    const nextOverrides: {
      viewMode?: LibraryViewMode | undefined;
      sortBy?: DocumentSortField | undefined;
      sortDir?: SortDirection | undefined;
    } = {};
    const resolvedViewMode = filter.viewMode ?? activeSavedView.displayMode;
    if (
      resolvedViewMode === "list" ||
      resolvedViewMode === "grid" ||
      resolvedViewMode === "table" ||
      resolvedViewMode === "board"
    ) {
      nextOverrides.viewMode = resolvedViewMode;
      setStudioDocId(null);
    }
    if (
      filter.sortBy === "updatedAt" ||
      filter.sortBy === "createdAt" ||
      filter.sortBy === "title" ||
      filter.sortBy === "kind"
    ) {
      nextOverrides.sortBy = filter.sortBy;
    }
    if (filter.sortDir === "asc" || filter.sortDir === "desc") {
      nextOverrides.sortDir = filter.sortDir;
    }
    setSavedViewOverrides(nextOverrides);
    setBoardGroupByField(activeSavedView.groupByField ?? null);
    setTableVisibleColumns(activeSavedView.visibleColumns ?? null);
    setTableColumnWidths(activeSavedView.columnWidths ?? null);
    setTableSortRules(activeSavedView.sortRules ?? null);
    if (typeof filter.query === "string") {
      setLocalSearchText(filter.query);
    }
    if (filter.spaceId && !spaceFilterId) {
      setSpaceFilterId(filter.spaceId);
    }
    if (filter.kind && kindFilter === "all") {
      setLocalKindFilter(filter.kind);
    }
    if (filter.tag && !tagFilter) {
      setTagFilterState(filter.tag);
    }
    if (filter.pinnedOnly && !pinnedOnly) {
      setPinnedOnly(true);
    }
    if (filter.unreadOnly && !unreadOnly) {
      setUnreadOnly(true);
    }
  }, [
    activeSavedView,
    activeViewId,
    kindFilter,
    pinnedOnly,
    spaceFilterId,
    tagFilter,
    unreadOnly,
  ]);

  const activeSpace = useMemo(
    () => (spaceFilterId ? (spaces.find((s) => s.id === spaceFilterId) ?? null) : null),
    [spaceFilterId, spaces],
  );

  const spaceSchemas = useMemo(
    () => spaceSchemasQuery.data ?? ([] as readonly SpacePropertySchema[]),
    [spaceSchemasQuery.data],
  );

  const schemaBySpaceId = useMemo(() => {
    const map = new Map<SpaceId, SpacePropertySchema>();
    for (const s of spaceSchemas) {
      if (s.spaceId) map.set(s.spaceId, s);
    }
    return map;
  }, [spaceSchemas]);

  const activeSchemaFields = useMemo<readonly PropertyFieldDefinition[]>(() => {
    const targetSpaceId = spaceFilterId ?? activeSavedView?.filter.spaceId;
    if (targetSpaceId) {
      return schemaBySpaceId.get(targetSpaceId)?.fields ?? [];
    }
    return [];
  }, [activeSavedView?.filter.spaceId, schemaBySpaceId, spaceFilterId]);

  const allSchemaFields = useMemo<readonly PropertyFieldDefinition[]>(() => {
    const seen = new Set<string>();
    const out: PropertyFieldDefinition[] = [];
    for (const schema of spaceSchemas) {
      if (!schema.spaceId) continue;
      for (const field of schema.fields) {
        if (seen.has(field.key)) continue;
        seen.add(field.key);
        out.push(field);
      }
    }
    return out;
  }, [spaceSchemas]);

  const spaceById = useMemo(
    () => new Map<SpaceId, Space>(spaces.map((s) => [s.id, s])),
    [spaces],
  );

  const spaceNameById = useMemo(
    () => new Map<SpaceId, string>(spaces.map((s) => [s.id, s.name])),
    [spaces],
  );

  const allWorkspaceTags = useMemo(() => {
    const unique = new Set<string>();
    for (const entry of summaryQuery.data?.tags ?? []) {
      if (entry.tag.trim()) unique.add(entry.tag);
    }
    for (const d of allDocs) {
      if (d.trashedAt !== null) continue;
      for (const tag of d.tags) {
        if (tag.trim()) unique.add(tag);
      }
    }
    return [...unique].sort((a, b) => a.localeCompare(b));
  }, [allDocs, summaryQuery.data?.tags]);

  const { filteredDocs, hiddenEmptyDailyCount, hasEmptyDailyDocs } = useMemo(() => {
    const q = searchText.trim().toLowerCase();
    const baseMatched = allDocs
      .filter((d) => d.trashedAt === null)
      .filter((d) => (!matchingSpaceIds ? true : matchingSpaceIds.has(d.spaceId)))
      .filter((d) => (kindFilter === "all" ? true : d.kind === kindFilter))
      .filter((d) => (!tagFilter ? true : d.tags.some((tItem) => tagMatchesFilter(tItem, tagFilter))))
      .filter((d) => (!pinnedOnly ? true : d.pinned))
      .filter((d) => (!unreadOnly ? true : d.unreadAgentUpdate || d.triage?.markedUnread === true))
      .filter((d) => {
        if (!q) return true;
        return (
          d.title.toLowerCase().includes(q) ||
          d.slug.toLowerCase().includes(q) ||
          d.excerpt.toLowerCase().includes(q) ||
          d.tags.some((tag) => tag.toLowerCase().includes(q))
        );
      });

    let emptyCount = 0;
    let anyEmpty = false;
    const shouldHideEmptyDailies =
      !displayOptions.showEmptyDailies && !q && !pinnedOnly && !unreadOnly && !tagFilter;

    const visibleMatched = baseMatched.filter((d) => {
      const empty = isEmptyDailyDocument(d);
      if (empty) anyEmpty = true;
      if (shouldHideEmptyDailies && empty) {
        emptyCount += 1;
        return false;
      }
      return true;
    });

    return {
      filteredDocs: sortDocuments(visibleMatched, sortBy, sortDir, {
        pinnedFirst: sortBy === "updatedAt",
        spaceNameById,
      }),
      hiddenEmptyDailyCount: emptyCount,
      hasEmptyDailyDocs: anyEmpty,
    };
  }, [
    allDocs,
    displayOptions.showEmptyDailies,
    matchingSpaceIds,
    kindFilter,
    tagFilter,
    pinnedOnly,
    unreadOnly,
    searchText,
    sortBy,
    sortDir,
    spaceNameById,
  ]);

  useEffect(() => {
    if (filteredDocs.length === 0) {
      setLocalSelectedDocId(null);
      setStudioDocId(null);
      setActiveCursorDocId(null);
      return;
    }
    if (viewMode === "list") {
      if (!selectedDocId || !filteredDocs.some((d) => d.id === selectedDocId)) {
        if (isMdUp) {
          setLocalSelectedDocId(filteredDocs[0]?.id ?? null);
        } else {
          setLocalSelectedDocId(null);
        }
      }
    } else {
      if (!activeCursorDocId || !filteredDocs.some((d) => d.id === activeCursorDocId)) {
        setActiveCursorDocId(filteredDocs[0]?.id ?? null);
      }
      if (
        studioDocId &&
        !filteredDocs.some((d) => d.id === studioDocId) &&
        !getUnsavedNavigationBlocker().shouldBlock
      ) {
        setStudioDocId(null);
      }
    }
  }, [activeCursorDocId, filteredDocs, isMdUp, selectedDocId, studioDocId, viewMode]);

  const selectedDocs = useMemo(
    () => allDocs.filter((d) => d.trashedAt === null && selectedDocIds.has(d.id)),
    [allDocs, selectedDocIds],
  );

  const toggleDocSelection = useCallback((docId: DocumentId) => {
    setSelectedDocIds((prev) => {
      const next = new Set(prev);
      if (next.has(docId)) {
        next.delete(docId);
      } else {
        next.add(docId);
      }
      return next;
    });
  }, []);

  const toggleSelectAllVisible = useCallback(() => {
    setSelectedDocIds((prev) => {
      const visibleIds = filteredDocs.map((d) => d.id);
      if (visibleIds.length === 0) return prev;
      const allSelected = visibleIds.every((id) => prev.has(id));
      if (allSelected) {
        return new Set();
      }
      return new Set(visibleIds);
    });
  }, [filteredDocs]);

  const hasExtraFilters = Boolean(
    tagFilter ||
      pinnedOnly ||
      unreadOnly ||
      activeSavedView ||
      (!spaceId && spaceFilterId) ||
      kindFilter !== "all" ||
      searchText.trim().length > 0,
  );

  const persistableSortBy: LibrarySortField | undefined =
    sortBy === "space" ? undefined : sortBy;

  const currentViewFilterSnapshot = useMemo<SavedViewFilter>(() => {
    const cleanQuery = searchText.trim();
    return {
      ...(spaceFilterId ? { spaceId: spaceFilterId } : {}),
      ...(kindFilter !== "all" ? { kind: kindFilter } : {}),
      ...(tagFilter ? { tag: tagFilter } : {}),
      ...(pinnedOnly ? { pinnedOnly: true } : {}),
      ...(unreadOnly ? { unreadOnly: true } : {}),
      ...(cleanQuery ? { query: cleanQuery } : {}),
      viewMode,
      ...(persistableSortBy ? { sortBy: persistableSortBy } : {}),
      sortDir,
    };
  }, [
    spaceFilterId,
    kindFilter,
    tagFilter,
    pinnedOnly,
    unreadOnly,
    searchText,
    viewMode,
    persistableSortBy,
    sortDir,
  ]);

  const currentDisplayMode: SavedViewDisplayMode =
    viewMode === "table" || viewMode === "board" ? viewMode : "grid";

  const isSavedViewModified = useMemo(() => {
    if (!activeSavedView) return false;
    const saved = activeSavedView.filter;
    return (
      (saved.spaceId ?? undefined) !== currentViewFilterSnapshot.spaceId ||
      (saved.kind ?? undefined) !== currentViewFilterSnapshot.kind ||
      (saved.tag ?? undefined) !== currentViewFilterSnapshot.tag ||
      Boolean(saved.pinnedOnly) !== Boolean(currentViewFilterSnapshot.pinnedOnly) ||
      Boolean(saved.unreadOnly) !== Boolean(currentViewFilterSnapshot.unreadOnly) ||
      (saved.query ?? undefined) !== currentViewFilterSnapshot.query ||
      saved.viewMode !== currentViewFilterSnapshot.viewMode ||
      saved.sortBy !== currentViewFilterSnapshot.sortBy ||
      saved.sortDir !== currentViewFilterSnapshot.sortDir ||
      activeSavedView.displayMode !== currentDisplayMode ||
      (activeSavedView.groupByField ?? null) !== boardGroupByField ||
      JSON.stringify(activeSavedView.visibleColumns ?? null) !==
        JSON.stringify(tableVisibleColumns) ||
      JSON.stringify(activeSavedView.columnWidths ?? null) !== JSON.stringify(tableColumnWidths) ||
      JSON.stringify(activeSavedView.sortRules ?? null) !== JSON.stringify(tableSortRules)
    );
  }, [
    activeSavedView,
    boardGroupByField,
    currentDisplayMode,
    currentViewFilterSnapshot,
    tableColumnWidths,
    tableSortRules,
    tableVisibleColumns,
  ]);

  const clearSelection = useCallback(() => setSelectedDocIds(new Set()), []);
  const clearSelectedDoc = useCallback(() => setSelectedDocId(null), [setSelectedDocId]);
  const clearStudioDoc = useCallback(() => setStudioDocId(null), []);
  const clearPriorityEditor = useCallback(() => setOpenPriorityEditorDocId(null), []);
  const handleBulkTagApplied = useCallback(() => {
    setBulkTagDraft("");
    setBulkTagPopoverOpen(false);
  }, []);

  const mutations = useLibraryMutations({
    t,
    activeSavedView,
    currentViewFilterSnapshot,
    currentDisplayMode,
    currentGroupByField: boardGroupByField,
    currentVisibleColumns: tableVisibleColumns,
    currentColumnWidths: tableColumnWidths,
    currentSortRules: tableSortRules,
    selectedDocs,
    selectedDocId,
    studioDocId,
    onClearSelection: clearSelection,
    onClearSelectedDoc: clearSelectedDoc,
    onClearStudioDoc: clearStudioDoc,
    onClearPriorityEditor: clearPriorityEditor,
    onBulkTagApplied: handleBulkTagApplied,
  });

  const requestStudioDocChange = useCallback(
    async (nextDocId: DocumentId | null): Promise<boolean> => {
      if (studioDocId === nextDocId) {
        return true;
      }
      const blocker = getUnsavedNavigationBlocker();
      if (studioDocId !== null && blocker.shouldBlock) {
        if (isUrlSearchControlled && urlState?.doc !== (nextDocId ?? undefined)) {
          onUrlStateChange?.({ doc: nextDocId ?? undefined });
          return false;
        }
        if (blocker.options?.onSaveAndLeave) {
          const saved = await blocker.options.onSaveAndLeave();
          if (!saved) {
            return false;
          }
        }
      }
      setStudioDocId(nextDocId);
      setLocalSelectedDocId(nextDocId);
      if (isUrlSearchControlled) {
        onUrlStateChange?.({ doc: nextDocId ?? undefined });
      }
      return true;
    },
    [isUrlSearchControlled, onUrlStateChange, studioDocId, urlState?.doc],
  );

  const handleCloseStudioDoc = useCallback(() => {
    void requestStudioDocChange(null);
  }, [requestStudioDocChange]);

  const handleViewModeChange = (next: LibraryViewMode): void => {
    const blocker = getUnsavedNavigationBlocker();
    if (studioDocId !== null && blocker.shouldBlock) {
      if (isUrlSearchControlled) {
        onUrlStateChange?.({ view: next, doc: undefined });
        return;
      }
      if (blocker.options?.onSaveAndLeave) {
        void Promise.resolve(blocker.options.onSaveAndLeave()).then((ok) => {
          if (!ok) return;
          setViewMode(next);
          setStudioDocId(null);
        });
        return;
      }
    }
    setViewMode(next);
    if (next !== "list") {
      setStudioDocId(null);
      if (isUrlSearchControlled && urlState?.doc) {
        onUrlStateChange?.({ view: next, doc: undefined });
      }
    }
  };

  const applyLibrarySort = useCallback(
    (field: DocumentSortField, dir: SortDirection): void => {
      if (isSavedViewSession) {
        setSavedViewOverrides((prev) => ({ ...prev, sortBy: field, sortDir: dir }));
        return;
      }
      updatePreferences({ library: { sortBy: field, sortDir: dir } });
      onUrlStateChange?.({ sort: field, dir });
    },
    [isSavedViewSession, onUrlStateChange, updatePreferences],
  );

  const handleToggleColumnSort = (field: DocumentSortField): void => {
    if (sortBy === field) {
      applyLibrarySort(field, sortDir === "asc" ? "desc" : "asc");
      return;
    }
    const defaultDir: SortDirection =
      field === "title" || field === "kind" || field === "space" ? "asc" : "desc";
    applyLibrarySort(field, defaultDir);
  };

  const handleOpenStudioDoc = useCallback(
    (doc: DocumentSummary, event?: React.MouseEvent<HTMLElement>): void => {
      if (event && (event.metaKey || event.ctrlKey) && isLgUp) {
        const primaryDocId = studioDocId ?? selectedDocId;
        if (primaryDocId && primaryDocId !== doc.id) {
          if (studioDocId !== primaryDocId) {
            void requestStudioDocChange(primaryDocId).then((ok) => {
              if (ok) {
                setSplitDocId(doc.id);
              }
            });
          } else {
            setSplitDocId(doc.id);
          }
          return;
        }
        useWorkspaceShellStore.getState().openSplitDocument(doc.id);
      }
      setActiveCursorDocId(doc.id);
      if (onSelectDocument) {
        setSelectedDocId(doc.id);
        onSelectDocument(doc);
        return;
      }
      void requestStudioDocChange(doc.id);
    },
    [
      isLgUp,
      onSelectDocument,
      requestStudioDocChange,
      selectedDocId,
      setSelectedDocId,
      studioDocId,
    ],
  );

  const handleSplitFromStudio = (doc: DocumentSummary): void => {
    const primaryDocId = studioDocId ?? selectedDocId;
    if (primaryDocId && primaryDocId !== doc.id) {
      if (studioDocId !== primaryDocId) {
        void requestStudioDocChange(primaryDocId).then((ok) => {
          if (ok) {
            setSplitDocId(doc.id);
          }
        });
      } else {
        setSplitDocId(doc.id);
      }
      return;
    }
    useWorkspaceShellStore.getState().openSplitDocument(doc.id);
    void requestStudioDocChange(doc.id);
  };

  const handleResetFilters = (): void => {
    setTagFilterState(null);
    setPinnedOnly(false);
    setUnreadOnly(false);
    setLocalKindFilter("all");
    setLocalSearchText("");
    setDebouncedSearchText("");
    if (!spaceId) {
      setSpaceFilterId(undefined);
    }
    if (onUrlStateChange) {
      onUrlStateChange({
        kind: undefined,
        q: undefined,
        tag: undefined,
        pinnedOnly: undefined,
        unreadOnly: undefined,
        viewId: undefined,
        ...(!spaceId ? { spaceId: undefined } : {}),
      } as Partial<LibraryViewUrlState>);
    } else if (!spaceId) {
      navigation.openLibrary();
    }
  };

  const handleListKeyDown = useCallback(
    (event: KeyboardEvent): void => {
      if (
        isImeEvent(event) ||
        isEditableEventTarget(event.target) ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        studioDocId !== null
      ) {
        return;
      }
      const targetEl = event.target as HTMLElement | null;
      if (targetEl?.closest('[role="dialog"], [role="menu"]')) {
        return;
      }

      if (event.key === "Escape") {
        if (bulkTagPopoverOpen) {
          setBulkTagPopoverOpen(false);
          return;
        }
        if (displayPopoverOpen) {
          setDisplayPopoverOpen(false);
          return;
        }
        if (selectedDocIds.size > 0) {
          setSelectedDocIds(new Set());
        }
        return;
      }

      const lower = event.key.toLowerCase();
      if (event.shiftKey && lower === "v") {
        event.preventDefault();
        setDisplayPopoverOpen((prev) => !prev);
        return;
      }

      if (event.shiftKey || displayPopoverOpen || bulkTagPopoverOpen || filteredDocs.length === 0) {
        return;
      }

      const currentCursorId = viewMode === "list" ? selectedDocId : activeCursorDocId;
      const currentIdx = currentCursorId
        ? filteredDocs.findIndex((d) => d.id === currentCursorId)
        : -1;

      if (lower === "j" || event.key === "ArrowDown") {
        event.preventDefault();
        const nextIdx = Math.min(filteredDocs.length - 1, currentIdx < 0 ? 0 : currentIdx + 1);
        const nextDoc = filteredDocs[nextIdx];
        if (nextDoc) {
          if (viewMode === "list") {
            setSelectedDocId(nextDoc.id);
          } else {
            setActiveCursorDocId(nextDoc.id);
          }
          if (scrollToDocIdRef.current) {
            scrollToDocIdRef.current(nextDoc.id);
          } else {
            itemRefs.current.get(nextDoc.id)?.scrollIntoView({ block: "nearest" });
          }
        }
        return;
      }

      if (lower === "k" || event.key === "ArrowUp") {
        event.preventDefault();
        const nextIdx = Math.max(0, currentIdx < 0 ? 0 : currentIdx - 1);
        const nextDoc = filteredDocs[nextIdx];
        if (nextDoc) {
          if (viewMode === "list") {
            setSelectedDocId(nextDoc.id);
          } else {
            setActiveCursorDocId(nextDoc.id);
          }
          if (scrollToDocIdRef.current) {
            scrollToDocIdRef.current(nextDoc.id);
          } else {
            itemRefs.current.get(nextDoc.id)?.scrollIntoView({ block: "nearest" });
          }
        }
        return;
      }

      const activeDoc = filteredDocs[Math.max(0, currentIdx)];
      if (!activeDoc) return;

      if (lower === "x") {
        event.preventDefault();
        toggleDocSelection(activeDoc.id);
      } else if (event.key === "Enter" && viewMode !== "list") {
        event.preventDefault();
        handleOpenStudioDoc(activeDoc);
      }
    },
    [
      activeCursorDocId,
      bulkTagPopoverOpen,
      displayPopoverOpen,
      filteredDocs,
      handleOpenStudioDoc,
      scrollToDocIdRef,
      selectedDocId,
      selectedDocIds.size,
      setSelectedDocId,
      studioDocId,
      toggleDocSelection,
      viewMode,
    ],
  );

  useEventListener("keydown", handleListKeyDown);

  const showEmptyDailiesPill =
    hiddenEmptyDailyCount > 0 || (displayOptions.showEmptyDailies && hasEmptyDailyDocs);
  const isCompact = displayOptions.density === "compact";

  return {
    t,
    navigation,
    canvasWidth,
    updatePreferences,
    isReadOnly,
    isMdUp,
    isLgUp,
    is2xlUp,
    viewMode,
    displayOptions,
    displayPopoverOpen,
    setDisplayPopoverOpen,
    sortBy,
    setSortBy,
    sortDir,
    setSortDir,
    selectedDocId,
    setSelectedDocId,
    activeCursorDocId,
    selectedDocIds,
    setSelectedDocIds,
    bulkTagPopoverOpen,
    setBulkTagPopoverOpen,
    bulkTagDraft,
    setBulkTagDraft,
    openTagEditorDocId,
    setOpenTagEditorDocId,
    inlineTagDraft,
    setInlineTagDraft,
    openPriorityEditorDocId,
    setOpenPriorityEditorDocId,
    studioDocId,
    setStudioDocId,
    handleCloseStudioDoc,
    requestStudioDocChange,
    splitDocId,
    setSplitDocId,
    kindFilter,
    setKindFilter,
    searchText,
    setSearchText,
    tagFilter,
    setTagFilter,
    pinnedOnly,
    unreadOnly,
    itemRefs,
    listPaneHidden,
    handleToggleListPane,
    kindLabels,
    updateDisplayOptions,
    docsQuery,
    spaces,
    activeSpaces,
    allDocs,
    bindingsByDocId,
    activeSavedView,
    activeSpace,
    spaceSchemas,
    schemaBySpaceId,
    activeSchemaFields,
    allSchemaFields,
    boardGroupByField,
    setBoardGroupByField,
    tableVisibleColumns,
    setTableVisibleColumns,
    tableColumnWidths,
    setTableColumnWidths,
    tableSortRules,
    setTableSortRules,
    currentViewFilterSnapshot,
    spaceById,
    allWorkspaceTags,
    filteredDocs,
    hiddenEmptyDailyCount,
    selectedDocs,
    toggleDocSelection,
    toggleSelectAllVisible,
    hasExtraFilters,
    isSavedViewModified,
    showEmptyDailiesPill,
    isCompact,
    onSelectDocument,
    handleViewModeChange,
    applyLibrarySort,
    handleToggleColumnSort,
    handleOpenStudioDoc,
    handleSplitFromStudio,
    handleResetFilters,
    ...mutations,
  };
}

export type LibraryWorkspaceState = ReturnType<typeof useLibraryWorkspace>;
