import {
  asSpaceId,
  CORE_ENTITY_TYPES,
  InkadeError,
  type AuditLogId,
  type AuditLogRecord,
  type Space,
  type SpaceId,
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
    if (!hasScopeAccess(principal.scope, "read", { entityType: "space", spaceId }, allSpaces)) {
      throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
    }
    assertScope(
      principal.scope,
      "hard_delete",
      { entityType: "space", spaceId },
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
      if (input.action === "audit.rollback") {
        throw new InkadeError(
          "CONFLICT",
          `Space "${spaceRecord.name}" is no longer empty and cannot be deleted on rollback`,
        );
      }
      continue;
    }
    const rollbackAuditLog = await recordRollbackAuditAndMarkReversed(deps, principal, execCtx, {
      event: {
        action: input.action,
        resource: input.resource,
        spaceId: spaceRecord.id,
        entityType: "space",
        entityId: spaceRecord.id,
        summary: `Removed created empty space "${spaceRecord.name}"`,
        reversible: false,
        batchId: null,
        executionMode: "autonomous",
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
