import {
  buildInlineReviewModel,
  computeLineAwareDiffTokens,
  computeRevisionDiff,
  type AdeThreadBinding,
  type InlineTokenDiff,
  type RevisionDiffHunk,
  type SuggestionHunk,
} from "@inkade/core";

export interface ThreadDiffPair {
  readonly oldText: string;
  readonly newText: string;
}

export type ThreadDiffLineKind = "context" | "delete" | "insert";

export interface ThreadDiffLine {
  readonly kind: ThreadDiffLineKind;
  readonly prefix: " " | "-" | "+";
  readonly text: string;
  readonly oldLineNumber: number | null;
  readonly newLineNumber: number | null;
}

export interface ThreadDiffViewModel {
  readonly oldText: string;
  readonly newText: string;
  readonly tokens: readonly InlineTokenDiff[];
  readonly lines: readonly ThreadDiffLine[];
  readonly hunks: readonly SuggestionHunk[];
  readonly additions: number;
  readonly deletions: number;
}

/** Parses a fenced `diff` / `patch` block inside a summary into `{ oldText, newText }`. */
export function parseUnifiedDiffFence(summary: string): ThreadDiffPair | null {
  const match = /```(?:diff|patch)\s*\n([\s\S]*?)```/i.exec(summary);
  if (!match?.[1]) return null;
  const lines = match[1].replace(/\r\n/g, "\n").split("\n");
  const oldLines: string[] = [];
  const newLines: string[] = [];
  let hasChange = false;

  for (const line of lines) {
    if (line.startsWith("---") || line.startsWith("+++") || line.startsWith("@@")) continue;
    if (line.startsWith("-")) {
      oldLines.push(line.slice(1));
      hasChange = true;
    } else if (line.startsWith("+")) {
      newLines.push(line.slice(1));
      hasChange = true;
    } else if (line.startsWith(" ")) {
      const text = line.slice(1);
      oldLines.push(text);
      newLines.push(text);
    } else if (line.length > 0) {
      oldLines.push(line);
      newLines.push(line);
    }
  }

  return hasChange ? { oldText: oldLines.join("\n"), newText: newLines.join("\n") } : null;
}

/** Strips fenced `diff` / `patch` code blocks from a thread summary so diff previews never duplicate. */
export function stripDiffCodeFences(summary: string): string {
  return summary
    .replace(/```(?:diff|patch)[ \t]*\r?\n[\s\S]*?```/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function normalizeDiffInput(raw: string): string {
  if (raw.length === 0) return "";
  const lf = raw.replace(/\r\n/g, "\n");
  return lf.endsWith("\n") ? lf : `${lf}\n`;
}

/**
 * Computes clean line-by-line unified diff rows (`-`, `+`, ` `) using `@inkade/core`'s
 * `computeRevisionDiff` (Myers diff), eliminating duplicate LCS diff logic.
 */
/** Maps already-computed unified diff hunks into display rows without re-diffing body text. */
export function buildUnifiedDiffLinesFromHunks(
  hunks: readonly RevisionDiffHunk[],
): readonly ThreadDiffLine[] {
  const result: ThreadDiffLine[] = [];
  for (const hunk of hunks) {
    let oldNum = Math.max(1, hunk.oldStart);
    let newNum = Math.max(1, hunk.newStart);
    for (const rawLine of hunk.lines) {
      if (rawLine.startsWith("\\")) continue;
      if (rawLine.startsWith("-")) {
        result.push({
          kind: "delete",
          prefix: "-",
          text: rawLine.slice(1),
          oldLineNumber: oldNum,
          newLineNumber: null,
        });
        oldNum += 1;
      } else if (rawLine.startsWith("+")) {
        result.push({
          kind: "insert",
          prefix: "+",
          text: rawLine.slice(1),
          oldLineNumber: null,
          newLineNumber: newNum,
        });
        newNum += 1;
      } else {
        result.push({
          kind: "context",
          prefix: " ",
          text: rawLine.startsWith(" ") ? rawLine.slice(1) : rawLine,
          oldLineNumber: oldNum,
          newLineNumber: newNum,
        });
        oldNum += 1;
        newNum += 1;
      }
    }
  }
  return result;
}

/**
 * Computes clean line-by-line unified diff rows (`-`, `+`, ` `) using `@inkade/core`'s
 * `computeRevisionDiff` (Myers diff), eliminating duplicate LCS diff logic.
 */
export function buildUnifiedDiffLines(
  oldText: string,
  newText: string,
): readonly ThreadDiffLine[] {
  const normOld = normalizeDiffInput(oldText);
  const normNew = normalizeDiffInput(newText);
  if (normOld.length === 0 && normNew.length === 0) return [];

  const diff = computeRevisionDiff(normOld, normNew, { context: 1_000_000 });
  if (diff.hunks.length === 0) {
    return normOld
      .slice(0, -1)
      .split("\n")
      .map((text, idx) => ({
        kind: "context" as const,
        prefix: " " as const,
        text,
        oldLineNumber: idx + 1,
        newLineNumber: idx + 1,
      }));
  }

  return buildUnifiedDiffLinesFromHunks(diff.hunks);
}

/** Reconstructs clean line-by-line unified diff rows from inline diff tokens. */
export function buildUnifiedDiffLinesFromTokens(
  tokens: readonly InlineTokenDiff[],
): readonly ThreadDiffLine[] {
  let oldBuf = "";
  let newBuf = "";
  for (const tok of tokens) {
    if (tok.kind === "delete") {
      oldBuf += tok.text;
    } else if (tok.kind === "insert") {
      newBuf += tok.text;
    } else {
      oldBuf += tok.text;
      newBuf += tok.text;
    }
  }
  return buildUnifiedDiffLines(oldBuf, newBuf);
}

/** Extracts a diff pair from either `binding.pendingApproval.diffPreview` or an embedded diff fence. */
function extractDiffPairFromBinding(binding: AdeThreadBinding): ThreadDiffPair | null {
  const preview = binding.pendingApproval?.diffPreview;
  if (preview && (preview.oldSnippet.length > 0 || preview.newSnippet.length > 0)) {
    return { oldText: preview.oldSnippet, newText: preview.newSnippet };
  }
  return binding.lastSummary ? parseUnifiedDiffFence(binding.lastSummary) : null;
}

/** Computes native line-based diff rows, tokens, and inline review hunks via `@inkade/core`'s diff engine. */
export function buildThreadDiffViewModel(binding: AdeThreadBinding): ThreadDiffViewModel | null {
  const pair = extractDiffPairFromBinding(binding);
  if (!pair) return null;

  const tokens = computeLineAwareDiffTokens(pair.oldText, pair.newText);
  const lines = buildUnifiedDiffLines(pair.oldText, pair.newText);
  const review = buildInlineReviewModel(pair.oldText, pair.newText);

  let additions = 0;
  let deletions = 0;
  for (const line of lines) {
    if (line.kind === "insert") additions += 1;
    if (line.kind === "delete") deletions += 1;
  }

  return {
    oldText: pair.oldText,
    newText: pair.newText,
    tokens,
    lines,
    hunks: review.hunks,
    additions,
    deletions,
  };
}
