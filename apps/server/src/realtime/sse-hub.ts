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

export function isEventVisibleToScope(
  envelope: InkadeEvent,
  scope: TokenScope,
  allSpaces: readonly Pick<Space, "id" | "parentId">[],
  subscriberIdentity?: SseSubscriberIdentity,
): boolean {
  if (envelope.type === "sync.poke") {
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
  private readonly buffer: InkadeEvent[] = [];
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
  }

  getEventsSince(lastSeq: number, workspaceId: WorkspaceId): InkadeEvent[] {
    return this.buffer.filter((evt) => evt.workspaceId === workspaceId && evt.seq > lastSeq);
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
      this.buffer.push(envelope);
      if (this.buffer.length > this.maxBufferSize) {
        this.buffer.shift();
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
