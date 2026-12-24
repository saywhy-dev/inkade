import {
  LIBRARY_PROJECTION_SORT_FIELDS,
  SORT_DIRECTIONS,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type SortDirection,
  type SpaceId,
} from "@inkade/core";
import type { ListDocumentsParams } from "@inkade/sdk";
import { useMemo } from "react";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import type { DocumentSortField } from "../shell/typed-properties.ts";
import { type LibraryFilterSingles, applyLibraryFilterRules } from "./library-filter-rules.ts";
import { filterAndSortLibraryDocs } from "./library-queries.ts";

function buildLibraryServerFilter(params: {
  readonly spaceFilterId: SpaceId | undefined;
  readonly matchingSpaceIds: ReadonlySet<SpaceId> | null;
  readonly kindFilter: "all" | DocumentKind;
  readonly tagFilter: string | null;
  readonly pinnedOnly: boolean;
  readonly unreadOnly: boolean;
  readonly debouncedSearchText: string;
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
}): ListDocumentsParams {
  const canPushSpaceId =
    Boolean(params.spaceFilterId) &&
    (!params.matchingSpaceIds || params.matchingSpaceIds.size <= 1);
  const isDefaultSort =
    params.sortBy === LIBRARY_PROJECTION_SORT_FIELDS.byKey.UpdatedAt &&
    params.sortDir === SORT_DIRECTIONS.byKey.Desc;
  return {
    ...(canPushSpaceId && params.spaceFilterId ? { spaceId: params.spaceFilterId } : {}),
    ...(params.kindFilter !== "all" ? { kind: params.kindFilter } : {}),
    ...(params.tagFilter ? { tag: params.tagFilter } : {}),
    ...(params.pinnedOnly ? { pinnedOnly: true } : {}),
    ...(params.unreadOnly ? { unreadOnly: true } : {}),
    ...(params.debouncedSearchText ? { q: params.debouncedSearchText } : {}),
    ...(!isDefaultSort ? { sortBy: params.sortBy, sortDir: params.sortDir } : {}),
  };
}

/** Server pushdown for every scalar dimension, plus whether any of them is actually narrowing. */
export function useLibraryServerFilter(params: {
  readonly singles: LibraryFilterSingles;
  readonly matchingSpaceIds: ReadonlySet<SpaceId> | null;
  readonly debouncedSearchText: string;
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
}) {
  const { singles, matchingSpaceIds, debouncedSearchText, sortBy, sortDir } = params;
  const serverFilter = useMemo(
    () =>
      buildLibraryServerFilter({
        spaceFilterId: singles.spaceFilterId,
        matchingSpaceIds,
        kindFilter: singles.kindFilter,
        tagFilter: singles.tagFilter,
        pinnedOnly: singles.pinnedOnly,
        unreadOnly: singles.unreadOnly,
        debouncedSearchText,
        sortBy,
        sortDir,
      }),
    [
      debouncedSearchText,
      matchingSpaceIds,
      singles.kindFilter,
      singles.pinnedOnly,
      singles.spaceFilterId,
      singles.tagFilter,
      singles.unreadOnly,
      sortBy,
      sortDir,
    ],
  );
  const hasServerFilterActive = Boolean(
    singles.spaceFilterId ||
      singles.kindFilter !== "all" ||
      singles.tagFilter ||
      singles.pinnedOnly ||
      singles.unreadOnly ||
      debouncedSearchText,
  );
  return { serverFilter, hasServerFilterActive };
}

/** Shared client-side projection; multi-select / exclusion rules are layered on top of it. */
export function useLibraryDocProjection(params: {
  readonly allDocs: readonly DocumentSummary[];
  readonly matchingSpaceIds: ReadonlySet<SpaceId> | null;
  readonly spaceNameById: ReadonlyMap<SpaceId, string>;
  readonly singles: LibraryFilterSingles;
  readonly searchText: string;
  readonly showEmptyDailies: boolean;
  readonly sortBy: DocumentSortField;
  readonly sortDir: SortDirection;
  readonly rules: readonly ActiveFilterRule[];
  readonly docIdsWithBindings: ReadonlySet<DocumentId> | undefined;
}) {
  const {
    allDocs,
    docIdsWithBindings,
    matchingSpaceIds,
    rules,
    searchText,
    showEmptyDailies,
    singles,
    sortBy,
    sortDir,
    spaceNameById,
  } = params;

  const projection = useMemo(
    () =>
      filterAndSortLibraryDocs({
        allDocs,
        matchingSpaceIds,
        kindFilter: singles.kindFilter,
        tagFilter: singles.tagFilter,
        pinnedOnly: singles.pinnedOnly,
        unreadOnly: singles.unreadOnly,
        searchText,
        showEmptyDailies,
        sortBy,
        sortDir,
        spaceNameById,
      }),
    [
      allDocs,
      matchingSpaceIds,
      searchText,
      showEmptyDailies,
      singles.kindFilter,
      singles.pinnedOnly,
      singles.tagFilter,
      singles.unreadOnly,
      sortBy,
      sortDir,
      spaceNameById,
    ],
  );

  // Scalar server filters cannot express `is_any_of` / `is_not`, so rules are re-applied here.
  const filteredDocs = useMemo(
    () => applyLibraryFilterRules(projection.filteredDocs, rules, { docIdsWithBindings }),
    [docIdsWithBindings, projection.filteredDocs, rules],
  );

  return { projection, filteredDocs };
}
