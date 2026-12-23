export interface CommandMatchInput {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly keywords?: string | undefined;
  readonly shortcut?: string | undefined;
}

export interface ObjectSearchMatchInput {
  readonly title: string;
  readonly slug?: string | undefined;
  readonly tags?: readonly string[] | undefined;
}

/**
 * Shared pure matcher ranking slash commands, drag-handle actions, and date shortcuts across
 * Article and Outline editors:
 * exact ID / shortcut (120) > ID prefix (95) > label prefix (80) > exact keyword/pinyin token (75)
 * > keyword/pinyin prefix (55) > ID substring (45) > label substring (40)
 * > keyword/pinyin substring (25) > description substring (10).
 * Returns `-1` when excluded.
 */
export function scoreCommandMatch(item: CommandMatchInput, rawQuery: string): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 1;

  const idLower = item.id.toLowerCase();
  const labelLower = item.label.toLowerCase();
  const descLower = (item.description ?? "").toLowerCase();
  const keywordsLower = (item.keywords ?? "").toLowerCase();
  const keywordTokens = keywordsLower.split(/\s+/).filter(Boolean);
  const shortcutLower = (item.shortcut ?? "").toLowerCase();

  if (idLower === q || (shortcutLower && shortcutLower === q)) return 120;
  if (idLower.startsWith(q)) return 95;
  if (labelLower.startsWith(q)) return 80;
  if (keywordTokens.some((tok) => tok === q)) return 75;
  if (keywordTokens.some((tok) => tok.startsWith(q))) return 55;
  if (idLower.includes(q)) return 45;
  if (labelLower.includes(q)) return 40;
  if (keywordsLower.includes(q)) return 25;
  if (descLower.includes(q)) return 10;
  return -1;
}

/** Filters and stably sorts command candidates using {@link scoreCommandMatch}. */
export function filterAndSortCommands<T extends CommandMatchInput>(
  items: readonly T[],
  rawQuery: string,
): readonly T[] {
  if (!rawQuery.trim()) return items;
  return items
    .map((item, idx) => ({ item, idx, score: scoreCommandMatch(item, rawQuery) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .map((entry) => entry.item);
}

/**
 * Scores an `@` / `[[` document candidate so exact title and title prefix matches
 * consistently outrank substrings, slugs, and tags. Returns `-1` when excluded.
 */
function scoreObjectSearchMatch(
  item: ObjectSearchMatchInput,
  rawQuery: string,
): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 1;

  const titleLower = item.title.trim().toLowerCase();
  if (titleLower === q) return 120;
  if (titleLower.startsWith(q)) return 95;
  if (titleLower.includes(q)) return 70;

  const slugLower = (item.slug ?? "").trim().toLowerCase();
  if (slugLower) {
    if (slugLower === q) return 60;
    if (slugLower.startsWith(q)) return 50;
    if (slugLower.includes(q)) return 35;
  }

  if (item.tags && item.tags.some((tag) => tag.toLowerCase().includes(q))) {
    return 25;
  }

  return -1;
}

/**
 * Filters out `excludeId`, scores remaining object candidates via {@link scoreObjectSearchMatch},
 * stably sorts by descending score, and truncates to `limit`.
 */
export function rankObjectCandidates<T extends ObjectSearchMatchInput & { readonly id: string }>(
  items: readonly T[],
  rawQuery: string,
  options: {
    readonly excludeId?: string | undefined;
    readonly limit: number;
  },
): readonly T[] {
  const eligible =
    options.excludeId !== undefined
      ? items.filter((item) => item.id !== options.excludeId)
      : items;
  const trimmedQuery = rawQuery.trim();
  if (!trimmedQuery) return eligible.slice(0, options.limit);
  return eligible
    .map((item, idx) => ({ item, idx, score: scoreObjectSearchMatch(item, trimmedQuery) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => b.score - a.score || a.idx - b.idx)
    .slice(0, options.limit)
    .map((entry) => entry.item);
}
