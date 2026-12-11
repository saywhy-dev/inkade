import type { DocumentKind, SpaceId } from "@inkade/core";
import { useCallback } from "react";
import { type ActiveFilterRule, serializeFilterRules } from "../shell/unified-filter-logic.ts";
import {
  LIBRARY_RULE_KIND,
  LIBRARY_RULE_TAG,
} from "./library-filter-rules.ts";
import {
  buildLibraryResetUrlPatch,
  buildLibraryRuleUrlPatch,
  persistLibraryFilterRules,
  type RuleOverrideState,
} from "./library-filter-persistence.ts";
import type { LibraryViewUrlState } from "./types.ts";

interface LibraryRuleControlsParams {
  readonly rules: readonly ActiveFilterRule[];
  readonly seedKey: string;
  readonly spaceId: SpaceId | undefined;
  readonly isUrlSearchControlled: boolean;
  readonly onUrlStateChange: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly setOverride: (next: RuleOverrideState | null) => void;
  readonly markLocalChange: () => void;
  readonly commitSearchText: (next: string) => void;
  readonly resetDebouncedSearch: () => void;
  readonly openLibrary: () => void;
}

function withScalarRule(
  rules: readonly ActiveFilterRule[],
  dimensionId: string,
  value: string | null,
): readonly ActiveFilterRule[] {
  const withoutDimension = rules.filter((rule) => rule.dimensionId !== dimensionId);
  if (!value) return withoutDimension;
  return [...withoutDimension, { dimensionId, operator: "is", values: [value] }];
}

/**
 * Every filter mutation shares one commit path: replace the local rule override, persist it for the
 * session, then tell the router that the upcoming URL echo is our own.
 */
export function useLibraryRuleControls(params: LibraryRuleControlsParams) {
  const {
    rules,
    seedKey,
    spaceId,
    isUrlSearchControlled,
    onUrlStateChange,
    setOverride,
    markLocalChange,
    commitSearchText,
    resetDebouncedSearch,
    openLibrary,
  } = params;

  const commitRules = useCallback(
    (next: readonly ActiveFilterRule[]) => {
      setOverride({ seed: seedKey, rules: next });
      persistLibraryFilterRules(next);
      markLocalChange();
    },
    [markLocalChange, seedKey, setOverride],
  );

  const setFilterRules = useCallback(
    (next: readonly ActiveFilterRule[]) => {
      commitRules(next);
      if (isUrlSearchControlled) onUrlStateChange?.(buildLibraryRuleUrlPatch(next));
    },
    [commitRules, isUrlSearchControlled, onUrlStateChange],
  );

  const setKindFilter = useCallback(
    (next: "all" | DocumentKind) => {
      const nextRules = withScalarRule(rules, LIBRARY_RULE_KIND, next === "all" ? null : next);
      commitRules(nextRules);
      if (isUrlSearchControlled) {
        onUrlStateChange?.({
          kind: next === "all" ? undefined : next,
          filter: nextRules.length > 0 ? serializeFilterRules(nextRules) : undefined,
        });
      }
    },
    [commitRules, isUrlSearchControlled, onUrlStateChange, rules],
  );

  const setTagFilter = useCallback(
    (next: string | null) => {
      const nextRules = withScalarRule(rules, LIBRARY_RULE_TAG, next);
      commitRules(nextRules);
      onUrlStateChange?.({
        tag: next ?? undefined,
        filter: nextRules.length > 0 ? serializeFilterRules(nextRules) : undefined,
      });
    },
    [commitRules, onUrlStateChange, rules],
  );

  const setSearchText = useCallback(
    (next: string) => {
      commitSearchText(next);
      if (isUrlSearchControlled) onUrlStateChange?.({ q: next.length > 0 ? next : undefined });
    },
    [commitSearchText, isUrlSearchControlled, onUrlStateChange],
  );

  const handleResetFilters = useCallback((): void => {
    commitSearchText("");
    commitRules([]);
    resetDebouncedSearch();
    if (onUrlStateChange) onUrlStateChange(buildLibraryResetUrlPatch(spaceId));
    else if (!spaceId) openLibrary();
  }, [
    commitRules,
    commitSearchText,
    onUrlStateChange,
    openLibrary,
    resetDebouncedSearch,
    spaceId,
  ]);

  return { setFilterRules, setKindFilter, setSearchText, setTagFilter, handleResetFilters };
}
