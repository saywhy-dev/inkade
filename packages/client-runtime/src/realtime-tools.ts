import type { DocumentId, InkadeEvent } from "@inkade/core";

export interface ActiveAgentToolCall {
  readonly invocationId: string;
  readonly toolName: string;
  readonly tokenName: string | null;
  readonly documentId?: DocumentId | undefined;
  readonly startedAtMs: number;
}

export interface RecentAgentToolFailure {
  readonly invocationId: string;
  readonly toolName: string;
  readonly tokenName: string | null;
  readonly status: "error" | "denied";
  readonly documentId?: DocumentId | undefined;
  readonly finishedAtMs: number;
}

export const DEFAULT_ACTIVE_TOOL_STALE_MS = 15_000;
export const DEFAULT_TOOL_FAILURE_TTL_MS = 12_000;
const MAX_RECENT_TOOL_FAILURES = 5;

export function reduceActiveAgentTools(
  current: readonly ActiveAgentToolCall[],
  event: InkadeEvent,
  nowMs: number = Date.now(),
): readonly ActiveAgentToolCall[] {
  if (event.type === "agent.tool.started") {
    const { payload } = event;
    if (!payload.invocationId || !payload.toolName) {
      return current;
    }
    return [
      ...current.filter((item) => item.invocationId !== payload.invocationId),
      {
        invocationId: payload.invocationId,
        toolName: payload.toolName,
        tokenName: payload.tokenName ?? null,
        documentId: event.documentId,
        startedAtMs: nowMs,
      },
    ];
  }

  if (event.type === "agent.tool.finished") {
    const { payload } = event;
    if (!payload.invocationId) {
      return current;
    }
    return current.filter((item) => item.invocationId !== payload.invocationId);
  }

  return current;
}

export function pruneStaleAgentTools(
  current: readonly ActiveAgentToolCall[],
  staleAfterMs: number = DEFAULT_ACTIVE_TOOL_STALE_MS,
  nowMs: number = Date.now(),
): readonly ActiveAgentToolCall[] {
  const cutoff = nowMs - staleAfterMs;
  const filtered = current.filter((item) => item.startedAtMs >= cutoff);
  return filtered.length === current.length ? current : filtered;
}

export function reduceRecentAgentToolFailures(
  current: readonly RecentAgentToolFailure[],
  event: InkadeEvent,
  nowMs: number = Date.now(),
  maxItems: number = MAX_RECENT_TOOL_FAILURES,
): readonly RecentAgentToolFailure[] {
  if (event.type !== "agent.tool.finished") {
    return current;
  }
  const { payload } = event;
  if (!payload.invocationId || !payload.toolName) {
    return current;
  }
  if (payload.status !== "error" && payload.status !== "denied") {
    return current;
  }
  const nextEntry: RecentAgentToolFailure = {
    invocationId: payload.invocationId,
    toolName: payload.toolName,
    tokenName: payload.tokenName ?? null,
    status: payload.status,
    documentId: event.documentId,
    finishedAtMs: nowMs,
  };
  return [
    nextEntry,
    ...current.filter((item) => item.invocationId !== payload.invocationId),
  ].slice(0, maxItems);
}

export function pruneExpiredAgentToolFailures(
  current: readonly RecentAgentToolFailure[],
  ttlMs: number = DEFAULT_TOOL_FAILURE_TTL_MS,
  nowMs: number = Date.now(),
): readonly RecentAgentToolFailure[] {
  const cutoff = nowMs - ttlMs;
  const filtered = current.filter((item) => item.finishedAtMs >= cutoff);
  return filtered.length === current.length ? current : filtered;
}
