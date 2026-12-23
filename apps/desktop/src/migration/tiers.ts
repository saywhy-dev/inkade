import {
  CORE_ENTITY_TYPES,
  DOCUMENT_VISIBILITIES,
  ENTITY_REGISTRY,
  isCustomEntityType,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  SYNC_CLASS_A_ENTITY_TYPES,
  SYNC_MUTATION_STATUSES,
  SYNC_OP_NAMES,
  WORKFLOW_SCOPE_TYPES,
  type DocumentRecord,
  type DocumentTemplate,
  type EntityCommentRecord,
  type EntityDependencyTier,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type EntityTagRecord,
  type ObjectBlobRecord,
  type ObjectRecord,
  type ObjectTypeRecord,
  type OpenEntityType,
  type OutlineNodeId,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type SavedView,
  type Space,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushMutationResult,
  type SyncPushRequest,
  type SyncPushResponse,
  type TaskRecord,
  type WorkflowStateRecord,
  type WorkspaceTagMeta,
} from "@inkade/core";
import { buildSyncMigrationMutationId, validateSyncPushResponseCompatibility } from "@inkade/core/pure";
import {
  getSortedEntityTypesByTier,
  sortEntitiesTopologically,
  type MigrationEntityRecord,
  type MigrationOpBuildContext,
} from "@inkade/migration-core";
import type { DocumentPayloadPlan } from "./attachments.ts";
import { recordWrittenEntityId } from "./checkpoint.ts";
import {
  captureAssignedTaskFields,
  extractOpAffectedEntityId,
  resolveWrittenEntityType,
} from "./push.ts";
import { bundleToTopologicalNodes } from "./remap-collisions.ts";
import { createIdMapper } from "./remap-helpers.ts";
import {
  createSnapshotCheckpoint,
  incrementPushedEntityCount,
  recordExpectedTargetEntity,
} from "./state.ts";
import {
  buildObjectTypeOp,
  buildPreferencesOp,
  buildPropertySchemaOp,
  buildSavedViewOp,
  buildSpaceOps,
  buildTemplateOp,
  buildWorkflowStateOp,
  buildWorkspaceTagOp,
} from "./tiers-core.ts";
import { buildAllOutlineBatchOps, buildTaskOps } from "./tiers-detail.ts";
import {
  buildEntityCommentOps,
  buildEntityLinkOps,
  buildEntityTagOp,
  buildObjectBlobOp,
} from "./tiers-kernel.ts";
import {
  buildCustomObjectOps,
  buildDocumentOps,
  buildProjectMilestoneOps,
  buildProjectOps,
} from "./tiers-work.ts";
import {
  LocalToRemoteMigrationError,
  type ClassAEntityType,
  type MigratedEntitiesBreakdown,
  type MigrationContext,
  type PulledPreferencesEntry,
} from "./types.ts";

interface ClassAMigrationManifestEntry {
  readonly entityType: ClassAEntityType;
  readonly dependencyTier: EntityDependencyTier;
}

/**
 * Compile-time + runtime exhaustive manifest linking all 18 Class A entity types
 * from `@inkade/core`'s `ENTITY_REGISTRY` in topological dependency tier order.
 */
export const CLASS_A_MIGRATION_MANIFEST: Readonly<
  Record<ClassAEntityType, ClassAMigrationManifestEntry>
> = {
  workspace: { entityType: CORE_ENTITY_TYPES.byKey.Workspace, dependencyTier: ENTITY_REGISTRY.workspace.dependencyTier },
  object_type: { entityType: CORE_ENTITY_TYPES.byKey.ObjectType, dependencyTier: ENTITY_REGISTRY.object_type.dependencyTier },
  space: { entityType: CORE_ENTITY_TYPES.byKey.Space, dependencyTier: ENTITY_REGISTRY.space.dependencyTier },
  workflow_state: { entityType: CORE_ENTITY_TYPES.byKey.WorkflowState, dependencyTier: ENTITY_REGISTRY.workflow_state.dependencyTier },
  entity_property_schema: { entityType: CORE_ENTITY_TYPES.byKey.EntityPropertySchema, dependencyTier: ENTITY_REGISTRY.entity_property_schema.dependencyTier },
  document_template: { entityType: CORE_ENTITY_TYPES.byKey.DocumentTemplate, dependencyTier: ENTITY_REGISTRY.document_template.dependencyTier },
  saved_view: { entityType: CORE_ENTITY_TYPES.byKey.SavedView, dependencyTier: ENTITY_REGISTRY.saved_view.dependencyTier },
  workspace_tag: { entityType: CORE_ENTITY_TYPES.byKey.WorkspaceTag, dependencyTier: ENTITY_REGISTRY.workspace_tag.dependencyTier },
  user_preferences: { entityType: CORE_ENTITY_TYPES.byKey.UserPreferences, dependencyTier: ENTITY_REGISTRY.user_preferences.dependencyTier },
  project: { entityType: CORE_ENTITY_TYPES.byKey.Project, dependencyTier: ENTITY_REGISTRY.project.dependencyTier },
  project_milestone: { entityType: CORE_ENTITY_TYPES.byKey.ProjectMilestone, dependencyTier: ENTITY_REGISTRY.project_milestone.dependencyTier },
  document: { entityType: CORE_ENTITY_TYPES.byKey.Document, dependencyTier: ENTITY_REGISTRY.document.dependencyTier },
  task: { entityType: CORE_ENTITY_TYPES.byKey.Task, dependencyTier: ENTITY_REGISTRY.task.dependencyTier },
  outline_node: { entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, dependencyTier: ENTITY_REGISTRY.outline_node.dependencyTier },
  entity_tag: { entityType: CORE_ENTITY_TYPES.byKey.EntityTag, dependencyTier: ENTITY_REGISTRY.entity_tag.dependencyTier },
  entity_comment: { entityType: CORE_ENTITY_TYPES.byKey.EntityComment, dependencyTier: ENTITY_REGISTRY.entity_comment.dependencyTier },
  entity_link: { entityType: CORE_ENTITY_TYPES.byKey.EntityLink, dependencyTier: ENTITY_REGISTRY.entity_link.dependencyTier },
  object_blob: { entityType: CORE_ENTITY_TYPES.byKey.ObjectBlob, dependencyTier: ENTITY_REGISTRY.object_blob.dependencyTier },
};

export function getSortedClassATypes(): readonly ClassAEntityType[] {
  return getSortedEntityTypesByTier(SYNC_CLASS_A_ENTITY_TYPES.values) as ClassAEntityType[];
}

interface ScopedGroup<T> {
  readonly byProject: Map<string, T[]>;
  readonly piggybackedIds: Set<string>;
}

function groupByScopeId<T extends { readonly id: string; readonly scopeId: string | null }>(
  items: readonly T[],
  activeProjectIds: ReadonlySet<string>,
): ScopedGroup<T> {
  const byProject = new Map<string, T[]>();
  const piggybackedIds = new Set<string>();
  for (const item of items) {
    if (!item.scopeId || !activeProjectIds.has(item.scopeId)) continue;
    const existing = byProject.get(item.scopeId);
    if (existing) existing.push(item);
    else byProject.set(item.scopeId, [item]);
    piggybackedIds.add(item.id);
  }
  return { byProject, piggybackedIds };
}

function outlineBatchDedupKey(
  op: Extract<SyncMutationOp, { readonly op: "outline.batch" }>,
  fallbackKey: string,
): string {
  const firstCreate = op.operations.find(
    (sub): sub is Extract<typeof sub, { readonly op: "create" }> => sub.op === "create",
  );
  if (firstCreate?.id) return `outline_batch:${firstCreate.id}`;
  return `outline_batch:${op.entityId}:${fallbackKey}`;
}

function countPrimaryWrittenEntities(
  op: SyncMutationOp,
): { readonly type: OpenEntityType; readonly count: number } | null {
  switch (op.op) {
    case SYNC_OP_NAMES.byKey.ObjectUpsert:
      if (op.entityType === CORE_ENTITY_TYPES.byKey.ProjectMilestone && "completed" in op.payload) return null;
      return { type: op.entityType, count: 1 };
    case SYNC_OP_NAMES.byKey.ObjectPatch:
      return op.entityType === CORE_ENTITY_TYPES.byKey.UserPreferences
        ? { type: op.entityType, count: 1 }
        : null;
    case SYNC_OP_NAMES.byKey.OutlineBatch:
      return {
        type: CORE_ENTITY_TYPES.byKey.OutlineNode,
        count: op.operations.filter((sub) => sub.op === "create").length,
      };
    case SYNC_OP_NAMES.byKey.RelationMutate:
      return op.action === "update" ? null : { type: op.relation, count: 1 };
    default:
      return null;
  }
}

interface BuiltRecordOps {
  readonly ops: SyncMutationOp[];
  readonly overrides?: Map<number, string>;
}

type RecordOpBuilder = (record: MigrationEntityRecord, opCtx: MigrationOpBuildContext) => BuiltRecordOps;

export interface DesktopSourcePlan {
  readonly sourceEntities: MigrationEntityRecord[];
  readonly ignoreEntityTypes: ReadonlySet<string>;
  readonly buildMutationOps: (
    record: MigrationEntityRecord,
    opCtx: MigrationOpBuildContext,
  ) => SyncMutationOp | readonly SyncMutationOp[] | null;
  readonly registerObservedOutcome: (
    req: SyncPushRequest,
    res: SyncPushResponse,
  ) => SyncPushResponse;
}

interface RecordLookup {
  readonly activeProjectIds: Set<string>;
  readonly activeTasks: TaskRecord[];
  readonly activeTaskIdSet: Set<string>;
  readonly activeNodes: MigrationContext["localBundle"]["outlineNodes"][number][];
  readonly eligibleCustomIds: Set<string>;
  readonly latestPref: PulledPreferencesEntry | null;
  readonly objectType: Map<string, ObjectTypeRecord>;
  readonly space: Map<string, Space>;
  readonly workflowState: Map<string, WorkflowStateRecord>;
  readonly schema: Map<string, EntityPropertySchema>;
  readonly template: Map<string, DocumentTemplate>;
  readonly savedView: Map<string, SavedView>;
  readonly workspaceTag: Map<string, WorkspaceTagMeta>;
  readonly project: Map<string, ProjectRecord>;
  readonly milestone: Map<string, ProjectMilestoneRecord>;
  readonly document: Map<string, DocumentRecord>;
  readonly customObj: Map<string, ObjectRecord>;
  readonly task: Map<string, TaskRecord>;
  readonly entityTag: Map<string, EntityTagRecord>;
  readonly entityComment: Map<string, EntityCommentRecord>;
  readonly entityLink: Map<string, EntityLinkRecord>;
  readonly objectBlob: Map<string, ObjectBlobRecord>;
}

function buildRecordLookup(ctx: MigrationContext, docPlan: DocumentPayloadPlan): RecordLookup {
  const b = ctx.localBundle;
  const activeProjects = b.projects.filter((p) => p.archivedAt === null);
  const activeTasks = b.tasks.filter((t) => t.trashedAt === null);
  const activeNodes = b.outlineNodes.filter(
    (n) => n.deletedAt === null && docPlan.activeLocalDocIdSet.has(n.documentId),
  );
  const eligibleCustom = b.customObjects.filter(
    (o) => o.deletedAt === null && o.visibility === DOCUMENT_VISIBILITIES.byKey.User && isCustomEntityType(o.typeId),
  );
  const latest = [...b.preferences].sort((a, c) => c.updatedAt.localeCompare(a.updatedAt))[0];
  return {
    activeProjectIds: new Set<string>(activeProjects.map((p) => p.id)),
    activeTasks,
    activeTaskIdSet: new Set<string>(activeTasks.map((t) => t.id)),
    activeNodes,
    eligibleCustomIds: new Set<string>(eligibleCustom.map((o) => o.id)),
    latestPref: latest === undefined ? null : latest,
    objectType: new Map<string, ObjectTypeRecord>(b.objectTypes.map((x) => [x.typeId, x])),
    space: new Map<string, Space>(b.spaces.map((x) => [x.id, x])),
    workflowState: new Map<string, WorkflowStateRecord>(b.workflowStates.map((x) => [x.id, x])),
    schema: new Map<string, EntityPropertySchema>(b.entityPropertySchemas.map((x) => [x.id, x])),
    template: new Map<string, DocumentTemplate>(b.templates.map((x) => [x.id, x])),
    savedView: new Map<string, SavedView>(b.savedViews.map((x) => [x.id, x])),
    workspaceTag: new Map<string, WorkspaceTagMeta>(b.workspaceTags.map((x) => [x.tagKey, x])),
    project: new Map<string, ProjectRecord>(activeProjects.map((x) => [x.id, x])),
    milestone: new Map<string, ProjectMilestoneRecord>(b.projectMilestones.map((x) => [x.id, x])),
    document: new Map<string, DocumentRecord>(docPlan.activeLocalDocs.map((x) => [x.id, x])),
    customObj: new Map<string, ObjectRecord>(eligibleCustom.map((x) => [x.id, x])),
    task: new Map<string, TaskRecord>(activeTasks.map((x) => [x.id, x])),
    entityTag: new Map<string, EntityTagRecord>(b.entityTags.filter((x) => x.deletedAt === null).map((x) => [x.id, x])),
    entityComment: new Map<string, EntityCommentRecord>(b.entityComments.filter((x) => x.deletedAt === null).map((x) => [x.id, x])),
    entityLink: new Map<string, EntityLinkRecord>(b.entityLinks.map((x) => [x.id, x])),
    objectBlob: new Map<string, ObjectBlobRecord>(b.objectBlobs.filter((x) => x.deletedAt === null).map((x) => [x.id, x])),
  };
}

function buildRecordDispatchTable(params: {
  readonly ctx: MigrationContext;
  readonly docPlan: DocumentPayloadPlan;
  readonly targetPrincipalKey: string | null;
  readonly idx: RecordLookup;
  readonly projStates: ScopedGroup<WorkflowStateRecord>;
  readonly projSchemas: ScopedGroup<EntityPropertySchema>;
  readonly lastTaskId: string | null;
  readonly firstNodeId: string | null;
}): Map<string, RecordOpBuilder> {
  const { ctx, docPlan, targetPrincipalKey, idx, projStates, projSchemas, lastTaskId, firstNodeId } = params;
  const single = (op: SyncMutationOp | null | undefined): BuiltRecordOps => ({ ops: op ? [op] : [] });
  return new Map<string, RecordOpBuilder>([
    [CORE_ENTITY_TYPES.byKey.ObjectType, (r) => { const ot = idx.objectType.get(r.id); return single(ot ? buildObjectTypeOp(ot) : null); }],
    [CORE_ENTITY_TYPES.byKey.Space, (r, o) => { const s = idx.space.get(r.id); return { ops: s ? buildSpaceOps(ctx, s, createIdMapper(o.idMap)) : [] }; }],
    [CORE_ENTITY_TYPES.byKey.WorkflowState, (r, o) => {
      if (projStates.piggybackedIds.has(r.id)) return { ops: [] };
      const ws = idx.workflowState.get(r.id);
      return single(ws ? buildWorkflowStateOp(ctx, ws, createIdMapper(o.idMap)) : null);
    }],
    [CORE_ENTITY_TYPES.byKey.EntityPropertySchema, (r, o) => {
      if (projSchemas.piggybackedIds.has(r.id)) return { ops: [] };
      const sc = idx.schema.get(r.id);
      return single(sc ? buildPropertySchemaOp(ctx, sc, createIdMapper(o.idMap)) : null);
    }],
    [CORE_ENTITY_TYPES.byKey.DocumentTemplate, (r, o) => { const tpl = idx.template.get(r.id); return single(tpl ? buildTemplateOp(ctx, tpl, createIdMapper(o.idMap)) : null); }],
    [CORE_ENTITY_TYPES.byKey.SavedView, (r, o) => { const v = idx.savedView.get(r.id); return single(v ? buildSavedViewOp(ctx, v, createIdMapper(o.idMap)) : null); }],
    [CORE_ENTITY_TYPES.byKey.WorkspaceTag, (r) => { const wt = idx.workspaceTag.get(r.id); return single(wt ? buildWorkspaceTagOp(wt) : null); }],
    [CORE_ENTITY_TYPES.byKey.UserPreferences, () => single(idx.latestPref && targetPrincipalKey ? buildPreferencesOp(idx.latestPref, targetPrincipalKey) : null)],
    [CORE_ENTITY_TYPES.byKey.Project, (r, o) => {
      const p = idx.project.get(r.id);
      if (!p) return { ops: [] };
      const pStatesRaw = projStates.byProject.get(p.id);
      const pStates = pStatesRaw === undefined ? [] : pStatesRaw;
      const pSchemasRaw = projSchemas.byProject.get(p.id);
      const pSchemas = pSchemasRaw === undefined ? [] : pSchemasRaw;
      const overrides = new Map<number, string>();
      let nextIdx = 1;
      for (const ws of pStates) if (!ctx.remapPlan.skipWorkflowStateIds.has(ws.id)) overrides.set(nextIdx++, ws.id);
      for (const sc of pSchemas) overrides.set(nextIdx++, sc.id);
      return { ops: buildProjectOps(ctx, p, pStates, pSchemas, createIdMapper(o.idMap), o.idMap), overrides };
    }],
    [CORE_ENTITY_TYPES.byKey.ProjectMilestone, (r, o) => { const ms = idx.milestone.get(r.id); return { ops: ms ? buildProjectMilestoneOps(ms, createIdMapper(o.idMap)) : [] }; }],
    [CORE_ENTITY_TYPES.byKey.Document, (r, o) => { const doc = idx.document.get(r.id); return { ops: doc ? buildDocumentOps(ctx, doc, docPlan, createIdMapper(o.idMap), o.idMap, o) : [] }; }],
    [CORE_ENTITY_TYPES.byKey.Task, (r, o) => {
      const task = idx.task.get(r.id);
      if (!task) return { ops: [] };
      const mapId = createIdMapper(o.idMap);
      const ops = buildTaskOps(ctx, task, idx.activeTaskIdSet, mapId);
      if (task.id !== lastTaskId) return { ops };
      const outlineOps = buildAllOutlineBatchOps(ctx, docPlan, mapId);
      return { ops: [...ops, ...outlineOps], overrides: new Map<number, string>(outlineOps.map((_op, i) => [ops.length + i, r.id])) };
    }],
    [CORE_ENTITY_TYPES.byKey.OutlineNode, (r, o) => ({ ops: r.id === firstNodeId ? buildAllOutlineBatchOps(ctx, docPlan, createIdMapper(o.idMap)) : [] })],
    [CORE_ENTITY_TYPES.byKey.EntityTag, (r, o) => { const et = idx.entityTag.get(r.id); return single(et ? buildEntityTagOp(et, createIdMapper(o.idMap)) : null); }],
    [CORE_ENTITY_TYPES.byKey.EntityComment, (r, o) => { const c = idx.entityComment.get(r.id); return { ops: c ? buildEntityCommentOps(c, createIdMapper(o.idMap), o.idMap) : [] }; }],
    [CORE_ENTITY_TYPES.byKey.EntityLink, (r, o) => { const l = idx.entityLink.get(r.id); return { ops: l ? buildEntityLinkOps(l, createIdMapper(o.idMap), o.idMap) : [] }; }],
    [CORE_ENTITY_TYPES.byKey.ObjectBlob, (r, o) => { const ob = idx.objectBlob.get(r.id); return single(ob ? buildObjectBlobOp(ob, createIdMapper(o.idMap)) : null); }],
  ]);
}

function createOutcomeObserver(
  ctx: MigrationContext,
  seenPrimaryOps: Set<string>,
  localIdBySentEntityKey: ReadonlyMap<string, string>,
  piggybackedSentIds: ReadonlySet<string>,
): (req: SyncPushRequest, res: SyncPushResponse) => SyncPushResponse {
  return (req, res) => {
    const compat = validateSyncPushResponseCompatibility(res);
    if (!compat.ok) {
      throw new LocalToRemoteMigrationError(
        "SYNC_PROTOCOL_MISMATCH",
        compat.message,
        createSnapshotCheckpoint(ctx.state),
      );
    }
    if (compat.workspaceSchemaVersion !== null) {
      ctx.state.workspaceSchemaVersion = compat.workspaceSchemaVersion;
    }
    const envById = new Map<string, SyncMutationEnvelope>(req.mutations.map((m) => [m.mutationId, m]));
    const normalizedResults: SyncPushMutationResult[] = [];
    for (const item of res.results) {
      const env = envById.get(item.mutationId);
      if (
        !env ||
        (item.status !== SYNC_MUTATION_STATUSES.byKey.Applied &&
          item.status !== SYNC_MUTATION_STATUSES.byKey.Redirected)
      ) {
        normalizedResults.push(item);
        continue;
      }
      captureAssignedTaskFields(env, item, ctx.state);
      const sentId = extractOpAffectedEntityId(env.op);
      const writtenType = resolveWrittenEntityType(env);
      const canonicalId = item.canonicalEntityId === undefined ? sentId : item.canonicalEntityId;
      recordWrittenEntityId(ctx.state.writtenEntityIdsByType, writtenType, canonicalId);
      const primary = countPrimaryWrittenEntities(env.op);
      if (primary) {
        const dedupKey =
          env.op.op === SYNC_OP_NAMES.byKey.OutlineBatch
            ? outlineBatchDedupKey(env.op, env.mutationId)
            : `${primary.type}:${canonicalId}`;
        if (!seenPrimaryOps.has(dedupKey)) {
          seenPrimaryOps.add(dedupKey);
          incrementPushedEntityCount(ctx.state, primary.type, primary.count);
        }
      }
      const keyType = primary === null ? writtenType : primary.type;
      const localId = localIdBySentEntityKey.get(`${keyType}:${sentId}`);
      if (item.canonicalEntityId && item.canonicalEntityId !== sentId && localId) {
        ctx.state.idMap.set(localId, item.canonicalEntityId);
        if (
          env.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert &&
          env.op.entityType === CORE_ENTITY_TYPES.byKey.Document &&
          item.status === SYNC_MUTATION_STATUSES.byKey.Redirected
        ) {
          ctx.state.redirectedDocuments.set(localId, item.canonicalEntityId);
          ctx.warnings.push(`Document ${localId} was redirected by server singleton rule to ${item.canonicalEntityId}.`);
        }
      }
      if (
        piggybackedSentIds.has(sentId) &&
        item.status === SYNC_MUTATION_STATUSES.byKey.Applied &&
        item.canonicalEntityId &&
        item.canonicalEntityId !== sentId
      ) {
        const { canonicalEntityId: _stripped, ...rest } = item;
        normalizedResults.push(rest);
      } else {
        normalizedResults.push(item);
      }
    }
    return { ...res, results: normalizedResults };
  };
}

/**
 * Projects Desktop's pulled bundle into `@inkade/migration-core` source entities and pure
 * op builders, preserving strict causal sub-order (project -> project-scoped states/schemas,
 * task -> outline.batch) and tracking primary push counts & canonical redirects.
 */
export function createDesktopSourcePlan(
  ctx: MigrationContext,
  runId: string,
  docPlan: DocumentPayloadPlan,
  targetPrincipalKey: string | null,
): DesktopSourcePlan {
  const b = ctx.localBundle;
  const idx = buildRecordLookup(ctx, docPlan);
  const projStates = groupByScopeId(
    b.workflowStates.filter((w) => w.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project),
    idx.activeProjectIds,
  );
  const projSchemas = groupByScopeId(
    b.entityPropertySchemas.filter((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project),
    idx.activeProjectIds,
  );
  const lastTask = sortEntitiesTopologically(
    idx.activeTasks.map((t) => ({
      entityType: CORE_ENTITY_TYPES.byKey.Task,
      id: t.id,
      parentIds: t.parentTaskId ? [t.parentTaskId] : [],
    })),
  ).at(-1);
  const lastTaskId = lastTask === undefined ? null : lastTask.id;
  const firstNode =
    lastTaskId === null && idx.activeNodes.length > 0
      ? sortEntitiesTopologically(
          idx.activeNodes.map((n) => ({
            entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
            id: n.id,
            parentIds: [n.parentNodeId, n.mirrorOfNodeId].filter((id): id is OutlineNodeId => id !== null),
          })),
        )[0]
      : undefined;
  const firstNodeId = firstNode === undefined ? null : firstNode.id;

  const dispatch = buildRecordDispatchTable({
    ctx, docPlan, targetPrincipalKey, idx, projStates, projSchemas, lastTaskId, firstNodeId,
  });
  const sourceEntities: MigrationEntityRecord[] = [
    ...bundleToTopologicalNodes(b, { activeOnly: true }),
    ...b.templates.map((t) => ({ entityType: CORE_ENTITY_TYPES.byKey.DocumentTemplate, id: t.id })),
    ...b.savedViews.map((v) => ({ entityType: CORE_ENTITY_TYPES.byKey.SavedView, id: v.id })),
    ...b.workspaceTags.map((t) => ({ entityType: CORE_ENTITY_TYPES.byKey.WorkspaceTag, id: t.tagKey })),
    ...(idx.latestPref && targetPrincipalKey
      ? [{ entityType: CORE_ENTITY_TYPES.byKey.UserPreferences, id: idx.latestPref.principalKey }]
      : []),
    ...(b.workspace ? [{ entityType: CORE_ENTITY_TYPES.byKey.Workspace, id: b.workspace.id }] : []),
  ];
  const ignoreEntityTypes = new Set<string>([
    CORE_ENTITY_TYPES.byKey.DocumentArtifact,
    CORE_ENTITY_TYPES.byKey.DocumentAsset,
    CORE_ENTITY_TYPES.byKey.TaskReminder,
    CORE_ENTITY_TYPES.byKey.AttachmentMeta,
    ...(ctx.remoteBundle.workspace === null ? [CORE_ENTITY_TYPES.byKey.Workspace] : []),
  ]);

  const localIdBySentEntityKey = new Map<string, string>();
  const piggybackedSentIds = new Set<string>();
  const seenPrimaryOps = new Set<string>();

  return {
    sourceEntities,
    ignoreEntityTypes,
    buildMutationOps: (record, opCtx) => {
      const builder = dispatch.get(record.entityType);
      let built: BuiltRecordOps = { ops: [] };
      if (builder) {
        built = builder(record, opCtx);
      } else if (isCustomEntityType(record.entityType)) {
        const obj = idx.customObj.get(record.id);
        if (obj) built = { ops: buildCustomObjectOps(ctx, obj, idx.eligibleCustomIds, createIdMapper(opCtx.idMap), opCtx.idMap) };
      }
      if (built.ops.length === 0) return null;
      for (let opIdx = 0; opIdx < built.ops.length; opIdx += 1) {
        const op = built.ops[opIdx];
        if (!op) continue;
        const sentId = extractOpAffectedEntityId(op);
        const primary = countPrimaryWrittenEntities(op);
        if (primary) {
          const overrideId = built.overrides?.get(opIdx);
          localIdBySentEntityKey.set(`${primary.type}:${sentId}`, overrideId === undefined ? record.id : overrideId);
          recordExpectedTargetEntity(ctx.state, primary.type, sentId);
          const action = opCtx.isRedirectRewrite ? `${op.op}:redirect_rewrite` : op.op;
          const mutId = buildSyncMigrationMutationId({ runId, entityType: record.entityType, entityId: record.id, action, batchIndex: opIdx });
          const dedupKey =
            op.op === SYNC_OP_NAMES.byKey.OutlineBatch
              ? outlineBatchDedupKey(op, mutId)
              : `${primary.type}:${sentId}`;
          if (ctx.state.completedMutationIds.has(mutId) && !seenPrimaryOps.has(dedupKey)) {
            seenPrimaryOps.add(dedupKey);
            incrementPushedEntityCount(ctx.state, primary.type, primary.count);
          }
        }
        if (built.overrides?.has(opIdx)) piggybackedSentIds.add(sentId);
      }
      return built.ops;
    },
    registerObservedOutcome: createOutcomeObserver(ctx, seenPrimaryOps, localIdBySentEntityKey, piggybackedSentIds),
  };
}

export function buildMigratedBreakdown(
  ctx: MigrationContext,
  uploadedAttachmentCount: number,
  taskReminders: number,
  documentAssets: number,
  documentArtifacts: number,
): MigratedEntitiesBreakdown {
  const get = (t: OpenEntityType): number => {
    const val = ctx.state.pushedCountByType.get(t);
    return val === undefined ? 0 : val;
  };
  let customObjects = 0;
  for (const [k, v] of ctx.state.pushedCountByType.entries()) if (isCustomEntityType(k)) customObjects += v;
  return {
    workspaces: ctx.localBundle.workspace ? 1 : 0, objectTypes: get("object_type"), spaces: get("space"),
    workflowStates: get("workflow_state"), projects: get("project"), projectMilestones: get("project_milestone"),
    documents: get("document"), customObjects, outlineNodes: get("outline_node"), tasks: get("task"),
    entityTags: get("entity_tag"), entityComments: get("entity_comment"), entityLinks: get("entity_link"),
    objectBlobs: get("object_blob"), entityPropertySchemas: get("entity_property_schema"),
    documentTemplates: get("document_template"), savedViews: get("saved_view"),
    workspaceTags: get("workspace_tag"), userPreferences: get("user_preferences"),
    attachments: uploadedAttachmentCount, taskReminders, documentAssets, documentArtifacts,
  };
}
