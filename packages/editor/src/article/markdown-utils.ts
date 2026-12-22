import {
  detectEditorTrigger,
  sanitizeSerializedMarkdown,
  unescapeTemplateMustaches,
} from "@inkade/core/pure";
import { scoreCommandMatch } from "../core/triggers/command-match.ts";
import { computeMentionDateCandidates } from "../core/triggers/trigger-date-items.ts";
import type { MentionDateCandidate, SlashCommandItem } from "./types.ts";

import { normalizeExternalUrl, normalizeImageUrl } from "../core/url-utils.ts";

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
  return scoreCommandMatch(item, rawQuery);
}
