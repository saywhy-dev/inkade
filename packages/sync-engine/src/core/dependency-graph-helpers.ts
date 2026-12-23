import type {
  DocumentId,
  ObjectLifecycleOp,
  ObjectPatchOp,
  ObjectUpsertOp,
  OpenEntityType,
  RelationMutateOp,
  SpaceId,
  SyncMutationOp,
} from "@inkade/core";
import {
  CORE_ENTITY_TYPES,
  isCustomEntityType,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  resolveSyncOpMetadata,
  SYNC_OP_NAMES,
  SYNC_WRITABLE_UPSERT_ENTITY_TYPES,
  WORKFLOW_SCOPE_TYPES,
} from "@inkade/core/pure";
import type { OutboxMutationRecord } from "../types/index.ts";

const WRITABLE_UPSERT_TYPES: ReadonlySet<string> = new Set(SYNC_WRITABLE_UPSERT_ENTITY_TYPES.values);
const RELATION_TYPES: ReadonlySet<string> = new Set<RelationMutateOp["relation"]>([
  CORE_ENTITY_TYPES.byKey.EntityComment,
  CORE_ENTITY_TYPES.byKey.EntityLink,
  CORE_ENTITY_TYPES.byKey.EntityTag,
  CORE_ENTITY_TYPES.byKey.ObjectBlob,
  CORE_ENTITY_TYPES.byKey.EntityPropertySchema,
  CORE_ENTITY_TYPES.byKey.ThreadBinding,
]);
const RELATION_CREATE_ACTIONS: ReadonlySet<string> = new Set([
  "create",
  "attach",
  "bind",
  "upsert",
]);

function getRecordEntityId(op: SyncMutationOp): string {
  return op.op === SYNC_OP_NAMES.byKey.ProsePatch ? op.documentId : op.entityId;
}

export function addObjectUpsertDeps(
  deps: Set<string>,
  candidates: readonly OutboxMutationRecord[],
  entityType: OpenEntityType,
  entityId: string,
): void {
  for (const m of candidates) {
    if (m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && m.op.entityType === entityType && m.op.entityId === entityId) {
      deps.add(m.mutationId);
    }
  }
}

function addRelationCreateDeps(
  deps: Set<string>,
  candidates: readonly OutboxMutationRecord[],
  relation: RelationMutateOp["relation"],
  entityId: string,
): void {
  for (const m of candidates) {
    if (
      m.op.op === SYNC_OP_NAMES.byKey.RelationMutate &&
      m.op.relation === relation &&
      RELATION_CREATE_ACTIONS.has(m.op.action) &&
      m.op.entityId === entityId
    ) {
      deps.add(m.mutationId);
    }
  }
}

export function addDocumentCreateDeps(
  deps: Set<string>,
  documentId: DocumentId,
  candidates: readonly OutboxMutationRecord[],
): void {
  addObjectUpsertDeps(deps, candidates, "document", documentId);
}

export function addSpaceDeps(
  deps: Set<string>,
  spaceId: SpaceId,
  candidates: readonly OutboxMutationRecord[],
  includeSchemas: boolean,
): void {
  for (const m of candidates) {
    if (m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert && m.op.entityType === CORE_ENTITY_TYPES.byKey.Space && m.op.entityId === spaceId) {
      deps.add(m.mutationId);
    }
    if (
      includeSchemas &&
      m.op.op === SYNC_OP_NAMES.byKey.RelationMutate &&
      m.op.relation === CORE_ENTITY_TYPES.byKey.EntityPropertySchema &&
      m.op.action === "upsert" &&
      m.op.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space &&
      m.op.scopeId === spaceId
    ) {
      deps.add(m.mutationId);
    }
  }
}

export function addOutlineNodeCreateDeps(
  deps: Set<string>,
  nodeId: string,
  candidates: readonly OutboxMutationRecord[],
): void {
  for (const m of candidates) {
    if (m.op.op === SYNC_OP_NAMES.byKey.OutlineBatch) {
      if (m.op.operations.some((sub) => sub.op === "create" && sub.id === nodeId)) {
        deps.add(m.mutationId);
        addDocumentCreateDeps(deps, m.op.entityId, candidates);
      }
    } else if (m.op.op === SYNC_OP_NAMES.byKey.DailyAppend && m.op.nodeId === nodeId) {
      deps.add(m.mutationId);
    }
  }
}

export function addTargetRefDeps(
  deps: Set<string>,
  entityType: OpenEntityType,
  entityId: string,
  candidates: readonly OutboxMutationRecord[],
): void {
  if (entityType === CORE_ENTITY_TYPES.byKey.OutlineNode) {
    addOutlineNodeCreateDeps(deps, entityId, candidates);
    return;
  }
  if (entityType === CORE_ENTITY_TYPES.byKey.Space) {
    addSpaceDeps(deps, entityId as SpaceId, candidates, false);
    return;
  }
  if (isCustomEntityType(entityType) || WRITABLE_UPSERT_TYPES.has(entityType)) {
    addObjectUpsertDeps(deps, candidates, entityType, entityId);
    return;
  }
  if (RELATION_TYPES.has(entityType)) {
    addRelationCreateDeps(deps, candidates, entityType as RelationMutateOp["relation"], entityId);
  }
}

function addAnchorNodeDeps(
  deps: Set<string>,
  anchor: unknown,
  candidates: readonly OutboxMutationRecord[],
): void {
  if (
    anchor &&
    typeof anchor === "object" &&
    "nodeId" in anchor &&
    typeof (anchor as { readonly nodeId?: unknown }).nodeId === "string"
  ) {
    addOutlineNodeCreateDeps(deps, (anchor as { readonly nodeId: string }).nodeId, candidates);
  }
}

function addEntityCreateByIdDeps(
  deps: Set<string>,
  entityId: string,
  candidates: readonly OutboxMutationRecord[],
): void {
  addOutlineNodeCreateDeps(deps, entityId, candidates);
  for (const m of candidates) {
    const isUpsertCreate =
      m.op.op === SYNC_OP_NAMES.byKey.ObjectUpsert ||
      (m.op.op === SYNC_OP_NAMES.byKey.RelationMutate && RELATION_CREATE_ACTIONS.has(m.op.action));
    if (isUpsertCreate && getRecordEntityId(m.op) === entityId) {
      deps.add(m.mutationId);
    }
  }
}

export function addOutlineDeps(
  deps: Set<string>,
  op: Extract<SyncMutationOp, { op: "outline.batch" }>,
  candidates: readonly OutboxMutationRecord[],
): void {
  addDocumentCreateDeps(deps, op.entityId, candidates);
  const createdInBatch = new Set<string>();
  for (const subOp of op.operations) {
    if (subOp.op === "create" && subOp.id) {
      createdInBatch.add(subOp.id);
    }
  }
  const addExternalNodeDep = (nodeId: string | null | undefined): void => {
    if (nodeId && !createdInBatch.has(nodeId)) {
      addOutlineNodeCreateDeps(deps, nodeId, candidates);
    }
  };
  for (const subOp of op.operations) {
    if (subOp.documentId) addDocumentCreateDeps(deps, subOp.documentId, candidates);
    if (subOp.op === "update" || subOp.op === "move" || subOp.op === "delete") {
      addExternalNodeDep(subOp.nodeId);
    }
    if (subOp.op === "create" || subOp.op === "move") {
      addExternalNodeDep(subOp.parentNodeId);
      addExternalNodeDep(subOp.afterNodeId);
      addExternalNodeDep(subOp.beforeNodeId);
    }
    if (subOp.op === "update" && subOp.rolledOverToDocId) {
      addDocumentCreateDeps(deps, subOp.rolledOverToDocId, candidates);
    }
    if ((subOp.op === "create" || subOp.op === "update") && subOp.mirrorOfNodeId) {
      addExternalNodeDep(subOp.mirrorOfNodeId);
    }
    if ((subOp.op === "create" || subOp.op === "update") && subOp.embeddedEntity) {
      addTargetRefDeps(deps, subOp.embeddedEntity.entityType, subOp.embeddedEntity.entityId, candidates);
    }
  }
}

type WorkItemDepObjectOp = ObjectUpsertOp | ObjectPatchOp | ObjectLifecycleOp;

export type WorkItemDepOp =
  | Extract<WorkItemDepObjectOp, { readonly entityType: "task" }>
  | Extract<WorkItemDepObjectOp, { readonly entityType: "project" }>
  | Extract<WorkItemDepObjectOp, { readonly entityType: "project_milestone" }>
  | Extract<WorkItemDepObjectOp, { readonly entityType: "workflow_state" }>;

function addTaskFieldDeps(
  deps: Set<string>,
  fields: {
    readonly spaceId?: SpaceId | undefined;
    readonly projectId?: string | null | undefined;
    readonly milestoneId?: string | null | undefined;
    readonly parentTaskId?: string | null | undefined;
    readonly statusId?: string | null | undefined;
  },
  candidates: readonly OutboxMutationRecord[],
): void {
  if (fields.spaceId) addSpaceDeps(deps, fields.spaceId, candidates, true);
  if (fields.projectId) addObjectUpsertDeps(deps, candidates, "project", fields.projectId);
  if (fields.milestoneId) addObjectUpsertDeps(deps, candidates, "project_milestone", fields.milestoneId);
  if (fields.parentTaskId) addObjectUpsertDeps(deps, candidates, "task", fields.parentTaskId);
  if (fields.statusId) addObjectUpsertDeps(deps, candidates, "workflow_state", fields.statusId);
}

function addProjectFieldDeps(
  deps: Set<string>,
  fields: {
    readonly spaceId?: SpaceId | undefined;
    readonly descriptionDocId?: DocumentId | null | undefined;
    readonly guidanceDocId?: DocumentId | null | undefined;
  },
  candidates: readonly OutboxMutationRecord[],
): void {
  if (fields.spaceId) addSpaceDeps(deps, fields.spaceId, candidates, true);
  if (fields.descriptionDocId) addDocumentCreateDeps(deps, fields.descriptionDocId, candidates);
  if (fields.guidanceDocId) addDocumentCreateDeps(deps, fields.guidanceDocId, candidates);
}

export function addWorkItemDeps(
  deps: Set<string>,
  op: WorkItemDepOp,
  candidates: readonly OutboxMutationRecord[],
): void {
  if (op.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
      addObjectUpsertDeps(deps, candidates, "task", op.entityId);
      return;
    }
    if (op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
      addObjectUpsertDeps(deps, candidates, "task", op.entityId);
      addTaskFieldDeps(deps, op.patch, candidates);
      return;
    }
    addTaskFieldDeps(deps, op.payload, candidates);
    return;
  }

  if (op.entityType === CORE_ENTITY_TYPES.byKey.Project) {
    if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
      addObjectUpsertDeps(deps, candidates, "project", op.entityId);
      return;
    }
    if (op.op === SYNC_OP_NAMES.byKey.ObjectPatch) {
      addObjectUpsertDeps(deps, candidates, "project", op.entityId);
      addProjectFieldDeps(deps, op.patch, candidates);
      return;
    }
    addProjectFieldDeps(deps, op.payload, candidates);
    return;
  }

  if (op.entityType === CORE_ENTITY_TYPES.byKey.ProjectMilestone) {
    if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
      addObjectUpsertDeps(deps, candidates, "project", op.payload.projectId);
    } else if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
      addObjectUpsertDeps(deps, candidates, "project_milestone", op.entityId);
      if (op.transitionParams?.projectId) {
        addObjectUpsertDeps(deps, candidates, "project", op.transitionParams.projectId);
      }
    }
    return;
  }

  if (op.entityType === CORE_ENTITY_TYPES.byKey.WorkflowState) {
    if (op.op === SYNC_OP_NAMES.byKey.ObjectUpsert) {
      const scopeType = "scopeType" in op.payload ? op.payload.scopeType : undefined;
      const scopeId = "scopeId" in op.payload ? op.payload.scopeId : undefined;
      if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && scopeId) addSpaceDeps(deps, scopeId as SpaceId, candidates, false);
      if (scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && scopeId) addObjectUpsertDeps(deps, candidates, "project", scopeId);
    } else if (op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
      addObjectUpsertDeps(deps, candidates, "workflow_state", op.entityId);
      if (op.transitionParams?.fallbackStateId) {
        addObjectUpsertDeps(deps, candidates, "workflow_state", op.transitionParams.fallbackStateId);
      }
    }
  }
}

export type CollabAndSchemaDepOp =
  | RelationMutateOp
  | Extract<WorkItemDepObjectOp, { readonly entityType: "object_type" }>;

function addRelationMutateDeps(
  deps: Set<string>,
  op: Extract<SyncMutationOp, { op: "relation.mutate" }>,
  candidates: readonly OutboxMutationRecord[],
): void {
  switch (op.relation) {
    case CORE_ENTITY_TYPES.byKey.EntityComment:
      if (op.action === "create") {
        addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
        if (op.spaceId) addSpaceDeps(deps, op.spaceId, candidates, false);
        if (op.input.parentId) addRelationCreateDeps(deps, candidates, "entity_comment", op.input.parentId);
        addAnchorNodeDeps(deps, op.input.anchor, candidates);
      } else if (op.action === "update") {
        addRelationCreateDeps(deps, candidates, "entity_comment", op.entityId);
        addAnchorNodeDeps(deps, op.patch.anchor, candidates);
      } else {
        addRelationCreateDeps(deps, candidates, "entity_comment", op.entityId);
      }
      return;
    case CORE_ENTITY_TYPES.byKey.EntityLink:
      if (op.action === "create") {
        addTargetRefDeps(deps, op.input.srcType, op.input.srcId, candidates);
        if (op.input.dstId) addTargetRefDeps(deps, op.input.dstType, op.input.dstId, candidates);
        addAnchorNodeDeps(deps, op.input.anchor, candidates);
      } else if (op.action === "update") {
        addRelationCreateDeps(deps, candidates, "entity_link", op.entityId);
        if (op.patch.dstId) addEntityCreateByIdDeps(deps, op.patch.dstId, candidates);
        addAnchorNodeDeps(deps, op.patch.anchor, candidates);
      } else {
        addRelationCreateDeps(deps, candidates, "entity_link", op.entityId);
      }
      return;
    case CORE_ENTITY_TYPES.byKey.EntityTag:
      if (op.action === "attach") {
        if (op.spaceId) addSpaceDeps(deps, op.spaceId, candidates, false);
        addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
        addObjectUpsertDeps(deps, candidates, "workspace_tag", op.tagKey);
      } else {
        addRelationCreateDeps(deps, candidates, "entity_tag", op.entityId);
        addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
      }
      return;
    case CORE_ENTITY_TYPES.byKey.ObjectBlob:
      if (op.action === "bind") {
        addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
      } else {
        addRelationCreateDeps(deps, candidates, "object_blob", op.entityId);
        addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
      }
      return;
    case CORE_ENTITY_TYPES.byKey.EntityPropertySchema:
      if (op.action === "upsert") {
        if (isCustomEntityType(op.entityType)) {
          addObjectUpsertDeps(deps, candidates, "object_type", op.entityType);
        }
        if (op.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && op.scopeId) addSpaceDeps(deps, op.scopeId as SpaceId, candidates, false);
        else if (op.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project && op.scopeId) {
          addObjectUpsertDeps(deps, candidates, "project", op.scopeId);
        } else if (op.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Template && op.scopeId) {
          addObjectUpsertDeps(deps, candidates, "document_template", op.scopeId);
        }
      } else {
        addRelationCreateDeps(deps, candidates, "entity_property_schema", op.entityId);
      }
      return;
    case CORE_ENTITY_TYPES.byKey.ThreadBinding:
      if (op.action === "upsert") {
        addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
        if (op.spaceId) addSpaceDeps(deps, op.spaceId, candidates, false);
      } else {
        addRelationCreateDeps(deps, candidates, "thread_binding", op.entityId);
        if (op.targetType && op.targetId) {
          addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
        }
      }
      return;
  }
}

export function addCollabAndSchemaDeps(
  deps: Set<string>,
  op: CollabAndSchemaDepOp,
  candidates: readonly OutboxMutationRecord[],
): void {
  if (op.op === SYNC_OP_NAMES.byKey.RelationMutate) {
    addRelationMutateDeps(deps, op, candidates);
    return;
  }
  if (op.op === SYNC_OP_NAMES.byKey.ObjectPatch || op.op === SYNC_OP_NAMES.byKey.ObjectLifecycle) {
    addObjectUpsertDeps(deps, candidates, "object_type", op.entityId);
  }
  void resolveSyncOpMetadata;
}
