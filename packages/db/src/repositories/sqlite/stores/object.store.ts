import type {
  AdeThreadStatus,
  ApiTokenId,
  AuditBatchId,
  BriefingCitation,
  BriefingRunId,
  BriefingRunStatus,
  BriefingTriggerKind,
  CommentAnchor,
  CommentAnchorKind,
  CommentAuthorType,
  CommentColor,
  CommentStatus,
  AdeKind,
  ContentTrustTier,
  CreateEntityLinkInput,
  DocumentId,
  EntityCommentId,
  EntityLinkAnchor,
  EntityLinkRelationKind,
  EntityPropertySchemaId,
  EntityRef,
  OpenEntityType,
  EntityTypePattern,
  LinkId,
  PropertyFieldDefinition,
  PropertySchemaScopeType,
  SavedViewId,
  SpaceId,
  ThreadBindingId,
  SyncChangelogOp,
  TokenScope,
  UpdateEntityLinkInput,
  UpsertWorkspaceTagInput,
  UserId,
  WakeEnvelope,
  WakeEventId,
  WakeSourcePayload,
  WakeSenderKind,
  WakeReason,
  WorkspaceId,
  WorkspaceTagEntry,
} from "@inkade/core";
import type { SqliteRepoContext } from "../helpers/common.ts";
import type { EntityScopePushdownFilter } from "../scope-pushdown.ts";
import { createBatchTargetsStore } from "./object/batch-targets.ts";
import { createBriefingStore } from "./object/briefing.ts";
import { createContextPackStore } from "./object/context-pack.ts";
import { createEntityCommentStore } from "./object/entity-comment.ts";
import { createEntityLinkStore } from "./object/entity-link.ts";
import { createEntityPropertyStore } from "./object/entity-property.ts";
import { createEntityRootStore } from "../helpers/objects-root.ts";
import { createEntityTagStore } from "./object/entity-tag.ts";
import { createObjectOps } from "./object/object-ops.ts";
import { createObjectTypeOps } from "./object/object-type-ops.ts";
import { createIngestStore } from "./object/ingest.ts";
import { createSavedViewStore } from "./object/saved-view.ts";
import { createThreadBindingStore } from "./object/thread-binding.ts";
import { createWakeStore } from "./object/wake.ts";
import { createWorkspaceTagStore } from "./object/workspace-tag.ts";

/**
 * The `object` store: every entity-kernel persistence capability (entity roots/tags/links/comments/
 * properties, workspace tags, saved views, thread bindings, briefings, wake events, context packs,
 * ingest feeds/webhooks) plus the bounded polymorphic `batchLoadEntityTargets` loader.
 *
 * Composed from focused per-domain modules under `stores/object/` as one flat method bag so the
 * kernel exposes a single deep module instead of 13 narrow forwarding facades.
 */
export function createObjectStore(ctx: SqliteRepoContext) {
  return {
    ...createEntityRootStore(ctx),
    ...createEntityTagStore(ctx),
    ...createEntityLinkStore(ctx),
    ...createEntityCommentStore(ctx),
    ...createEntityPropertyStore(ctx),
    ...createWorkspaceTagStore(ctx),
    ...createSavedViewStore(ctx),
    ...createThreadBindingStore(ctx),
    ...createBriefingStore(ctx),
    ...createWakeStore(ctx),
    ...createContextPackStore(ctx),
    ...createIngestStore(ctx),
    ...createBatchTargetsStore(ctx),
    ...createObjectTypeOps(ctx),
    ...createObjectOps(ctx),
  };
}

export type ObjectStore = ReturnType<typeof createObjectStore>;

/*
 * Persistence-input and persisted-row contracts owned by the `object` store.
 *
 * These shapes used to live in the legacy port modules, which are being physically deleted. They
 * are concrete SQLite store contracts (not domain entities), so they live beside the store that
 * owns them (never in a type-only sibling) while all domain entity types still come from
 * `@inkade/core`.
 */

export interface EntityRootRecord {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId | null;
  readonly trashedAt: string | null;
}

export interface RegisterEntityRootInput {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId | null;
  readonly trashedAt?: string | null | undefined;
}

export interface ListEntityTagsOptions {
  readonly entityType?: OpenEntityType | undefined;
  readonly entityId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly tagKey?: string | undefined;
  readonly includeDeleted?: boolean | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
}

export interface EntityLinkEdge {
  readonly srcType: OpenEntityType;
  readonly srcId: string;
  readonly srcSpaceId: SpaceId;
  readonly dstType: OpenEntityType;
  readonly dstId: string;
  readonly dstSpaceId: SpaceId;
  readonly relationKind: EntityLinkRelationKind;
  readonly anchor: EntityLinkAnchor | null;
}

export interface ListEntityLinksOptions {
  readonly srcType?: OpenEntityType | undefined;
  readonly srcId?: string | undefined;
  readonly dstType?: OpenEntityType | undefined;
  readonly dstId?: string | undefined;
  readonly relationKind?: EntityLinkRelationKind | undefined;
  readonly includeUnresolved?: boolean | undefined;
  readonly scope?: EntityScopePushdownFilter | undefined;
  readonly before?: { readonly updatedAt: string; readonly id: string } | undefined;
  readonly limit?: number | undefined;
}

export interface CreateEntityLinkRepoInput extends CreateEntityLinkInput {
  readonly id?: LinkId | undefined;
  readonly srcSpaceId: SpaceId;
  readonly dstSpaceId?: SpaceId | null | undefined;
}

export interface UpdateEntityLinkRepoInput extends UpdateEntityLinkInput {
  readonly dstSpaceId?: SpaceId | null | undefined;
}

export interface ListEntityCommentsOptions {
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly spaceIds?: readonly SpaceId[] | undefined;
  readonly allowedEntityTypes?: readonly EntityTypePattern[] | undefined;
  readonly tagAllowlist?: readonly string[] | undefined;
  readonly tag?: string | undefined;
  readonly anchorKind?: CommentAnchorKind | undefined;
  readonly color?: CommentColor | undefined;
  readonly status?: CommentStatus | "all" | undefined;
  readonly allowedTrustTiers?: readonly ContentTrustTier[] | undefined;
  readonly query?: string | undefined;
  readonly includeDeleted?: boolean | undefined;
  readonly includeSystem?: boolean | undefined;
  readonly limit?: number | undefined;
  readonly offset?: number | undefined;
}

export interface ListInboxCommentRepliesOptions extends EntityScopePushdownFilter {
  readonly includeRead?: boolean | undefined;
  readonly before?: { readonly updatedAt: string; readonly id: string } | undefined;
  readonly limit?: number | undefined;
}

export interface CreateEntityCommentRepoInput {
  readonly id?: EntityCommentId | undefined;
  readonly spaceId: SpaceId;
  readonly targetType: OpenEntityType;
  readonly targetId: string;
  readonly parentId?: EntityCommentId | null | undefined;
  readonly anchorKind?: CommentAnchorKind | undefined;
  readonly color?: CommentColor | undefined;
  readonly anchor?: CommentAnchor | null | undefined;
  readonly bodyMarkdown: string;
  readonly trustTier?: ContentTrustTier | undefined;
  readonly authorType: CommentAuthorType;
  readonly authorId?: string | null | undefined;
  readonly authorName: string;
  readonly bindingId?: ThreadBindingId | null | undefined;
}

export interface UpsertEntityPropertySchemaRepoInput {
  readonly id?: EntityPropertySchemaId | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  readonly entityType: OpenEntityType;
  readonly scopeType: PropertySchemaScopeType;
  readonly scopeId?: string | null | undefined;
  readonly fields: readonly PropertyFieldDefinition[];
}

export interface QueryEntityPropertyFilter {
  readonly entityType: OpenEntityType;
  readonly fieldKey: string;
  readonly valueText?: string | undefined;
  readonly valueNumIntMin?: number | undefined;
  readonly valueNumIntMax?: number | undefined;
  readonly valueDateFrom?: string | undefined;
  readonly valueDateTo?: string | undefined;
  readonly valueBool?: boolean | undefined;
  readonly scope?: EntityScopePushdownFilter | undefined;
}

export interface WorkspaceTagMutationResult {
  readonly tag: WorkspaceTagEntry;
  readonly affectedEntities: readonly EntityRef[];
  readonly updatedSavedViewIds: readonly SavedViewId[];
}

export interface WorkspaceTagDeleteResult {
  readonly deleted: boolean;
  readonly affectedEntities: readonly EntityRef[];
  readonly updatedSavedViewIds: readonly SavedViewId[];
}

export type WorkspaceTagMetaPatchInput = Omit<UpsertWorkspaceTagInput, "renameTo" | "mergeInto">;

export interface ListSavedViewsOptions {
  readonly targetEntityType?: OpenEntityType | undefined;
}

export interface ListThreadBindingsOptions {
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly status?: AdeThreadStatus | undefined;
  readonly includeReleased?: boolean | undefined;
}

/** Audit metadata recorded with a briefing job and never editable through the job payload. */
export interface BriefingJobCreationAudit {
  readonly createdByTokenId?: ApiTokenId | null | undefined;
  readonly creatorPrincipalId?: UserId | ApiTokenId | null | undefined;
  readonly creatorScope?: TokenScope | null | undefined;
}

export interface ListBriefingRunsOptions {
  readonly jobId?: BriefingRunId | string | undefined;
  readonly status?: BriefingRunStatus | undefined;
  readonly includeDismissed?: boolean | undefined;
  readonly undismissedOnly?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface CreateBriefingRunInput {
  readonly id?: BriefingRunId | string | undefined;
  readonly jobId: string;
  readonly triggerKind: BriefingTriggerKind;
  readonly status: BriefingRunStatus;
  readonly batchId?: AuditBatchId | string | null | undefined;
  readonly documentId?: DocumentId | string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly citations?: readonly BriefingCitation[] | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly durationMs?: number | null | undefined;
  readonly startedAt?: string | undefined;
  readonly finishedAt?: string | null | undefined;
}

export interface UpdateBriefingRunInput {
  readonly status?: BriefingRunStatus | undefined;
  readonly batchId?: AuditBatchId | string | null | undefined;
  readonly documentId?: DocumentId | string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly citations?: readonly BriefingCitation[] | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly dismissedAt?: string | null | undefined;
  readonly durationMs?: number | null | undefined;
  readonly finishedAt?: string | null | undefined;
}

export interface CoalescedWakeFields {
  readonly senderKind: WakeSenderKind;
  readonly senderName: string;
  readonly summary: string;
  readonly formattedPromptText: string;
  readonly sourcePayload: WakeSourcePayload;
}

export interface EnqueueWakeEventRepoInput {
  readonly id?: WakeEventId | undefined;
  readonly bindingId: ThreadBindingId | null;
  readonly targetType: OpenEntityType;
  readonly targetId: string;
  readonly targetTitle: string;
  readonly targetTrashedAt?: string | null | undefined;
  readonly commentId?: EntityCommentId | null | undefined;
  readonly rootWakeId?: WakeEventId | null | undefined;
  readonly hop?: number | undefined;
  readonly senderPrincipalId?: string | null | undefined;
  readonly targetAdeKind: AdeKind | null;
  readonly targetExternalThreadId: string | null;
  readonly targetWorkspacePath: string | null;
  readonly targetTokenId?: ApiTokenId | null | undefined;
  readonly senderKind: WakeSenderKind;
  readonly senderName: string;
  readonly reason: WakeReason;
  readonly summary: string;
  readonly formattedPromptText: string;
  readonly sourcePayload: WakeSourcePayload;
  readonly dedupeKey: string | null;
  readonly coalesceSinceIso?: string | null | undefined;
  readonly createdAt?: string | undefined;
  readonly onCoalesce?: ((existing: WakeEnvelope) => CoalescedWakeFields) | undefined;
}

export interface ListPendingWakeEventsOptions {
  readonly adeKind?: string | undefined;
  readonly externalThreadId?: string | undefined;
  readonly workspacePath?: string | undefined;
  readonly bindingId?: ThreadBindingId | undefined;
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
  readonly targetTokenId?: ApiTokenId | null | undefined;
  readonly excludeTrashedEntities?: boolean | undefined;
  readonly allowedSpaceIds?: readonly SpaceId[] | undefined;
  readonly limit?: number | undefined;
}

export interface ClaimUnownedWakeEventsInput {
  readonly target: EntityRef;
  readonly bindingId: ThreadBindingId | null;
  readonly adeKind: AdeKind;
  readonly externalThreadId: string;
  readonly workspacePath?: string | null | undefined;
  readonly fallbackBindingTitle?: string | undefined;
  readonly buildTransferPrompt: (wake: WakeEnvelope) => string;
}

export interface SyncWorkspaceStateRecord {
  readonly workspaceId: WorkspaceId;
  readonly syncEpoch: string;
  readonly currentSeq: number;
  readonly minRetainedSeq: number;
  readonly schemaVersion: number;
  readonly updatedAt: string;
}

export interface SyncChangeRecordInput {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly op: SyncChangelogOp;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly spaceId?: SpaceId | null | undefined;
  readonly prevSpaceId?: SpaceId | null | undefined;
  readonly entitySubtype?: string | null | undefined;
  readonly visibility?: string | null | undefined;
  readonly occurredAt?: string | undefined;
}
