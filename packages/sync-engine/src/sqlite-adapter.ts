export type {
  LocalOutboxStore,
  LocalReplicaStore,
  SqliteExecutor,
  SqliteStatementResult,
  SyncSearchDocInput,
  SyncSearchHit,
  SyncSearchIndex,
  SyncSearchQueryOptions,
} from "./types/index.ts";

export {
  DROP_REPLICA_ZONE_SQL,
  ensureSqliteSyncSchema,
  initializeSqliteSyncSchema,
  OUTBOX_ZONE_SCHEMA_SQL,
  REPLICA_ZONE_SCHEMA_SQL,
  resetReplicaZoneSchema,
} from "./sqlite/schema.ts";

export {
  augmentTextForSqliteFts,
  buildSqliteFtsQueryPlan,
  type SqliteFtsQueryPlan,
} from "./sqlite/fts-tokenizer.ts";

export { SqliteFtsSearchIndex } from "./sqlite/fts-search.ts";
export { SqliteReplicaStore } from "./sqlite/replica-store.ts";
export { uint8ArrayToBase64 as encodeUint8ArrayToBase64 } from "./core/base64.ts";
export { SqliteOutboxStore } from "./sqlite/outbox-store.ts";

import type { SqliteExecutor } from "./types/index.ts";
import { SqliteFtsSearchIndex } from "./sqlite/fts-search.ts";
import { SqliteOutboxStore } from "./sqlite/outbox-store.ts";
import { SqliteReplicaStore } from "./sqlite/replica-store.ts";

export interface SqliteSyncAdapters {
  readonly replica: SqliteReplicaStore;
  readonly outbox: SqliteOutboxStore;
  readonly search: SqliteFtsSearchIndex;
}

export function createSqliteSyncAdapters(
  executor: SqliteExecutor,
  namespace = "default",
): SqliteSyncAdapters {
  return {
    replica: new SqliteReplicaStore(executor, namespace),
    outbox: new SqliteOutboxStore(executor, namespace),
    search: new SqliteFtsSearchIndex(executor),
  };
}
