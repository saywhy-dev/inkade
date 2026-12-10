import { type DocumentId, type DocumentSummary, normalizeTagKey, stripTagPrefix } from "@inkade/core";

/** Pure tag governance logic (no React, no IO) shared by the dialog and its unit tests. */

export type TagGovernanceMode = "rename" | "merge" | "clear";

export interface TagRewriteInput {
  readonly mode: TagGovernanceMode;
  readonly sourceTag: string;
  readonly nextTag?: string | undefined;
}

export interface TagRewritePlanStep {
  readonly documentId: DocumentId;
  readonly tags: readonly string[];
}

/** Display-facing tag cleanup — shares the core prefix rules so `#tag` and `tag` are one tag. */
export function normalizeTag(raw: string): string {
  return stripTagPrefix(raw);
}

/**
 * Rewrites one document's tag list. `rename`/`merge` replace the source tag (order-preserving,
 * de-duplicated), `clear` removes it. Returns the same array reference when nothing changes so
 * callers can skip no-op writes.
 */
export function rewriteDocumentTags(
  tags: readonly string[],
  input: TagRewriteInput,
): readonly string[] {
  const sourceKey = normalizeTagKey(input.sourceTag);
  if (!sourceKey) return tags;
  const stillHasSource = tags.some((tag) => normalizeTagKey(tag) === sourceKey);
  if (input.mode === "clear") {
    return stillHasSource ? tags.filter((tag) => normalizeTagKey(tag) !== sourceKey) : tags;
  }
  const next = normalizeTag(input.nextTag ?? "");
  if (!next || normalizeTagKey(next) === sourceKey) return tags;
  if (!stillHasSource) return tags;
  const result: string[] = [];
  const seen = new Set<string>();
  for (const tag of tags) {
    const resolved = normalizeTagKey(tag) === sourceKey ? next : tag;
    const key = normalizeTagKey(resolved);
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(normalizeTag(resolved));
  }
  return result;
}

/** Write plan: only documents whose tag list actually changes. */
export function planTagRewrite(
  documents: readonly Pick<DocumentSummary, "id" | "tags">[],
  input: TagRewriteInput,
): readonly TagRewritePlanStep[] {
  const steps: TagRewritePlanStep[] = [];
  for (const doc of documents) {
    const nextTags = rewriteDocumentTags(doc.tags, input);
    if (nextTags === doc.tags) continue;
    steps.push({ documentId: doc.id, tags: nextTags });
  }
  return steps;
}

/** Whether a rewrite is actionable for the given form state. */
export function canApplyTagRewrite(input: TagRewriteInput): boolean {
  const sourceKey = normalizeTagKey(input.sourceTag);
  if (!sourceKey) return false;
  if (input.mode === "clear") return true;
  const next = normalizeTag(input.nextTag ?? "");
  if (!next) return false;
  return normalizeTagKey(next) !== sourceKey;
}
