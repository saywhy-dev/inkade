import type {
  CanonicalFilterRule,
  DocumentId,
  LegacyScalarFilterParams,
  SavedView,
  SavedViewId,
  SortDirection,
  SpaceId,
} from "@inkade/core";
import { useCallback, useMemo } from "react";
import { useAppNavigation } from "../shell/navigation.ts";
import type { DocumentSortField } from "../shell/typed-properties.ts";
import {
  toActiveFilterRules,
  useViewFilterController,
  type FilterRuleInput,
  type ViewFilterControllerCommit,
} from "../shell/use-view-filter-controller.ts";
import { useLibraryRuleControls } from "./library-filter-controls.ts";
import {
  buildLibraryFilterSeedKey,
  buildLibraryRuleUrlPatch,
  type LibraryFilterSeedOptions,
  resolveLibraryFilterSeedValues,
  useLibrarySearchText,
} from "./library-filter-persistence.ts";
import {
  useLibraryDocProjection,
  useLibraryServerFilter,
} from "./library-filter-projection.ts";
import {
  deriveLibraryFilterSingles,
  encodeLibraryFilterParam,
  LIBRARY_PINNED_VALUE,
  LIBRARY_RULE_PINNED,
  LIBRARY_RULE_SPACE,
  LIBRARY_RULE_UNREAD,
  LIBRARY_UNREAD_VALUE,
} from "./library-filter-rules.ts";
import { useLibraryDocsQuery, useLibrarySpacesMeta } from "./library-queries.ts";
import type { LibraryDisplayOptions, LibraryViewUrlState } from "./types.ts";
import { FILTER_RULE_OPERATORS } from "@inkade/core";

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

function stripRouteSpaceRule(rules: readonly CanonicalFilterRule[]): CanonicalFilterRule[] {
  return rules.filter((rule) => rule.dimId !== LIBRARY_RULE_SPACE);
}

function useLibraryRuleLayer(options: UseLibraryFiltersOptions) {
  const { activeSavedView, isSavedViewSession, isUrlSearchControlled, onUrlStateChange, spaceId } = options;
  const seedValues = resolveLibraryFilterSeedValues(options);
  const seedKey = buildLibraryFilterSeedKey(options);
  const isSpaceScopeLocked = Boolean(spaceId);

  const legacyScalars = useMemo<LegacyScalarFilterParams>(
    () => ({
      spaceId: isSpaceScopeLocked ? undefined : seedValues.spaceFilterId,
      kind: seedValues.kindFilter === "all" ? undefined : seedValues.kindFilter,
      tag: seedValues.tagFilter ?? undefined,
    }),
    [isSpaceScopeLocked, seedValues.kindFilter, seedValues.spaceFilterId, seedValues.tagFilter],
  );

  const extraSeedRules = useMemo<readonly FilterRuleInput[]>(() => {
    const extras: FilterRuleInput[] = [];
    if (isSavedViewSession && activeSavedView?.filter.rules) {
      extras.push(...activeSavedView.filter.rules);
    }
    if (seedValues.pinnedOnly) {
      extras.push({ dimId: LIBRARY_RULE_PINNED, operator: FILTER_RULE_OPERATORS.byKey.Is, values: [LIBRARY_PINNED_VALUE] });
    }
    if (seedValues.unreadOnly) {
      extras.push({ dimId: LIBRARY_RULE_UNREAD, operator: FILTER_RULE_OPERATORS.byKey.Is, values: [LIBRARY_UNREAD_VALUE] });
    }
    return extras;
  }, [activeSavedView?.filter.rules, isSavedViewSession, seedValues.pinnedOnly, seedValues.unreadOnly]);

  const handleSyncUrl = useCallback(
    (commit: ViewFilterControllerCommit) => {
      if (isUrlSearchControlled) {
        onUrlStateChange?.(
          buildLibraryRuleUrlPatch(toActiveFilterRules(commit.rules), {
            omitSpaceId: isSpaceScopeLocked,
          }),
        );
      }
    },
    [isSpaceScopeLocked, isUrlSearchControlled, onUrlStateChange],
  );

  const controller = useViewFilterController({
    isUrlControlled: isUrlSearchControlled,
    filterParam: seedValues.filterParam,
    legacyScalars,
    extraSeedRules,
    seedKey,
    normalize: isSpaceScopeLocked ? stripRouteSpaceRule : undefined,
    encodeParam: encodeLibraryFilterParam,
    onSyncUrl: handleSyncUrl,
  });

  const rules = useMemo(() => toActiveFilterRules(controller.rules), [controller.rules]);
  const singles = useMemo(() => deriveLibraryFilterSingles(rules), [rules]);
  return { controller, rules, singles };
}

/** Pure-derived library filters, URL reset, server filter pushdown, and schema/document queries. */
export function useLibraryFilters(options: UseLibraryFiltersOptions) {
  const {
    spaceId,
    activeSavedView,
    isSavedViewSession,
    isUrlSearchControlled,
    onUrlStateChange,
    displayOptions,
    sortBy,
    sortDir,
    docIdsWithBindings,
  } = options;
  const navigation = useAppNavigation();
  const viewSeed = options.activeViewId ?? "";
  const { controller, rules, singles } = useLibraryRuleLayer(options);

  const savedQuery = isSavedViewSession ? activeSavedView?.filter.query : undefined;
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

  const effectiveSingles = useMemo(
    () => (spaceId ? { ...singles, spaceFilterId: spaceId } : singles),
    [singles, spaceId],
  );
  const spacesMeta = useLibrarySpacesMeta(effectiveSingles.spaceFilterId, activeSavedView);
  const { serverFilter, hasServerFilterActive } = useLibraryServerFilter({
    singles: effectiveSingles,
    matchingSpaceIds: spacesMeta.matchingSpaceIds,
    debouncedSearchText: effectiveDebouncedSearchText,
    sortBy,
    sortDir,
  });
  const { docsQuery, allDocs, allWorkspaceTags } = useLibraryDocsQuery(
    serverFilter,
    hasServerFilterActive,
  );
  const { projection, filteredDocs } = useLibraryDocProjection({
    allDocs,
    matchingSpaceIds: spacesMeta.matchingSpaceIds,
    spaceNameById: spacesMeta.spaceNameById,
    singles: effectiveSingles,
    searchText,
    showEmptyDailies: displayOptions.showEmptyDailies,
    sortBy,
    sortDir,
    rules,
    docIdsWithBindings,
  });

  const controls = useLibraryRuleControls({
    controller,
    spaceId,
    isUrlSearchControlled,
    onUrlStateChange,
    commitSearchText,
    resetDebouncedSearch,
    openLibrary: () => navigation.openLibrary(),
  });

  const hasExtraFilters = resolveHasExtraFilters({
    singles: effectiveSingles,
    searchText,
    hasSavedView: Boolean(activeSavedView),
    spaceId,
  });

  return {
    navigation,
    isSpaceScopeLocked: Boolean(spaceId),
    filterRules: rules,
    setFilterRules: controls.setFilterRules,
    kindFilter: effectiveSingles.kindFilter,
    setKindFilter: controls.setKindFilter,
    searchText,
    setSearchText: controls.setSearchText,
    debouncedSearchText: effectiveDebouncedSearchText,
    tagFilter: effectiveSingles.tagFilter,
    setTagFilter: controls.setTagFilter,
    spaceFilterId: effectiveSingles.spaceFilterId,
    pinnedOnly: effectiveSingles.pinnedOnly,
    unreadOnly: effectiveSingles.unreadOnly,
    extraRuleCount: effectiveSingles.extraRuleCount,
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
