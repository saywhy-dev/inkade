import { asSpaceId, type DocumentKind, type SpaceId } from "@inkade/core";
import type { SyncScopeFilter } from "../ports/sync.port.ts";
import type { SqliteRepoContext } from "./helpers.ts";

/** Minimal document shape the scope predicate needs (never carries document content). */
export interface ScopedDocumentMetaRow {
  readonly id: string;
  readonly spaceId: string;
  readonly kind: string;
  readonly visibility: string;
  readonly trashedAt: string | null;
}

/** Syncable documents must be live and user- or tasks-visible. */
function isDocVisibleForSync(doc: ScopedDocumentMetaRow): boolean {
  if (doc.trashedAt !== null) return false;
  return doc.visibility === "user" || doc.visibility === "tasks_inbox";
}

function isSpaceAllowedByScope(
  spaceId: string,
  scope: SyncScopeFilter,
): boolean {
  return scope.allowedSpaceIds === "*" || scope.allowedSpaceIds.includes(asSpaceId(spaceId));
}

/** Evaluates the full Server-Enforced Scope predicate for one document + its tags. */
export function isDocAllowedByScope(
  doc: ScopedDocumentMetaRow,
  tags: readonly string[],
  scope: SyncScopeFilter,
): boolean {
  if (!isDocVisibleForSync(doc)) return false;
  if (!isSpaceAllowedByScope(doc.spaceId, scope)) return false;
  if (scope.allowedKinds !== undefined && !scope.allowedKinds.includes(doc.kind as DocumentKind)) {
    return false;
  }
  if (scope.tagAllowlist !== undefined) {
    if (scope.tagAllowlist.length === 0) return false;
    if (!tags.some((tag) => scope.tagAllowlist?.includes(tag))) return false;
  }
  return true;
}

/** Shared space gate for non-document entities that carry a direct `spaceId` column. */
export function isEntitySpaceAllowed(
  spaceId: string | null,
  scope: SyncScopeFilter,
): boolean {
  if (spaceId === null) return true;
  return isSpaceAllowedByScope(spaceId, scope);
}

/** Shared kind gate for templates / saved views whose kind must stay inside `allowedKinds`. */
export function isEntityKindAllowed(kind: string | null, scope: SyncScopeFilter): boolean {
  if (kind === null) return true;
  if (scope.allowedKinds === undefined) return true;
  return scope.allowedKinds.includes(kind as DocumentKind);
}

/** True when any scope restriction is active (used to decide whether sanitising is required). */
export function isScopeRestricted(scope: SyncScopeFilter): boolean {
  return (
    scope.allowedSpaceIds !== "*" ||
    scope.allowedKinds !== undefined ||
    scope.tagAllowlist !== undefined
  );
}

/** Restricts an explicit space id list to the allowed scope, preserving order. */
export function filterAllowedSpaceIds(
  spaceIds: readonly SpaceId[],
  scope: SyncScopeFilter,
): readonly SpaceId[] {
  if (scope.allowedSpaceIds === "*") return spaceIds;
  return spaceIds.filter((sid) => scope.allowedSpaceIds.includes(sid));
}

export type AllowedDocMetaMap = Map<string, { readonly spaceId: string }>;

/**
 * Resolves the allowed `{ documentId -> spaceId }` map for a batch of referenced documents.
 * Documents outside scope (or trashed/hidden) are omitted, so callers can drop their dependents.
 */
export function loadAllowedDocMetaMap(
  ctx: SqliteRepoContext,
  workspaceId: string,
  docIds: readonly string[],
  scope: SyncScopeFilter,
  loadRows: (
    ctx: SqliteRepoContext,
    workspaceId: string,
    ids: readonly string[],
  ) => readonly ScopedDocumentMetaRow[],
  loadTags: (
    ctx: SqliteRepoContext,
    docIds: readonly string[],
  ) => ReadonlyMap<string, readonly string[]>,
): AllowedDocMetaMap {
  const uniqueIds = [...new Set(docIds)];
  const allowed: AllowedDocMetaMap = new Map();
  if (uniqueIds.length === 0) return allowed;

  const docRows = loadRows(ctx, workspaceId, uniqueIds);
  const tagsMap =
    scope.tagAllowlist !== undefined
      ? loadTags(ctx, docRows.map((row) => row.id))
      : new Map<string, readonly string[]>();

  for (const row of docRows) {
    if (isDocAllowedByScope(row, tagsMap.get(row.id) ?? [], scope)) {
      allowed.set(row.id, { spaceId: row.spaceId });
    }
  }
  return allowed;
}
