import type { CustomEntityType, OpenEntityType } from "./open-objects/types.ts";
import type { AuditRollbackResult, BatchRollbackResult } from "./agent-control.ts";
import type { HostToInkadeMessage, InkadeToHostMessage } from "./embed-bridge.ts";
import type {
  ApiTokenId,
  AuditBatchId,
  BriefingJobId,
  BriefingRunId,
  DocumentId,
  EntityCommentId,
  EventId,
  ProjectId,
  SpaceId,
  TaskId,
  ThreadBindingId,
  UserId,
  WakeEventId,
  WorkspaceId,
} from "./ids.ts";
import type {
  ActorType,
  AuditTransport,
  BriefingTargetConfig,
  ContentTrustTier,
  DocumentKind,
  EntityRef,
  EntityType,
  ScopeEffectiveSummary,
} from "./types/index.ts";
import type {
  BridgeSessionRecord,
  WakeDeliveryStatus,
  WakeEnvelope,
} from "./wake.ts";

export interface AgentToolActivityPayload {
  readonly invocationId: string;
  readonly transport: Exclude<AuditTransport, "system">;
  readonly toolName: string;
  readonly tokenId: ApiTokenId | null;
  readonly tokenName: string | null;
  readonly mutating: boolean;
  readonly status?: "ok" | "error" | "denied" | undefined;
  readonly durationMs?: number | undefined;
}

export type InkadeEntityKind =
  | EntityType
  | CustomEntityType
  | "template"
  | "preferences"
  | "context_pack"
  | "rss_feed"
  | "ingest_webhook"
  | "briefing_job"
  | "briefing_run"
  | "artifact";

export type InkadeEntityChangeAction =
  | "created"
  | "updated"
  | "deleted"
  | "trashed"
  | "restored"
  | "moved"
  | "batch_mutated"
  | "claimed"
  | "approved"
  | "steered"
  | "commented"
  | "resolved"
  | "revoked"
  | "archived"
  | "synced"
  | "ingested"
  | "succeeded"
  | "failed"
  | "dismissed";

export interface EntityChangedPayload {
  readonly entity: InkadeEntityKind;
  readonly action: InkadeEntityChangeAction;
  readonly entityId: string | null;
  readonly entitySubtype: string | null;
  readonly target: EntityRef | null;
  readonly relatedDocumentId: DocumentId | null;
  readonly commentId: EntityCommentId | null;
  readonly taskId: TaskId | null;
  readonly projectId: ProjectId | null;
  readonly targetTokenId: ApiTokenId | null;
  readonly targetUserId: UserId | null;
  readonly meta: Readonly<Record<string, unknown>> | null;
}

export interface EntityChangedPayloadInput {
  readonly entity: InkadeEntityKind;
  readonly action: InkadeEntityChangeAction;
  readonly entityId?: string | null | undefined;
  readonly entitySubtype?: string | null | undefined;
  readonly target?: EntityRef | null | undefined;
  readonly relatedDocumentId?: DocumentId | null | undefined;
  readonly commentId?: EntityCommentId | null | undefined;
  readonly taskId?: TaskId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
  readonly targetTokenId?: ApiTokenId | null | undefined;
  readonly targetUserId?: UserId | null | undefined;
  readonly meta?: Readonly<Record<string, unknown>> | null | undefined;
}

/**
 * Normalizes an `entity.changed` payload so every nullable field is explicitly present as `T | null`.
 */
export function createEntityChangedPayload(input: EntityChangedPayloadInput): EntityChangedPayload {
  return {
    entity: input.entity,
    action: input.action,
    entityId: input.entityId ?? null,
    entitySubtype: input.entitySubtype ?? null,
    target: input.target ?? null,
    relatedDocumentId: input.relatedDocumentId ?? null,
    commentId: input.commentId ?? null,
    taskId: input.taskId ?? null,
    projectId: input.projectId ?? null,
    targetTokenId: input.targetTokenId ?? null,
    targetUserId: input.targetUserId ?? null,
    meta: input.meta ?? null,
  };
}

export interface InkadeEventPayloadMap {
  readonly "entity.changed": EntityChangedPayload;
  readonly "agent.tool.started": AgentToolActivityPayload;
  readonly "agent.tool.finished": AgentToolActivityPayload;
  readonly "wake.enqueued": {
    readonly wake: WakeEnvelope;
  };
  readonly "wake.acked": {
    readonly wakeId: WakeEventId;
    readonly bindingId: ThreadBindingId | null;
    readonly target?: EntityRef | null | undefined;
    readonly documentId?: DocumentId | null | undefined;
    readonly deliveryStatus: WakeDeliveryStatus;
    readonly ackedAt: string | null;
  };
  readonly "bridge.session.updated": {
    readonly action: "heartbeat" | "offline";
    readonly session: BridgeSessionRecord;
  };
  readonly "briefing.wakeup": {
    readonly runId: BriefingRunId;
    readonly jobId: BriefingJobId;
    readonly jobName: string;
    readonly batchId: AuditBatchId;
    readonly bindingId: ThreadBindingId | null;
    readonly prompt: string;
    readonly allowedDocumentIds: readonly DocumentId[];
    readonly contextPackSlugs: readonly string[];
    readonly target: BriefingTargetConfig;
    readonly scopeSummary: ScopeEffectiveSummary;
  };
  readonly "embed.shell_event":
    | {
        readonly direction: "host_to_inkade";
        readonly embedSessionId: string | null;
        readonly targetTokenId?: ApiTokenId | null | undefined;
        readonly targetUserId?: UserId | null | undefined;
        readonly message: HostToInkadeMessage;
      }
    | {
        readonly direction: "inkade_to_host";
        readonly embedSessionId: string | null;
        readonly targetTokenId?: ApiTokenId | null | undefined;
        readonly targetUserId?: UserId | null | undefined;
        readonly message: InkadeToHostMessage;
      };
  readonly "audit.rolled_back": AuditRollbackResult;
  readonly "audit.batch_rolled_back": BatchRollbackResult;
  readonly "import.committed": {
    readonly batchId: AuditBatchId;
    readonly createdCount: number;
    readonly updatedCount: number;
  };
  readonly "sync.poke": {
    readonly syncSeq: number;
    readonly syncEpoch: string;
    readonly reason?: string | undefined;
    readonly entityTypes?: readonly string[] | undefined;
  };
}

export type InkadeEventType = keyof InkadeEventPayloadMap;

export interface InkadeEventEnvelopeBase {
  readonly seq: number;
  readonly eventId: EventId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId | null;
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly documentId?: DocumentId | undefined;
  readonly documentKind?: DocumentKind | undefined;
  readonly tags?: readonly string[] | undefined;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly actorType: ActorType;
  readonly timestamp: string;
}

export type InkadeEvent<K extends InkadeEventType = InkadeEventType> = {
  [T in K]: InkadeEventEnvelopeBase & {
    readonly type: T;
    readonly payload: InkadeEventPayloadMap[T];
  };
}[K];

export type PublishableInkadeEvent<K extends InkadeEventType = InkadeEventType> = {
  [T in K]: Omit<InkadeEvent<T>, "seq" | "eventId" | "timestamp">;
}[K];

export type InkadeEventEnvelope<K extends InkadeEventType = InkadeEventType> = InkadeEvent<K>;
