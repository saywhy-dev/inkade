import { computeMentionDateCandidates } from "../core/triggers/trigger-date-items.ts";
import { detectEditorTrigger } from "../core/triggers/trigger-detection.ts";
import type { MentionDateCandidate, SlashCommandItem } from "./types.ts";

import { normalizeExternalUrl, normalizeImageUrl } from "../core/url-utils.ts";
import { sanitizeSerializedMarkdown, unescapeTemplateMustaches } from "../markdown/code-mask.ts";

export {
  computeMentionDateCandidates,
  detectEditorTrigger,
  normalizeExternalUrl,
  normalizeImageUrl,
  sanitizeSerializedMarkdown,
  unescapeTemplateMustaches,
  type MentionDateCandidate,
};

/**
 * Ranks a slash command candidate against a query so exact IDs and ID prefixes
 * (e.g. `/col` -> `columns`) consistently outrank coincidental keyword substrings
 * (e.g. `toggle` containing keyword `collapse`). Returns `-1` when excluded.
 */
export function scoreSlashCommand(
  item: Pick<SlashCommandItem, "id" | "label" | "description" | "keywords" | "shortcut">,
  rawQuery: string,
): number {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return 1;

  const idLower = item.id.toLowerCase();
  const labelLower = item.label.toLowerCase();
  const descLower = item.description.toLowerCase();
  const keywordsLower = item.keywords.toLowerCase();
  const keywordTokens = keywordsLower.split(/\s+/).filter(Boolean);
  const shortcutLower = (item.shortcut ?? "").toLowerCase();

  let score = -1;
  if (idLower === q || (shortcutLower && shortcutLower === q)) {
    score = 120;
  } else if (idLower.startsWith(q)) {
    score = 95;
  } else if (labelLower.startsWith(q)) {
    score = 80;
  } else if (keywordTokens.some((tok) => tok === q)) {
    score = 75;
  } else if (keywordTokens.some((tok) => tok.startsWith(q))) {
    score = 55;
  } else if (idLower.includes(q)) {
    score = 45;
  } else if (labelLower.includes(q)) {
    score = 40;
  } else if (keywordsLower.includes(q)) {
    score = 25;
  } else if (descLower.includes(q)) {
    score = 10;
  }

  return score;
}
