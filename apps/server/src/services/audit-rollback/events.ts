import type {
  AuditLogId,
  AuditLogRecord,
  AuditRollbackResult,
  DocumentRecord,
  EntityRef,
  EntityType,
  InkadeEntityChangeAction,
  OutlineNode,
  RevisionId,
  SpaceId,
} from "@inkade/core";
import {
  documentEntityChanged,
  entityChanged,
  spaceEntityChanged,
  type EntityScopeRef,
} from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import type { PendingSseEvent, RollbackDocRef } from "./contracts.ts";

export function documentChangedEvent(
  doc: RollbackDocRef,
  principal: Principal,
  action: "created" | "updated" | "deleted" | "trashed" = "updated",
): PendingSseEvent {
  return documentEntityChanged(principal, doc, { entity: "document", action, entityId: doc.id });
}

export function outlineBatchMutatedEvent(doc: RollbackDocRef, principal: Principal): PendingSseEvent {
  return documentEntityChanged(principal, doc, {
    entity: "outline_node",
    action: "batch_mutated",
    entityId: doc.id,
    relatedDocumentId: doc.id,
  });
}

export function spaceEntityEvent(
  principal: Principal,
  spaceId: SpaceId,
  entity: Extract<EntityType, "space"> | Extract<EntityType, "entity_property_schema">,
  action: InkadeEntityChangeAction,
  entityId: string,
): PendingSseEvent {
  return spaceEntityChanged(principal, spaceId, { entity, action, entityId });
}

export function polymorphicEntityChangedEvent(
  principal: Principal,
  ref: EntityScopeRef,
  action: InkadeEntityChangeAction,
): PendingSseEvent {
  return entityChanged(principal, ref, {
    entity: ref.entityType,
    action,
    entityId: ref.id,
    target: { entityType: ref.entityType, entityId: ref.id },
  });
}

export function auditRolledBackEvent(
  scope: {
    readonly spaceId: SpaceId | null;
    readonly target: EntityRef;
    readonly document?: DocumentRecord | undefined;
    readonly tags?: readonly string[] | undefined;
  },
  principal: Principal,
  input: {
    readonly restoredRevisionId?: RevisionId | null | undefined;
    readonly restoredVersion?: number | null | undefined;
    readonly rollbackAuditLog: AuditLogRecord;
    readonly affectedAuditIds: readonly AuditLogId[];
    readonly nodes?: readonly OutlineNode[] | undefined;
  },
): PendingSseEvent {
  const payload: AuditRollbackResult = {
    target: scope.target,
    ...(input.restoredRevisionId !== undefined
      ? { restoredRevisionId: input.restoredRevisionId }
      : {}),
    ...(input.restoredVersion !== undefined ? { restoredVersion: input.restoredVersion } : {}),
    rollbackAuditLog: input.rollbackAuditLog,
    affectedAuditIds: input.affectedAuditIds,
    ...(scope.document ? { document: scope.document } : {}),
    ...(input.nodes ? { nodes: input.nodes } : {}),
  };

  return {
    type: "audit.rolled_back",
    workspaceId: principal.workspaceId,
    spaceId: scope.spaceId,
    entityType: scope.target.entityType,
    entityId: scope.target.entityId,
    ...(scope.document
      ? { documentId: scope.document.id, documentKind: scope.document.kind, tags: scope.document.tags }
      : scope.tags
        ? { tags: scope.tags }
        : {}),
    actorType: principal.actorType,
    payload,
  };
}
