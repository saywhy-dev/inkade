import type { DocumentKind, SpaceId } from "@inkade/core";
import { useCallback } from "react";
import {
  encodeViewFilterParam,
  replaceSingleCanonicalRule,
  type ViewFilterController,
} from "../shell/use-view-filter-controller.ts";
import { LIBRARY_RULE_KIND, LIBRARY_RULE_TAG } from "./library-filter-rules.ts";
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

  const setKindFilter = useCallback(
    (next: "all" | DocumentKind) => {
      controller.replaceRules(
        replaceSingleCanonicalRule(controller.rules, LIBRARY_RULE_KIND, next === "all" ? null : next),
      );
    },
    [controller],
  );

  const setTagFilter = useCallback(
    (next: string | null) => {
      const nextRules = replaceSingleCanonicalRule(controller.rules, LIBRARY_RULE_TAG, next);
      controller.replaceRules(nextRules, { syncUrl: false });
      onUrlStateChange?.({
        tag: next ?? undefined,
        filter: encodeViewFilterParam(nextRules),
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
    if (onUrlStateChange) {
      onUrlStateChange({
        filter: undefined,
        kind: undefined,
        q: undefined,
        tag: undefined,
        pinnedOnly: undefined,
        unreadOnly: undefined,
        viewId: undefined,
        ...(!spaceId ? { spaceId: undefined } : {}),
      });
    } else if (!spaceId) {
      openLibrary();
    }
  }, [
    commitSearchText,
    controller,
    onUrlStateChange,
    openLibrary,
    resetDebouncedSearch,
    spaceId,
  ]);

  return {
    setFilterRules: controller.replaceRules,
    setKindFilter,
    setSearchText,
    setTagFilter,
    handleResetFilters,
  };
}
