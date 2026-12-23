import { z } from "zod";
import {
  asAuditLogId,
  asOutlineNodeId,
  type ApiTokenId,
  type AuditBatchId,
  type AuditLogId,
  type DocumentId,
  type OutlineNodeId,
  type RevisionId,
  type SpaceId,
  type ThreadBindingId,
} from "./ids.ts";
import {
  agentApprovalDecisionSchema,
  agentSteeringModeSchema,
  auditUndoPayloadSchema,
  selectionAnchorSchema,
  type AdeThreadBinding,
  type AuditLogRecord,
  type AuditPrincipalKind,
  type AuditUndoPayload,
  type DocumentRecord,
  type EntityRef,
  type OpenEntityType,
  type ExecutionMode,
  type OutlineNode,
  type SelectionAnchor,
  type TokenPermission,
} from "./types/index.ts";
import { isPlainRecord } from "./utils/object.ts";
import { defineLiteralSet } from "./domain-literals.ts";
import { ADE_THREAD_STATUSES, AUDIT_DECISIONS, CORE_ENTITY_TYPES } from "./types/common.ts";

export {
  deriveQuietGovernanceSummary,
  quietModeToScopePatch,
  type QuietGovernanceSummary,
} from "./scope.ts";

export const DEFAULT_WORKSPACE_STORAGE_QUOTA_BYTES = 1024 * 1024 * 1024;

export const approveThreadBindingInputSchema = z.object({
  // Required while a prompt is pending: the server rejects a decision on a prompt that has since changed.
  approvalId: z.string().trim().min(1).max(120).optional(),
  decision: agentApprovalDecisionSchema,
  note: z.string().trim().max(1000).optional(),
  alwaysAllow: z.boolean().optional(),
});
export type ApproveThreadBindingInput = z.infer<typeof approveThreadBindingInputSchema>;

export const steerThreadBindingInputSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  mode: agentSteeringModeSchema.default("queued"),
});
export type SteerThreadBindingInput = z.infer<typeof steerThreadBindingInputSchema>;
export type SteerThreadBindingRequestInput = z.input<typeof steerThreadBindingInputSchema>;

export const THREAD_CONFLICT_SCOPES = /*#__PURE__*/ defineLiteralSet([
  "delegate_race",
  "node",
  "selection",
  "entity",
  "document",
]);
export type ThreadConflictScope = (typeof THREAD_CONFLICT_SCOPES.values)[number];

export interface ThreadConflictItem {
  readonly entityKey: string;
  readonly target: EntityRef;
  readonly scope: ThreadConflictScope;
  readonly nodeId: OutlineNodeId | null;
  readonly bindingIds: readonly ThreadBindingId[];
  readonly bindings: readonly AdeThreadBinding[];
  readonly reason: string;
}

export const STORAGE_BUCKET_KEYS = /*#__PURE__*/ defineLiteralSet([
  "articles",
  "outlines",
  "clips",
  "embeddings",
  "attachments",
]);
export type StorageBucketKey = (typeof STORAGE_BUCKET_KEYS.values)[number];

export interface StorageBucketStats {
  readonly key: StorageBucketKey;
  readonly count: number;
  readonly bytes: number;
}

export interface WorkspaceRuntimeTopology {
  readonly blobDriver: "local" | "s3";
  /** Non-secret bucket label ONLY when blobDriver === "s3". Never includes endpoint/credentials. */
  readonly blobBucket?: string | undefined;
  readonly workerMode: "embedded" | "remote";
  readonly pendingFtsJobs: number;
  readonly failedFtsJobs: number;
  readonly pendingWorkerJobs: number;
  readonly leasedWorkerJobs: number;
  readonly failedWorkerJobs: number;
}

export interface StorageBucketsResponse {
  readonly articleCount: number;
  readonly outlineCount: number;
  readonly clipCount: number;
  readonly totalDocumentCount: number;
  readonly trashedDocumentCount: number;
  readonly indexedCount: number;
  readonly attachmentCount: number;
  readonly attachmentBytes: number;
  readonly contentBytes: number;
  readonly totalUsedBytes: number;
  readonly quotaLimitBytes: number;
  readonly usedRatio: number;
  readonly remainingPercent: number;
  readonly buckets: readonly StorageBucketStats[];
  readonly runtimeTopology?: WorkspaceRuntimeTopology | undefined;
}

export interface ComputeEntityCascadeOptions {
  readonly currentEntityVersion?: number | null | undefined;
  readonly currentDocumentRevisionId?: RevisionId | null | undefined;
}

export interface EntityCascadePreview {
  readonly targetId: AuditLogId;
  readonly target: EntityRef | null;
  readonly targetFound: boolean;
  readonly reversible: boolean;
  readonly versionConflict: boolean;
  readonly expectedVersionAfter: number | null;
  readonly currentEntityVersion: number | null;
  readonly expectedRevisionAfter: RevisionId | null;
  readonly currentDocumentRevisionId: RevisionId | null;
  readonly affectedAuditIds: readonly AuditLogId[];
  readonly affectedEntries: readonly AuditLogRecord[];
  readonly totalAffectedCount: number;
}

export const BATCH_ROLLBACK_COMPENSATION_MODES = /*#__PURE__*/ defineLiteralSet([
  "restore_revision",
  "move_to_trash",
  "purge_created",
  "undo_entity",
  "delete_empty_space",
]);
export type BatchRollbackCompensationMode =
  (typeof BATCH_ROLLBACK_COMPENSATION_MODES.values)[number];

export const BATCH_ROLLBACK_IRREVERSIBLE_REASONS = /*#__PURE__*/ defineLiteralSet([
  "PERMISSION_NARROWED",
  "REVISION_MISSING",
  "ALREADY_REVERSED",
  "ENTITY_TRASHED",
  "ENTITY_NOT_FOUND",
  "NON_EMPTY_SPACE",
  "UNSUPPORTED_ACTION",
]);
export type BatchRollbackIrreversibleReason =
  (typeof BATCH_ROLLBACK_IRREVERSIBLE_REASONS.values)[number];

export const BATCH_ROLLBACK_PREVIEW_BUCKETS = /*#__PURE__*/ defineLiteralSet([
  "reversible",
  "needs_comparison",
  "irreversible",
]);
export type BatchRollbackPreviewBucket =
  (typeof BATCH_ROLLBACK_PREVIEW_BUCKETS.values)[number];

export const BATCH_ROLLBACK_OPERATION_TYPES = /*#__PURE__*/ defineLiteralSet([
  "create",
  "update",
  "move",
  "soft_delete",
  "other",
]);
export type BatchRollbackOperationType =
  (typeof BATCH_ROLLBACK_OPERATION_TYPES.values)[number];

export interface AuditRollbackResult {
  readonly target: EntityRef;
  readonly restoredRevisionId?: RevisionId | null | undefined;
  readonly restoredVersion?: number | null | undefined;
  readonly trashedDocumentId?: DocumentId | undefined;
  readonly compensationMode?: BatchRollbackCompensationMode | undefined;
  readonly rollbackAuditLog: AuditLogRecord;
  readonly affectedAuditIds: readonly AuditLogId[];
  readonly document?: DocumentRecord | undefined;
  readonly nodes?: readonly OutlineNode[] | undefined;
}

export const batchRollbackInputSchema = z.object({
  force: z.boolean().optional(),
  /** Defaults to false: newly created documents move to Trash (soft-delete) with regular write scope. */
  purgeCreated: z.boolean().optional(),
});
export type BatchRollbackInput = z.infer<typeof batchRollbackInputSchema>;

export interface BatchRollbackConflict {
  readonly target: EntityRef;
  readonly targetTitle: string;
  readonly conflictReason: string;
  readonly conflictingAuditIds: readonly AuditLogId[];
  readonly latestHumanEditAt: string | null;
}

export interface BatchRollbackPreviewItem {
  readonly auditLogId: AuditLogId;
  readonly target: EntityRef | null;
  readonly targetTitle: string | null;
  readonly objectType: OpenEntityType | null;
  readonly action: string;
  readonly operationType: BatchRollbackOperationType;
  readonly actorKind: AuditPrincipalKind;
  readonly actorName: string | null;
  readonly bucket: BatchRollbackPreviewBucket;
  readonly compensation: BatchRollbackCompensationMode | null;
  readonly reasonCode: BatchRollbackIrreversibleReason | null;
  readonly conflictReason: string | null;
  readonly latestHumanEditAt: string | null;
  readonly revisionEvidenceComplete: boolean;
  readonly alreadyReversed: boolean;
  readonly createdAt: string;
}

export interface BatchRollbackPreviewResult {
  readonly batchId: AuditBatchId;
  readonly actorKinds: readonly AuditPrincipalKind[];
  readonly actorNames: readonly string[];
  readonly callerPermission: TokenPermission;
  readonly callerDenyHardDelete: boolean;
  readonly totalEntries: number;
  readonly reversible: readonly BatchRollbackPreviewItem[];
  readonly needsComparison: readonly BatchRollbackPreviewItem[];
  readonly irreversible: readonly BatchRollbackPreviewItem[];
  readonly skippedAlreadyReversedCount: number;
  readonly hasCreatedDocuments: boolean;
  readonly createdDocumentCompensation:
    | typeof BATCH_ROLLBACK_COMPENSATION_MODES.byKey.MoveToTrash
    | typeof BATCH_ROLLBACK_COMPENSATION_MODES.byKey.PurgeCreated
    | null;
  readonly redactedCount: number;
  readonly canExecuteBatch: boolean;
  readonly blockingReasonCode: BatchRollbackIrreversibleReason | null;
  readonly generatedAt: string;
}

export interface BatchRollbackItemResult {
  readonly auditLogId: AuditLogId;
  readonly target: EntityRef;
  readonly restoredRevisionId?: RevisionId | null | undefined;
  readonly restoredVersion?: number | null | undefined;
  readonly rollbackAuditLog: AuditLogRecord;
  readonly document?: DocumentRecord | undefined;
  readonly nodes?: readonly OutlineNode[] | undefined;
}

export interface BatchRollbackResult {
  readonly batchId: AuditBatchId;
  readonly rolledBackCount: number;
  readonly skippedAlreadyReversedCount: number;
  readonly conflicts: readonly BatchRollbackConflict[];
  readonly items: readonly BatchRollbackItemResult[];
  readonly trashedDocumentIds?: readonly DocumentId[] | undefined;
  readonly deletedDocumentIds?: readonly DocumentId[] | undefined;
  readonly deletedSpaceIds?: readonly SpaceId[] | undefined;
  readonly restoredSchemaSpaceIds?: readonly SpaceId[] | undefined;
}

export interface AuditBatchDigestSummary {
  readonly batchId: AuditBatchId;
  readonly executionMode: ExecutionMode;
  readonly tokenId: ApiTokenId | null;
  readonly tokenName: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly targets: readonly EntityRef[];
  readonly mutationCount: number;
  readonly reversible: boolean;
  readonly reversed: boolean;
  readonly summary: string;
}

export interface RenderOutlineMarkdownOptions {
  readonly rootParentId?: OutlineNodeId | null | undefined;
  readonly notePrefix?: string | undefined;
}

/**
 * Renders pure outline nodes deterministically into indented Markdown bullets without any legacy task columns.
 */
export function renderOutlineNodesToMarkdown(
  nodes: readonly OutlineNode[],
  options?: RenderOutlineMarkdownOptions,
): string {
  const activeNodes = nodes.filter((node) => node.deletedAt === null);
  if (activeNodes.length === 0) return "";

  const childrenMap = new Map<OutlineNodeId | null, OutlineNode[]>();
  for (const node of activeNodes) {
    const list = childrenMap.get(node.parentNodeId);
    if (list) list.push(node);
    else childrenMap.set(node.parentNodeId, [node]);
  }

  for (const list of childrenMap.values()) {
    list.sort((a, b) => {
      if (a.orderKey !== b.orderKey) {
        return a.orderKey < b.orderKey ? -1 : 1;
      }
      return a.id.localeCompare(b.id);
    });
  }

  const lines: string[] = [];
  const visited = new Set<OutlineNodeId>();
  const notePrefix = options?.notePrefix ?? "> ";

  const walk = (parentId: OutlineNodeId | null, depth: number): void => {
    const children = childrenMap.get(parentId) ?? [];
    for (const child of children) {
      if (visited.has(child.id)) continue;
      visited.add(child.id);
      const indent = "  ".repeat(depth);
      const bullet = child.checked === null ? "-" : child.checked ? "- [x]" : "- [ ]";
      const rawBody = child.contentMarkdown.trimEnd();
      const body =
        rawBody ||
        (child.embeddedEntity
          ? `[${child.embeddedEntity.entityType}:${child.embeddedEntity.entityId}]`
          : "");
      lines.push(`${indent}${bullet} ${body}`);
      if (child.noteMarkdown && child.noteMarkdown.trim().length > 0) {
        const noteIndent = "  ".repeat(depth + 1);
        for (const noteLine of child.noteMarkdown.trimEnd().split(/\r?\n/)) {
          lines.push(`${noteIndent}${notePrefix}${noteLine}`);
        }
      }
      walk(child.id, depth + 1);
    }
  };

  walk(options?.rootParentId ?? null, 0);
  return lines.join("\n");
}

function selectionsOverlap(a: SelectionAnchor, b: SelectionAnchor): boolean {
  if (
    a.startOffset !== undefined &&
    a.endOffset !== undefined &&
    b.startOffset !== undefined &&
    b.endOffset !== undefined
  ) {
    if (a.startOffset === a.endOffset && b.startOffset === b.endOffset) {
      return a.startOffset === b.startOffset;
    }
    return Math.max(a.startOffset, b.startOffset) < Math.min(a.endOffset, b.endOffset);
  }

  if (a.headingSlug && b.headingSlug && a.headingSlug === b.headingSlug) {
    return true;
  }

  const qa = a.quote.trim().toLowerCase();
  const qb = b.quote.trim().toLowerCase();
  if (!qa || !qb) return false;
  return qa === qb || qa.includes(qb) || qb.includes(qa);
}

function extractAnchorNodeId(anchor: Record<string, unknown> | null | undefined): OutlineNodeId | null {
  if (!isPlainRecord(anchor)) return null;
  const raw = anchor.nodeId;
  if (typeof raw !== "string" || raw.trim().length === 0) return null;
  return asOutlineNodeId(raw);
}

function extractSelectionAnchor(
  anchor: Record<string, unknown> | null | undefined,
): SelectionAnchor | null {
  if (!isPlainRecord(anchor)) return null;
  const direct = selectionAnchorSchema.safeParse(anchor);
  if (direct.success) return direct.data;
  if (isPlainRecord(anchor.selectionAnchor)) {
    const nested = selectionAnchorSchema.safeParse(anchor.selectionAnchor);
    if (nested.success) return nested.data;
  }
  return null;
}

function classifyConflictScope(
  target: EntityRef,
  sortedBindings: readonly AdeThreadBinding[],
): { readonly scope: ThreadConflictScope; readonly nodeId: OutlineNodeId | null } {
  if (target.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    return { scope: THREAD_CONFLICT_SCOPES.byKey.DelegateRace, nodeId: null };
  }

  const nodeCounts = new Map<OutlineNodeId, number>();
  for (const b of sortedBindings) {
    const nodeId = extractAnchorNodeId(b.anchor);
    if (nodeId) {
      nodeCounts.set(nodeId, (nodeCounts.get(nodeId) ?? 0) + 1);
    }
  }
  const collidingNodeIds = [...nodeCounts.entries()]
    .filter(([, count]) => count >= 2)
    .map(([nodeId]) => nodeId)
    .sort();
  if (collidingNodeIds.length > 0) {
    return { scope: THREAD_CONFLICT_SCOPES.byKey.Node, nodeId: collidingNodeIds[0] ?? null };
  }

  for (let i = 0; i < sortedBindings.length; i += 1) {
    const left = extractSelectionAnchor(sortedBindings[i]?.anchor);
    if (!left) continue;
    for (let j = i + 1; j < sortedBindings.length; j += 1) {
      const right = extractSelectionAnchor(sortedBindings[j]?.anchor);
      if (right && selectionsOverlap(left, right)) {
        return { scope: THREAD_CONFLICT_SCOPES.byKey.Selection, nodeId: null };
      }
    }
  }

  return {
    scope: target.entityType === CORE_ENTITY_TYPES.byKey.Document ? "document" : "entity",
    nodeId: null,
  };
}

function formatConflictReason(
  target: EntityRef,
  scope: ThreadConflictScope,
  nodeId: OutlineNodeId | null,
  bindingCount: number,
): string {
  if (scope === THREAD_CONFLICT_SCOPES.byKey.DelegateRace) {
    return `${bindingCount} active bindings claim task "${target.entityId}" (delegate_race)`;
  }
  if (scope === THREAD_CONFLICT_SCOPES.byKey.Node) {
    return `${bindingCount} active threads target outline node "${nodeId}"`;
  }
  if (scope === THREAD_CONFLICT_SCOPES.byKey.Selection) {
    return `${bindingCount} active threads overlap on a text selection in ${target.entityType} "${target.entityId}"`;
  }
  return `${bindingCount} active threads are concurrently active on ${target.entityType} "${target.entityId}"`;
}

/**
 * Detects concurrent active (`running` or `waiting_input`, unreleased) thread bindings grouped by
 * `entityKey = "${target.entityType}:${target.entityId}"`, flagging `delegate_race` on tasks ahead
 * of node, selection, and entity-level concurrency.
 */
export function detectBindingConflicts(
  bindings: readonly AdeThreadBinding[],
): ThreadConflictItem[] {
  const byEntity = new Map<string, { readonly target: EntityRef; readonly list: AdeThreadBinding[] }>();

  for (const binding of bindings) {
    if (binding.releasedAt !== null) continue;
    if (binding.status !== ADE_THREAD_STATUSES.byKey.Running && binding.status !== ADE_THREAD_STATUSES.byKey.WaitingInput) continue;
    const entityKey = `${binding.target.entityType}:${binding.target.entityId}`;
    const existing = byEntity.get(entityKey);
    if (existing) {
      existing.list.push(binding);
    } else {
      byEntity.set(entityKey, { target: binding.target, list: [binding] });
    }
  }

  const conflicts: ThreadConflictItem[] = [];

  for (const [entityKey, group] of byEntity.entries()) {
    if (group.list.length < 2) continue;

    const sortedBindings = [...group.list].sort((a, b) => {
      const timeCmp = Date.parse(a.createdAt) - Date.parse(b.createdAt);
      if (Number.isFinite(timeCmp) && timeCmp !== 0) return timeCmp;
      return a.id.localeCompare(b.id);
    });

    const { scope, nodeId } = classifyConflictScope(group.target, sortedBindings);
    const bindingIds = sortedBindings.map((b) => b.id);
    conflicts.push({
      entityKey,
      target: group.target,
      scope,
      nodeId,
      bindingIds,
      bindings: sortedBindings,
      reason: formatConflictReason(group.target, scope, nodeId, bindingIds.length),
    });
  }

  conflicts.sort((a, b) => a.entityKey.localeCompare(b.entityKey));
  return conflicts;
}

export const REVERSIBLE_MUTATION_ACTIONS: ReadonlySet<string> = new Set([
  "created",
  "updated",
  "deleted",
  "trashed",
  "restored",
  "moved",
  "batch_mutated",
  "rolled_over",
  "archived",
  "upsert_document",
  "update_document",
  "create_document",
  "scaffold_document",
  "patch_document_section",
  "trash_document",
  "restore_document",
  "append_outline_node",
  "batch_mutate_outline",
  "rollover_outline_nodes",
  "promote_outline_node",
  "document.create",
  "document.update",
  "document.update_content",
  "document.patch_meta",
  "document.trash",
  "document.restore",
  "document.scaffold",
  "document.patch_section",
  "outline.batch",
  "daily.append",
  "import.document.create",
  "import.document.update",
  "briefing.document.create",
  "briefing.daily_section.append",
  "maintenance.document.create",
  "manage_task",
  "create_task",
  "update_task",
  "delete_task",
  "delegate_task",
  "cancel_task",
  "task.create",
  "task.update",
  "task.batch_update",
  "task.reschedule",
  "task.delete",
  "task.trash",
  "task.restore",
  "task.reorder",
  "task.delegate",
  "task.release_delegate",
  "task.cancel_delegate",
  "task.assign",
  "task.unassign",
  "task.cancel",
  "manage_project",
  "create_project",
  "update_project",
  "delete_project",
  "project.create",
  "project.update",
  "project.delete",
  "project_milestone.upsert",
  "project_milestone.delete",
  "workflow_state.upsert",
  "workflow_state.delete",
  "workflow_state.create",
  "workflow_state.update",
  "manage_entity_link",
  "entity_link.create",
  "entity_link.update",
  "entity_link.delete",
  "manage_comment",
  "entity_comment.create",
  "entity_comment.update",
  "entity_comment.delete",
  "reply_comment_thread",
  "entity_property_schema.upsert",
  "entity_property_schema.delete",
  "upsert_property_schema",
  "manage_property_schema",
  "ensure_space_path",
  "update_space",
  "space.create",
  "space.update",
  "space.upsert",
  "space.archive",
  "import.space.create",
  "import.schema.update",
]);

const REST_MUTATION_ACTION_RE = /^(?:POST|PATCH|PUT|DELETE)\s+\/api\/v1\//;

const UNDO_KIND_ENTITY_TYPE_MAP: Readonly<Record<AuditUndoPayload["kind"], OpenEntityType>> = {
  entity_property_schema_restore: CORE_ENTITY_TYPES.byKey.EntityPropertySchema,
  task_restore: CORE_ENTITY_TYPES.byKey.Task,
  task_delete: CORE_ENTITY_TYPES.byKey.Task,
  project_restore: CORE_ENTITY_TYPES.byKey.Project,
  project_delete: CORE_ENTITY_TYPES.byKey.Project,
  workflow_state_restore: CORE_ENTITY_TYPES.byKey.WorkflowState,
  workflow_state_delete: CORE_ENTITY_TYPES.byKey.WorkflowState,
  entity_link_restore: CORE_ENTITY_TYPES.byKey.EntityLink,
  entity_link_delete: CORE_ENTITY_TYPES.byKey.EntityLink,
  entity_comment_restore: CORE_ENTITY_TYPES.byKey.EntityComment,
  entity_comment_delete: CORE_ENTITY_TYPES.byKey.EntityComment,
};

function isExplicitMutationAction(action: string): boolean {
  const trimmed = action.trim();
  if (!trimmed) return false;
  return REVERSIBLE_MUTATION_ACTIONS.has(trimmed) || REST_MUTATION_ACTION_RE.test(trimmed);
}

function hasValidUndoPayloadForEntity(
  entityType: OpenEntityType,
  undoPayload: AuditUndoPayload | null | undefined,
): boolean {
  if (undoPayload == null) return false;
  const parsed = auditUndoPayloadSchema.safeParse(undoPayload);
  if (!parsed.success) return false;
  return UNDO_KIND_ENTITY_TYPE_MAP[parsed.data.kind] === entityType;
}

/**
 * Strictly classifies whether an audit log entry is eligible for rollback by requiring:
 * allowed decision, unreversed state, `reversible === true`, explicit entity coordinates,
 * an action in `REVERSIBLE_MUTATION_ACTIONS` (or explicit REST mutation route), and either
 * a document revision chain or a validated entity-matching `undoPayload`.
 */
export function isReversibleEntityAuditEntry(entry: AuditLogRecord): boolean {
  if (entry.decision !== AUDIT_DECISIONS.byKey.Allowed) return false;
  if (entry.reversedByAuditId != null) return false;
  if (entry.reversible !== true) return false;
  if (!entry.entityType || !entry.entityId?.trim()) return false;
  if (!isExplicitMutationAction(entry.action)) return false;

  if (entry.entityType === CORE_ENTITY_TYPES.byKey.Document) {
    return (
      entry.beforeRevisionId != null ||
      entry.afterRevisionId != null ||
      hasValidUndoPayloadForEntity("document", entry.undoPayload)
    );
  }
  return hasValidUndoPayloadForEntity(entry.entityType, entry.undoPayload);
}

function isCascadeDownstreamMutation(entry: AuditLogRecord): boolean {
  if (entry.decision !== AUDIT_DECISIONS.byKey.Allowed) return false;
  if (isReversibleEntityAuditEntry(entry)) return true;
  if (!isExplicitMutationAction(entry.action)) return false;
  return (
    entry.entityVersionAfter != null ||
    entry.afterRevisionId != null ||
    entry.beforeRevisionId != null
  );
}

function extractRollbackTargetId(entry: AuditLogRecord): AuditLogId | null {
  if (entry.resource.startsWith("audit:")) {
    const id = entry.resource.slice("audit:".length).trim();
    return id.length > 0 ? asAuditLogId(id) : null;
  }
  const match = /\/audit-logs\/([^/]+)\/rollback(?:\?.*)?$/.exec(entry.resource);
  if (match?.[1]) {
    return asAuditLogId(match[1]);
  }
  return null;
}

function sortEntityEntriesChronologically(entries: readonly AuditLogRecord[]): AuditLogRecord[] {
  const firstEntry = entries[0];
  const lastEntry = entries.at(-1);
  const firstTs = firstEntry ? Date.parse(firstEntry.createdAt) : Number.NaN;
  const lastTs = lastEntry ? Date.parse(lastEntry.createdAt) : Number.NaN;
  const inputLooksDescending = Number.isFinite(firstTs) && Number.isFinite(lastTs) && firstTs > lastTs;

  const indexById = new Map<string, number>();
  entries.forEach((entry, idx) => indexById.set(entry.id, idx));

  return [...entries].sort((a, b) => {
    if (a.afterRevisionId && b.beforeRevisionId && a.afterRevisionId === b.beforeRevisionId) {
      return -1;
    }
    if (b.afterRevisionId && a.beforeRevisionId && b.afterRevisionId === a.beforeRevisionId) {
      return 1;
    }
    if (
      a.entityVersionAfter != null &&
      b.entityVersionBefore != null &&
      a.entityVersionAfter === b.entityVersionBefore
    ) {
      return -1;
    }
    if (
      b.entityVersionAfter != null &&
      a.entityVersionBefore != null &&
      b.entityVersionAfter === a.entityVersionBefore
    ) {
      return 1;
    }
    const ta = Date.parse(a.createdAt);
    const tb = Date.parse(b.createdAt);
    if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) {
      return ta - tb;
    }
    const ia = indexById.get(a.id) ?? 0;
    const ib = indexById.get(b.id) ?? 0;
    return inputLooksDescending ? ib - ia : ia - ib;
  });
}

function collectRolledBackAuditIds(
  laterEntries: readonly AuditLogRecord[],
  targetId: AuditLogId,
): { readonly rolledBackIds: Set<AuditLogId>; readonly cancelledRollbackIds: Set<AuditLogId> } {
  const rolledBackIds = new Set<AuditLogId>();
  const cancelledRollbackIds = new Set<AuditLogId>();

  for (const [i, entry] of laterEntries.entries()) {
    if (entry.decision !== AUDIT_DECISIONS.byKey.Allowed) continue;
    const rolledTargetId = extractRollbackTargetId(entry);
    if (!rolledTargetId) continue;

    if (rolledTargetId === targetId) {
      for (let j = 0; j <= i; j += 1) {
        const rolledEntry = laterEntries.at(j);
        if (rolledEntry) rolledBackIds.add(rolledEntry.id);
      }
      cancelledRollbackIds.add(entry.id);
      continue;
    }

    const rolledIdx = laterEntries.findIndex((candidate) => candidate.id === rolledTargetId);
    if (rolledIdx >= 0 && rolledIdx < i) {
      for (let j = rolledIdx; j < i; j += 1) {
        const rolledEntry = laterEntries.at(j);
        if (rolledEntry) rolledBackIds.add(rolledEntry.id);
      }
      cancelledRollbackIds.add(entry.id);
    }
  }

  return { rolledBackIds, cancelledRollbackIds };
}

function buildMissingCascadePreview(
  targetId: AuditLogId,
  options?: ComputeEntityCascadeOptions,
): EntityCascadePreview {
  return {
    targetId,
    target: null,
    targetFound: false,
    reversible: false,
    versionConflict: false,
    expectedVersionAfter: null,
    currentEntityVersion: options?.currentEntityVersion ?? null,
    expectedRevisionAfter: null,
    currentDocumentRevisionId: options?.currentDocumentRevisionId ?? null,
    affectedAuditIds: [],
    affectedEntries: [],
    totalAffectedCount: 0,
  };
}

/**
 * Computes downstream entity mutations following `targetId` and detects optimistic-version /
 * document-revision conflicts cleanly via `currentEntityVersion !== entry.entityVersionAfter`
 * and revision chain parity.
 */
export function computeEntityCascade(
  entries: readonly AuditLogRecord[],
  targetId: AuditLogId,
  options?: ComputeEntityCascadeOptions,
): EntityCascadePreview {
  const target = entries.find((e) => e.id === targetId);
  if (!target) {
    return buildMissingCascadePreview(targetId, options);
  }

  const reversible = isReversibleEntityAuditEntry(target);
  const targetRef: EntityRef | null =
    target.entityType && target.entityId?.trim()
      ? { entityType: target.entityType, entityId: target.entityId }
      : null;

  const expectedVersionAfter = target.entityVersionAfter ?? null;
  const currentEntityVersion = options?.currentEntityVersion ?? null;
  const expectedRevisionAfter = target.afterRevisionId ?? null;
  const currentDocumentRevisionId = options?.currentDocumentRevisionId ?? null;

  const hasVersionMismatch =
    currentEntityVersion !== null &&
    expectedVersionAfter !== null &&
    currentEntityVersion !== expectedVersionAfter;
  const hasRevisionMismatch =
    targetRef?.entityType === CORE_ENTITY_TYPES.byKey.Document &&
    currentDocumentRevisionId !== null &&
    expectedRevisionAfter !== null &&
    currentDocumentRevisionId !== expectedRevisionAfter;

  if (!targetRef) {
    return {
      targetId,
      target: null,
      targetFound: true,
      reversible,
      versionConflict: hasVersionMismatch || hasRevisionMismatch,
      expectedVersionAfter,
      currentEntityVersion,
      expectedRevisionAfter,
      currentDocumentRevisionId,
      affectedAuditIds: [],
      affectedEntries: [],
      totalAffectedCount: 0,
    };
  }

  const sameEntityEntries = sortEntityEntriesChronologically(
    entries.filter(
      (e) => e.entityType === targetRef.entityType && e.entityId === targetRef.entityId,
    ),
  );
  const targetIdx = sameEntityEntries.findIndex((e) => e.id === targetId);
  const laterEntries = targetIdx >= 0 ? sameEntityEntries.slice(targetIdx + 1) : [];
  const { rolledBackIds, cancelledRollbackIds } = collectRolledBackAuditIds(laterEntries, targetId);

  const affectedEntries = laterEntries.filter((entry) => {
    if (
      rolledBackIds.has(entry.id) ||
      cancelledRollbackIds.has(entry.id) ||
      entry.reversedByAuditId != null
    ) {
      return false;
    }
    return isCascadeDownstreamMutation(entry);
  });

  return {
    targetId,
    target: targetRef,
    targetFound: true,
    reversible,
    versionConflict: hasVersionMismatch || hasRevisionMismatch || affectedEntries.length > 0,
    expectedVersionAfter,
    currentEntityVersion,
    expectedRevisionAfter,
    currentDocumentRevisionId,
    affectedAuditIds: affectedEntries.map((e) => e.id),
    affectedEntries,
    totalAffectedCount: affectedEntries.length,
  };
}
