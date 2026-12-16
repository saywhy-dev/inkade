import type { SqliteRepoContext } from "../helpers/common.ts";
import { createAuditOps } from "./sync-audit/audit-ops.ts";
import { createIdempotencyOps } from "./sync-audit/idempotency-ops.ts";
import { createStorageStatsOps } from "./sync-audit/storage-stats-ops.ts";
import { createSyncOps } from "./sync-audit/sync-ops.ts";

/**
 * Sync/audit persistence: the Sync V2 changelog, checksums and bootstrap snapshots, the
 * mutation-batch + audit-log ledger, the client idempotency claim ledger, and workspace
 * storage/summary counters.
 */
export function createSyncAuditStore(ctx: SqliteRepoContext) {
  return {
    ...createSyncOps(ctx),
    ...createAuditOps(ctx),
    ...createIdempotencyOps(ctx),
    ...createStorageStatsOps(ctx),
  };
}

export type SyncAuditStore = ReturnType<typeof createSyncAuditStore>;
