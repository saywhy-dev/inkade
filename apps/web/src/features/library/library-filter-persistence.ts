import type { DocumentKind, SavedView, SavedViewId, SpaceId } from "@inkade/core";
import { useCallback, useEffect, useState } from "react";
import { type ActiveFilterRule, serializeFilterRules } from "../shell/unified-filter-logic.ts";
import { deriveLibraryFilterSingles } from "./library-filter-rules.ts";
import type { LibraryViewUrlState } from "./types.ts";

/** Minimum surface `resolveLibraryFilterSeedValues` needs; the public hook options extend it. */
export interface LibraryFilterSeedOptions {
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
}

export interface LibraryFilterSeedValues {
  readonly kindFilter: "all" | DocumentKind;
  readonly tagFilter: string | null;
  readonly spaceFilterId: SpaceId | undefined;
  readonly pinnedOnly: boolean;
  readonly unreadOnly: boolean;
  readonly filterParam: string | undefined;
}

interface SearchTextOverride {
  readonly seed: string;
  readonly value: string;
}

export function resolveLibraryFilterSeedValues(
  options: LibraryFilterSeedOptions,
): LibraryFilterSeedValues {
  const spaceProp = options.spaceId ?? options.initialSpaceId;
  const savedFilter = options.isSavedViewSession ? options.activeSavedView?.filter : undefined;
  const url = options.isUrlSearchControlled && options.urlState ? options.urlState : undefined;

  const kindFilter: "all" | DocumentKind =
    url?.kind ?? options.initialKind ?? savedFilter?.kind ?? "all";
  const tagFilter = url?.tag ?? options.initialTag ?? savedFilter?.tag ?? null;
  const pinnedOnly =
    Boolean(url?.pinnedOnly) ||
    Boolean(options.initialPinnedOnly) ||
    Boolean(savedFilter?.pinnedOnly);
  const unreadOnly =
    Boolean(url?.unreadOnly) ||
    Boolean(options.initialUnreadOnly) ||
    Boolean(savedFilter?.unreadOnly);

  return {
    kindFilter,
    tagFilter,
    spaceFilterId: spaceProp ?? url?.spaceId ?? savedFilter?.spaceId,
    pinnedOnly,
    unreadOnly,
    filterParam: url?.filter,
  };
}

/** Stable identity for "this view's seed inputs", used to expire uncontrolled local overrides. */
export function buildLibraryFilterSeedKey(options: LibraryFilterSeedOptions): string {
  return `${options.activeViewId ?? ""}|${options.spaceId ?? options.initialSpaceId ?? ""}|${
    options.isSavedViewSession ? (options.activeSavedView?.updatedAt ?? "") : ""
  }`;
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

/**
 * Search text is URL-owned when the route controls it, otherwise a per-view local override seeded
 * from the saved view. Both paths share one debounce so the server query never fires per keystroke.
 */
export function useLibrarySearchText(params: {
  readonly isUrlSearchControlled: boolean;
  readonly viewSeed: string;
  readonly savedQuery: string | undefined;
  readonly urlSearchText: string;
}) {
  const { isUrlSearchControlled, savedQuery, urlSearchText, viewSeed } = params;
  const [searchOverride, setSearchOverride] = useState<SearchTextOverride | null>(null);
  const localSearchText =
    searchOverride && searchOverride.seed === viewSeed ? searchOverride.value : (savedQuery ?? "");
  const searchText = isUrlSearchControlled ? urlSearchText : localSearchText;
  const { effectiveDebouncedSearchText, resetDebouncedSearch } =
    useDebouncedSearchQuery(searchText);

  const commitSearchText = useCallback(
    (next: string) => {
      setSearchOverride({ seed: viewSeed, value: next });
    },
    [viewSeed],
  );

  return {
    searchText,
    commitSearchText,
    effectiveDebouncedSearchText,
    resetDebouncedSearch,
  };
}

export function buildLibraryRuleUrlPatch(
  rules: readonly ActiveFilterRule[],
): Partial<LibraryViewUrlState> {
  const singles = deriveLibraryFilterSingles(rules);
  return {
    filter: rules.length > 0 ? serializeFilterRules(rules) : undefined,
    kind: singles.kindFilter === "all" ? undefined : singles.kindFilter,
    tag: singles.tagFilter ?? undefined,
    spaceId: singles.spaceFilterId,
    pinnedOnly: singles.pinnedOnly ? true : undefined,
    unreadOnly: singles.unreadOnly ? true : undefined,
  };
}

export function buildLibraryResetUrlPatch(
  spaceId: SpaceId | undefined,
): Partial<LibraryViewUrlState> {
  return {
    filter: undefined,
    kind: undefined,
    q: undefined,
    tag: undefined,
    pinnedOnly: undefined,
    unreadOnly: undefined,
    viewId: undefined,
    ...(!spaceId ? { spaceId: undefined } : {}),
  };
}
