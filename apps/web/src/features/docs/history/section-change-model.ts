import {
  buildInlineReviewModel,
  type SuggestionHunk,
} from "@inkade/core";

export interface SectionHeading {
  readonly level: 1 | 2 | 3;
  readonly title: string;
  readonly line: number;
}

export interface SectionChangeStat {
  readonly key: string;
  readonly heading: string;
  readonly level: number;
  readonly line: number;
  readonly additions: number;
  readonly deletions: number;
  readonly hunkIds: readonly string[];
}

const HEADING_RE = /^(#{1,3})\s+(.+?)\s*#*$/;

/**
 * Parses H1–H3 headings from a Markdown snapshot. Fenced code blocks are ignored so `#` inside a
 * code sample never becomes a section boundary.
 */
export function parseSectionHeadings(markdown: string): readonly SectionHeading[] {
  const headings: SectionHeading[] = [];
  let inFence = false;
  const lines = markdown.split("\n");
  for (let idx = 0; idx < lines.length; idx += 1) {
    const line = lines[idx] ?? "";
    if (/^\s*(```|~~~)/.test(line)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const match = HEADING_RE.exec(line);
    if (!match) continue;
    const hashes = match[1];
    const title = (match[2] ?? "").trim();
    if (!hashes || !title) continue;
    headings.push({ level: hashes.length as 1 | 2 | 3, title, line: idx + 1 });
  }
  return headings;
}

function countLineChanges(hunk: SuggestionHunk): { additions: number; deletions: number } {
  const additions =
    hunk.newLineCount !== undefined
      ? hunk.newLineCount
      : hunk.newText.length > 0
        ? hunk.newText.split("\n").length
        : 0;
  const deletions =
    hunk.oldLineCount !== undefined
      ? hunk.oldLineCount
      : hunk.oldText.length > 0
        ? hunk.oldText.split("\n").length
        : 0;
  return { additions, deletions };
}

function nearestHeadingLine(headings: readonly SectionHeading[], hunkLine: number): SectionHeading | null {
  let best: SectionHeading | null = null;
  for (const heading of headings) {
    if (heading.line <= hunkLine) best = heading;
    else break;
  }
  return best;
}

/**
 * Groups diff hunks by their enclosing H1–H3 section and sums `+N / -M` per section. A hunk before
 * the first heading is grouped under a synthetic "document" preamble section.
 */
export function buildSectionChangeStats(
  oldMarkdown: string,
  newMarkdown: string,
): {
  readonly headings: readonly SectionHeading[];
  readonly stats: readonly SectionChangeStat[];
  readonly hunks: readonly SuggestionHunk[];
} {
  const headings = parseSectionHeadings(newMarkdown);
  const { hunks } = buildInlineReviewModel(oldMarkdown, newMarkdown);
  const grouped = new Map<string, SectionChangeStat>();

  const ensureStat = (heading: SectionHeading | null): SectionChangeStat => {
    const key = heading ? `${heading.level}:${heading.line}:${heading.title}` : "preamble";
    const existing = grouped.get(key);
    if (existing) return existing;
    const created: SectionChangeStat = {
      additions: 0,
      deletions: 0,
      heading: heading?.title ?? "",
      hunkIds: [],
      key,
      level: heading?.level ?? 0,
      line: heading?.line ?? 0,
    };
    grouped.set(key, created);
    return created;
  };

  for (const hunk of hunks) {
    const heading = nearestHeadingLine(headings, hunk.newStartLine);
    const stat = ensureStat(heading);
    const changes = countLineChanges(hunk);
    grouped.set(stat.key, {
      ...stat,
      additions: stat.additions + changes.additions,
      deletions: stat.deletions + changes.deletions,
      hunkIds: [...stat.hunkIds, hunk.id],
    });
  }

  const stats = [...grouped.values()].sort((a, b) => a.line - b.line);
  return { headings, hunks, stats };
}

/** Locates the array index of a hunk by id, or -1 when absent. */
export function findHunkIndex(hunks: readonly SuggestionHunk[], hunkId: string): number {
  return hunks.findIndex((hunk) => hunk.id === hunkId);
}
