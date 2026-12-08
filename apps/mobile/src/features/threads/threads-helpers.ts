import {
  buildInlineReviewModel,
  computeLineAwareDiffTokens,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type InlineTokenDiff,
  type Space,
  type SpaceId,
  type SuggestionHunk,
  type TokenPermission,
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

const STATUS_PRIORITY: Readonly<Record<AdeThreadStatus, number>> = {
  waiting_input: 0,
  running: 1,
  queued: 2,
  failed: 3,
  completed: 4,
  archived: 5,
};

const MAX_LCS_DIFF_LINES = 250;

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
 * Returns true when the binding has an active approval request that has not yet been decided.
 */
export function hasPendingActionableApproval(binding: AdeThreadBinding): boolean {
  return Boolean(binding.pendingApproval && binding.pendingApproval.decision == null);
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
 * Filters and sorts ADE thread bindings: optional ADE host filter, waiting/unread items
 * surface first, then most recently synced.
 */
export function filterAndSortThreadBindings(
  bindings: readonly AdeThreadBinding[],
  filter: ThreadFilterTab,
  adeKindFilter?: string | null,
): readonly AdeThreadBinding[] {
  const normalizedAde = adeKindFilter?.trim().toLowerCase() ?? "";
  return bindings
    .filter((item) => {
      if (normalizedAde && item.adeKind.toLowerCase() !== normalizedAde) {
        return false;
      }
      return matchesThreadFilter(item.status, filter);
    })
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
 * Resolves a deep-link `?threadId=` (matching either internal binding ID or external ADE thread ID)
 * optionally narrowed by `?ade=`.
 */
export function findThreadBindingByDeepLink(
  bindings: readonly AdeThreadBinding[],
  threadId: string | undefined,
  adeKind?: string,
): AdeThreadBinding | undefined {
  const cleanThreadId = threadId?.trim();
  if (!cleanThreadId) return undefined;
  const cleanAde = adeKind?.trim().toLowerCase() ?? "";

  const exactWithAde = cleanAde
    ? bindings.find(
        (b) =>
          b.adeKind.toLowerCase() === cleanAde &&
          (b.id === cleanThreadId || b.externalThreadId === cleanThreadId),
      )
    : undefined;
  if (exactWithAde) return exactWithAde;

  return bindings.find((b) => b.id === cleanThreadId || b.externalThreadId === cleanThreadId);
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
 * Strips fenced `diff` / `patch` code blocks from a thread summary so `ThreadDetailSheet`
 * never renders a duplicate raw diff block alongside `ThreadDiffPreview`.
 */
export function stripDiffCodeFences(summary: string): string {
  return summary
    .replace(/```(?:diff|patch)[ \t]*\r?\n[\s\S]*?```/gi, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function splitDiffTextLines(raw: string): readonly string[] {
  if (raw.length === 0) return [];
  const normalized = raw.replace(/\r\n/g, "\n");
  return normalized.endsWith("\n") ? normalized.slice(0, -1).split("\n") : normalized.split("\n");
}

/**
 * Computes clean line-by-line unified diff rows (`-`, `+`, ` `) using line-level LCS,
 * ordering deletions before insertions within each changed block so words never glue inline.
 */
export function buildUnifiedDiffLines(
  oldText: string,
  newText: string,
): readonly ThreadDiffLine[] {
  const oldLines = splitDiffTextLines(oldText);
  const newLines = splitDiffTextLines(newText);

  if (oldLines.length === 0 && newLines.length === 0) {
    return [];
  }

  // Bounded fallback for very large snippets: emit deletions then insertions cleanly.
  if (oldLines.length > MAX_LCS_DIFF_LINES || newLines.length > MAX_LCS_DIFF_LINES) {
    return [
      ...oldLines.map((text, idx) => ({
        kind: "delete" as const,
        prefix: "-" as const,
        text,
        oldLineNumber: idx + 1,
        newLineNumber: null,
      })),
      ...newLines.map((text, idx) => ({
        kind: "insert" as const,
        prefix: "+" as const,
        text,
        oldLineNumber: null,
        newLineNumber: idx + 1,
      })),
    ];
  }

  const m = oldLines.length;
  const n = newLines.length;
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));

  for (let i = m - 1; i >= 0; i -= 1) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = n - 1; j >= 0; j -= 1) {
      if (oldLines[i] === newLines[j]) {
        row[j] = (nextRow[j + 1] ?? 0) + 1;
      } else {
        row[j] = Math.max(nextRow[j] ?? 0, row[j + 1] ?? 0);
      }
    }
  }

  const result: ThreadDiffLine[] = [];
  let i = 0;
  let j = 0;
  let oldNum = 1;
  let newNum = 1;

  while (i < m || j < n) {
    if (i < m && j < n && oldLines[i] === newLines[j]) {
      result.push({
        kind: "context",
        prefix: " ",
        text: oldLines[i]!,
        oldLineNumber: oldNum,
        newLineNumber: newNum,
      });
      i += 1;
      j += 1;
      oldNum += 1;
      newNum += 1;
      continue;
    }

    // Collect contiguous changed block so deletions appear cleanly before insertions.
    const pendingDeletes: ThreadDiffLine[] = [];
    const pendingInserts: ThreadDiffLine[] = [];
    while (i < m || j < n) {
      if (i < m && j < n && oldLines[i] === newLines[j]) {
        break;
      }
      const down = i < m ? (dp[i + 1]?.[j] ?? 0) : -1;
      const right = j < n ? (dp[i]?.[j + 1] ?? 0) : -1;
      if (i < m && (j >= n || down >= right)) {
        pendingDeletes.push({
          kind: "delete",
          prefix: "-",
          text: oldLines[i]!,
          oldLineNumber: oldNum,
          newLineNumber: null,
        });
        i += 1;
        oldNum += 1;
      } else if (j < n) {
        pendingInserts.push({
          kind: "insert",
          prefix: "+",
          text: newLines[j]!,
          oldLineNumber: null,
          newLineNumber: newNum,
        });
        j += 1;
        newNum += 1;
      }
    }
    result.push(...pendingDeletes, ...pendingInserts);
  }

  return result;
}

/**
 * Reconstructs clean line-by-line unified diff rows from inline diff tokens when callers
 * pass only `tokens` without precomputed `lines`.
 */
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

export type ThreadStatusBadgeKind =
  | "waiting_approval"
  | "running"
  | "completed"
  | "failed"
  | "queued"
  | "archived";

export interface ThreadTitleHierarchy {
  readonly emphasized: boolean;
  readonly fontWeight: "600" | "500";
  readonly tone: "foreground" | "recessed";
}

export type ThreadScopePosture = "read_only" | "approval_gated" | "writable";

export type ThreadScopePostureLabelKey =
  | "mobile.threads.scopeReadOnly"
  | "mobile.threads.scopeApprovalGated"
  | "mobile.threads.scopeWritable";

export interface ThreadScopeSummary {
  readonly posture: ThreadScopePosture;
  readonly postureLabelKey: ThreadScopePostureLabelKey;
  readonly spaceTitle: string | null;
  readonly spaceFallbackKey: "mobile.threads.scopeAllSpaces";
}

export interface ResolveThreadScopeOptions {
  readonly documentSpaceId?: SpaceId | null | undefined;
  readonly tokenPermission?: TokenPermission | null | undefined;
}

/**
 * Classifies a thread binding into its Linear-style avatar status micro-badge state.
 */
export function resolveThreadStatusBadgeKind(
  binding: AdeThreadBinding,
): ThreadStatusBadgeKind {
  if (hasPendingActionableApproval(binding) || binding.status === "waiting_input") {
    return "waiting_approval";
  }
  switch (binding.status) {
    case "running":
      return "running";
    case "completed":
      return "completed";
    case "failed":
      return "failed";
    case "archived":
      return "archived";
    default:
      return "queued";
  }
}

/**
 * Determines title luminance and weight hierarchy so active / waiting / unread threads
 * stand out immediately over calm completed history.
 */
export function resolveThreadTitleHierarchy(
  binding: AdeThreadBinding,
): ThreadTitleHierarchy {
  const isAttention =
    binding.unreadResult ||
    hasPendingActionableApproval(binding) ||
    binding.status === "waiting_input" ||
    binding.status === "running" ||
    binding.status === "queued" ||
    binding.status === "failed";

  if (isAttention) {
    return {
      emphasized: true,
      fontWeight: "600",
      tone: "foreground",
    };
  }

  return {
    emphasized: false,
    fontWeight: "500",
    tone: "recessed",
  };
}

/**
 * Classifies a thread's effective 3-state scope posture matching Web parity:
 * - `"read_only"` ONLY when token permission is genuinely `"read"`.
 * - `"approval_gated"` when token is writable and the thread has an undecided pending approval or is waiting for input.
 * - `"writable"` otherwise.
 */
export function resolveThreadScopePosture(
  binding: AdeThreadBinding,
  tokenPermission?: TokenPermission | null,
): ThreadScopePosture {
  if (tokenPermission === "read") {
    return "read_only";
  }
  if (hasPendingActionableApproval(binding) || binding.status === "waiting_input") {
    return "approval_gated";
  }
  return "writable";
}

function resolveScopePostureLabelKey(posture: ThreadScopePosture): ThreadScopePostureLabelKey {
  if (posture === "read_only") return "mobile.threads.scopeReadOnly";
  if (posture === "approval_gated") return "mobile.threads.scopeApprovalGated";
  return "mobile.threads.scopeWritable";
}

/**
 * Resolves the Craft-style 3-state Scope Permission Shield summary for `ThreadDetailSheet`:
 * read-only ONLY when token is read-only; approval-gated write when writable and awaiting approval;
 * writable otherwise; paired with the resolved active space title or All Spaces fallback.
 */
export function resolveThreadScopeSummary(
  binding: AdeThreadBinding,
  spaces: readonly Space[],
  options: ResolveThreadScopeOptions = {},
): ThreadScopeSummary {
  const activeSpaces = spaces.filter((space) => !space.archivedAt);
  let spaceTitle: string | null = null;
  if (options.documentSpaceId) {
    const matched =
      activeSpaces.find((space) => space.id === options.documentSpaceId) ??
      spaces.find((space) => space.id === options.documentSpaceId);
    spaceTitle = matched?.name ?? null;
  } else if (activeSpaces.length === 1) {
    spaceTitle = activeSpaces[0]!.name;
  }

  const posture = resolveThreadScopePosture(binding, options.tokenPermission);

  return {
    posture,
    postureLabelKey: resolveScopePostureLabelKey(posture),
    spaceTitle,
    spaceFallbackKey: "mobile.threads.scopeAllSpaces",
  };
}

/**
 * Computes native line-based diff rows, tokens, and inline review hunks via `@inkade/core`'s diff engine.
 */
export function buildThreadDiffViewModel(
  binding: AdeThreadBinding,
): ThreadDiffViewModel | null {
  const pair = extractDiffPairFromBinding(binding);
  if (!pair) {
    return null;
  }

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

export interface ThreadRowMetadataInput {
  readonly hostDisplayName: string;
  readonly statusLabel: string;
  readonly badgeKind: ThreadStatusBadgeKind;
  readonly documentLabel: string;
  readonly spaceTitle?: string | null | undefined;
}

/**
 * Formats the quiet Line 2 metadata string for Style 1 borderless Thread rows.
 * Omits redundant status text for completed/archived rows (where the trailing check icon
 * already conveys completion) and never mixes diff stats or CTA labels into Line 2.
 */
export function buildThreadRowMetadataLine(input: ThreadRowMetadataInput): string {
  const parts: string[] = [];
  const host = input.hostDisplayName.trim();
  const status = input.statusLabel.trim();
  const doc = input.documentLabel.trim();
  const space = input.spaceTitle?.trim() ?? "";

  if (host) {
    parts.push(host);
  }
  if (
    status &&
    input.badgeKind !== "completed" &&
    input.badgeKind !== "archived"
  ) {
    parts.push(status);
  }
  if (doc) {
    parts.push(doc);
  } else if (space) {
    parts.push(space);
  }

  return parts.join(" · ");
}
