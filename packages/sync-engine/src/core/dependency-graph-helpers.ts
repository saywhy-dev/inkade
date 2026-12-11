import type { DocumentId, EntityType, SpaceId, SyncMutationOp } from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";

const CREATE_KIND_BY_ENTITY: Partial<Record<EntityType, SyncMutationOp["kind"]>> = {
  space: "space.upsert",
  project: "project.create",
  project_milestone: "project_milestone.upsert",
  workflow_state: "workflow_state.upsert",
  document: "document.create",
  task: "task.create",
  entity_comment: "entity_comment.create",
  entity_link: "entity_link.create",
  entity_tag: "tag.attach",
  entity_attachment: "attachment.bind_entity",
  entity_property_schema: "entity_property_schema.upsert",
  document_template: "document_template.upsert",
  saved_view: "saved_view.upsert",
};

export function addMatchingKindEntityDeps(
  deps: Set<string>,
  candidates: readonly OutboxMutationRecord[],
  kind: SyncMutationOp["kind"],
  entityId: string,
): void {
  for (const m of candidates) {
    if (m.op.kind === kind && "entityId" in m.op && m.op.entityId === entityId) {
      deps.add(m.mutationId);
    }
  }
}

export function addDocumentCreateDeps(
  deps: Set<string>,
  documentId: DocumentId,
  candidates: readonly OutboxMutationRecord[],
): void {
  addMatchingKindEntityDeps(deps, candidates, "document.create", documentId);
}

export function addSpaceDeps(
  deps: Set<string>,
  spaceId: SpaceId,
  candidates: readonly OutboxMutationRecord[],
  includeSchemas: boolean,
): void {
  for (const m of candidates) {
    if (m.op.kind === "space.upsert" && m.op.entityId === spaceId) {
      deps.add(m.mutationId);
    }
    if (
      includeSchemas &&
      m.op.kind === "entity_property_schema.upsert" &&
      m.op.scopeType === "space" &&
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
    if (m.op.kind === "outline.batch") {
      if (m.op.operations.some((sub) => sub.op === "create" && sub.id === nodeId)) {
        deps.add(m.mutationId);
        addDocumentCreateDeps(deps, m.op.entityId, candidates);
      }
    } else if (m.op.kind === "daily.append" && m.op.nodeId === nodeId) {
      deps.add(m.mutationId);
    }
  }
}

export function addTargetRefDeps(
  deps: Set<string>,
  entityType: EntityType,
  entityId: string,
  candidates: readonly OutboxMutationRecord[],
): void {
  if (entityType === "outline_node") {
    addOutlineNodeCreateDeps(deps, entityId, candidates);
    return;
  }
  if (entityType === "space") {
    addSpaceDeps(deps, entityId as SpaceId, candidates, false);
    return;
  }
  const createKind = CREATE_KIND_BY_ENTITY[entityType];
  if (createKind) addMatchingKindEntityDeps(deps, candidates, createKind, entityId);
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

const CREATE_OP_KINDS = new Set<SyncMutationOp["kind"]>(Object.values(CREATE_KIND_BY_ENTITY));

export function addEntityCreateByIdDeps(
  deps: Set<string>,
  entityId: string,
  candidates: readonly OutboxMutationRecord[],
): void {
  addOutlineNodeCreateDeps(deps, entityId, candidates);
  for (const m of candidates) {
    if (CREATE_OP_KINDS.has(m.op.kind) && "entityId" in m.op && m.op.entityId === entityId) {
      deps.add(m.mutationId);
    }
  }
}

export function addOutlineDeps(
  deps: Set<string>,
  op: Extract<SyncMutationOp, { kind: "outline.batch" }>,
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

export type WorkItemDepOp = Extract<
  SyncMutationOp,
  {
    kind:
      | "task.create"
      | "task.update"
      | "task.delete"
      | "project.create"
      | "project.update"
      | "project.delete"
      | "project_milestone.upsert"
      | "project_milestone.delete"
      | "workflow_state.upsert"
      | "workflow_state.delete";
  }
>;

export function addWorkItemDeps(
  deps: Set<string>,
  op: WorkItemDepOp,
  candidates: readonly OutboxMutationRecord[],
): void {
  switch (op.kind) {
    case "task.create":
    case "task.update": {
      if (op.kind === "task.update") addMatchingKindEntityDeps(deps, candidates, "task.create", op.entityId);
      const f = op.kind === "task.create" ? op.input : op.patch;
      if (f.spaceId) addSpaceDeps(deps, f.spaceId, candidates, true);
      if (f.projectId) addMatchingKindEntityDeps(deps, candidates, "project.create", f.projectId);
      if (f.milestoneId) addMatchingKindEntityDeps(deps, candidates, "project_milestone.upsert", f.milestoneId);
      if (f.parentTaskId) addMatchingKindEntityDeps(deps, candidates, "task.create", f.parentTaskId);
      if (f.statusId) addMatchingKindEntityDeps(deps, candidates, "workflow_state.upsert", f.statusId);
      return;
    }
    case "task.delete":
      addMatchingKindEntityDeps(deps, candidates, "task.create", op.entityId);
      return;
    case "project.create":
    case "project.update": {
      if (op.kind === "project.update") addMatchingKindEntityDeps(deps, candidates, "project.create", op.entityId);
      const f = op.kind === "project.create" ? op.input : op.patch;
      if (f.spaceId) addSpaceDeps(deps, f.spaceId, candidates, true);
      if (f.descriptionDocId) addDocumentCreateDeps(deps, f.descriptionDocId, candidates);
      if (f.guidanceDocId) addDocumentCreateDeps(deps, f.guidanceDocId, candidates);
      return;
    }
    case "project.delete":
      addMatchingKindEntityDeps(deps, candidates, "project.create", op.entityId);
      return;
    case "project_milestone.upsert":
      addMatchingKindEntityDeps(deps, candidates, "project.create", op.projectId);
      return;
    case "project_milestone.delete":
      addMatchingKindEntityDeps(deps, candidates, "project_milestone.upsert", op.entityId);
      addMatchingKindEntityDeps(deps, candidates, "project.create", op.projectId);
      return;
    case "workflow_state.upsert": {
      const scopeType = "scopeType" in op.input ? op.input.scopeType : undefined;
      const scopeId = "scopeId" in op.input ? op.input.scopeId : undefined;
      if (scopeType === "space" && scopeId) addSpaceDeps(deps, scopeId as SpaceId, candidates, false);
      if (scopeType === "project" && scopeId) addMatchingKindEntityDeps(deps, candidates, "project.create", scopeId);
      return;
    }
    case "workflow_state.delete":
      addMatchingKindEntityDeps(deps, candidates, "workflow_state.upsert", op.entityId);
      addMatchingKindEntityDeps(deps, candidates, "workflow_state.upsert", op.fallbackStateId);
  }
}

export type CollabAndSchemaDepOp = Extract<
  SyncMutationOp,
  {
    kind:
      | "entity_comment.create"
      | "entity_comment.update"
      | "entity_comment.delete"
      | "entity_link.create"
      | "entity_link.update"
      | "entity_link.delete"
      | "tag.attach"
      | "tag.detach"
      | "attachment.bind_entity"
      | "attachment.unbind_entity"
      | "entity_property_schema.upsert"
      | "entity_property_schema.delete";
  }
>;

export function addCollabAndSchemaDeps(
  deps: Set<string>,
  op: CollabAndSchemaDepOp,
  candidates: readonly OutboxMutationRecord[],
): void {
  switch (op.kind) {
    case "entity_comment.create":
      addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
      if (op.spaceId) addSpaceDeps(deps, op.spaceId, candidates, false);
      if (op.input.parentId) addMatchingKindEntityDeps(deps, candidates, "entity_comment.create", op.input.parentId);
      addAnchorNodeDeps(deps, op.input.anchor, candidates);
      return;
    case "entity_comment.update":
      addMatchingKindEntityDeps(deps, candidates, "entity_comment.create", op.entityId);
      addAnchorNodeDeps(deps, op.patch.anchor, candidates);
      return;
    case "entity_comment.delete":
      addMatchingKindEntityDeps(deps, candidates, "entity_comment.create", op.entityId);
      return;
    case "entity_link.create":
      addTargetRefDeps(deps, op.input.srcType, op.input.srcId, candidates);
      if (op.input.dstId) addTargetRefDeps(deps, op.input.dstType, op.input.dstId, candidates);
      addAnchorNodeDeps(deps, op.input.anchor, candidates);
      return;
    case "entity_link.update":
      addMatchingKindEntityDeps(deps, candidates, "entity_link.create", op.entityId);
      if (op.patch.dstId) addEntityCreateByIdDeps(deps, op.patch.dstId, candidates);
      addAnchorNodeDeps(deps, op.patch.anchor, candidates);
      return;
    case "entity_link.delete":
      addMatchingKindEntityDeps(deps, candidates, "entity_link.create", op.entityId);
      return;
    case "tag.attach":
      if (op.spaceId) addSpaceDeps(deps, op.spaceId, candidates, false);
      addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
      addMatchingKindEntityDeps(deps, candidates, "tag.upsert_meta", op.tagKey);
      return;
    case "tag.detach":
      addMatchingKindEntityDeps(deps, candidates, "tag.attach", op.entityId);
      addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
      return;
    case "attachment.bind_entity":
      addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
      return;
    case "attachment.unbind_entity":
      addMatchingKindEntityDeps(deps, candidates, "attachment.bind_entity", op.entityId);
      addTargetRefDeps(deps, op.targetType, op.targetId, candidates);
      return;
    case "entity_property_schema.upsert":
      if (op.scopeType === "space" && op.scopeId) addSpaceDeps(deps, op.scopeId as SpaceId, candidates, false);
      else if (op.scopeType === "project" && op.scopeId) {
        addMatchingKindEntityDeps(deps, candidates, "project.create", op.scopeId);
      } else if (op.scopeType === "template" && op.scopeId) {
        addMatchingKindEntityDeps(deps, candidates, "document_template.upsert", op.scopeId);
      }
      return;
    case "entity_property_schema.delete":
      addMatchingKindEntityDeps(deps, candidates, "entity_property_schema.upsert", op.entityId);
  }
}
