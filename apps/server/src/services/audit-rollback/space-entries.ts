import {
  asSpaceId,
  CORE_ENTITY_TYPES,
  InkadeError,
  type AuditLogId,
  type AuditLogRecord,
  type Space,
  type SpaceId,
  EXECUTION_MODES,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { assertScope, getAllWorkspaceSpaces, hasScopeAccess } from "../scope-guard.ts";
import { recordRollbackAuditAndMarkReversed } from "./audit-stamp.ts";
import {
  isReversibleSpaceCreationEntry,
  type AuditRollbackServiceDeps,
  type PendingSseEvent,
} from "./contracts.ts";

export interface SpaceBlockersSnapshot {
  readonly documentIds: readonly string[];
  readonly projectIds: readonly string[];
  readonly taskIds: readonly string[];
  readonly objectIds: readonly { readonly typeId: string; readonly id: string }[];
  readonly childSpaceIds: readonly string[];
}

/**
 * A created Space stays rollback-eligible only when every blocker is a batch-created document
 * (those documents are purged first inside the rollback transaction). Any external document,
 * task, project, custom object, or child Space blocks atomic deletion.
 */
export function hasExternalSpaceBlockers(
  blockers: SpaceBlockersSnapshot,
  batchCreatedDocIds: ReadonlySet<string>,
  batchCreatedSpaceIds: ReadonlySet<string> = new Set(),
): boolean {
  if (blockers.documentIds.some((id) => !batchCreatedDocIds.has(id))) return true;
  if (blockers.projectIds.length > 0) return true;
  if (blockers.taskIds.length > 0) return true;
  if (blockers.childSpaceIds.some((id) => !batchCreatedSpaceIds.has(id))) return true;
  return blockers.objectIds.some(
    (object) =>
      object.typeId !== CORE_ENTITY_TYPES.byKey.Document || !batchCreatedDocIds.has(object.id),
  );
}
import { spaceEntityEvent } from "./events.ts";

export interface SpaceEntriesRollbackOutcome {
  readonly deletedSpaceIds: readonly SpaceId[];
  readonly lastRollbackAuditId: AuditLogId | null;
  readonly events: readonly PendingSseEvent[];
}

export function resolveSpaceIdForAuditEntry(entry: AuditLogRecord): SpaceId | null {
  if (entry.spaceId) return entry.spaceId;
  if (entry.entityType === CORE_ENTITY_TYPES.byKey.Space && entry.entityId) {
    return asSpaceId(entry.entityId);
  }
  return null;
}

export function authorizeSpaceRollbackEntries(
  principal: Principal,
  entries: readonly AuditLogRecord[],
  allSpaces: readonly Space[],
): void {
  if (entries.length === 0) return;
  for (const entry of entries) {
    const spaceId = resolveSpaceIdForAuditEntry(entry);
    if (!spaceId) {
      throw new InkadeError("FORBIDDEN", "Cannot authorize space rollback entry without spaceId");
    }
    if (!hasScopeAccess(principal.scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId }, allSpaces)) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(
      principal.scope,
      "hard_delete",
      { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId },
      allSpaces,
    );
  }
}

/**
 * Removes empty spaces created inside the batch (or targeted by single rollback) inside the
 * caller's transaction, recording rollback audit logs and SSE deletion events.
 */
export async function rollbackCreatedSpacesInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  input: {
    readonly action: "audit.rollback" | "audit.batch_rollback";
    readonly resource: string;
    readonly entries: readonly AuditLogRecord[];
  },
): Promise<SpaceEntriesRollbackOutcome> {
  const createdSpaceEntries = input.entries.filter(isReversibleSpaceCreationEntry).reverse();
  if (createdSpaceEntries.length === 0) {
    return { deletedSpaceIds: [], lastRollbackAuditId: null, events: [] };
  }

  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  authorizeSpaceRollbackEntries(principal, createdSpaceEntries, allSpaces);

  const deletedSpaceIds: SpaceId[] = [];
  const events: PendingSseEvent[] = [];
  let lastRollbackAuditId: AuditLogId | null = null;

  for (const entry of createdSpaceEntries) {
    const spaceId = resolveSpaceIdForAuditEntry(entry);
    if (!spaceId) continue;
    const spaceRecord = await deps.kernel.workspaceAuth.getSpaceById(principal.workspaceId, spaceId);
    if (!spaceRecord) continue;
    const deleted = await deps.kernel.workspaceAuth.deleteSpaceIfEmpty(principal.workspaceId, spaceId);
    if (!deleted) {
      throw new InkadeError(
        "CONFLICT",
        `Space "${spaceRecord.name}" is no longer empty and cannot be deleted on rollback`,
      );
    }
    const rollbackAuditLog = await recordRollbackAuditAndMarkReversed(deps, principal, execCtx, {
      event: {
        action: input.action,
        resource: input.resource,
        spaceId: spaceRecord.id,
        entityType: CORE_ENTITY_TYPES.byKey.Space,
        entityId: spaceRecord.id,
        summary: `Removed created empty space "${spaceRecord.name}"`,
        reversible: false,
        batchId: null,
        executionMode: EXECUTION_MODES.byKey.Autonomous,
      },
      reversedAuditIds: [entry.id],
      reversedRevisionIds: [],
    });
    lastRollbackAuditId = rollbackAuditLog.id;
    events.push(spaceEntityEvent(principal, spaceRecord.id, "space", "archived", spaceRecord.id));
    deletedSpaceIds.push(spaceRecord.id);
  }

  return { deletedSpaceIds, lastRollbackAuditId, events };
}
