import {
  createId,
  ID_PREFIXES,
  ignoreExpectedError,
  type InkadeEvent,
  type InkadeEventEnvelopeBase,
  type InkadeEventType,
  type PublishableInkadeEvent,
  type Space,
  type TokenScope,
  type UserId,
  type WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel, WorkspaceAuthStore } from "@inkade/db";
import { isEventVisibleToScope, type SseSubscriberIdentity } from "./scope-filter.ts";

export { isEventVisibleToScope, type SseSubscriberIdentity };

export type PublishEventInput<K extends InkadeEventType = InkadeEventType> =
  PublishableInkadeEvent<K>;

export interface PublishEventOptions {
  readonly transient?: boolean | undefined;
}

export interface SseSubscriber extends SseSubscriberIdentity {
  readonly id: string;
  readonly workspaceId: WorkspaceId;
  readonly resolveScope: () => Promise<TokenScope | null>;
  readonly send: (envelope: InkadeEvent) => Promise<void> | void;
  readonly onRevoked?: (() => void) | undefined;
}

const DEFAULT_MAX_BUFFER_SIZE = 500;
const DEFAULT_MAX_WORKSPACES = 256;
const DEFAULT_MAX_TOMBSTONES = 1024;
const MAX_TRACKED_REPLAY_WINDOWS = 64;
export const DEFAULT_SSE_SUBSCRIBER_SEND_TIMEOUT_MS = 5_000;

function awaitWithTimeout(operation: Promise<void>, timeoutMs: number): Promise<void> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return operation;
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`SSE subscriber send timed out after ${timeoutMs}ms`);
      err.name = "TimeoutError";
      reject(err);
    }, timeoutMs);
    timer.unref?.();
    operation.then(
      () => {
        clearTimeout(timer);
        resolve();
      },
      (err: unknown) => {
        clearTimeout(timer);
        reject(err instanceof Error ? err : new Error(String(err)));
      },
    );
  });
}

interface WorkspaceReplayBuffer {
  readonly events: InkadeEvent[];
  /** Highest workspace seq already evicted from the ring buffer (0 when nothing was dropped). */
  evictedThroughSeq: number;
}

interface OpenReplayWindow {
  readonly workspaceId: WorkspaceId;
  readonly events: InkadeEvent[];
  gapFromSeq: number | null;
  /** Compatibility windows (`getEventsSince`) may be dropped under pressure; route windows may not. */
  readonly evictable: boolean;
}

/**
 * A live replay window for one SSE connection.
 *
 * `events` is mutated in place while the window is open, so a consumer that awaits during replay
 * (e.g. resolving spaces for scope filtering) cannot miss an event published in that async gap:
 * whatever is in the window when filtering finishes is what gets delivered. Callers must `close()`.
 */
export interface SseReplayWindow {
  readonly events: readonly InkadeEvent[];
  /** First workspace seq that can no longer be replayed because it was evicted, or `null`. */
  readonly gapFromSeq: number | null;
  close(): void;
}

/**
 * Anything that can answer "every space in this workspace, archived included".
 *
 * Declared locally (not imported from `services/scope-guard`) so the realtime layer stays free
 * of `server-realtime -> server-services` dependencies: it is a structural union over the two
 * `@inkade/db` shapes the server already hands to the hub, never a concrete port.
 */
export type SseHubSpacesSource =
  | Pick<InkadeDbKernel, "getCachedWorkspaceSpaces">
  | Pick<WorkspaceAuthStore, "listSpaces">;

export interface SseHubStats {
  readonly workspaces: number;
  readonly subscribers: number;
  readonly tombstones: number;
}

export interface SseHubDeps {
  /** Concrete kernel (cached space tree) or the workspace-auth store. */
  readonly spaces: SseHubSpacesSource;
  readonly maxBufferSize?: number | undefined;
  readonly maxWorkspaces?: number | undefined;
  readonly maxTombstones?: number | undefined;
  readonly sendTimeoutMs?: number | undefined;
}

export class SseHub {
  private seq = 0;
  private readonly buffers = new Map<WorkspaceId, WorkspaceReplayBuffer>();
  /** Bounded per-workspace eviction watermarks; never shared globally across healthy workspaces. */
  private readonly tombstones = new Map<WorkspaceId, number>();
  /** Monotonic floor for tombstones evicted from `this.tombstones` so reconnects never silently lose `sync.gap`. */
  private droppedTombstoneWatermark = 0;
  private readonly replayWindows = new Set<OpenReplayWindow>();
  private readonly subscribers = new Map<string, SseSubscriber>();
  private readonly publishListeners = new Set<(envelope: InkadeEvent) => void>();
  private readonly spaces: SseHubSpacesSource;
  private readonly maxBufferSize: number;
  private readonly maxWorkspaces: number;
  private readonly maxTombstones: number;
  private readonly sendTimeoutMs: number;

  constructor(deps: SseHubDeps) {
    this.spaces = deps.spaces;
    this.maxBufferSize = Math.max(1, deps.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE);
    this.maxWorkspaces = Math.max(1, deps.maxWorkspaces ?? DEFAULT_MAX_WORKSPACES);
    this.maxTombstones = Math.max(0, deps.maxTombstones ?? DEFAULT_MAX_TOMBSTONES);
    this.sendTimeoutMs = deps.sendTimeoutMs ?? DEFAULT_SSE_SUBSCRIBER_SEND_TIMEOUT_MS;
  }

  get currentSeq(): number {
    return this.seq;
  }

  getStats(): SseHubStats {
    return {
      workspaces: this.buffers.size,
      subscribers: this.subscribers.size,
      tombstones: this.tombstones.size,
    };
  }

  hasActiveListeners(): boolean {
    return this.subscribers.size > 0 || this.publishListeners.size > 0;
  }

  onPublish(listener: (envelope: InkadeEvent) => void): () => void {
    this.publishListeners.add(listener);
    return () => {
      this.publishListeners.delete(listener);
    };
  }

  subscribe(subscriber: SseSubscriber): () => void {
    this.subscribers.set(subscriber.id, subscriber);
    return () => {
      this.subscribers.delete(subscriber.id);
      this.evictIdleWorkspaces();
    };
  }

  /**
   * Immediately terminates active SSE connections for a user removed from a workspace.
   */
  revokeUserSubscribers(workspaceId: WorkspaceId, userId: UserId): void {
    for (const [id, sub] of this.subscribers) {
      if (sub.workspaceId === workspaceId && sub.userId === userId && !sub.tokenId) {
        this.subscribers.delete(id);
        sub.onRevoked?.();
      }
    }
    this.evictIdleWorkspaces();
  }

  /**
   * Immediately terminates all active SSE connections bound to a deleted workspace.
   */
  revokeWorkspaceSubscribers(workspaceId: WorkspaceId): void {
    for (const [id, sub] of this.subscribers) {
      if (sub.workspaceId === workspaceId) {
        this.subscribers.delete(id);
        sub.onRevoked?.();
      }
    }
    this.buffers.delete(workspaceId);
    this.tombstones.delete(workspaceId);
    for (const window of [...this.replayWindows]) {
      if (window.workspaceId === workspaceId) {
        this.replayWindows.delete(window);
      }
    }
  }

  private setTombstone(workspaceId: WorkspaceId, evictedThroughSeq: number): void {
    if (evictedThroughSeq <= 0) return;
    if (this.maxTombstones <= 0) {
      if (evictedThroughSeq > this.droppedTombstoneWatermark) {
        this.droppedTombstoneWatermark = evictedThroughSeq;
      }
      return;
    }
    const prev = this.tombstones.get(workspaceId) ?? 0;
    const next = Math.max(prev, evictedThroughSeq);
    this.tombstones.delete(workspaceId);
    this.tombstones.set(workspaceId, next);
    while (this.tombstones.size > this.maxTombstones) {
      const oldestKey = this.tombstones.keys().next().value;
      if (oldestKey === undefined) break;
      const evictedSeq = this.tombstones.get(oldestKey) ?? 0;
      if (evictedSeq > this.droppedTombstoneWatermark) {
        this.droppedTombstoneWatermark = evictedSeq;
      }
      this.tombstones.delete(oldestKey);
    }
  }

  private evictIdleWorkspaces(keepWorkspaceId?: WorkspaceId): void {
    if (this.buffers.size <= this.maxWorkspaces) return;
    const protectedWorkspaces = new Set<WorkspaceId>();
    if (keepWorkspaceId !== undefined) {
      protectedWorkspaces.add(keepWorkspaceId);
    }
    for (const sub of this.subscribers.values()) {
      protectedWorkspaces.add(sub.workspaceId);
    }
    for (const window of this.replayWindows) {
      protectedWorkspaces.add(window.workspaceId);
    }
    for (const [workspaceId, buffer] of this.buffers) {
      if (this.buffers.size <= this.maxWorkspaces) break;
      if (protectedWorkspaces.has(workspaceId)) continue;
      let evictedThroughSeq = buffer.evictedThroughSeq;
      for (const evt of buffer.events) {
        if (evt.seq > evictedThroughSeq) {
          evictedThroughSeq = evt.seq;
        }
      }
      this.buffers.delete(workspaceId);
      if (evictedThroughSeq > 0) {
        this.setTombstone(workspaceId, evictedThroughSeq);
      }
    }
  }

  private getOrCreateWorkspaceBuffer(workspaceId: WorkspaceId): WorkspaceReplayBuffer {
    const existing = this.buffers.get(workspaceId);
    if (existing) {
      // Maintain insertion order as least-recently-published -> most-recently-published.
      this.buffers.delete(workspaceId);
      this.buffers.set(workspaceId, existing);
      return existing;
    }
    const tombstoneSeq = this.tombstones.get(workspaceId) ?? this.droppedTombstoneWatermark;
    this.tombstones.delete(workspaceId);
    const created: WorkspaceReplayBuffer = { events: [], evictedThroughSeq: tombstoneSeq };
    this.buffers.set(workspaceId, created);
    return created;
  }

  /**
   * Opens a live replay window starting after `lastSeq` for exactly one workspace.
   *
   * Buffers are partitioned per workspace so a noisy tenant can never evict another tenant's
   * replayable events, and `gapFromSeq` surfaces an explicit gap signal instead of silently
   * returning a truncated history.
   */
  openReplayWindow(lastSeq: number, workspaceId: WorkspaceId): SseReplayWindow {
    return this.createReplayWindow(lastSeq, workspaceId, false);
  }

  private createReplayWindow(
    lastSeq: number,
    workspaceId: WorkspaceId,
    evictable: boolean,
  ): SseReplayWindow {
    const buffer = this.buffers.get(workspaceId);
    const liveTombstone = this.tombstones.get(workspaceId);
    const evictedThroughSeq =
      buffer?.evictedThroughSeq ??
      liveTombstone ??
      this.droppedTombstoneWatermark;
    const window: OpenReplayWindow = {
      workspaceId,
      events: buffer ? buffer.events.filter((evt) => evt.seq > lastSeq) : [],
      gapFromSeq: lastSeq < evictedThroughSeq ? lastSeq + 1 : null,
      evictable,
    };
    this.replayWindows.add(window);
    if (evictable && this.replayWindows.size > MAX_TRACKED_REPLAY_WINDOWS) {
      // Only ever drop compatibility windows; a live SSE connection's window must stay open until
      // it closes itself or that connection could silently lose an event published mid-replay.
      for (const candidate of this.replayWindows) {
        if (candidate.evictable && candidate !== window) {
          this.replayWindows.delete(candidate);
          break;
        }
      }
      this.evictIdleWorkspaces();
    }
    return {
      events: window.events,
      get gapFromSeq(): number | null {
        return window.gapFromSeq;
      },
      close: () => {
        this.replayWindows.delete(window);
        this.evictIdleWorkspaces();
      },
    };
  }

  /**
   * Live replay snapshot for one workspace (kept for compatibility).
   *
   * The returned array keeps absorbing newly published events for that workspace until it is
   * evicted or the hub is torn down; long-lived connections should use `openReplayWindow()` and
   * `close()` it explicitly.
   */
  getEventsSince(lastSeq: number, workspaceId: WorkspaceId): InkadeEvent[] {
    return this.createReplayWindow(lastSeq, workspaceId, true).events as InkadeEvent[];
  }

  private getSpaces(workspaceId: WorkspaceId): Promise<readonly Space[]> {
    return "getCachedWorkspaceSpaces" in this.spaces
      ? this.spaces.getCachedWorkspaceSpaces(workspaceId)
      : this.spaces.listSpaces(workspaceId, { includeArchived: true });
  }

  async filterEventsForScope(
    events: readonly InkadeEvent[],
    workspaceId: WorkspaceId,
    scope: TokenScope,
    subscriberIdentity?: SseSubscriberIdentity,
  ): Promise<InkadeEvent[]> {
    if (events.length === 0) return [];
    const spaces = await this.getSpaces(workspaceId);
    return events.filter((evt) => isEventVisibleToScope(evt, scope, spaces, subscriberIdentity));
  }

  publish<K extends InkadeEventType>(
    input: PublishableInkadeEvent<K>,
    options?: PublishEventOptions,
  ): InkadeEvent<K>;
  publish(
    input: PublishableInkadeEvent,
    options?: PublishEventOptions,
  ): InkadeEvent {
    const transient = options?.transient === true;
    const envelopeMeta: Pick<InkadeEventEnvelopeBase, "seq" | "eventId" | "timestamp"> = {
      seq: transient ? this.seq : ++this.seq,
      eventId: createId(ID_PREFIXES.event),
      timestamp: new Date().toISOString(),
    };
    const envelope: InkadeEvent = {
      ...input,
      ...envelopeMeta,
    };

    if (!transient) {
      const buffer = this.getOrCreateWorkspaceBuffer(input.workspaceId);
      buffer.events.push(envelope);
      while (buffer.events.length > this.maxBufferSize) {
        const dropped = buffer.events.shift();
        if (dropped !== undefined && dropped.seq > buffer.evictedThroughSeq) {
          buffer.evictedThroughSeq = dropped.seq;
        }
      }
      this.evictIdleWorkspaces(input.workspaceId);
      for (const window of this.replayWindows) {
        if (window.workspaceId !== input.workspaceId) continue;
        window.events.push(envelope);
        while (window.events.length > this.maxBufferSize) {
          const dropped = window.events.shift();
          if (
            dropped !== undefined &&
            (window.gapFromSeq === null || dropped.seq < window.gapFromSeq)
          ) {
            window.gapFromSeq = dropped.seq;
          }
        }
      }
    }

    for (const listener of this.publishListeners) {
      try {
        listener(envelope);
      } catch (err) {
        console.warn("SSE publish observer failed:", err);
      }
    }
    void this.dispatch(envelope).catch((err: unknown) => {
      this.logDispatchFailure(envelope, err);
    });
    return envelope;
  }

  private logDispatchFailure(envelope: InkadeEvent, err: unknown): void {
    console.warn(
      {
        event: "sse.dispatch.failed",
        workspaceId: envelope.workspaceId,
        eventType: envelope.type,
        eventId: envelope.eventId,
        seq: envelope.seq,
        error: err instanceof Error ? err.message : String(err),
      },
      "SSE dispatch failed",
    );
  }

  private async dispatch(envelope: InkadeEvent): Promise<void> {
    try {
      const matchingSubscribers = [...this.subscribers.values()].filter(
        (sub) => sub.workspaceId === envelope.workspaceId,
      );
      if (matchingSubscribers.length === 0) return;

      const spaces = await this.getSpaces(envelope.workspaceId);

      await Promise.all(
        matchingSubscribers.map(async (sub) => {
          try {
            const currentScope = await sub.resolveScope();
            if (!currentScope) {
              this.subscribers.delete(sub.id);
              sub.onRevoked?.();
              return;
            }
            if (!isEventVisibleToScope(envelope, currentScope, spaces, sub)) {
              return;
            }
            await awaitWithTimeout(Promise.resolve(sub.send(envelope)), this.sendTimeoutMs);
          } catch (err) {
            ignoreExpectedError(err, "stream_closed");
            this.subscribers.delete(sub.id);
            sub.onRevoked?.();
          }
        }),
      );
    } catch (err) {
      this.logDispatchFailure(envelope, err);
    }
  }
}
