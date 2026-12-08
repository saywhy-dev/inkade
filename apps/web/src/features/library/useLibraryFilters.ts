import type { DocumentKind, SavedView, SavedViewId, SortDirection, SpaceId } from "@inkade/core";
import type { ListDocumentsParams } from "@inkade/sdk";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import type { DocumentSortField } from "../shell/typed-properties.ts";
import {
  filterAndSortLibraryDocs,
  useLibraryDocsQuery,
  useLibrarySpacesMeta,
} from "./library-queries.ts";
import type { LibraryDisplayOptions, LibraryViewUrlState } from "./types.ts";

interface SeededOverride<T> {
  readonly seed: string;
  readonly value: T;
}

interface FilterOverrides {
  readonly kind?: SeededOverride<"all" | DocumentKind> | undefined;
  readonly tag?: SeededOverride<string | null> | undefined;
  readonly spaceId?: SeededOverride<SpaceId | undefined> | undefined;
  readonly pinnedOnly?: SeededOverride<boolean> | undefined;
  readonly unreadOnly?: SeededOverride<boolean> | undefined;
  readonly searchText?: SeededOverride<string> | undefined;
}

export interface UseLibraryFiltersOptions {
  readonly spaceId?: SpaceId | undefined;
  readonly initialSpaceId?: SpaceId | undefined;
  readonly initialTag?: string | undefined;
  readonly initialKind?: DocumentKind | undefined;
  readonly initialPinnedOnly?: boolean | undefined;
  readonly initialUnreadOnly?: boolean | undefined;
  readonly activeViewId?: SavedViewId | undefined;
  readonly activeSavedView: SavedView | null;
  readonly isSavedViewSession: boolean;
  readonly isUrlSearchControlled: boolean;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly displayOptions: LibraryDisplayOptions;
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
}

function resolveKindFilter(
  options: UseLibraryFiltersOptions,
  overrides: FilterOverrides,
  kindSeed: string,
  savedKind: DocumentKind | undefined,
): "all" | DocumentKind {
  if (options.isUrlSearchControlled && options.urlState && "kind" in options.urlState) {
    return options.urlState.kind ?? "all";
  }
  if (overrides.kind?.seed === kindSeed) return overrides.kind.value;
  return options.initialKind ?? savedKind ?? "all";
}

function resolveSearchText(
  options: UseLibraryFiltersOptions,
  overrides: FilterOverrides,
  viewSeed: string,
  savedQuery: string | undefined,
): string {
  if (options.isUrlSearchControlled) return options.urlState?.q ?? "";
  if (overrides.searchText?.seed === viewSeed) return overrides.searchText.value;
  return options.urlState?.q ?? savedQuery ?? "";
}

function resolveFilterValues(options: UseLibraryFiltersOptions, overrides: FilterOverrides) {
  const viewSeed = options.activeViewId ?? "";
  const tagSeed = `${viewSeed}:${options.initialTag ?? ""}`;
  const spaceProp = options.spaceId ?? options.initialSpaceId;
  const spaceSeed = `${viewSeed}:${spaceProp ?? ""}`;
  const kindSeed = `${viewSeed}:${options.initialKind ?? ""}`;
  const pinnedSeed = `${viewSeed}:${Boolean(options.initialPinnedOnly)}`;
  const unreadSeed = `${viewSeed}:${Boolean(options.initialUnreadOnly)}`;
  const savedFilter = options.isSavedViewSession ? options.activeSavedView?.filter : undefined;

  return {
    seeds: { viewSeed, tagSeed, spaceSeed, kindSeed, pinnedSeed, unreadSeed },
    tagFilter:
      overrides.tag?.seed === tagSeed
        ? overrides.tag.value
        : (options.initialTag ?? savedFilter?.tag ?? null),
    spaceFilterId:
      overrides.spaceId?.seed === spaceSeed
        ? overrides.spaceId.value
        : (spaceProp ?? savedFilter?.spaceId),
    pinnedOnly:
      overrides.pinnedOnly?.seed === pinnedSeed
        ? overrides.pinnedOnly.value
        : Boolean(options.initialPinnedOnly) || Boolean(savedFilter?.pinnedOnly),
    unreadOnly:
      overrides.unreadOnly?.seed === unreadSeed
        ? overrides.unreadOnly.value
        : Boolean(options.initialUnreadOnly) || Boolean(savedFilter?.unreadOnly),
    kindFilter: resolveKindFilter(options, overrides, kindSeed, savedFilter?.kind),
    searchText: resolveSearchText(options, overrides, viewSeed, savedFilter?.query),
  };
}

function buildServerFilter(params: {
  readonly spaceFilterId: SpaceId | undefined;
  readonly matchingSpaceIds: ReadonlySet<SpaceId> | null;
  readonly kindFilter: "all" | DocumentKind;
  readonly tagFilter: string | null;
  readonly pinnedOnly: boolean;
  readonly unreadOnly: boolean;
  readonly debouncedSearchText: string;
}): ListDocumentsParams {
  const canPushSpaceId =
    Boolean(params.spaceFilterId) &&
    (!params.matchingSpaceIds || params.matchingSpaceIds.size <= 1);
  return {
    ...(canPushSpaceId && params.spaceFilterId ? { spaceId: params.spaceFilterId } : {}),
    ...(params.kindFilter !== "all" ? { kind: params.kindFilter } : {}),
    ...(params.tagFilter ? { tag: params.tagFilter } : {}),
    ...(params.pinnedOnly ? { pinnedOnly: true } : {}),
    ...(params.unreadOnly ? { unreadOnly: true } : {}),
    ...(params.debouncedSearchText ? { q: params.debouncedSearchText } : {}),
  };
}

function useDebouncedSearchQuery(searchText: string): {
  readonly effectiveDebouncedSearchText: string;
  readonly resetDebouncedSearch: () => void;
} {
  const [debouncedSearchText, setDebouncedSearchText] = useState<string>(() => searchText.trim());
  const effectiveDebouncedSearchText = searchText.trim().length === 0 ? "" : debouncedSearchText;
  useEffect(() => {
    const trimmed = searchText.trim();
    if (trimmed.length === 0 || trimmed === debouncedSearchText) return;
    const timer = window.setTimeout(() => setDebouncedSearchText(trimmed), 250);
    return () => window.clearTimeout(timer);
  }, [debouncedSearchText, searchText]);
  const resetDebouncedSearch = useCallback(() => setDebouncedSearchText(""), []);
  return { effectiveDebouncedSearchText, resetDebouncedSearch };
}

function buildResetOverrides(
  seeds: ReturnType<typeof resolveFilterValues>["seeds"],
  spaceId: SpaceId | undefined,
): FilterOverrides {
  return {
    tag: { seed: seeds.tagSeed, value: null },
    pinnedOnly: { seed: seeds.pinnedSeed, value: false },
    unreadOnly: { seed: seeds.unreadSeed, value: false },
    kind: { seed: seeds.kindSeed, value: "all" },
    searchText: { seed: seeds.viewSeed, value: "" },
    ...(!spaceId ? { spaceId: { seed: seeds.spaceSeed, value: undefined } } : {}),
  };
}

function buildResetUrlPatch(spaceId: SpaceId | undefined): Partial<LibraryViewUrlState> {
  return {
    kind: undefined,
    q: undefined,
    tag: undefined,
    pinnedOnly: undefined,
    unreadOnly: undefined,
    viewId: undefined,
    ...(!spaceId ? { spaceId: undefined } : {}),
  };
}

/** Pure-derived library filters, URL reset, server filter pushdown, and schema/document queries. */
export function useLibraryFilters(options: UseLibraryFiltersOptions) {
  const {
    spaceId,
    activeSavedView,
    isUrlSearchControlled,
    onUrlStateChange,
    displayOptions,
    sortBy,
    sortDir,
  } = options;
  const navigation = useAppNavigation();
  const [overrides, setOverrides] = useState<FilterOverrides>({});

  const { seeds, tagFilter, spaceFilterId, pinnedOnly, unreadOnly, kindFilter, searchText } =
    resolveFilterValues(options, overrides);
  const { effectiveDebouncedSearchText, resetDebouncedSearch } = useDebouncedSearchQuery(searchText);

  const setKindFilter = useCallback(
    (next: "all" | DocumentKind) => {
      setOverrides((prev) => ({ ...prev, kind: { seed: seeds.kindSeed, value: next } }));
      if (isUrlSearchControlled) onUrlStateChange?.({ kind: next === "all" ? undefined : next });
    },
    [isUrlSearchControlled, onUrlStateChange, seeds.kindSeed],
  );
  const setSearchText = useCallback(
    (next: string) => {
      setOverrides((prev) => ({ ...prev, searchText: { seed: seeds.viewSeed, value: next } }));
      if (isUrlSearchControlled) onUrlStateChange?.({ q: next.length > 0 ? next : undefined });
    },
    [isUrlSearchControlled, onUrlStateChange, seeds.viewSeed],
  );
  const setTagFilter = useCallback(
    (next: string | null) => {
      setOverrides((prev) => ({ ...prev, tag: { seed: seeds.tagSeed, value: next } }));
      onUrlStateChange?.({ tag: next ?? undefined });
    },
    [onUrlStateChange, seeds.tagSeed],
  );

  const handleResetFilters = (): void => {
    setOverrides(buildResetOverrides(seeds, spaceId));
    resetDebouncedSearch();
    if (onUrlStateChange) onUrlStateChange(buildResetUrlPatch(spaceId));
    else if (!spaceId) navigation.openLibrary();
  };

  const spacesMeta = useLibrarySpacesMeta(spaceFilterId, activeSavedView);
  const serverFilter = useMemo(
    () =>
      buildServerFilter({
        spaceFilterId,
        matchingSpaceIds: spacesMeta.matchingSpaceIds,
        kindFilter,
        tagFilter,
        pinnedOnly,
        unreadOnly,
        debouncedSearchText: effectiveDebouncedSearchText,
      }),
    [effectiveDebouncedSearchText, kindFilter, pinnedOnly, spaceFilterId, spacesMeta.matchingSpaceIds, tagFilter, unreadOnly],
  );

  const hasServerFilterActive = Boolean(
    spaceFilterId || kindFilter !== "all" || tagFilter || pinnedOnly || unreadOnly || effectiveDebouncedSearchText,
  );
  const { docsQuery, allDocs, allWorkspaceTags } = useLibraryDocsQuery(serverFilter, hasServerFilterActive);
  const { filteredDocs, hiddenEmptyDailyCount, hasEmptyDailyDocs } = useMemo(
    () =>
      filterAndSortLibraryDocs({
        allDocs,
        matchingSpaceIds: spacesMeta.matchingSpaceIds,
        kindFilter,
        tagFilter,
        pinnedOnly,
        unreadOnly,
        searchText,
        showEmptyDailies: displayOptions.showEmptyDailies,
        sortBy,
        sortDir,
        spaceNameById: spacesMeta.spaceNameById,
      }),
    [allDocs, displayOptions.showEmptyDailies, kindFilter, pinnedOnly, searchText, sortBy, sortDir, spacesMeta.matchingSpaceIds, spacesMeta.spaceNameById, tagFilter, unreadOnly],
  );

  const hasExtraFilters = Boolean(
    tagFilter || pinnedOnly || unreadOnly || activeSavedView || (!spaceId && spaceFilterId) ||
      kindFilter !== "all" || searchText.trim().length > 0,
  );

  return {
    navigation, kindFilter, setKindFilter, searchText, setSearchText,
    debouncedSearchText: effectiveDebouncedSearchText, tagFilter, setTagFilter,
    spaceFilterId, pinnedOnly, unreadOnly, handleResetFilters, hasExtraFilters,
    docsQuery, allDocs, allWorkspaceTags, filteredDocs, hiddenEmptyDailyCount,
    hasEmptyDailyDocs, ...spacesMeta,
  };
}
