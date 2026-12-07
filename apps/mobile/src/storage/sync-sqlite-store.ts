import {
  asDocumentId,
  asSpaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  markdownToPlainText,
  type AttachmentId,
  type DocumentId,
  type DocumentKind,
  type OutlineNodeId,
  type SpaceId,
  type SyncMutationOp,
  type WorkspaceId,
} from "@inkade/core";
import {
  enqueueWithCompaction,
  type DeadLetterRecord,
  type OutboxMutationRecord,
  type StoredSyncEntity,
  type SyncSearchHit,
  type SyncSearchQueryOptions,
} from "@inkade/sync-engine";
import {
  createSqliteSyncAdapters,
  ensureSqliteSyncSchema,
  SqliteFtsSearchIndex,
  SqliteOutboxStore,
  SqliteReplicaStore,
  type SqliteExecutor,
  type SqliteStatementResult,
} from "@inkade/sync-engine/sqlite-adapter";
import { configureOfflineShellNativeConfig } from "../../modules/inkade-offline-shell/index.ts";
import { MOBILE_KV_KEYS } from "./keys.ts";
import { readKvString, removeKvKey, writeKvString } from "./kv.ts";

export type ExpoSqliteBindValue = string | number | boolean | null | Uint8Array;

export interface ExpoSqliteRunResultLike {
  readonly changes: number;
  readonly lastInsertRowId: number;
}

export interface ExpoSqliteStatementTarget {
  execAsync(source: string): Promise<void>;
  runAsync(source: string, params: ExpoSqliteBindValue[]): Promise<ExpoSqliteRunResultLike>;
  getFirstAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T | null>;
  getAllAsync<T>(source: string, params: ExpoSqliteBindValue[]): Promise<T[]>;
}

export interface ExpoSqliteDatabaseLike extends ExpoSqliteStatementTarget {
  withExclusiveTransactionAsync?(
    task: (txn: ExpoSqliteStatementTarget) => Promise<void>,
  ): Promise<void>;
}

export interface MobileSharedSyncStores {
  readonly namespace: string;
  readonly executor: SqliteExecutor;
  readonly replicaStore: SqliteReplicaStore;
  readonly outboxStore: SqliteOutboxStore;
  readonly searchIndex: SqliteFtsSearchIndex;
}

export type CaptureOfflineNoteInput =
  | {
      readonly target: "inbox";
      readonly clientId: string;
      readonly workspaceId: WorkspaceId;
      readonly spaceId: SpaceId;
      readonly kind?: DocumentKind | undefined;
      readonly title: string;
      readonly contentMarkdown: string;
      readonly tags?: readonly string[] | undefined;
      readonly sourceUrl?: string | undefined;
      readonly referencedAttachmentIds?: readonly AttachmentId[] | undefined;
      readonly nowIso?: string | undefined;
      readonly nowMs?: number | undefined;
    }
  | {
      readonly target: "daily";
      readonly clientId: string;
      readonly workspaceId: WorkspaceId;
      readonly spaceId?: SpaceId | undefined;
      readonly date: string;
      readonly contentMarkdown: string;
      readonly checked?: boolean | null | undefined;
      readonly nowIso?: string | undefined;
      readonly nowMs?: number | undefined;
    };

export interface CaptureOfflineNoteResult {
  readonly mutation: OutboxMutationRecord;
  readonly documentId: DocumentId;
  readonly nodeId?: OutlineNodeId | undefined;
}

export interface MobileOfflineSearchResult extends SyncSearchHit {
  readonly title: string;
  readonly kind: DocumentKind;
  readonly excerpt: string;
  readonly tags: readonly string[];
}

function normalizeBindParams(params?: readonly unknown[]): ExpoSqliteBindValue[] {
  if (!params || params.length === 0) return [];
  return params.map((value) => {
    if (value === undefined || value === null) return null;
    if (value instanceof Uint8Array) return value;
    if (value instanceof ArrayBuffer) return new Uint8Array(value);
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      return value;
    }
    if (typeof value === "bigint") {
      return Number(value);
    }
    return JSON.stringify(value);
  });
}

function toStatementResult(res: ExpoSqliteRunResultLike): SqliteStatementResult {
  return {
    changes: res.changes,
    lastInsertRowid: res.lastInsertRowId,
  };
}

/**
 * Adapts an `expo-sqlite` `SQLiteDatabase` (or test double) to `@inkade/sync-engine/sqlite-adapter`
 * `SqliteExecutor`, automatically routing nested statements inside `withExclusiveTransactionAsync`
 * onto the exclusive transaction handle to prevent `database is locked` errors.
 */
export function createExpoSqliteExecutor(db: ExpoSqliteDatabaseLike): SqliteExecutor {
  let activeTxn: ExpoSqliteStatementTarget | null = null;
  let txDepth = 0;
  let txQueue: Promise<void> = Promise.resolve();
  const target = (): ExpoSqliteStatementTarget => activeTxn ?? db;

  const base: SqliteExecutor = {
    exec: (sql) => target().execAsync(sql),
    run: async (sql, params) =>
      toStatementResult(await target().runAsync(sql, normalizeBindParams(params))),
    get: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      target().getFirstAsync<T>(sql, normalizeBindParams(params)),
    all: <T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) =>
      target().getAllAsync<T>(sql, normalizeBindParams(params)),
  };

  if (typeof db.withExclusiveTransactionAsync !== "function") {
    return base;
  }

  const withExclusiveTx = db.withExclusiveTransactionAsync.bind(db);
  return {
    ...base,
    async transaction<T>(fn: () => Promise<T> | T): Promise<T> {
      if (txDepth > 0 && activeTxn !== null) {
        txDepth += 1;
        try {
          return await fn();
        } finally {
          txDepth -= 1;
        }
      }

      const runQueuedTransaction = async (): Promise<T> => {
        let result!: T;
        await withExclusiveTx(async (txn) => {
          activeTxn = txn;
          txDepth = 1;
          try {
            result = await fn();
          } finally {
            txDepth = 0;
            activeTxn = null;
          }
        });
        return result;
      };

      const nextRun = txQueue.then(runQueuedTransaction, runQueuedTransaction);
      txQueue = nextRun.then(
        () => undefined,
        () => undefined,
      );
      return nextRun;
    },
  };
}

const MOBILE_SYNC_REGISTRY_DB_NAME = "inkade-mobile-sync-registry.db";
const openedExecutors = new Map<string, Promise<SqliteExecutor>>();
let registryExecutorPromise: Promise<SqliteExecutor> | null = null;

async function openMobileSyncRegistryExecutor(): Promise<SqliteExecutor | null> {
  if (!registryExecutorPromise) {
    registryExecutorPromise = (async () => {
      const sqlite = await import("expo-sqlite");
      const db = await sqlite.openDatabaseAsync(MOBILE_SYNC_REGISTRY_DB_NAME);
      const executor = createExpoSqliteExecutor(db);
      try {
        await executor.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
      } catch {
        // Best-effort WAL tuning.
      }
      await executor.exec(
        "CREATE TABLE IF NOT EXISTS known_sync_namespaces (db_name TEXT PRIMARY KEY, updated_at TEXT NOT NULL);",
      );
      return executor;
    })().catch((err) => {
      registryExecutorPromise = null;
      throw err;
    });
  }
  try {
    return await registryExecutorPromise;
  } catch {
    return null;
  }
}

function readKnownNamespacesFromKv(): string[] {
  const raw = readKvString(MOBILE_KV_KEYS.syncKnownNamespaces);
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
  } catch {
    return [];
  }
}

async function recordKnownMobileSyncDb(dbName: string): Promise<void> {
  if (!dbName || dbName === MOBILE_SYNC_REGISTRY_DB_NAME) return;
  const nowIso = new Date().toISOString();
  try {
    const known = new Set<string>(readKnownNamespacesFromKv());
    if (!known.has(dbName)) {
      known.add(dbName);
      writeKvString(MOBILE_KV_KEYS.syncKnownNamespaces, JSON.stringify([...known]));
    }
  } catch {
    // Best-effort KV registry mirror.
  }
  const registry = await openMobileSyncRegistryExecutor();
  if (!registry) return;
  try {
    await registry.run(
      "INSERT INTO known_sync_namespaces (db_name, updated_at) VALUES (?, ?) ON CONFLICT(db_name) DO UPDATE SET updated_at = excluded.updated_at",
      [dbName, nowIso],
    );
  } catch {
    // Best-effort SQLite registry persistence.
  }
}

async function listPersistedKnownMobileSyncDbs(): Promise<string[]> {
  const known = new Set<string>(readKnownNamespacesFromKv());
  const registry = await openMobileSyncRegistryExecutor();
  if (registry) {
    try {
      const rows = await registry.all<{ readonly db_name?: unknown }>(
        "SELECT db_name FROM known_sync_namespaces",
      );
      for (const row of rows) {
        if (typeof row.db_name === "string" && row.db_name.trim().length > 0) {
          known.add(row.db_name);
        }
      }
    } catch {
      // Best-effort SQLite registry read.
    }
  }
  return [...known];
}

async function clearPersistedKnownMobileSyncDbs(): Promise<void> {
  removeKvKey(MOBILE_KV_KEYS.syncKnownNamespaces);
  const registry = await openMobileSyncRegistryExecutor();
  if (registry) {
    try {
      await registry.run("DELETE FROM known_sync_namespaces");
    } catch {
      // Best-effort SQLite registry cleanup.
    }
  }
}

/**
 * Opens (and caches per database filename) the shared `expo-sqlite` Dual-Zone database
 * with WAL & busy-timeout pragmas and initializes the Outbox + Replica + FTS5 schemas.
 */
export async function openDefaultMobileSqliteExecutor(
  dbName = "inkade-mobile-sync.db",
): Promise<SqliteExecutor> {
  const existing = openedExecutors.get(dbName);
  if (existing) return existing;

  const opening = (async () => {
    const sqlite = await import("expo-sqlite");
    const db = await sqlite.openDatabaseAsync(dbName);
    const dbPath = (db as { readonly databasePath?: unknown }).databasePath;
    if (typeof dbPath === "string" && dbPath.length > 0) {
      void configureOfflineShellNativeConfig({ sqliteDbPath: dbPath }).catch(() => {
        // Native module attachment SQLite fallback configuration is best-effort.
      });
    }
    const executor = createExpoSqliteExecutor(db);
    try {
      await executor.exec("PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    } catch {
      // Best-effort WAL tuning; non-WAL web/test backends still operate normally.
    }
    await ensureSqliteSyncSchema(executor);
    await recordKnownMobileSyncDb(dbName);
    return executor;
  })().catch((err) => {
    openedExecutors.delete(dbName);
    throw err;
  });

  openedExecutors.set(dbName, opening);
  return opening;
}

/**
 * Builds shared Dual-Zone stores (`replicaStore`, `outboxStore`, `searchIndex`) backed by a single
 * SQLite executor so native Quick Capture and the embedded WebView share one local source of truth.
 */
export function createMobileSharedSyncStores(
  executor: SqliteExecutor,
  namespace = "default",
): MobileSharedSyncStores {
  const adapters = createSqliteSyncAdapters(executor, namespace);
  return {
    namespace,
    executor,
    replicaStore: adapters.replica,
    outboxStore: adapters.outbox,
    searchIndex: adapters.search,
  };
}

export function resolveMobileSyncDbName(namespace = "default"): string {
  const clean = namespace.trim().replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 64);
  if (!clean || clean === "default") {
    return "inkade-mobile-sync.db";
  }
  return `inkade-sync-${clean}.db`;
}

export async function getSharedMobileSyncStores(
  namespace = "default",
  dbName?: string,
): Promise<MobileSharedSyncStores> {
  const resolvedDbName = dbName ?? resolveMobileSyncDbName(namespace);
  const executor = await openDefaultMobileSqliteExecutor(resolvedDbName);
  await ensureSqliteSyncSchema(executor);
  return createMobileSharedSyncStores(executor, namespace);
}

/**
 * Purges every opened and previously persisted mobile SQLite sync database (replica entities,
 * outbox mutations, dead letters, pending blobs, and FTS5 index) on sign-out, account switch, or
 * token revocation, including namespaces recorded in prior app runs via the persisted registry.
 */
export async function purgeAllMobileSyncStores(extraNamespaces: readonly string[] = []): Promise<void> {
  const persistedDbs = await listPersistedKnownMobileSyncDbs();
  const targetDbNames = new Set<string>(openedExecutors.keys());
  targetDbNames.add("inkade-mobile-sync.db");
  for (const persistedDb of persistedDbs) {
    targetDbNames.add(persistedDb);
  }
  for (const ns of extraNamespaces) {
    targetDbNames.add(resolveMobileSyncDbName(ns));
  }
  for (const dbName of targetDbNames) {
    try {
      const executor = await openDefaultMobileSqliteExecutor(dbName);
      const stores = createMobileSharedSyncStores(executor, dbName);
      await Promise.all([
        stores.replicaStore.clearAll().catch(() => undefined),
        stores.outboxStore.clearAll().catch(() => undefined),
        stores.searchIndex.clear().catch(() => undefined),
      ]);
    } catch {
      // Best-effort purge; do not block sign-out when SQLite is unavailable in tests.
    }
  }
  await clearPersistedKnownMobileSyncDbs();
}

function buildDeterministicDailyDocId(date: string): DocumentId {
  return asDocumentId(`doc_daily_${date.replace(/-/g, "")}`);
}

function normalizeSlug(title: string, fallback: string): string {
  const clean = title
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return clean || fallback;
}

/**
 * Captures a Quick Capture note offline or online directly into the shared `outboxStore` and
 * `replicaStore` with deterministic ULID IDs and native SQLite FTS5 indexing.
 */
export async function captureOfflineNoteToSharedOutbox(
  stores: MobileSharedSyncStores,
  input: CaptureOfflineNoteInput,
): Promise<CaptureOfflineNoteResult> {
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = input.nowIso ?? new Date(nowMs).toISOString();

  if (input.target === "inbox") {
    const documentId = createClientDeterministicId(ID_PREFIXES.document);
    const kind: DocumentKind = input.kind ?? "clip";
    const tags = input.tags ? [...input.tags] : [];
    const plainText = markdownToPlainText(input.contentMarkdown);
    const op: SyncMutationOp = {
      kind: "document.create",
      entityId: documentId,
      ...(input.referencedAttachmentIds && input.referencedAttachmentIds.length > 0
        ? { referencedAttachmentIds: [...input.referencedAttachmentIds] }
        : {}),
      input: {
        spaceId: input.spaceId,
        kind,
        title: input.title,
        contentMarkdown: input.contentMarkdown,
        tags,
        ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
      },
    };

    const mutation = await enqueueWithCompaction(stores.outboxStore, {
      clientId: input.clientId,
      op,
      nowIso,
      nowMs,
    });

    const docEntity: StoredSyncEntity<Record<string, unknown>> = {
      key: `document:${documentId}`,
      entityType: "document",
      entityId: documentId,
      spaceId: input.spaceId,
      documentId,
      syncSeq: 0,
      version: 1,
      updatedAt: nowIso,
      data: {
        id: documentId,
        workspaceId: input.workspaceId,
        spaceId: input.spaceId,
        kind,
        visibility: "user",
        title: input.title,
        slug: normalizeSlug(input.title, documentId),
        dailyDate: null,
        contentMarkdown: input.contentMarkdown,
        contentText: plainText,
        excerpt: plainText.slice(0, 240),
        tags,
        ...(input.sourceUrl ? { sourceUrl: input.sourceUrl } : {}),
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: nowIso,
        updatedAt: nowIso,
      },
    };
    await stores.replicaStore.applyEntriesMonotonic([docEntity]);

    return { mutation, documentId };
  }

  const nodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
  const existingDocs = await stores.replicaStore.listEntities<Record<string, unknown>>("document");
  const existingDaily = existingDocs.find(
    (entry) =>
      isPlainRecord(entry.data) &&
      entry.data.dailyDate === input.date &&
      entry.data.trashedAt === null &&
      entry.data.kind === "outline",
  );

  const documentId = existingDaily
    ? asDocumentId(existingDaily.entityId)
    : buildDeterministicDailyDocId(input.date);

  const op: SyncMutationOp = {
    kind: "daily.append",
    entityId: existingDaily ? documentId : `daily:${input.date}`,
    date: input.date,
    nodeId,
    input: {
      contentMarkdown: input.contentMarkdown,
      ...(input.checked !== undefined ? { checked: input.checked } : {}),
    },
  };

  const mutation = await enqueueWithCompaction(stores.outboxStore, {
    clientId: input.clientId,
    op,
    nowIso,
    nowMs,
  });

  const existingData = isPlainRecord(existingDaily?.data) ? existingDaily.data : null;
  const prevMarkdown =
    existingData && typeof existingData.contentMarkdown === "string"
      ? existingData.contentMarkdown
      : "";
  const appendedLine = `- ${input.contentMarkdown}`;
  const nextMarkdown = prevMarkdown ? `${prevMarkdown}\n${appendedLine}` : appendedLine;
  const nextText = markdownToPlainText(nextMarkdown);
  const resolvedSpaceId =
    existingDaily?.spaceId ?? input.spaceId ?? asSpaceId("spc_daily");

  const dailyDocEntity: StoredSyncEntity<Record<string, unknown>> = {
    key: `document:${documentId}`,
    entityType: "document",
    entityId: documentId,
    spaceId: resolvedSpaceId,
    documentId,
    syncSeq: existingDaily?.syncSeq ?? 0,
    version: existingDaily?.version ?? 1,
    updatedAt: nowIso,
    data: {
      ...(existingData ?? {}),
      id: documentId,
      workspaceId: input.workspaceId,
      spaceId: resolvedSpaceId,
      kind: "outline",
      visibility: "user",
      title:
        existingData && typeof existingData.title === "string" && existingData.title
          ? existingData.title
          : input.date,
      slug:
        existingData && typeof existingData.slug === "string" && existingData.slug
          ? existingData.slug
          : `daily-${input.date}`,
      dailyDate: input.date,
      contentMarkdown: nextMarkdown,
      contentText: nextText,
      excerpt: nextText.slice(0, 240),
      tags: Array.isArray(existingData?.tags) ? existingData.tags : [],
      version: existingDaily?.version ?? 1,
      pinned: Boolean(existingData?.pinned),
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt:
        existingData && typeof existingData.createdAt === "string"
          ? existingData.createdAt
          : nowIso,
      updatedAt: nowIso,
    },
  };

  const outlineNodeEntity: StoredSyncEntity<Record<string, unknown>> = {
    key: `outline_node:${nodeId}`,
    entityType: "outline_node",
    entityId: nodeId,
    spaceId: resolvedSpaceId,
    documentId,
    syncSeq: 0,
    version: null,
    updatedAt: nowIso,
    data: {
      id: nodeId,
      documentId,
      parentNodeId: null,
      orderKey: `z_${nowMs}`,
      contentMarkdown: input.contentMarkdown,
      contentText: markdownToPlainText(input.contentMarkdown),
      checked: input.checked ?? null,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: nowIso,
      updatedAt: nowIso,
      deletedAt: null,
    },
  };

  await stores.replicaStore.applyEntriesMonotonic([dailyDocEntity, outlineNodeEntity]);

  return { mutation, documentId, nodeId };
}

function parseDocumentKindSafe(raw: unknown): DocumentKind {
  if (raw === "outline" || raw === "article" || raw === "clip") {
    return raw;
  }
  return "article";
}

/**
 * Executes 0ms airplane-mode local search directly over native SQLite FTS5 (`local_replica_fts`),
 * enriching matching hits with title/kind/excerpt/tags from `replicaStore`.
 */
export async function queryMobileOfflineSearch(
  stores: MobileSharedSyncStores,
  query: string,
  options?: SyncSearchQueryOptions,
): Promise<MobileOfflineSearchResult[]> {
  const hits = await stores.searchIndex.search(query, options);
  if (hits.length === 0) return [];

  const enriched = await Promise.all(
    hits.map(async (hit): Promise<MobileOfflineSearchResult> => {
      const entity = await stores.replicaStore.getEntity<Record<string, unknown>>(
        "document",
        hit.id,
      );
      const data = isPlainRecord(entity?.data) ? entity.data : null;
      const title = data && typeof data.title === "string" ? data.title : "";
      let excerpt = "";
      if (data && typeof data.excerpt === "string") {
        excerpt = data.excerpt;
      } else if (data && typeof data.contentText === "string") {
        excerpt = data.contentText.slice(0, 240);
      }
      const tags =
        data && Array.isArray(data.tags)
          ? data.tags.filter((tag): tag is string => typeof tag === "string")
          : [];
      return {
        ...hit,
        title,
        kind: parseDocumentKindSafe(data?.kind),
        excerpt,
        tags,
      };
    }),
  );

  return enriched;
}

const MAX_DEAD_LETTER_MARKDOWN_CHARS = 64_000;

/**
 * Formats a dead-letter sync mutation record into portable Markdown for user export or rescue.
 */
export function formatSyncDeadLetterAsMarkdown(record: DeadLetterRecord): string {
  const errHeader = `${record.errorCode} · ${record.errorMessage}`;
  const op = record.op;
  const lines: string[] = [];

  switch (op.kind) {
    case "document.create": {
      lines.push(`# ${op.input.title || op.entityId}`, "");
      lines.push(`- Document ID: ${op.entityId}`);
      lines.push(`- Kind: ${op.input.kind}`);
      lines.push(`- Space: ${op.input.spaceId}`);
      if (op.input.tags && op.input.tags.length > 0) {
        lines.push(`- Tags: ${op.input.tags.map((tag) => `#${tag}`).join(" ")}`);
      }
      if (op.input.sourceUrl) {
        lines.push(`- Source: ${op.input.sourceUrl}`);
      }
      lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
      if (op.input.contentMarkdown) {
        lines.push(op.input.contentMarkdown);
      }
      break;
    }
    case "document.update_content": {
      lines.push(`# Update ${op.entityId}`, "");
      lines.push(`- Document ID: ${op.entityId}`);
      lines.push(`- Base Version: v${op.baseVersion}`);
      lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
      if (op.contentMarkdown !== undefined) {
        lines.push(op.contentMarkdown);
      } else if ("contentBlobSha256" in op && typeof op.contentBlobSha256 === "string") {
        lines.push(`> Oversize body stored in local blob (sha256: ${op.contentBlobSha256}).`);
      }
      break;
    }
    case "daily.append": {
      lines.push(`# Daily ${op.date}`, "");
      lines.push(`- Node ID: ${op.nodeId}`);
      lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
      lines.push(op.input.contentMarkdown);
      break;
    }
    case "outline.batch": {
      lines.push(`# Outline Batch (${op.entityId})`, "");
      lines.push(`- Document ID: ${op.entityId}`);
      lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
      for (const subOp of op.operations) {
        const content =
          "contentMarkdown" in subOp && typeof subOp.contentMarkdown === "string"
            ? subOp.contentMarkdown
            : JSON.stringify(subOp);
        lines.push(`- [${subOp.op}] ${content}`);
      }
      break;
    }
    default: {
      lines.push(`# Sync Mutation (${op.kind})`, "");
      lines.push(`- Mutation ID: ${record.mutationId}`);
      lines.push(`- Partition: ${record.partitionKey}`);
      lines.push(`- Failed: ${record.failedAt}`, `- Error: ${errHeader}`, "");
      lines.push("```json", JSON.stringify(op, null, 2), "```");
      break;
    }
  }

  const rendered = lines.join("\n").trimEnd();
  if (rendered.length <= MAX_DEAD_LETTER_MARKDOWN_CHARS) {
    return rendered;
  }
  let cut = MAX_DEAD_LETTER_MARKDOWN_CHARS;
  const lastCode = rendered.charCodeAt(cut - 1);
  if (lastCode >= 0xd800 && lastCode <= 0xdbff) {
    cut -= 1;
  }
  return `${rendered.slice(0, cut)}\n\n> [truncated at ${cut} chars for mobile clipboard safety]`;
}
