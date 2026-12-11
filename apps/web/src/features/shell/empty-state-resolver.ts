/**
 * Single source of truth for "is this list empty because there is genuinely no data,
 * or because the active filters / query exclude everything?" (RC-5, L2-03).
 *
 * Master lists used to answer this question by hand, which produced two contradictory
 * empty states side by side and a dead "Reset filters" button on a truly empty queue.
 * Ask this resolver instead:
 *
 * ```ts
 * const emptyKind = resolveEmptyKind({ hasData, hasFilters, hasQuery });
 * if (emptyKind === "none") return <List />;
 * return emptyKind === "empty-filter" ? <NoMatch onReset={reset} /> : <FirstRun />;
 * ```
 *
 * Deliberately zero business coupling: no SDK, no domain types, no i18n — the caller
 * owns the copy so Web, Desktop, and Mobile can each phrase it for their surface.
 */
export type EmptyKind = "none" | "empty-data" | "empty-filter";

export interface EmptyStateSignals {
  /** The unfiltered collection has at least one item (server or cache backed). */
  readonly hasData: boolean;
  /** Any facet chip, space scope chip, or segmented filter is narrowing the list. */
  readonly hasFilters: boolean;
  /** A free-text search query is narrowing the list. */
  readonly hasQuery: boolean;
}

/**
 * `none` — render the list.
 * `empty-data` — first-run copy, never a "reset filters" affordance.
 * `empty-filter` — "nothing matches" copy plus a way back out.
 */
export function resolveEmptyKind({
  hasData,
  hasFilters,
  hasQuery,
}: EmptyStateSignals): EmptyKind {
  if (hasData) return "none";
  return hasFilters || hasQuery ? "empty-filter" : "empty-data";
}

/**
 * True only when clearing filters/query can actually bring rows back, so a view never
 * renders a reset button that cannot change the outcome.
 */
export function canResetEmptyKind(kind: EmptyKind): boolean {
  return kind === "empty-filter";
}
