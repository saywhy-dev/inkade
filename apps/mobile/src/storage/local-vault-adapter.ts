import type { ProjectId, SpaceId } from "@inkade/core";
import {
  readReplicaDailyOutline, readReplicaDocument, readReplicaEntityLinks, readReplicaOutlineNodes,
  readReplicaProjectsWithTaskStats, readReplicaProjectWithTaskStats, readReplicaSavedViews,
  readReplicaSpaces, readReplicaTask, readReplicaWorkspaceTags, type WorkspaceDataAdapter,
} from "@inkade/client-runtime";
import { createLocalWrites, searchLocalVaultEnriched, type LocalVaultWriteContext } from "./local-vault-adapter-ops.ts";
import {
  createNormalizedLocalReplicaStore, queryLocalVaultDocumentPageByAst,
  queryLocalVaultDocumentsByAst, queryLocalVaultTaskPageByAst,
} from "./local-vault-adapter-readers.ts";
import { LocalVaultReadOnlyError, LocalVaultWriter, type LocalVaultStoreHandle } from "./local-vault-store.ts";

export interface CreateLocalVaultAdapterOptions {
  readonly handle: LocalVaultStoreHandle;
  readonly writer?: LocalVaultWriter | undefined;
  readonly isWriteAllowed?: (() => boolean) | undefined;
  readonly defaultSpaceId?: SpaceId | undefined;
  readonly getDefaultSpaceName?: (() => string) | undefined;
  readonly subscribeReplica?: ((listener: () => void) => () => void) | undefined;
}

/**
 * Three-way standalone offline implementation of `WorkspaceDataAdapter`:
 * - Road 1 (`documents`, `tasks` list/filter/sort/page): `@inkade/core` `compileObjectQueryToSql(..., "replica")`.
 * - Road 2 (`projects` + task stats): shared `@inkade/client-runtime` `readReplicaProjectsWithTaskStats` / `readReplicaProjectWithTaskStats`.
 * - Road 3 (`spaces`, `outlineNodes`, `savedViews`, `tags`, `links`, `searchEnriched`, writes): thin shared replica readers + `LocalVaultWriter` transactions.
 */
export function createLocalVaultAdapter(options: CreateLocalVaultAdapterOptions): WorkspaceDataAdapter {
  const { handle } = options;
  const executor = handle.stores.executor;
  const writer = options.writer ?? new LocalVaultWriter({ handle, isWriteAllowed: options.isWriteAllowed });
  const replica = createNormalizedLocalReplicaStore(handle.stores.replicaStore);
  const listeners = new Set<() => void>();
  const assertWritable = (): void => {
    if (handle.readOnlyDueToSchemaMismatch) throw new LocalVaultReadOnlyError(handle.vaultId, "SCHEMA_MISMATCH_READ_ONLY", `Local vault "${handle.vaultId}" is read-only due to schema mismatch: ${handle.schemaMismatchDetail ?? "unknown"}`);
    if (handle.isFrozen()) throw new LocalVaultReadOnlyError(handle.vaultId, "VAULT_FROZEN", `Local vault "${handle.vaultId}" is frozen during migration`);
    if (options.isWriteAllowed && !options.isWriteAllowed()) throw new LocalVaultReadOnlyError(handle.vaultId, "WRITE_FENCED", `Local vault "${handle.vaultId}" write blocked by session fence`);
  };
  const readProjectStats = (projectId: ProjectId) => readReplicaProjectWithTaskStats(replica, projectId);
  const ctx: LocalVaultWriteContext = { handle, executor, writer, replica, defaultSpaceId: options.defaultSpaceId, getDefaultSpaceName: options.getDefaultSpaceName, assertWritable, notifyChange: () => { for (const l of [...listeners]) l(); }, readProjectStats };
  const writes = createLocalWrites(ctx);

  return {
    mode: "local_only",
    subscribe(listener) {
      listeners.add(listener);
      const unsub = options.subscribeReplica?.(listener);
      return () => { listeners.delete(listener); unsub?.(); };
    },
    documents: {
      list: (params = {}) => queryLocalVaultDocumentsByAst(executor, params),
      listPage: (params, cursor, pageSize) => queryLocalVaultDocumentPageByAst(executor, params, cursor, pageSize),
      get: (id) => readReplicaDocument(replica, id),
      ...writes.documents,
    },
    tasks: {
      list: async (params = {}) => (await queryLocalVaultTaskPageByAst(executor, params)).tasks,
      listPage: (params = {}) => queryLocalVaultTaskPageByAst(executor, params),
      get: (id) => readReplicaTask(replica, id),
      listSubtasks: async (parentTaskId) => (await queryLocalVaultTaskPageByAst(executor, { parentTaskId, includeCompleted: true })).tasks,
      ...writes.tasks,
    },
    projects: {
      list: (params = {}) => readReplicaProjectsWithTaskStats(replica, params),
      get: readProjectStats,
      ...writes.projects,
    },
    spaces: {
      list: (opts = {}) => readReplicaSpaces(replica, opts),
      get: async (id) => (await readReplicaSpaces(replica, { includeArchived: true })).find((s) => s.id === id) ?? null,
      ...writes.spaces,
    },
    outlineNodes: {
      list: (docId) => readReplicaOutlineNodes(replica, docId),
      batch: (docId, ops, opts) => writes.batchOutlineNodes(docId, ops, opts),
    },
    daily: {
      get: (date) => readReplicaDailyOutline(replica, date),
      append: (date, input) => writes.appendDaily(date, input),
    },
    savedViews: { list: () => readReplicaSavedViews(replica), ...writes.savedViews },
    tags: { list: () => readReplicaWorkspaceTags(replica), setEntityTags: (t, id, tags) => writes.setEntityTags(t, id, tags) },
    links: { list: (params = {}) => readReplicaEntityLinks(replica, params) },
    searchEnriched: (params) => searchLocalVaultEnriched(ctx, params),
  };
}
