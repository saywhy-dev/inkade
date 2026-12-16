import type {
  ActorType,
  DocumentId,
  PublishableInkadeEvent,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ServerLogger } from "../logger.ts";

/**
 * Coalescing key for `sync.poke`. The `reason` is **never** collapsed away: `scope-filter.ts`
 * suppresses workspace-wide `rest_write` pokes for space-restricted tokens, and import/sync
 * pokes must keep travelling to every subscriber. Merging reasons would reopen that
 * cross-space activity side channel.
 */
export type SyncPokeReason =
  | "rest_write"
  | "mcp_write"
  | "sync_push"
  | "import.committed"
  | "calendar_refresh"
  | "briefing"
  | "ingest"
  | "rollback"
  | "system_write";

/** One workspace-scoped "your replica is stale" notification. */
export interface SyncPokeRequest {
  readonly workspaceId: WorkspaceId;
  readonly reason: SyncPokeReason;
  readonly actorType?: ActorType | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  /** Forward-compatible finer-grained filtering hook; never used to widen visibility. */
  readonly affectedSpaceIds?: readonly SpaceId[] | undefined;
}

export interface PostCommitFlushDeps {
  readonly syncAudit: Pick<InkadeDbKernel["syncAudit"], "ensureWorkspaceState">;
  readonly publish: (event: PublishableInkadeEvent) => void;
  readonly onDocumentChanged?:
    | ((workspaceId: WorkspaceId, documentId: DocumentId) => void)
    | undefined;
  readonly logger?: ServerLogger | undefined;
}

export interface PostCommitPendingCounts {
  readonly syncPokes: number;
  readonly sseEvents: number;
  readonly documentIndexes: number;
  readonly wakeDispatches: number;
  readonly cleanups: number;
}

/** A named post-commit cleanup, e.g. unlinking the blobs of a purged document. */
interface QueuedCleanup {
  readonly label: string;
  readonly run: () => Promise<void> | void;
}

type WorkspaceSyncState = Awaited<
  ReturnType<InkadeDbKernel["syncAudit"]["ensureWorkspaceState"]>
>;

/**
 * A queued SSE payload: either a fully built entity-change envelope or a bespoke publisher that
 * closes over the sink it needs (MCP telemetry, embed shell frames, …).
 */
type QueuedSseEffect = PublishableInkadeEvent | (() => void);

interface DocumentIndexEffect {
  readonly workspaceId: WorkspaceId;
  readonly documentId: DocumentId;
}

function mergeSpaceIds(
  current: readonly SpaceId[] | undefined,
  next: readonly SpaceId[] | undefined,
): readonly SpaceId[] | undefined {
  if (next === undefined) return current;
  if (current === undefined) return [...next];
  const merged = new Set<SpaceId>(current);
  for (const spaceId of next) merged.add(spaceId);
  return [...merged];
}

/**
 * Non-transactional side effects queued while a command runs inside `kernel.withTx`.
 *
 * Nothing here touches the outside world until `flush()` runs strictly after the outermost
 * transaction commits, and `discard()` guarantees a rolled-back command emits zero pokes, zero
 * SSE frames, zero reindex triggers and zero wake dispatches.
 */
export class PostCommitQueue {
  private readonly syncPokes = new Map<string, SyncPokeRequest>();
  private readonly sseEffects: QueuedSseEffect[] = [];
  private readonly documentIndexes = new Map<string, DocumentIndexEffect>();
  private readonly wakeDispatches: Array<() => Promise<void> | void> = [];
  private readonly cleanups: QueuedCleanup[] = [];
  /**
   * Monotonic generation counter. A `stage()` that deferred its append onto a transaction frame
   * captures the epoch at registration time; `discard()` bumps it, so every closure registered
   * before that discard becomes a guaranteed no-op on a later commit. Without this, a queue that
   * is discarded *inside* a still-open transaction would resurrect its effects when the ancestor
   * commits — the frame cannot be un-registered, only invalidated.
   */
  private epoch = 0;

  constructor(private readonly tx?: InkadeDbKernel["tx"]) {}

  private stage(append: () => void): void {
    if (!this.tx?.isInTransaction()) {
      append();
      return;
    }
    const stagedEpoch = this.epoch;
    this.tx.onAfterCommit(() => {
      if (this.epoch === stagedEpoch) append();
    });
  }

  /** Coalesces by `${workspaceId}\0${reason}`, merging optional `affectedSpaceIds`. */
  enqueueSyncPoke(request: SyncPokeRequest): void {
    this.stage(() => this.mergeSyncPoke(request));
  }

  private mergeSyncPoke(request: SyncPokeRequest): void {
    const key = `${request.workspaceId}\u0000${request.reason}`;
    const existing = this.syncPokes.get(key);
    if (existing === undefined) {
      this.syncPokes.set(key, {
        workspaceId: request.workspaceId,
        reason: request.reason,
        ...(request.actorType !== undefined ? { actorType: request.actorType } : {}),
        ...(request.spaceId !== undefined ? { spaceId: request.spaceId } : {}),
        ...(request.affectedSpaceIds !== undefined
          ? { affectedSpaceIds: [...request.affectedSpaceIds] }
          : {}),
      });
      return;
    }
    const merged = mergeSpaceIds(existing.affectedSpaceIds, request.affectedSpaceIds);
    this.syncPokes.set(key, {
      ...existing,
      ...(merged !== undefined ? { affectedSpaceIds: merged } : {}),
    });
  }

  private enqueueSseEffect(effect: QueuedSseEffect): void {
    this.stage(() => this.sseEffects.push(effect));
  }

  enqueueSse(publish: () => void): void {
    this.enqueueSseEffect(publish);
  }

  /** Queues a fully built entity-change envelope for post-commit publication. */
  enqueueEntityEvent(event: PublishableInkadeEvent): void {
    this.enqueueSseEffect(event);
  }

  /** Deduplicates by `${workspaceId}\0${documentId}`. */
  enqueueDocumentIndex(workspaceId: WorkspaceId, documentId: DocumentId): void {
    this.stage(() => {
      this.documentIndexes.set(`${workspaceId}\u0000${documentId}`, { workspaceId, documentId });
    });
  }

  enqueueWake(dispatch: () => Promise<void> | void): void {
    this.stage(() => this.wakeDispatches.push(dispatch));
  }

  /**
   * Queues a compensating side effect that must only happen once the write is durable: deleting
   * purged blob files, stopping Cron timers, revoking subscribers, … `label` identifies the effect
   * in the failure log, because a cleanup that throws is otherwise invisible.
   */
  enqueueCleanup(label: string, run: () => Promise<void> | void): void {
    this.stage(() => this.cleanups.push({ label, run }));
  }

  /**
   * Folds another queue's effects into this one, keeping this queue's ordering guarantees.
   *
   * The source is snapshotted and then discarded *before* anything is staged here, and all five
   * buckets go through `stage()` symmetrically: merging inside an open transaction must bind the
   * transferred effects to the same frame fate as the rest of this queue instead of writing them
   * straight into the containers (which would let an ancestor rollback leak them).
   */
  mergeFrom(other: PostCommitQueue): void {
    const syncPokes = [...other.syncPokes.values()];
    const sseEffects = [...other.sseEffects];
    const documentIndexes = [...other.documentIndexes.values()];
    const wakeDispatches = [...other.wakeDispatches];
    const cleanups = [...other.cleanups];
    other.discard();

    for (const poke of syncPokes) this.enqueueSyncPoke(poke);
    for (const effect of sseEffects) this.enqueueSseEffect(effect);
    for (const effect of documentIndexes) {
      this.enqueueDocumentIndex(effect.workspaceId, effect.documentId);
    }
    for (const dispatch of wakeDispatches) this.enqueueWake(dispatch);
    for (const cleanup of cleanups) this.enqueueCleanup(cleanup.label, cleanup.run);
  }

  pendingCounts(): PostCommitPendingCounts {
    return {
      syncPokes: this.syncPokes.size,
      sseEvents: this.sseEffects.length,
      documentIndexes: this.documentIndexes.size,
      wakeDispatches: this.wakeDispatches.length,
      cleanups: this.cleanups.length,
    };
  }

  isEmpty(): boolean {
    return (
      this.syncPokes.size === 0 &&
      this.sseEffects.length === 0 &&
      this.documentIndexes.size === 0 &&
      this.wakeDispatches.length === 0 &&
      this.cleanups.length === 0
    );
  }

  /**
   * Drops every queued effect with zero emission (rollback / failure path).
   *
   * Bumping `epoch` first is what makes this irreversible: every `onAfterCommit` closure this
   * queue staged on a still-open frame is now stale, so committing that frame cannot repopulate
   * the containers this call just emptied.
   */
  discard(): void {
    this.epoch += 1;
    this.syncPokes.clear();
    this.sseEffects.length = 0;
    this.documentIndexes.clear();
    this.wakeDispatches.length = 0;
    this.cleanups.length = 0;
  }

  /**
   * Drains the queue in deterministic order: coalesced `sync.poke` → SSE frames → deduplicated
   * document reindex triggers → wake dispatches → named cleanups. Each effect is isolated so one
   * failing sink can neither block the remaining effects nor resurrect a committed write.
   */
  async flush(deps: PostCommitFlushDeps): Promise<void> {
    const syncPokes = [...this.syncPokes.values()];
    const sseEffects = [...this.sseEffects];
    const documentIndexes = [...this.documentIndexes.values()];
    const wakeDispatches = [...this.wakeDispatches];
    const cleanups = [...this.cleanups];
    // Drain first: a re-entrant enqueue during flush must never loop back into this drain.
    this.discard();

    await this.flushSyncPokes(deps, syncPokes);
    this.flushSse(deps, sseEffects);
    this.flushDocumentIndexes(deps, documentIndexes);
    await this.flushWakes(deps, wakeDispatches);
    await this.flushCleanups(deps, cleanups);
  }

  private async flushSyncPokes(
    deps: PostCommitFlushDeps,
    requests: readonly SyncPokeRequest[],
  ): Promise<void> {
    const states = new Map<WorkspaceId, WorkspaceSyncState>();
    for (const request of requests) {
      try {
        let state = states.get(request.workspaceId);
        if (state === undefined) {
          state = await deps.syncAudit.ensureWorkspaceState(request.workspaceId);
          states.set(request.workspaceId, state);
        }
        deps.publish({
          type: "sync.poke",
          workspaceId: request.workspaceId,
          spaceId: request.spaceId ?? null,
          actorType: request.actorType ?? "system",
          payload: {
            syncSeq: state.currentSeq,
            syncEpoch: state.syncEpoch,
            reason: request.reason,
            ...(request.affectedSpaceIds !== undefined
              ? { affectedSpaceIds: request.affectedSpaceIds }
              : {}),
          },
        });
      } catch (error) {
        deps.logger?.warn(
          { err: error, workspaceId: request.workspaceId, reason: request.reason },
          "Failed to publish post-commit sync.poke",
        );
      }
    }
  }

  private flushSse(deps: PostCommitFlushDeps, effects: readonly QueuedSseEffect[]): void {
    for (const effect of effects) {
      try {
        if (typeof effect === "function") {
          effect();
        } else {
          deps.publish(effect);
        }
      } catch (error) {
        deps.logger?.warn({ err: error }, "Failed to publish post-commit SSE effect");
      }
    }
  }

  private flushDocumentIndexes(
    deps: PostCommitFlushDeps,
    effects: readonly DocumentIndexEffect[],
  ): void {
    if (deps.onDocumentChanged === undefined) return;
    for (const effect of effects) {
      try {
        deps.onDocumentChanged(effect.workspaceId, effect.documentId);
      } catch (error) {
        deps.logger?.warn(
          { err: error, documentId: effect.documentId },
          "Failed to run post-commit document reindex",
        );
      }
    }
  }

  private async flushWakes(
    deps: PostCommitFlushDeps,
    dispatches: ReadonlyArray<() => Promise<void> | void>,
  ): Promise<void> {
    for (const dispatch of dispatches) {
      try {
        await dispatch();
      } catch (error) {
        deps.logger?.warn({ err: error }, "Failed to dispatch post-commit wake");
      }
    }
  }

  /** Runs in registration order; a failing cleanup is logged and never blocks its siblings. */
  private async flushCleanups(
    deps: PostCommitFlushDeps,
    cleanups: readonly QueuedCleanup[],
  ): Promise<void> {
    for (const cleanup of cleanups) {
      try {
        await cleanup.run();
      } catch (error) {
        deps.logger?.warn({ err: error, cleanup: cleanup.label }, "Failed to run post-commit cleanup");
      }
    }
  }
}

export function createPostCommitQueue(tx?: InkadeDbKernel["tx"]): PostCommitQueue {
  return new PostCommitQueue(tx);
}
