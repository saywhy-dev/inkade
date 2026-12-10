import type {
  DocumentId,
  SavedView,
  SavedViewId,
  SortDirection,
  SpaceId,
} from "@inkade/core";
import { useMemo } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import type { DocumentSortField } from "../shell/typed-properties.ts";
import {
  buildLibraryFilterSeedKey,
  type LibraryFilterSeedOptions,
  resolveLibraryFilterSeedValues,
  useLibraryFilterUrlSync,
  useLibraryRuleState,
  useLibrarySearchText,
  useLibrarySeedRules,
} from "./library-filter-persistence.ts";
import { deriveLibraryFilterSingles } from "./library-filter-rules.ts";
import { useLibraryRuleControls } from "./library-filter-controls.ts";
import {
  useLibraryDocProjection,
  useLibraryServerFilter,
} from "./library-filter-projection.ts";
import { useLibraryDocsQuery, useLibrarySpacesMeta } from "./library-queries.ts";
import type { LibraryDisplayOptions, LibraryViewUrlState } from "./types.ts";

export interface UseLibraryFiltersOptions extends LibraryFilterSeedOptions {
  readonly activeViewId?: SavedViewId | undefined;
  readonly activeSavedView: SavedView | null;
  readonly isSavedViewSession: boolean;
  readonly isUrlSearchControlled: boolean;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly displayOptions: LibraryDisplayOptions;
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
  /** Doc ids with at least one ADE thread binding, used by the `ade` filter dimension. */
  readonly docIdsWithBindings?: ReadonlySet<DocumentId> | undefined;
}

function hasActiveLibraryFilters(params: {
  readonly extraRuleCount: number;
  readonly searchText: string;
  readonly hasSavedView: boolean;
  readonly routeOwnsSpace: boolean;
  readonly hasSingleFilters: boolean;
}): boolean {
  return (
    params.extraRuleCount > 0 ||
    params.searchText.trim().length > 0 ||
    params.hasSavedView ||
    params.routeOwnsSpace ||
    params.hasSingleFilters
  );
}

/** True when any dimension narrows the list beyond the route's own scope. */
function resolveHasExtraFilters(params: {
  readonly singles: ReturnType<typeof deriveLibraryFilterSingles>;
  readonly searchText: string;
  readonly hasSavedView: boolean;
  readonly spaceId: SpaceId | undefined;
}): boolean {
  const { singles } = params;
  return hasActiveLibraryFilters({
    extraRuleCount: singles.extraRuleCount,
    searchText: params.searchText,
    hasSavedView: params.hasSavedView,
    routeOwnsSpace: !params.spaceId && Boolean(singles.spaceFilterId),
    hasSingleFilters: Boolean(
      singles.kindFilter !== "all" ||
        singles.tagFilter ||
        singles.pinnedOnly ||
        singles.unreadOnly,
    ),
  });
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
    docIdsWithBindings,
  } = options;
  const navigation = useAppNavigation();

  const seedValues = resolveLibraryFilterSeedValues(options);
  const seedKey = buildLibraryFilterSeedKey(options);
  const viewSeed = options.activeViewId ?? "";
  const seedRules = useLibrarySeedRules(seedValues);

  const { rules, setOverride } = useLibraryRuleState(seedRules, seedKey);
  const singles = useMemo(() => deriveLibraryFilterSingles(rules), [rules]);

  const markLocalChange = useLibraryFilterUrlSync({
    isUrlSearchControlled,
    urlKey: seedValues.urlKey,
    derivedKey: `${singles.kindFilter}|${singles.tagFilter ?? ""}|${
      singles.spaceFilterId ?? ""
    }|${singles.pinnedOnly}|${singles.unreadOnly}`,
    setOverride,
  });

  const savedQuery = options.isSavedViewSession ? activeSavedView?.filter.query : undefined;
  const {
    searchText,
    commitSearchText,
    effectiveDebouncedSearchText,
    resetDebouncedSearch,
  } = useLibrarySearchText({
    isUrlSearchControlled,
    viewSeed,
    savedQuery,
    urlSearchText: options.urlState?.q ?? "",
  });

  const spacesMeta = useLibrarySpacesMeta(singles.spaceFilterId, activeSavedView);
  const { serverFilter, hasServerFilterActive } = useLibraryServerFilter({
    singles,
    matchingSpaceIds: spacesMeta.matchingSpaceIds,
    debouncedSearchText: effectiveDebouncedSearchText,
  });
  const { docsQuery, allDocs, allWorkspaceTags } = useLibraryDocsQuery(
    serverFilter,
    hasServerFilterActive,
  );
  const { projection, filteredDocs } = useLibraryDocProjection({
    allDocs,
    matchingSpaceIds: spacesMeta.matchingSpaceIds,
    spaceNameById: spacesMeta.spaceNameById,
    singles,
    searchText,
    showEmptyDailies: displayOptions.showEmptyDailies,
    sortBy,
    sortDir,
    rules,
    docIdsWithBindings,
  });

  const controls = useLibraryRuleControls({
    rules,
    seedKey,
    spaceId,
    isUrlSearchControlled,
    onUrlStateChange,
    setOverride,
    markLocalChange,
    commitSearchText,
    resetDebouncedSearch,
    openLibrary: () => navigation.openLibrary(),
  });

  const hasExtraFilters = resolveHasExtraFilters({
    singles,
    searchText,
    hasSavedView: Boolean(activeSavedView),
    spaceId,
  });

  return {
    navigation,
    filterRules: rules,
    setFilterRules: controls.setFilterRules,
    kindFilter: singles.kindFilter,
    setKindFilter: controls.setKindFilter,
    searchText,
    setSearchText: controls.setSearchText,
    debouncedSearchText: effectiveDebouncedSearchText,
    tagFilter: singles.tagFilter,
    setTagFilter: controls.setTagFilter,
    spaceFilterId: singles.spaceFilterId,
    pinnedOnly: singles.pinnedOnly,
    unreadOnly: singles.unreadOnly,
    extraRuleCount: singles.extraRuleCount,
    handleResetFilters: controls.handleResetFilters,
    hasExtraFilters,
    docsQuery,
    allDocs,
    allWorkspaceTags,
    filteredDocs,
    hiddenEmptyDailyCount: projection.hiddenEmptyDailyCount,
    hasEmptyDailyDocs: projection.hasEmptyDailyDocs,
    ...spacesMeta,
  };
}
