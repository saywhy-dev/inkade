import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  CORE_ENTITY_TYPES,
  InkadeError,
  isTrustTierScopedEntityType,
  type AuditLogRecord,
  type DocumentId,
  type Space,
  type TokenScope,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../../types.ts";
import {
  hasScopeAccess,
  hasUnrestrictedEntityReadScope,
  loadAuthorizedDocument,
  type AuthorizedDocument,
} from "../scope-guard.ts";
import { resolveAuditEntryTarget } from "./contracts.ts";

/**
 * Brand-gated write-authorized document load shared by single-log and batch rollback.
 * `allowTrashed` stays on: each caller decides whether a trashed document is legal for it.
 */
export function hasEmptyDenyAllConstraint(principal: Principal): boolean {
  const { tagAllowlist, allowedEntityTypes, allowedTrustTiers } = principal.scope;
  if (tagAllowlist !== undefined && tagAllowlist.length === 0) return true;
  if (allowedEntityTypes !== undefined && allowedEntityTypes.length === 0) return true;
  if (allowedTrustTiers !== undefined && allowedTrustTiers.length === 0) return true;
  return false;
}

function hasTagOrTrustTierConstraint(principal: Principal): boolean {
  return (
    principal.scope.tagAllowlist !== undefined ||
    principal.scope.allowedTrustTiers !== undefined
  );
}

function stripTagAndTrustConstraints(scope: TokenScope): TokenScope {
  return {
    permission: scope.permission,
    spaceIds: scope.spaceIds,
    includeDescendants: scope.includeDescendants,
    denyHardDelete: scope.denyHardDelete,
    ...(scope.allowedEntityTypes !== undefined
      ? { allowedEntityTypes: scope.allowedEntityTypes }
      : {}),
    ...(scope.allowGovernanceMutation !== undefined
      ? { allowGovernanceMutation: scope.allowGovernanceMutation }
      : {}),
  };
}

function canReadEntrySpaceWithScope(
  principal: Principal,
  scope: TokenScope,
  entry: AuditLogRecord,
  allSpaces: readonly Space[],
): boolean {
  if (hasEmptyDenyAllConstraint(principal)) {
    return false;
  }
  if (entry.spaceId) {
    const spaceAllowed = hasScopeAccess(
      scope,
      "read",
      { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: entry.spaceId },
      allSpaces,
    );
    if (!spaceAllowed) return false;
    if (entry.entityType && entry.entityType !== CORE_ENTITY_TYPES.byKey.Space) {
      return hasScopeAccess(
        scope,
        "read",
        { entityType: entry.entityType, spaceId: entry.spaceId },
        allSpaces,
      );
    }
    return true;
  }
  return hasUnrestrictedEntityReadScope(principal);
}

export function canReadEntrySpace(
  principal: Principal,
  entry: AuditLogRecord,
  allSpaces: readonly Space[],
): boolean {
  if (hasEmptyDenyAllConstraint(principal)) {
    return false;
  }
  // When an entity record is missing/unsupported and cannot have its tags or trustTier inspected,
  // fail closed for callers constrained by tagAllowlist or allowedTrustTiers.
  if (hasTagOrTrustTierConstraint(principal)) {
    return false;
  }
  return canReadEntrySpaceWithScope(principal, principal.scope, entry, allSpaces);
}

async function checkTargetEntityReadScope(
  kernel: Pick<InkadeDbKernel, "proseTree" | "work" | "object">,
  principal: Principal,
  documentId: DocumentId | null,
  target: ReturnType<typeof resolveAuditEntryTarget>,
  allSpaces: readonly Space[],
): Promise<"allowed" | "denied" | "missing"> {
  if (documentId !== null) {
    const rawDoc = await kernel.proseTree.getDocumentById(principal.workspaceId, documentId);
    if (!rawDoc) return "missing";
    const readable = hasScopeAccess(
      principal.scope,
      "read",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Document,
        spaceId: rawDoc.spaceId,
        tags: rawDoc.tags,
        ...(rawDoc.trustTier !== undefined ? { trustTier: rawDoc.trustTier } : {}),
      },
      allSpaces,
    );
    return readable ? "allowed" : "denied";
  }
  if (target?.entityType === CORE_ENTITY_TYPES.byKey.Task) {
    const rawTask = await kernel.work.getTaskById(principal.workspaceId, asTaskId(target.entityId));
    if (!rawTask) return "missing";
    const readable = hasScopeAccess(
      principal.scope,
      "read",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Task,
        spaceId: rawTask.spaceId,
        tags: rawTask.tags,
        trustTier: rawTask.trustTier,
      },
      allSpaces,
    );
    return readable ? "allowed" : "denied";
  }
  if (target?.entityType === CORE_ENTITY_TYPES.byKey.Project) {
    const rawProject = await kernel.work.getProjectById(
      principal.workspaceId,
      asProjectId(target.entityId),
    );
    if (!rawProject) return "missing";
    const tags =
      principal.scope.tagAllowlist !== undefined
        ? await kernel.object.listTagsForEntity(principal.workspaceId, "project", rawProject.id)
        : undefined;
    const readable = hasScopeAccess(
      principal.scope,
      "read",
      {
        entityType: CORE_ENTITY_TYPES.byKey.Project,
        spaceId: rawProject.spaceId,
        ...(tags !== undefined ? { tags } : {}),
      },
      allSpaces,
    );
    return readable ? "allowed" : "denied";
  }
  if (target?.entityType === CORE_ENTITY_TYPES.byKey.EntityComment) {
    const rawComment = await kernel.object.getCommentById(
      principal.workspaceId,
      asEntityCommentId(target.entityId),
    );
    if (!rawComment) return "missing";
    const readable = hasScopeAccess(
      principal.scope,
      "read",
      {
        entityType: CORE_ENTITY_TYPES.byKey.EntityComment,
        spaceId: rawComment.spaceId,
        trustTier: rawComment.trustTier,
      },
      allSpaces,
    );
    return readable ? "allowed" : "denied";
  }
  return "missing";
}

/**
 * Blinds cross-space audit-log existence/metadata before any reversible/action check. Unreadable
 * entries fail with the exact same `Audit log "..." not found` error as a nonexistent id.
 */
export async function assertAuditEntryReadableForRollback(
  kernel: Pick<InkadeDbKernel, "proseTree" | "work" | "object">,
  principal: Principal,
  record: AuditLogRecord,
  allSpaces: readonly Space[],
): Promise<void> {
  const blind = (): never => {
    throw new InkadeError("NOT_FOUND", `Audit log "${record.id}" not found`);
  };
  if (hasEmptyDenyAllConstraint(principal)) blind();
  const target = resolveAuditEntryTarget(record);
  const spaceBoundaryScope = hasTagOrTrustTierConstraint(principal)
    ? stripTagAndTrustConstraints(principal.scope)
    : principal.scope;
  const targetSpaceId =
    record.spaceId ??
    (target?.entityType === CORE_ENTITY_TYPES.byKey.Space ? asSpaceId(target.entityId) : null);
  const documentId =
    record.documentId ??
    (target?.entityType === CORE_ENTITY_TYPES.byKey.Document
      ? asDocumentId(target.entityId)
      : null);

  const hasInspectableEntity =
    documentId !== null ||
    target?.entityType === CORE_ENTITY_TYPES.byKey.Task ||
    target?.entityType === CORE_ENTITY_TYPES.byKey.Project ||
    target?.entityType === CORE_ENTITY_TYPES.byKey.EntityComment;

  if (record.spaceId !== null) {
    if (!canReadEntrySpaceWithScope(principal, spaceBoundaryScope, record, allSpaces)) {
      blind();
    }
  } else if (targetSpaceId === null && !hasInspectableEntity) {
    if (!canReadEntrySpace(principal, record, allSpaces)) blind();
  }
  if (targetSpaceId !== null) {
    if (
      !hasScopeAccess(
        spaceBoundaryScope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: targetSpaceId },
        allSpaces,
      )
    ) {
      blind();
    }
    if (target && target.entityType !== CORE_ENTITY_TYPES.byKey.Space) {
      if (
        !hasScopeAccess(
          spaceBoundaryScope,
          "read",
          { entityType: target.entityType, spaceId: targetSpaceId },
          allSpaces,
        )
      ) {
        blind();
      }
    }
  }
  const entityCheck = await checkTargetEntityReadScope(
    kernel,
    principal,
    documentId,
    target,
    allSpaces,
  );
  if (entityCheck === "denied") blind();
  if (entityCheck === "allowed") return;
  // No entity record could be inspected for tags/trustTier: fail closed for applicable constraints.
  if (principal.scope.tagAllowlist !== undefined) {
    blind();
  }
  if (
    principal.scope.allowedTrustTiers !== undefined &&
    (!target || isTrustTierScopedEntityType(target.entityType))
  ) {
    blind();
  }
  if (record.spaceId === null && targetSpaceId === null && !hasUnrestrictedEntityReadScope(principal)) {
    blind();
  }
}

export async function loadWriteAuthorizedDocument(
  kernel: Pick<InkadeDbKernel, "proseTree" | "getCachedWorkspaceSpaces">,
  principal: Principal,
  documentId: DocumentId,
  allSpaces: readonly Space[],
): Promise<AuthorizedDocument<"write">> {
  const loaded = await loadAuthorizedDocument(
    kernel,
    principal,
    documentId,
    "write",
    { allowTrashed: true, allSpaces },
  );
  return loaded.doc;
}
