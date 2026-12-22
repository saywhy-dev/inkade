import type { Database } from "bun:sqlite";
import type { Space, WorkspaceId } from "@inkade/core";
import type { InkadeSqliteDb } from "../../client.ts";
import type { SqliteRepoContext } from "./helpers/common.ts";
import type {
  BlobStore,
  ObjectStore,
  ProseTreeStore,
  SearchRagStore,
  SyncAuditStore,
  WorkerJobsStore,
  WorkStore,
  WorkspaceAuthStore,
} from "./stores/index.ts";
import {
  createBlobStore,
  createObjectStore,
  createProseTreeStore,
  createSearchRagStore,
  createSyncAuditStore,
  createWorkerJobsStore,
  createWorkStore,
  createWorkspaceAuthStore,
} from "./stores/index.ts";
import { SqliteTransactionRunner, type SqliteTransactionRunnerOptions } from "./transaction.ts";

/**
 * Kernel factory options. Everything is optional so callers can start from the zero-config
 * defaults; the slow-transaction hooks are what `apps/server` wires to its structured logger.
 *
 * A type alias (not an empty interface) so the runner contract stays the single source of truth.
 */
export type CreateInkadeDbKernelOptions = SqliteTransactionRunnerOptions;

/**
 * The concrete SQLite database kernel: one shared handle, one reentrant transaction runner, one
 * deep module per persistence domain, and instance-scoped caches/telemetry.
 *
 * Zero module-level mutable state: every cache and metric lives on the instance this factory
 * returns, so a future shard-per-workspace deployment can hold `Map<WorkspaceId, InkadeDbKernel>`
 * without touching the stores.
 */
export interface InkadeDbKernel {
  readonly sqlite: Database;
  readonly db: InkadeSqliteDb;
  readonly tx: SqliteTransactionRunner;
  withTx<T>(fn: () => Promise<T>): Promise<T>;
  runAtomic<T>(fn: () => T): Promise<T>;
  runSyncAtomic<T>(fn: () => T): T;
  withCommandLabel<T>(label: string, fn: () => T): T;
  getCachedWorkspaceSpaces(workspaceId: WorkspaceId): Promise<readonly Space[]>;
  invalidateWorkspaceSpaces(workspaceId: WorkspaceId): void;
  readonly object: ObjectStore;
  readonly work: WorkStore;
  readonly proseTree: ProseTreeStore;
  readonly blob: BlobStore;
  readonly searchRag: SearchRagStore;
  readonly workerJobs: WorkerJobsStore;
  readonly syncAudit: SyncAuditStore;
  readonly workspaceAuth: WorkspaceAuthStore;
}

/**
 * Builds a concrete `InkadeDbKernel` over an already-opened SQLite handle.
 *
 * The workspace space-tree cache is closed over here (never module scope) and is invalidated
 * synchronously by every `createSpace` / `updateSpace` / `archiveSpace` / `deleteSpaceIfEmpty`
 * call, so 6-mouth scope evaluation never observes a stale hierarchy.
 */
export function createInkadeDbKernel(
  sqlite: Database,
  db: InkadeSqliteDb,
  options: CreateInkadeDbKernelOptions = {},
): InkadeDbKernel {
  const tx = new SqliteTransactionRunner(sqlite, options);
  const ctx: SqliteRepoContext = { sqlite, db, tx };
  const spaceTreeCache = new Map<WorkspaceId, readonly Space[]>();

  const invalidateWorkspaceSpaces = (workspaceId: WorkspaceId): void => {
    spaceTreeCache.delete(workspaceId);
  };

  /**
   * Every space mutation invalidates the tree synchronously (so the writer's own context never
   * re-reads a stale hierarchy) and registers a second invalidation for both settlement paths:
   * a committed mutation must not survive in a cache populated before the commit, and a rolled-back
   * mutation must not leave an uncommitted tree behind in the cache.
   */
  const onSpacesMutated = (workspaceId: WorkspaceId): void => {
    invalidateWorkspaceSpaces(workspaceId);
    tx.onAfterCommit(() => invalidateWorkspaceSpaces(workspaceId));
    tx.onAfterRollback(() => invalidateWorkspaceSpaces(workspaceId));
  };

  const workspaceAuth = createWorkspaceAuthStore(ctx, { onSpacesMutated });

  return {
    sqlite,
    db,
    tx,
    withTx: (fn) => tx.runInTx(fn),
    runAtomic: (fn) => tx.runAtomic(fn),
    runSyncAtomic: (fn) => tx.runSyncAtomic(fn),
    withCommandLabel: (label, fn) => tx.withCommandLabel(label, fn),
    async getCachedWorkspaceSpaces(workspaceId: WorkspaceId): Promise<readonly Space[]> {
      // Inside a transaction the cache can only hold committed rows while the caller's scope
      // resolution needs its own uncommitted ones, and caching those would leak a dirty space tree
      // to concurrent readers. Read through instead of reading or writing the cache.
      if (tx.isInTransaction()) {
        return workspaceAuth.listSpaces(workspaceId, { includeArchived: true });
      }
      const cached = spaceTreeCache.get(workspaceId);
      if (cached !== undefined) return cached;
      // `includeArchived: true` mirrors `getAllWorkspaceSpaces` in `apps/server/src/services/scope-guard.ts`:
      // archived ancestors still shape the hierarchy that tag/space scope resolution walks.
      const spaces = await workspaceAuth.listSpaces(workspaceId, { includeArchived: true });
      spaceTreeCache.set(workspaceId, spaces);
      return spaces;
    },
    invalidateWorkspaceSpaces,
    object: createObjectStore(ctx),
    work: createWorkStore(ctx),
    proseTree: createProseTreeStore(ctx),
    blob: createBlobStore(ctx),
    searchRag: createSearchRagStore(ctx),
    workerJobs: createWorkerJobsStore(ctx),
    syncAudit: createSyncAuditStore(ctx),
    workspaceAuth,
  };
}
