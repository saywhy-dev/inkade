import type { DocumentKind, SavedView, SavedViewId, SpaceId } from "@inkade/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readStorageString, removeStorageKey, writeStorageString } from "../../lib/storage.ts";
import { type ActiveFilterRule, serializeFilterRules } from "../shell/unified-filter-logic.ts";
import {
  buildLibrarySeedRules,
  decodeLibraryFilterRules,
  deriveLibraryFilterSingles,
  LIBRARY_RULE_SPACE,
} from "./library-filter-rules.ts";
import type { LibraryViewUrlState } from "./types.ts";

const LIBRARY_RULES_STORAGE_KEY = "inkade:library:filter-rules:v1";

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
  readonly urlKey: string;
}

interface SearchTextOverride {
  readonly seed: string;
  readonly value: string;
}

export interface RuleOverrideState {
  readonly seed: string;
  readonly rules: readonly ActiveFilterRule[];
}

export function buildLibraryUrlSyncKey(
  state: Pick<
    LibraryViewUrlState,
    "filter" | "kind" | "tag" | "spaceId" | "pinnedOnly" | "unreadOnly"
  >,
): string {
  return `${state.filter ?? ""}|${state.kind ?? "all"}|${state.tag ?? ""}|${
    state.spaceId ?? ""
  }|${Boolean(state.pinnedOnly)}|${Boolean(state.unreadOnly)}`;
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
    urlKey: url ? buildLibraryUrlSyncKey(url) : "local",
  };
}

/** Stable identity for "this view's seed inputs", used to expire persisted rule overrides. */
export function buildLibraryFilterSeedKey(options: LibraryFilterSeedOptions): string {
  return `${options.activeViewId ?? ""}|${options.spaceId ?? options.initialSpaceId ?? ""}`;
}

/** Seed rules are the fallback identity of a view; persisted overrides expire when it changes. */
export function useLibrarySeedRules(seedValues: LibraryFilterSeedValues) {
  const { filterParam, kindFilter, pinnedOnly, spaceFilterId, tagFilter, unreadOnly } = seedValues;
  return useMemo<readonly ActiveFilterRule[]>(() => {
    const decoded = decodeLibraryFilterRules(filterParam);
    if (decoded.length > 0) {
      if (
        spaceFilterId &&
        !decoded.some((rule) => rule.dimensionId === LIBRARY_RULE_SPACE)
      ) {
        return [
          { dimensionId: LIBRARY_RULE_SPACE, operator: "is", values: [spaceFilterId] },
          ...decoded,
        ];
      }
      return decoded;
    }
    return buildLibrarySeedRules({ kindFilter, tagFilter, spaceFilterId, pinnedOnly, unreadOnly });
  }, [filterParam, kindFilter, pinnedOnly, spaceFilterId, tagFilter, unreadOnly]);
}

function resolveSessionStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.sessionStorage : undefined;
}

function readPersistedRules(): readonly ActiveFilterRule[] {
  return decodeLibraryFilterRules(
    readStorageString(resolveSessionStorage(), LIBRARY_RULES_STORAGE_KEY),
  );
}

export function persistLibraryFilterRules(rules: readonly ActiveFilterRule[]): void {
  const storage = resolveSessionStorage();
  if (!storage) return;
  if (rules.length === 0) {
    removeStorageKey(storage, LIBRARY_RULES_STORAGE_KEY);
    return;
  }
  writeStorageString(storage, LIBRARY_RULES_STORAGE_KEY, serializeFilterRules(rules));
}

export function useLibraryRuleState(seedRules: readonly ActiveFilterRule[], seedKey: string) {
  const [override, setOverride] = useState<RuleOverrideState | null>(() => {
    const persisted = readPersistedRules();
    return persisted.length > 0 ? { seed: seedKey, rules: persisted } : null;
  });
  const rules = override && override.seed === seedKey ? override.rules : seedRules;
  return { rules, setOverride };
}

/**
 * Adopts genuine external URL changes (sidebar `?kind=clip`, deep links) without clobbering
 * multi-select / exclusion rules that legacy scalar params cannot express, and without undoing an
 * intentional local change while the router is still catching up.
 *
 * Returns `markLocalChange`, which a local commit must call so the stale router echo is ignored.
 */
export function useLibraryFilterUrlSync(params: {
  readonly isUrlSearchControlled: boolean;
  readonly urlKey: string;
  readonly derivedKey: string;
  readonly setOverride: (next: RuleOverrideState | null) => void;
}): () => void {
  const { isUrlSearchControlled, urlKey, derivedKey, setOverride } = params;
  const pendingLocalChangeRef = useRef(false);
  const prevUrlKeyRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isUrlSearchControlled) return;
    const urlChanged = prevUrlKeyRef.current !== null && prevUrlKeyRef.current !== urlKey;
    prevUrlKeyRef.current = urlKey;
    if (derivedKey === urlKey) {
      pendingLocalChangeRef.current = false;
      return;
    }
    if (pendingLocalChangeRef.current && !urlChanged) return;
    pendingLocalChangeRef.current = false;
    setOverride(null);
  }, [derivedKey, isUrlSearchControlled, setOverride, urlKey]);

  return useCallback(() => {
    pendingLocalChangeRef.current = true;
  }, []);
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
