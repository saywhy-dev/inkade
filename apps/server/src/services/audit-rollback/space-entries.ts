import type {
  AuditLogId,
  AuditLogRecord,
  PropertyFieldDefinition,
  SpaceId,
} from "@inkade/core";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import type { AuditRollbackServiceDeps, PendingSseEvent } from "./contracts.ts";
import { recordRollbackAuditAndMarkReversed } from "./audit-stamp.ts";
import { spaceEntityEvent } from "./events.ts";

export interface SpaceEntriesRollbackOutcome {
  readonly restoredSchemaSpaceIds: readonly SpaceId[];
  readonly deletedSpaceIds: readonly SpaceId[];
  readonly lastRollbackAuditId: AuditLogId | null;
  readonly events: readonly PendingSseEvent[];
}

/**
 * Undoes the space-side effects of an import batch inside the caller's transaction: property
 * schemas go back to their `undoPayload` field list, then folders the batch created are removed
 * when they ended up empty. Each undone entry gets its own `audit.batch_rollback` record.
 */
export async function rollbackSpaceEntriesInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  input: {
    readonly batchId: string;
    readonly entries: readonly AuditLogRecord[];
  },
): Promise<SpaceEntriesRollbackOutcome> {
  const schemaOutcome = await restoreSchemaEntriesInTx(deps, principal, execCtx, input);
  const spaceOutcome = await removeCreatedSpacesInTx(deps, principal, execCtx, input);
  return {
    restoredSchemaSpaceIds: schemaOutcome.restoredSpaceIds,
    deletedSpaceIds: spaceOutcome.deletedSpaceIds,
    lastRollbackAuditId: spaceOutcome.lastRollbackAuditId ?? schemaOutcome.lastRollbackAuditId,
    events: [...schemaOutcome.events, ...spaceOutcome.events],
  };
}

async function restoreSchemaEntriesInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  input: { readonly batchId: string; readonly entries: readonly AuditLogRecord[] },
): Promise<{
  readonly restoredSpaceIds: readonly SpaceId[];
  readonly lastRollbackAuditId: AuditLogId | null;
  readonly events: readonly PendingSseEvent[];
}> {
  const restoredSpaceIds: SpaceId[] = [];
  const events: PendingSseEvent[] = [];
  let lastRollbackAuditId: AuditLogId | null = null;

  for (const entry of input.entries) {
    if (entry.action !== "import.schema.update" || !entry.spaceId) continue;
    const priorFields: readonly PropertyFieldDefinition[] =
      entry.undoPayload?.kind === "space_schema_restore" &&
      entry.undoPayload.spaceId === entry.spaceId
        ? entry.undoPayload.priorFields
        : [];
    const restoredSchema = await deps.propertySchemaRepo.upsertSpacePropertySchema(
      principal.workspaceId,
      { spaceId: entry.spaceId, fields: priorFields },
    );
    const rollbackAuditLog = await recordRollbackAuditAndMarkReversed(deps, principal, execCtx, {
      event: {
        action: "audit.batch_rollback",
        resource: `audit-batch:${input.batchId}`,
        spaceId: entry.spaceId,
        summary: `Restored space property schema after rolling back batch ${input.batchId}`,
        reversible: false,
        batchId: null,
        executionMode: "autonomous",
      },
      reversedAuditIds: [entry.id],
      reversedRevisionIds: [],
    });
    lastRollbackAuditId = rollbackAuditLog.id;
    events.push(
      spaceEntityEvent(
        principal,
        entry.spaceId,
        "space_schema",
        "updated",
        restoredSchema.id,
      ),
    );
    restoredSpaceIds.push(entry.spaceId);
  }

  return { restoredSpaceIds, lastRollbackAuditId, events };
}

async function removeCreatedSpacesInTx(
  deps: AuditRollbackServiceDeps,
  principal: Principal,
  execCtx: ExecutionContext | undefined,
  input: { readonly batchId: string; readonly entries: readonly AuditLogRecord[] },
): Promise<{
  readonly deletedSpaceIds: readonly SpaceId[];
  readonly lastRollbackAuditId: AuditLogId | null;
  readonly events: readonly PendingSseEvent[];
}> {
  const deletedSpaceIds: SpaceId[] = [];
  const events: PendingSseEvent[] = [];
  let lastRollbackAuditId: AuditLogId | null = null;

  const createdSpaceEntries = input.entries
    .filter((e) => e.action === "import.space.create")
    .reverse();
  for (const entry of createdSpaceEntries) {
    if (!entry.spaceId) continue;
    const spaceRecord = await deps.spaceRepo.getSpaceById(principal.workspaceId, entry.spaceId);
    if (!spaceRecord) continue;
    const deleted = await deps.spaceRepo.deleteSpaceIfEmpty(
      principal.workspaceId,
      entry.spaceId,
    );
    if (!deleted) continue;
    const rollbackAuditLog = await recordRollbackAuditAndMarkReversed(deps, principal, execCtx, {
      event: {
        action: "audit.batch_rollback",
        resource: `audit-batch:${input.batchId}`,
        spaceId: entry.spaceId,
        summary: `Removed imported empty space "${spaceRecord.name}"`,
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
