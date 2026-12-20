import { z } from "zod";
import { openEntityTypeSchema, type OpenEntityType } from "../open-objects/types.ts";
import {
  apiTokenIdSchema,
  auditBatchIdSchema,
  documentIdSchema,
  entityCommentIdSchema,
  entityPropertySchemaIdSchema,
  linkIdSchema,
  projectIdSchema,
  projectMilestoneIdSchema,
  spaceIdSchema,
  taskIdSchema,
  workflowStateIdSchema,
  type ApiTokenId,
  type AuditBatchId,
  type AuditLogId,
  type DocumentId,
  type RevisionId,
  type SpaceId,
  type WorkspaceId,
} from "../ids.ts";
import {
  auditDecisionSchema,
  auditTransportSchema,
  dailyDateSchema,
  entityTypeSchema,
  isoTimestampSchema,
  type AuditDecision,
  type AuditPrincipalKind,
  type AuditTransport,
  type ExecutionMode,
} from "./common.ts";
import type { DiffPreview } from "./document.ts";
import {
  commentAnchorKindSchema,
  commentColorSchema,
  commentStatusSchema,
} from "./entity-comment.ts";
import {
  entityLinkReanchorStatusSchema,
  entityLinkRelationKindSchema,
} from "./entity-link.ts";
import { projectStatusSchema } from "./project.ts";
import {
  propertyFieldDefinitionSchema,
  propertySchemaScopeTypeSchema,
} from "./property-schema.ts";
import { taskPrioritySchema } from "./task.ts";
import { workflowScopeTypeSchema, workflowStateCategorySchema } from "./workflow.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const AUDIT_UNDO_PAYLOAD_MAX_BYTES = 65_536 as const;

export const MUTATION_BATCH_STATUSES = /*#__PURE__*/ defineLiteralSet([
  "active",
  "rolled_back",
  "partially_rolled_back",
]);
export type MutationBatchStatus = (typeof MUTATION_BATCH_STATUSES.values)[number];
export const mutationBatchStatusSchema = z.enum(MUTATION_BATCH_STATUSES.values);

const boundedEntityIdSchema = z.string().trim().min(1).max(160);

const taskPriorFieldsSchema = z
  .object({
    title: z.string().max(1000).optional(),
    descriptionMarkdown: z.string().max(32_768).optional(),
    statusId: workflowStateIdSchema.optional(),
    priority: taskPrioritySchema.optional(),
    projectId: projectIdSchema.nullable().optional(),
    milestoneId: projectMilestoneIdSchema.nullable().optional(),
    scheduledDate: dailyDateSchema.nullable().optional(),
    scheduledEndDate: dailyDateSchema.nullable().optional(),
    dueDate: dailyDateSchema.nullable().optional(),
    assigneeId: z.string().max(128).nullable().optional(),
    version: z.number().int().positive().optional(),
  })
  .strict();

const projectPriorFieldsSchema = z
  .object({
    name: z.string().max(300).optional(),
    summary: z.string().max(4000).optional(),
    status: projectStatusSchema.optional(),
    version: z.number().int().positive().optional(),
  })
  .strict();

export const auditUndoPayloadSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("entity_property_schema_restore"),
      schemaId: entityPropertySchemaIdSchema,
      entityType: entityTypeSchema,
      scopeType: propertySchemaScopeTypeSchema,
      scopeId: z.string().trim().min(1).max(128).nullable(),
      priorFields: propertyFieldDefinitionSchema.array().max(60),
      priorSchemaVersion: z.number().int().nonnegative(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("task_restore"),
      taskId: taskIdSchema,
      spaceId: spaceIdSchema,
      priorTrashedAt: isoTimestampSchema.nullable().optional(),
      priorFields: taskPriorFieldsSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("task_delete"),
      taskId: taskIdSchema,
      cascadeChildTaskIds: z.array(taskIdSchema).max(200).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("project_restore"),
      projectId: projectIdSchema,
      spaceId: spaceIdSchema,
      priorArchivedAt: isoTimestampSchema.nullable().optional(),
      priorFields: projectPriorFieldsSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("project_delete"),
      projectId: projectIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("workflow_state_restore"),
      stateId: workflowStateIdSchema,
      scopeType: workflowScopeTypeSchema,
      scopeId: z.string().trim().min(1).max(128).nullable(),
      name: z.string().trim().min(1).max(80),
      category: workflowStateCategorySchema,
      color: z.string().trim().min(1).max(32),
      position: z.number().int().min(0).max(10_000),
      isDefault: z.boolean(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("workflow_state_delete"),
      stateId: workflowStateIdSchema,
      fallbackStateId: workflowStateIdSchema,
      migratedTaskIds: z.array(taskIdSchema).max(500).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("entity_link_restore"),
      linkId: linkIdSchema,
      srcType: entityTypeSchema,
      srcId: boundedEntityIdSchema,
      srcSpaceId: spaceIdSchema,
      dstType: entityTypeSchema,
      dstId: boundedEntityIdSchema.nullable(),
      dstSpaceId: spaceIdSchema.nullable(),
      dstUnresolvedKey: z.string().max(300).nullable(),
      relationKind: entityLinkRelationKindSchema,
      reanchorStatus: entityLinkReanchorStatusSchema,
      version: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("entity_link_delete"),
      linkId: linkIdSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("entity_comment_restore"),
      commentId: entityCommentIdSchema,
      spaceId: spaceIdSchema,
      targetType: entityTypeSchema,
      targetId: boundedEntityIdSchema,
      parentId: entityCommentIdSchema.nullable(),
      anchorKind: commentAnchorKindSchema,
      color: commentColorSchema,
      bodyMarkdown: z.string().max(16_384),
      status: commentStatusSchema,
      version: z.number().int().positive(),
    })
    .strict(),
  z
    .object({
      kind: z.literal("entity_comment_delete"),
      commentId: entityCommentIdSchema,
    })
    .strict(),
]);
export type AuditUndoPayload = z.infer<typeof auditUndoPayloadSchema>;

export interface MutationBatchRecord {
  readonly id: AuditBatchId;
  readonly workspaceId: WorkspaceId;
  readonly principalKind: AuditPrincipalKind;
  readonly tokenId: ApiTokenId | null;
  readonly tokenName: string | null;
  readonly transport: AuditTransport;
  readonly executionMode: ExecutionMode;
  readonly summary: string | null;
  readonly status: MutationBatchStatus;
  readonly reversedByAuditId: AuditLogId | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface AuditLogRecord {
  readonly id: AuditLogId;
  readonly workspaceId: WorkspaceId;
  readonly principalKind: AuditPrincipalKind;
  readonly tokenId: ApiTokenId | null;
  readonly tokenName: string | null;
  readonly transport: AuditTransport;
  readonly action: string;
  readonly resource: string;
  readonly spaceId: SpaceId | null;
  readonly documentId?: DocumentId | null | undefined;
  readonly entityType: OpenEntityType | null;
  readonly entityId: string | null;
  readonly entityVersionBefore?: number | null | undefined;
  readonly entityVersionAfter?: number | null | undefined;
  readonly decision: AuditDecision;
  readonly reason: string | null;
  readonly summary: string | null;
  readonly createdAt: string;
  readonly beforeRevisionId?: RevisionId | null | undefined;
  readonly afterRevisionId?: RevisionId | null | undefined;
  readonly diffPreview?: DiffPreview | null | undefined;
  readonly reversible?: boolean | undefined;
  readonly irreversibleReason?: string | null | undefined;
  readonly batchId?: AuditBatchId | null | undefined;
  readonly executionMode?: ExecutionMode | undefined;
  readonly reversedByAuditId?: AuditLogId | null | undefined;
  readonly undoPayload?: AuditUndoPayload | null | undefined;
}

export type AuditLogEntry = AuditLogRecord;

export const listAuditLogsQuerySchema = z.object({
  tokenId: apiTokenIdSchema.optional(),
  documentId: documentIdSchema.optional(),
  entityType: openEntityTypeSchema.optional(),
  entityId: boundedEntityIdSchema.optional(),
  batchId: auditBatchIdSchema.optional(),
  decision: auditDecisionSchema.optional(),
  transport: auditTransportSchema.optional(),
  action: z.string().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
  offset: z.coerce.number().int().min(0).default(0),
});
export type ListAuditLogsQuery = z.input<typeof listAuditLogsQuerySchema>;
export type ParsedListAuditLogsQuery = z.infer<typeof listAuditLogsQuerySchema>;
