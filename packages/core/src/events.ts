import type { HostToInkadeMessage, InkadeToHostMessage } from "./embed-bridge.ts";
import type { AuditRollbackResult, BatchRollbackResult } from "./agent-control.ts";
import type {
  ApiTokenId,
  AuditBatchId,
  BriefingJobId,
  BriefingRunId,
  DocumentId,
  EventId,
  HighlightId,
  SpaceId,
  ThreadBindingId,
  UserId,
  WakeEventId,
  WorkspaceId,
} from "./ids.ts";
import type {
  BridgeSessionRecord,
  WakeDeliveryStatus,
  WakeEnvelope,
} from "./wake.ts";
import type {
  ActorType,
  BriefingTargetConfig,
  DocumentKind,
  ScopeEffectiveSummary,
} from "./types/index.ts";

export interface AgentToolActivityPayload {
  readonly invocationId: string;
  readonly transport: "mcp" | "rest";
  readonly toolName: string;
  readonly tokenId: ApiTokenId | null;
  readonly tokenName: string | null;
  readonly mutating: boolean;
  readonly status?: "ok" | "error" | "denied" | undefined;
  readonly durationMs?: number | undefined;
}

export type InkadeEntityKind =
  | "document"
  | "outline"
  | "thread_binding"
  | "highlight"
  | "template"
  | "share_link"
  | "saved_view"
  | "space"
  | "workspace_tag"
  | "space_schema"
  | "calendar_subscription"
  | "token"
  | "preferences"
  | "context_pack"
  | "document_asset"
  | "document_artifact"
  | "rss_feed"
  | "ingest_webhook"
  | "briefing_job"
  | "briefing_run";

export type InkadeEntityChangeAction =
  | "created"
  | "updated"
  | "deleted"
  | "trashed"
  | "restored"
  | "moved"
  | "batch_mutated"
  | "rolled_over"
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
  readonly entityId?: string | null | undefined;
  readonly relatedDocumentId?: DocumentId | null | undefined;
  readonly highlightId?: HighlightId | null | undefined;
  readonly targetTokenId?: ApiTokenId | null | undefined;
  readonly targetUserId?: UserId | null | undefined;
  readonly meta?: Readonly<Record<string, unknown>> | undefined;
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
    readonly documentId: DocumentId;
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
  readonly documentId?: DocumentId | undefined;
  readonly documentKind?: DocumentKind | undefined;
  readonly tags?: readonly string[] | undefined;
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
