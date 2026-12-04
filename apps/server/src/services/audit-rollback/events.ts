import type {
  AuditLogId,
  InkadeEntityChangeAction,
  AuditLogRecord,
  DocumentRecord,
  OutlineNode,
  RevisionId,
  SpaceId,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import type { PendingSseEvent, RollbackDocRef } from "./contracts.ts";

/** `entity.changed` for a document, the shape every rollback path publishes. */
export function documentChangedEvent(
  doc: RollbackDocRef,
  principal: Principal,
  action: "created" | "updated" | "deleted" = "updated",
): PendingSseEvent {
  return {
    type: "entity.changed",
    workspaceId: principal.workspaceId,
    spaceId: doc.spaceId,
    documentId: doc.id,
    documentKind: doc.kind,
    tags: doc.tags,
    actorType: principal.actorType,
    payload: { entity: "document", action, entityId: doc.id },
  };
}

/** `entity.changed` for the outline tree of a restored outline document. */
export function outlineBatchMutatedEvent(doc: RollbackDocRef, principal: Principal): PendingSseEvent {
  return {
    type: "entity.changed",
    workspaceId: principal.workspaceId,
    spaceId: doc.spaceId,
    documentId: doc.id,
    documentKind: doc.kind,
    tags: doc.tags,
    actorType: principal.actorType,
    payload: {
      entity: "outline",
      action: "batch_mutated",
      entityId: doc.id,
      relatedDocumentId: doc.id,
    },
  };
}

/** `entity.changed` for a Space or its property schema (both carry no document fields). */
export function spaceEntityEvent(
  principal: Principal,
  spaceId: SpaceId,
  entity: "space" | "space_schema",
  action: InkadeEntityChangeAction,
  entityId: string,
): PendingSseEvent {
  return {
    type: "entity.changed",
    workspaceId: principal.workspaceId,
    spaceId,
    actorType: principal.actorType,
    payload: { entity, action, entityId },
  };
}

export function auditRolledBackEvent(
  doc: RollbackDocRef,
  principal: Principal,
  input: {
    readonly restoredRevisionId: RevisionId;
    readonly rollbackAuditLog: AuditLogRecord;
    readonly affectedAuditIds: readonly AuditLogId[];
    readonly document: DocumentRecord;
    readonly nodes?: readonly OutlineNode[] | undefined;
  },
): PendingSseEvent {
  return {
    type: "audit.rolled_back",
    workspaceId: principal.workspaceId,
    spaceId: doc.spaceId,
    documentId: doc.id,
    documentKind: doc.kind,
    tags: doc.tags,
    actorType: principal.actorType,
    payload: {
      restoredRevisionId: input.restoredRevisionId,
      rollbackAuditLog: input.rollbackAuditLog,
      affectedAuditIds: input.affectedAuditIds,
      document: input.document,
      ...(input.nodes ? { nodes: input.nodes } : {}),
    },
  };
}
