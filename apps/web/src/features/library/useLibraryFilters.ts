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

/** Pure-derived library filters, URL reset, server filter pushdown, and schema/document queries. */
export function useLibraryFilters({
  spaceId,
  initialSpaceId,
  initialTag,
  initialKind,
  initialPinnedOnly,
  initialUnreadOnly,
  activeViewId,
  activeSavedView,
  isSavedViewSession,
  isUrlSearchControlled,
  urlState,
  onUrlStateChange,
  displayOptions,
  sortBy,
  sortDir,
}: {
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
}) {
  const navigation = useAppNavigation();
  const [overrides, setOverrides] = useState<FilterOverrides>({});

  const viewSeed = activeViewId ?? "";
  const tagSeed = `${viewSeed}:${initialTag ?? ""}`;
  const spaceProp = spaceId ?? initialSpaceId;
  const spaceSeed = `${viewSeed}:${spaceProp ?? ""}`;
  const kindSeed = `${viewSeed}:${initialKind ?? ""}`;
  const pinnedSeed = `${viewSeed}:${Boolean(initialPinnedOnly)}`;
  const unreadSeed = `${viewSeed}:${Boolean(initialUnreadOnly)}`;
  const savedFilter = isSavedViewSession ? activeSavedView?.filter : undefined;

  const tagFilter =
    overrides.tag?.seed === tagSeed ? overrides.tag.value : (initialTag ?? savedFilter?.tag ?? null);
  const spaceFilterId =
    overrides.spaceId?.seed === spaceSeed
      ? overrides.spaceId.value
      : (spaceProp ?? savedFilter?.spaceId);
  const pinnedOnly =
    overrides.pinnedOnly?.seed === pinnedSeed
      ? overrides.pinnedOnly.value
      : Boolean(initialPinnedOnly) || Boolean(savedFilter?.pinnedOnly);
  const unreadOnly =
    overrides.unreadOnly?.seed === unreadSeed
      ? overrides.unreadOnly.value
      : Boolean(initialUnreadOnly) || Boolean(savedFilter?.unreadOnly);
  const kindFilter: "all" | DocumentKind =
    isUrlSearchControlled && urlState && "kind" in urlState
      ? (urlState.kind ?? "all")
      : overrides.kind?.seed === kindSeed
        ? overrides.kind.value
        : (initialKind ?? savedFilter?.kind ?? "all");
  const searchText = isUrlSearchControlled
    ? (urlState?.q ?? "")
    : overrides.searchText?.seed === viewSeed
      ? overrides.searchText.value
      : (urlState?.q ?? savedFilter?.query ?? "");

  const [debouncedSearchText, setDebouncedSearchText] = useState<string>(() => searchText.trim());
  const effectiveDebouncedSearchText = searchText.trim().length === 0 ? "" : debouncedSearchText;
  useEffect(() => {
    const trimmed = searchText.trim();
    if (trimmed.length === 0 || trimmed === debouncedSearchText) return;
    const timer = window.setTimeout(() => setDebouncedSearchText(trimmed), 250);
    return () => window.clearTimeout(timer);
  }, [debouncedSearchText, searchText]);

  const setKindFilter = useCallback(
    (next: "all" | DocumentKind) => {
      setOverrides((prev) => ({ ...prev, kind: { seed: kindSeed, value: next } }));
      if (isUrlSearchControlled) onUrlStateChange?.({ kind: next === "all" ? undefined : next });
    },
    [isUrlSearchControlled, kindSeed, onUrlStateChange],
  );
  const setSearchText = useCallback(
    (next: string) => {
      setOverrides((prev) => ({ ...prev, searchText: { seed: viewSeed, value: next } }));
      if (isUrlSearchControlled) onUrlStateChange?.({ q: next.length > 0 ? next : undefined });
    },
    [isUrlSearchControlled, onUrlStateChange, viewSeed],
  );
  const setTagFilter = useCallback(
    (next: string | null) => {
      setOverrides((prev) => ({ ...prev, tag: { seed: tagSeed, value: next } }));
      if (onUrlStateChange) {
        onUrlStateChange({ tag: next ?? undefined });
      }
    },
    [onUrlStateChange, tagSeed],
  );

  const handleResetFilters = (): void => {
    setOverrides({
      tag: { seed: tagSeed, value: null },
      pinnedOnly: { seed: pinnedSeed, value: false },
      unreadOnly: { seed: unreadSeed, value: false },
      kind: { seed: kindSeed, value: "all" },
      searchText: { seed: viewSeed, value: "" },
      ...(!spaceId ? { spaceId: { seed: spaceSeed, value: undefined } } : {}),
    });
    setDebouncedSearchText("");
    if (onUrlStateChange) {
      onUrlStateChange({
        kind: undefined,
        q: undefined,
        tag: undefined,
        pinnedOnly: undefined,
        unreadOnly: undefined,
        viewId: undefined,
        ...(!spaceId ? { spaceId: undefined } : {}),
      });
    } else if (!spaceId) {
      navigation.openLibrary();
    }
  };

  const spacesMeta = useLibrarySpacesMeta(spaceFilterId, activeSavedView);
  const serverFilter = useMemo<ListDocumentsParams>(() => {
    const canPushSpaceId =
      Boolean(spaceFilterId) && (!spacesMeta.matchingSpaceIds || spacesMeta.matchingSpaceIds.size <= 1);
    return {
      ...(canPushSpaceId && spaceFilterId ? { spaceId: spaceFilterId } : {}),
      ...(kindFilter !== "all" ? { kind: kindFilter } : {}),
      ...(tagFilter ? { tag: tagFilter } : {}),
      ...(pinnedOnly ? { pinnedOnly: true } : {}),
      ...(unreadOnly ? { unreadOnly: true } : {}),
      ...(effectiveDebouncedSearchText ? { q: effectiveDebouncedSearchText } : {}),
    };
  }, [
    effectiveDebouncedSearchText,
    kindFilter,
    pinnedOnly,
    spaceFilterId,
    spacesMeta.matchingSpaceIds,
    tagFilter,
    unreadOnly,
  ]);

  const hasServerFilterActive = Boolean(
    spaceFilterId ||
      kindFilter !== "all" ||
      tagFilter ||
      pinnedOnly ||
      unreadOnly ||
      effectiveDebouncedSearchText,
  );
  const { docsQuery, allDocs, allWorkspaceTags } = useLibraryDocsQuery(
    serverFilter,
    hasServerFilterActive,
  );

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
    [
      allDocs,
      displayOptions.showEmptyDailies,
      kindFilter,
      pinnedOnly,
      searchText,
      sortBy,
      sortDir,
      spacesMeta.matchingSpaceIds,
      spacesMeta.spaceNameById,
      tagFilter,
      unreadOnly,
    ],
  );

  const hasExtraFilters = Boolean(
    tagFilter ||
      pinnedOnly ||
      unreadOnly ||
      activeSavedView ||
      (!spaceId && spaceFilterId) ||
      kindFilter !== "all" ||
      searchText.trim().length > 0,
  );

  return {
    navigation,
    kindFilter,
    setKindFilter,
    searchText,
    setSearchText,
    debouncedSearchText: effectiveDebouncedSearchText,
    tagFilter,
    setTagFilter,
    spaceFilterId,
    pinnedOnly,
    unreadOnly,
    handleResetFilters,
    hasExtraFilters,
    docsQuery,
    allDocs,
    allWorkspaceTags,
    filteredDocs,
    hiddenEmptyDailyCount,
    hasEmptyDailyDocs,
    ...spacesMeta,
  };
}
