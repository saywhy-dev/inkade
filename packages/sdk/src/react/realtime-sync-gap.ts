import type { InkadeEvent } from "@inkade/core";

/**
 * The server emits `sync.gap` before replaying events whose seq was evicted from the workspace
 * ring buffer. Core's typed event union does not carry this transport-level signal yet, so it is
 * recognized structurally here without weakening the event union with `any`.
 */
export interface SyncGapSignal {
  readonly type: "sync.gap";
  readonly fromSeq: number;
  readonly currentSeq?: number | undefined;
  readonly workspaceId?: string | undefined;
}

export function asSyncGapSignal(event: InkadeEvent): SyncGapSignal | null {
  const candidate: Record<string, unknown> = { ...event };
  if (candidate.type !== "sync.gap" || typeof candidate.fromSeq !== "number") return null;
  return {
    type: "sync.gap",
    fromSeq: candidate.fromSeq,
    ...(typeof candidate.currentSeq === "number" ? { currentSeq: candidate.currentSeq } : {}),
    ...(typeof candidate.workspaceId === "string" ? { workspaceId: candidate.workspaceId } : {}),
  };
}
