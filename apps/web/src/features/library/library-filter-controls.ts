import type { DocumentKind, SpaceId } from "@inkade/core";
import { useCallback } from "react";
import type { ActiveFilterRule } from "../shell/unified-filter-logic.ts";
import {
  removeCanonicalFilterRule,
  toActiveFilterRules,
  upsertCanonicalFilterRule,
  type ViewFilterController,
} from "../shell/use-view-filter-controller.ts";
import { buildLibraryResetUrlPatch } from "./library-filter-persistence.ts";
import {
  encodeLibraryFilterParam,
  LIBRARY_RULE_KIND,
  LIBRARY_RULE_TAG,
} from "./library-filter-rules.ts";
import type { LibraryViewUrlState } from "./types.ts";

interface LibraryRuleControlsParams {
  readonly controller: ViewFilterController;
  readonly spaceId: SpaceId | undefined;
  readonly isUrlSearchControlled: boolean;
  readonly onUrlStateChange: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly commitSearchText: (next: string) => void;
  readonly resetDebouncedSearch: () => void;
  readonly openLibrary: () => void;
}

/**
 * Delegates all Library filter mutations onto the single-source `useViewFilterController`.
 */
export function useLibraryRuleControls(params: LibraryRuleControlsParams) {
  const {
    controller,
    spaceId,
    isUrlSearchControlled,
    onUrlStateChange,
    commitSearchText,
    resetDebouncedSearch,
    openLibrary,
  } = params;

  const setFilterRules = useCallback(
    (next: readonly ActiveFilterRule[]) => {
      controller.replaceRules(next);
    },
    [controller],
  );

  const setKindFilter = useCallback(
    (next: "all" | DocumentKind) => {
      const nextRules =
        next === "all"
          ? removeCanonicalFilterRule(controller.rules, LIBRARY_RULE_KIND)
          : upsertCanonicalFilterRule(controller.rules, {
              dimId: LIBRARY_RULE_KIND,
              operator: "is",
              values: [next],
            });
      controller.replaceRules(nextRules);
    },
    [controller],
  );

  const setTagFilter = useCallback(
    (next: string | null) => {
      const nextRules = next
        ? upsertCanonicalFilterRule(controller.rules, {
            dimId: LIBRARY_RULE_TAG,
            operator: "is",
            values: [next],
          })
        : removeCanonicalFilterRule(controller.rules, LIBRARY_RULE_TAG);
      controller.replaceRules(nextRules, { syncUrl: false });
      const activeNext = toActiveFilterRules(nextRules);
      onUrlStateChange?.({
        tag: next ?? undefined,
        filter: activeNext.length > 0 ? encodeLibraryFilterParam(nextRules) : undefined,
      });
    },
    [controller, onUrlStateChange],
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
    controller.clearRules({ syncUrl: false });
    resetDebouncedSearch();
    if (onUrlStateChange) onUrlStateChange(buildLibraryResetUrlPatch(spaceId));
    else if (!spaceId) openLibrary();
  }, [
    commitSearchText,
    controller,
    onUrlStateChange,
    openLibrary,
    resetDebouncedSearch,
    spaceId,
  ]);

  return { setFilterRules, setKindFilter, setSearchText, setTagFilter, handleResetFilters };
}
