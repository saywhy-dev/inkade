import {
  buildInlineReviewModel,
  computeLineAwareDiffTokens,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type InlineTokenDiff,
  type SuggestionHunk,
} from "@inkade/core";

export const THREAD_FILTER_TABS = ["waiting", "running", "done", "all"] as const;
export type ThreadFilterTab = (typeof THREAD_FILTER_TABS)[number];

export type ThreadStatusLabelKey =
  | "common.statusQueued"
  | "common.statusRunning"
  | "common.statusWaitingInput"
  | "common.statusCompleted"
  | "common.statusFailed"
  | "common.statusArchived";

export type ThreadFilterLabelKey =
  | "mobile.threads.filterWaiting"
  | "mobile.threads.filterRunning"
  | "mobile.threads.filterDone"
  | "mobile.threads.filterAll";

export interface ThreadDiffPair {
  readonly oldText: string;
  readonly newText: string;
}

export interface ThreadDiffViewModel {
  readonly oldText: string;
  readonly newText: string;
  readonly tokens: readonly InlineTokenDiff[];
  readonly hunks: readonly SuggestionHunk[];
  readonly additions: number;
  readonly deletions: number;
}

const STATUS_PRIORITY: Readonly<Record<AdeThreadStatus, number>> = {
  waiting_input: 0,
  running: 1,
  queued: 2,
  failed: 3,
  completed: 4,
  archived: 5,
};

export function resolveThreadStatusLabelKey(status: AdeThreadStatus): ThreadStatusLabelKey {
  switch (status) {
    case "queued":
      return "common.statusQueued";
    case "running":
      return "common.statusRunning";
    case "waiting_input":
      return "common.statusWaitingInput";
    case "completed":
      return "common.statusCompleted";
    case "failed":
      return "common.statusFailed";
    case "archived":
      return "common.statusArchived";
  }
}

export function resolveThreadFilterLabelKey(tab: ThreadFilterTab): ThreadFilterLabelKey {
  switch (tab) {
    case "waiting":
      return "mobile.threads.filterWaiting";
    case "running":
      return "mobile.threads.filterRunning";
    case "done":
      return "mobile.threads.filterDone";
    case "all":
      return "mobile.threads.filterAll";
  }
}

/**
 * Maps an ADE binding status into the mobile Threads filter tabs.
 */
export function matchesThreadFilter(status: AdeThreadStatus, filter: ThreadFilterTab): boolean {
  switch (filter) {
    case "waiting":
      return status === "waiting_input" || status === "queued";
    case "running":
      return status === "running";
    case "done":
      return status === "completed" || status === "failed" || status === "archived";
    case "all":
      return true;
  }
}

/**
 * Counts bindings per filter tab for chip badges.
 */
export function countThreadsByFilter(
  bindings: readonly AdeThreadBinding[],
): Readonly<Record<ThreadFilterTab, number>> {
  let waiting = 0;
  let running = 0;
  let done = 0;

  for (const item of bindings) {
    if (matchesThreadFilter(item.status, "waiting")) waiting += 1;
    if (matchesThreadFilter(item.status, "running")) running += 1;
    if (matchesThreadFilter(item.status, "done")) done += 1;
  }

  return {
    waiting,
    running,
    done,
    all: bindings.length,
  };
}

/**
 * Filters and sorts ADE thread bindings: waiting/unread items surface first, then most recently synced.
 */
export function filterAndSortThreadBindings(
  bindings: readonly AdeThreadBinding[],
  filter: ThreadFilterTab,
): readonly AdeThreadBinding[] {
  return bindings
    .filter((item) => matchesThreadFilter(item.status, filter))
    .slice()
    .sort((a, b) => {
      const rankDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
      if (rankDiff !== 0) return rankDiff;
      if (a.unreadResult !== b.unreadResult) {
        return a.unreadResult ? -1 : 1;
      }
      return b.lastSyncedAt.localeCompare(a.lastSyncedAt);
    });
}

/**
 * Parses a fenced `diff` / `patch` block inside a summary into `{ oldText, newText }`.
 */
export function parseUnifiedDiffFence(summary: string): ThreadDiffPair | null {
  const match = /```(?:diff|patch)\s*\n([\s\S]*?)```/i.exec(summary);
  if (!match?.[1]) {
    return null;
  }
  const lines = match[1].replace(/\r\n/g, "\n").split("\n");
  const oldLines: string[] = [];
  const newLines: string[] = [];
  let hasChange = false;

  for (const line of lines) {
    if (line.startsWith("---") || line.startsWith("+++") || line.startsWith("@@")) {
      continue;
    }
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

  if (!hasChange) {
    return null;
  }
  return {
    oldText: oldLines.join("\n"),
    newText: newLines.join("\n"),
  };
}

/**
 * Extracts a diff pair from either `binding.pendingApproval.diffPreview` or an embedded diff fence.
 */
export function extractDiffPairFromBinding(binding: AdeThreadBinding): ThreadDiffPair | null {
  const preview = binding.pendingApproval?.diffPreview;
  if (preview && (preview.oldSnippet.length > 0 || preview.newSnippet.length > 0)) {
    return {
      oldText: preview.oldSnippet,
      newText: preview.newSnippet,
    };
  }
  if (binding.lastSummary) {
    return parseUnifiedDiffFence(binding.lastSummary);
  }
  return null;
}

/**
 * Computes native diff tokens and inline review hunks via `@inkade/core`'s diff engine.
 */
export function buildThreadDiffViewModel(
  binding: AdeThreadBinding,
): ThreadDiffViewModel | null {
  const pair = extractDiffPairFromBinding(binding);
  if (!pair) {
    return null;
  }

  const tokens = computeLineAwareDiffTokens(pair.oldText, pair.newText);
  const review = buildInlineReviewModel(pair.oldText, pair.newText);

  let additions = 0;
  let deletions = 0;
  for (const token of tokens) {
    const trimmed = token.text.trim();
    if (!trimmed) continue;
    if (token.kind === "insert") additions += 1;
    if (token.kind === "delete") deletions += 1;
  }

  return {
    oldText: pair.oldText,
    newText: pair.newText,
    tokens,
    hunks: review.hunks,
    additions,
    deletions,
  };
}
