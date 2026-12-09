import {
  createId,
  evaluateScopeAccess,
  ID_PREFIXES,
  type ApiTokenId,
  type InkadeEvent,
  type InkadeEventEnvelopeBase,
  type InkadeEventType,
  type PublishableInkadeEvent,
  type Space,
  type TokenScope,
  type UserId,
  type WorkspaceId,
} from "@inkade/core";
import type { SpaceRepo } from "@inkade/db";

export type PublishEventInput<K extends InkadeEventType = InkadeEventType> =
  PublishableInkadeEvent<K>;

export interface PublishEventOptions {
  readonly transient?: boolean | undefined;
}

export interface SseSubscriberIdentity {
  readonly tokenId?: ApiTokenId | null | undefined;
  readonly userId?: UserId | null | undefined;
  readonly embedSessionId?: string | null | undefined;
}

export interface SseSubscriber extends SseSubscriberIdentity {
  readonly id: string;
  readonly workspaceId: WorkspaceId;
  readonly resolveScope: () => Promise<TokenScope | null>;
  readonly send: (envelope: InkadeEvent) => Promise<void> | void;
  readonly onRevoked?: (() => void) | undefined;
}

const DEFAULT_MAX_BUFFER_SIZE = 500;
const MAX_TRACKED_REPLAY_WINDOWS = 64;

interface WorkspaceReplayBuffer {
  readonly events: InkadeEvent[];
  /** Highest workspace seq already evicted from the ring buffer (0 when nothing was dropped). */
  evictedThroughSeq: number;
}

interface OpenReplayWindow {
  readonly workspaceId: WorkspaceId;
  readonly events: InkadeEvent[];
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

export function isEventVisibleToScope(
  envelope: InkadeEvent,
  scope: TokenScope,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  subscriberIdentity?: SseSubscriberIdentity,
): boolean {
  if (envelope.type === "sync.poke") {
    if (envelope.payload.reason === "rest_write") {
      // Narrowly scoped tokens already receive scope-filtered domain events; suppress workspace-wide
      // REST pokes so out-of-scope document writes never create a cross-space activity side-channel.
      const isUnrestricted =
        scope.spaceIds === "*" &&
        (!scope.tagAllowlist || scope.tagAllowlist.length === 0) &&
        (!scope.allowedKinds || scope.allowedKinds.length === 0);
      if (!isUnrestricted) {
        return false;
      }
    }
    return true;
  }

  if (envelope.type === "entity.changed" && envelope.payload.entity === "token") {
    return scope.permission === "admin" && scope.spaceIds === "*";
  }

  if (envelope.type === "entity.changed" && envelope.payload.entity === "preferences") {
    const { targetTokenId, targetUserId, entityId } = envelope.payload;
    if (targetTokenId) {
      return subscriberIdentity?.tokenId === targetTokenId;
    }
    if (targetUserId) {
      return !subscriberIdentity?.tokenId && subscriberIdentity?.userId === targetUserId;
    }
    if (typeof entityId === "string") {
      if (entityId.startsWith("token:")) {
        return subscriberIdentity?.tokenId === entityId.slice("token:".length);
      }
      if (entityId.startsWith("user:")) {
        return (
          !subscriberIdentity?.tokenId &&
          subscriberIdentity?.userId === entityId.slice("user:".length)
        );
      }
    }
    return false;
  }

  if (envelope.type === "embed.shell_event") {
    if (envelope.spaceId !== null) {
      const docAccess = evaluateScopeAccess(
        scope,
        "read",
        {
          spaceId: envelope.spaceId,
          kind: envelope.documentKind,
          tags: envelope.tags,
          resourceType: "document",
        },
        allSpaces,
      );
      if (!docAccess.allowed) {
        return false;
      }
    }
    if (
      envelope.payload.embedSessionId &&
      subscriberIdentity?.embedSessionId === envelope.payload.embedSessionId
    ) {
      return true;
    }
    if (
      envelope.payload.targetTokenId &&
      subscriberIdentity?.tokenId === envelope.payload.targetTokenId
    ) {
      return true;
    }
    if (
      envelope.payload.targetUserId &&
      subscriberIdentity?.userId === envelope.payload.targetUserId &&
      !subscriberIdentity.tokenId
    ) {
      return true;
    }
    return scope.permission === "admin" && scope.spaceIds === "*" && !subscriberIdentity?.tokenId;
  }

  if (envelope.spaceId === null) {
    return scope.permission === "admin" && scope.spaceIds === "*";
  }

  if (
    (envelope.type === "entity.changed" &&
      (envelope.payload.entity === "space" ||
        envelope.payload.entity === "briefing_job" ||
        (envelope.payload.entity === "briefing_run" && !envelope.documentId))) ||
    envelope.type === "briefing.wakeup" ||
    ((envelope.type === "agent.tool.started" || envelope.type === "agent.tool.finished") &&
      !envelope.documentId)
  ) {
    return evaluateScopeAccess(
      scope,
      "read",
      {
        spaceId: envelope.spaceId,
        resourceType: "space",
      },
      allSpaces,
    ).allowed;
  }

  return evaluateScopeAccess(
    scope,
    "read",
    {
      spaceId: envelope.spaceId,
      kind: envelope.documentKind,
      tags: envelope.tags,
      resourceType: "document",
    },
    allSpaces,
  ).allowed;
}

export interface SseHubDeps {
  readonly spaceRepo: SpaceRepo;
  readonly maxBufferSize?: number | undefined;
}

export class SseHub {
  private seq = 0;
  private readonly buffers = new Map<WorkspaceId, WorkspaceReplayBuffer>();
  private readonly replayWindows = new Set<OpenReplayWindow>();
  private readonly subscribers = new Map<string, SseSubscriber>();
  private readonly publishListeners = new Set<(envelope: InkadeEvent) => void>();
  private readonly spaceRepo: SpaceRepo;
  private readonly maxBufferSize: number;

  constructor(deps: SseHubDeps) {
    this.spaceRepo = deps.spaceRepo;
    this.maxBufferSize = deps.maxBufferSize ?? DEFAULT_MAX_BUFFER_SIZE;
  }

  get currentSeq(): number {
    return this.seq;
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
    for (const window of [...this.replayWindows]) {
      if (window.workspaceId === workspaceId) {
        this.replayWindows.delete(window);
      }
    }
  }

  private getWorkspaceBuffer(workspaceId: WorkspaceId): WorkspaceReplayBuffer {
    let buffer = this.buffers.get(workspaceId);
    if (!buffer) {
      buffer = { events: [], evictedThroughSeq: 0 };
      this.buffers.set(workspaceId, buffer);
    }
    return buffer;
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
    const buffer = this.getWorkspaceBuffer(workspaceId);
    const window: OpenReplayWindow = {
      workspaceId,
      events: buffer.events.filter((evt) => evt.seq > lastSeq),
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
    }
    const gapFromSeq = lastSeq < buffer.evictedThroughSeq ? lastSeq + 1 : null;
    return {
      events: window.events,
      gapFromSeq,
      close: () => {
        this.replayWindows.delete(window);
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

  private async getSpaces(workspaceId: WorkspaceId): Promise<readonly Space[]> {
    return this.spaceRepo.listSpaces(workspaceId, { includeArchived: true });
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
      const buffer = this.getWorkspaceBuffer(input.workspaceId);
      buffer.events.push(envelope);
      while (buffer.events.length > this.maxBufferSize) {
        const dropped = buffer.events.shift();
        if (dropped !== undefined && dropped.seq > buffer.evictedThroughSeq) {
          buffer.evictedThroughSeq = dropped.seq;
        }
      }
      for (const window of this.replayWindows) {
        if (window.workspaceId !== input.workspaceId) continue;
        window.events.push(envelope);
        if (window.events.length > this.maxBufferSize) {
          window.events.shift();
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
    void this.dispatch(envelope);
    return envelope;
  }

  private async dispatch(envelope: InkadeEvent): Promise<void> {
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
          await sub.send(envelope);
        } catch {
          this.subscribers.delete(sub.id);
        }
      }),
    );
  }
}
