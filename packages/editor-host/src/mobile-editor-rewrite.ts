import type { DocumentId, OutlineBatchOperation, OutlineNode } from "@inkade/core";

export interface ApplyRewriteMarkdownInput {
  readonly markdown: string;
  readonly originalText: string;
  readonly rewrittenText: string;
  readonly prefixContext?: string | undefined;
  readonly suffixContext?: string | undefined;
}

export type RewriteMatchError =
  | "MATCH_NOT_FOUND"
  | "AMBIGUOUS_MATCH"
  | "VERSION_MISMATCH"
  | "EMPTY_REPLACEMENT";

const REWRITE_REQUEST_VERSION_RE = /^rw_v(\d+)_/;

/**
 * Extracts an optional expected document version encoded in a Bridge v2 `apply_rewrite`
 * `requestId` (`rw_v<version>_...`), preserving strict Bridge wire schema compatibility.
 */
export function parseRewriteRequestExpectedVersion(requestId: string | undefined): number | null {
  if (!requestId) return null;
  const match = REWRITE_REQUEST_VERSION_RE.exec(requestId);
  if (!match?.[1]) return null;
  const parsed = Number.parseInt(match[1], 10);
  return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
}

/**
 * Returns `"VERSION_MISMATCH"` when an explicit `expectedVersion` does not match the live
 * canvas document version; otherwise `null`.
 */
export function checkRewriteExpectedVersion(
  currentVersion: number,
  expectedVersion: number | null | undefined,
): "VERSION_MISMATCH" | null {
  if (expectedVersion === null || expectedVersion === undefined) return null;
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 0) return "VERSION_MISMATCH";
  return currentVersion === expectedVersion ? null : "VERSION_MISMATCH";
}

/**
 * Validates both explicit `expectedVersion` and `rw_v<N>_` prefix encoded in `requestId`
 * against the live canvas document version.
 */
export function validateRewriteExpectedVersions(
  currentVersion: number,
  explicitExpectedVersion: number | undefined,
  requestId: string | undefined,
): { readonly ok: true; readonly expectedVersion: number } | { readonly ok: false; readonly error: "VERSION_MISMATCH" } {
  const explicitError = checkRewriteExpectedVersion(currentVersion, explicitExpectedVersion);
  if (explicitError) return { ok: false, error: explicitError };
  const requestExpectedVersion = parseRewriteRequestExpectedVersion(requestId);
  const requestError = checkRewriteExpectedVersion(currentVersion, requestExpectedVersion);
  if (requestError) return { ok: false, error: requestError };
  return {
    ok: true,
    expectedVersion: explicitExpectedVersion ?? requestExpectedVersion ?? currentVersion,
  };
}

export interface ApplyRewriteMarkdownResult {
  readonly applied: boolean;
  readonly nextMarkdown: string;
  readonly error?: RewriteMatchError | undefined;
}

type MatchRange = readonly [start: number, end: number];

type UniqueMatchLookup =
  | { readonly ok: true; readonly range: MatchRange }
  | { readonly ok: false; readonly error: RewriteMatchError };

function findUniqueMatchIndex(haystack: string, pattern: string): number | "AMBIGUOUS_MATCH" | null {
  if (!pattern) return null;
  const first = haystack.indexOf(pattern, 0);
  if (first < 0) return null;
  const second = haystack.indexOf(pattern, first + Math.max(1, pattern.length));
  if (second >= 0) return "AMBIGUOUS_MATCH";
  return first;
}

function findUniquePatternMatch(
  haystack: string,
  pattern: string,
  needleOffset: number,
  needleLength: number,
): UniqueMatchLookup | null {
  const match = findUniqueMatchIndex(haystack, pattern);
  if (match === null) return null;
  if (match === "AMBIGUOUS_MATCH") return { ok: false, error: "AMBIGUOUS_MATCH" };
  const start = match + needleOffset;
  return { ok: true, range: [start, start + needleLength] };
}

function findUniqueMatchRange(
  haystack: string,
  needle: string,
  prefixContext?: string,
  suffixContext?: string,
): UniqueMatchLookup {
  if (!needle) return { ok: false, error: "MATCH_NOT_FOUND" };

  if (prefixContext && suffixContext) {
    const res = findUniquePatternMatch(
      haystack,
      `${prefixContext}${needle}${suffixContext}`,
      prefixContext.length,
      needle.length,
    );
    if (res) return res;
  }

  if (prefixContext) {
    const res = findUniquePatternMatch(
      haystack,
      `${prefixContext}${needle}`,
      prefixContext.length,
      needle.length,
    );
    if (res) return res;
  }

  if (suffixContext) {
    const res = findUniquePatternMatch(
      haystack,
      `${needle}${suffixContext}`,
      0,
      needle.length,
    );
    if (res) return res;
  }

  const direct = findUniquePatternMatch(haystack, needle, 0, needle.length);
  if (direct) return direct;

  const trimmed = needle.trim();
  if (trimmed && trimmed !== needle) {
    const trimmedMatch = findUniquePatternMatch(haystack, trimmed, 0, trimmed.length);
    if (trimmedMatch) return trimmedMatch;
  }

  return { ok: false, error: "MATCH_NOT_FOUND" };
}

export function applyRewriteToMarkdown(
  input: ApplyRewriteMarkdownInput,
): ApplyRewriteMarkdownResult {
  if (input.rewrittenText.trim().length === 0) {
    return { applied: false, nextMarkdown: input.markdown, error: "EMPTY_REPLACEMENT" };
  }
  const lookup = findUniqueMatchRange(
    input.markdown,
    input.originalText,
    input.prefixContext,
    input.suffixContext,
  );
  if (!lookup.ok) {
    return { applied: false, nextMarkdown: input.markdown, error: lookup.error };
  }
  const [start, end] = lookup.range;
  const nextMarkdown =
    input.markdown.slice(0, start) + input.rewrittenText + input.markdown.slice(end);
  return { applied: true, nextMarkdown };
}

export function applyRewriteToOutlineNodes(input: {
  readonly documentId: DocumentId;
  readonly nodes: readonly OutlineNode[];
  readonly originalText: string;
  readonly rewrittenText: string;
  readonly prefixContext?: string | undefined;
  readonly suffixContext?: string | undefined;
}): {
  readonly applied: boolean;
  readonly operations: readonly OutlineBatchOperation[];
  readonly error?: RewriteMatchError | undefined;
} {
  if (input.rewrittenText.trim().length === 0) {
    return { applied: false, operations: [], error: "EMPTY_REPLACEMENT" };
  }
  const matches: Array<{ readonly nodeId: OutlineNode["id"]; readonly nextMarkdown: string }> = [];
  for (const node of input.nodes) {
    if (node.deletedAt !== null) continue;
    const match = applyRewriteToMarkdown({
      markdown: node.contentMarkdown,
      originalText: input.originalText,
      rewrittenText: input.rewrittenText,
      prefixContext: input.prefixContext,
      suffixContext: input.suffixContext,
    });
    if (match.error === "AMBIGUOUS_MATCH") {
      return { applied: false, operations: [], error: "AMBIGUOUS_MATCH" };
    }
    if (match.applied) {
      matches.push({ nodeId: node.id, nextMarkdown: match.nextMarkdown });
      if (matches.length > 1) {
        return { applied: false, operations: [], error: "AMBIGUOUS_MATCH" };
      }
    }
  }
  const uniqueMatch = matches[0];
  if (!uniqueMatch) {
    return { applied: false, operations: [], error: "MATCH_NOT_FOUND" };
  }
  return {
    applied: true,
    operations: [
      {
        op: "update",
        nodeId: uniqueMatch.nodeId,
        contentMarkdown: uniqueMatch.nextMarkdown,
      },
    ],
  };
}
