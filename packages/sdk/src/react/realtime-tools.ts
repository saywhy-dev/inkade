import type { DocumentId, InkadeEvent } from "@inkade/core";

export interface ActiveAgentToolCall {
  readonly invocationId: string;
  readonly toolName: string;
  readonly tokenName: string | null;
  readonly documentId?: DocumentId | undefined;
  readonly startedAtMs: number;
}

export const DEFAULT_ACTIVE_TOOL_STALE_MS = 15_000;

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
