import { formatPatch, structuredPatch } from "diff";
import { truncateText } from "./text.ts";
import type { DiffPreview, RevisionDiffHunk, RevisionDiffResult } from "./types/index.ts";

/**
 * Computes line-level Myers diff, addition/deletion stats, and unified patch between two revisions.
 */
export function computeRevisionDiff(
  oldMarkdown: string,
  newMarkdown: string,
  options?: { readonly filename?: string | undefined; readonly context?: number | undefined },
): RevisionDiffResult {
  const filename = options?.filename ?? "document.md";
  const patch = structuredPatch(
    filename,
    filename,
    oldMarkdown,
    newMarkdown,
    undefined,
    undefined,
    { context: options?.context ?? 3 },
  );

  let additions = 0;
  let deletions = 0;

  const hunks: RevisionDiffHunk[] = patch.hunks.map((hunk) => {
    for (const line of hunk.lines) {
      if (line.startsWith("+")) additions++;
      else if (line.startsWith("-")) deletions++;
    }
    return {
      oldStart: hunk.oldStart,
      oldLines: hunk.oldLines,
      newStart: hunk.newStart,
      newLines: hunk.newLines,
      lines: [...hunk.lines],
    };
  });

  const unifiedPatch = formatPatch(patch);

  return {
    additions,
    deletions,
    hunks,
    unifiedPatch,
  };
}

const COMPACT_DIFF_FULL_MYERS_MAX_CHARS = 64 * 1024;

function buildFastLargeDiffPreview(
  oldMarkdown: string,
  newMarkdown: string,
  maxSnippetLength: number,
): DiffPreview {
  if (oldMarkdown === newMarkdown) {
    return {
      oldSnippet: truncateText(oldMarkdown.trim(), maxSnippetLength),
      newSnippet: truncateText(newMarkdown.trim(), maxSnippetLength),
    };
  }
  const minLen = Math.min(oldMarkdown.length, newMarkdown.length);
  let start = 0;
  while (start < minLen && oldMarkdown.charCodeAt(start) === newMarkdown.charCodeAt(start)) {
    start += 1;
  }
  let oldEnd = oldMarkdown.length;
  let newEnd = newMarkdown.length;
  while (
    oldEnd > start &&
    newEnd > start &&
    oldMarkdown.charCodeAt(oldEnd - 1) === newMarkdown.charCodeAt(newEnd - 1)
  ) {
    oldEnd -= 1;
    newEnd -= 1;
  }
  const oldLineStart = start > 0 ? oldMarkdown.lastIndexOf("\n", start - 1) + 1 : 0;
  const newLineStart = start > 0 ? newMarkdown.lastIndexOf("\n", start - 1) + 1 : 0;
  const oldNl = oldMarkdown.indexOf("\n", oldEnd);
  const newNl = newMarkdown.indexOf("\n", newEnd);
  const oldLineEnd = oldNl >= 0 ? oldNl : oldMarkdown.length;
  const newLineEnd = newNl >= 0 ? newNl : newMarkdown.length;
  const sliceCap = Math.max(maxSnippetLength * 2, 512);
  const oldSliceEnd = Math.min(oldLineEnd, oldLineStart + sliceCap);
  const newSliceEnd = Math.min(newLineEnd, newLineStart + sliceCap);
  const oldRaw = oldMarkdown.slice(oldLineStart, oldSliceEnd);
  const newRaw = newMarkdown.slice(newLineStart, newSliceEnd);
  return {
    oldSnippet: truncateText((oldRaw.length > 0 ? oldRaw : oldMarkdown).trim(), maxSnippetLength),
    newSnippet: truncateText((newRaw.length > 0 ? newRaw : newMarkdown).trim(), maxSnippetLength),
  };
}

/**
 * Extracts compact old/new changed snippets for ledger diff previews.
 */
export function buildCompactDiffPreview(
  oldMarkdown: string,
  newMarkdown: string,
  maxSnippetLength = 240,
): DiffPreview {
  if (oldMarkdown.length + newMarkdown.length > COMPACT_DIFF_FULL_MYERS_MAX_CHARS) {
    return buildFastLargeDiffPreview(oldMarkdown, newMarkdown, maxSnippetLength);
  }
  const diff = computeRevisionDiff(oldMarkdown, newMarkdown, { context: 1 });
  const removed: string[] = [];
  const added: string[] = [];

  for (const hunk of diff.hunks) {
    for (const line of hunk.lines) {
      if (line.startsWith("-") && !line.startsWith("---")) {
        removed.push(line.slice(1));
      } else if (line.startsWith("+") && !line.startsWith("+++")) {
        added.push(line.slice(1));
      }
    }
  }

  const oldRaw = removed.length > 0 ? removed.join("\n") : oldMarkdown;
  const newRaw = added.length > 0 ? added.join("\n") : newMarkdown;

  return {
    oldSnippet: truncateText(oldRaw.trim(), maxSnippetLength),
    newSnippet: truncateText(newRaw.trim(), maxSnippetLength),
  };
}
