import {
  asDocumentId,
  asSpaceId,
  CORE_ENTITY_TYPES,
  InkadeError,
  type AuditLogRecord,
  type DocumentId,
  type Space,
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

export function canReadEntrySpace(
  principal: Principal,
  entry: AuditLogRecord,
  allSpaces: readonly Space[],
): boolean {
  if (hasEmptyDenyAllConstraint(principal)) {
    return false;
  }
  const { tagAllowlist, allowedTrustTiers } = principal.scope;
  // When an entity record is missing/unsupported and cannot have its tags or trustTier inspected,
  // fail closed for callers constrained by tagAllowlist or allowedTrustTiers.
  if (tagAllowlist !== undefined || allowedTrustTiers !== undefined) {
    return false;
  }
  if (entry.spaceId) {
    const spaceAllowed = hasScopeAccess(
      principal.scope,
      "read",
      { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: entry.spaceId },
      allSpaces,
    );
    if (!spaceAllowed) return false;
    if (entry.entityType && entry.entityType !== CORE_ENTITY_TYPES.byKey.Space) {
      return hasScopeAccess(
        principal.scope,
        "read",
        { entityType: entry.entityType, spaceId: entry.spaceId },
        allSpaces,
      );
    }
    return true;
  }
  return hasUnrestrictedEntityReadScope(principal);
}

/**
 * Blinds cross-space audit-log existence/metadata before any reversible/action check. Unreadable
 * entries fail with the exact same `Audit log "..." not found` error as a nonexistent id.
 */
export async function assertAuditEntryReadableForRollback(
  proseTree: Pick<InkadeDbKernel["proseTree"], "getDocumentById">,
  principal: Principal,
  record: AuditLogRecord,
  allSpaces: readonly Space[],
): Promise<void> {
  const blind = (): never => {
    throw new InkadeError("NOT_FOUND", `Audit log "${record.id}" not found`);
  };
  const target = resolveAuditEntryTarget(record);
  if (!canReadEntrySpace(principal, record, allSpaces)) blind();
  const targetSpaceId =
    record.spaceId ??
    (target?.entityType === CORE_ENTITY_TYPES.byKey.Space ? asSpaceId(target.entityId) : null);
  if (targetSpaceId !== null) {
    if (
      !hasScopeAccess(
        principal.scope,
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
          principal.scope,
          "read",
          { entityType: target.entityType, spaceId: targetSpaceId },
          allSpaces,
        )
      ) {
        blind();
      }
    }
  }
  const documentId =
    record.documentId ??
    (target?.entityType === CORE_ENTITY_TYPES.byKey.Document
      ? asDocumentId(target.entityId)
      : null);
  if (documentId !== null) {
    const rawDoc = await proseTree.getDocumentById(principal.workspaceId, documentId);
    if (rawDoc) {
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
      if (!readable) blind();
    }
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
