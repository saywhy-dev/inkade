import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityCommentId,
  asWorkspaceId,
  computeSyncNamespaceId,
  sha256Hex,
} from "@inkade/core";
import {
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  parseStorageMigrationRecord,
  shouldResumeStorageMigrationForward,
  STORAGE_MIGRATION_RECORD_SCHEMA_VERSION,
} from "@inkade/core/worker-safe";
import {
  computeSyncNamespace,
  type AutoMergeReviewRecord,
  type DeadLetterRecord,
  type ExternalBlobStorage,
  type LocalPendingBlobRecord,
  type OutboxMutationRecord,
} from "@inkade/sync-engine";
import {
  createOpfsExternalBlobStorage,
  DEFAULT_IDB_BLOB_DB_PREFIX,
  DEFAULT_OPFS_BLOB_DIR,
  getNamespaceAttachmentCacheName,
  getNamespaceSqliteFilename,
  LEADER_CHANNEL_PREFIX,
  SyncNamespaceRegistry,
  type BroadcastChannelLike,
  type KeyValueStorageLike,
  type OpfsDirectoryHandleLike,
  type OpfsFileHandleLike,
  type WebLockManagerLike,
} from "@inkade/sync-engine/browser";
import {
  ensureSqliteSyncSchema,
  SqliteOutboxStore,
  SqliteReplicaStore,
} from "@inkade/sync-engine/sqlite-adapter";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import {
  createInMemoryCacheStorage,
  createInMemoryOpfsRoot,
  createInMemorySqliteDatabaseHarness,
  type InMemorySqliteDatabaseHarness,
} from "../../test-utils/sqlite-test-harness.ts";
import {
  writeWebMirrorExportBaseline,
  type WebMirrorExportBaseline,
} from "../../pages/settings/backup/desktop-mirror-adapter.ts";
import { createWebSyncRuntime } from "../sync-runtime.ts";
import {
  getWebMirrorExportBaselineNamespaceKey,
  WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY_PREFIX,
} from "../web-mirror-export-baseline-keys.ts";
import { GENERATION_FENCE_STORAGE_KEY } from "./web-session-fence.ts";
import { resetWebSessionLifecycleForTests } from "./web-session-lifecycle.ts";
import {
  deriveWebSyncNamespaceCandidates,
  ensureWebStorageMigratedBeforeStart,
  getWebStorageMigrationRecordKey,
  runWebStorageMigration,
  SYNC_CLIENT_ID_KEY_PREFIX,
  WebStorageMigrationError,
  type WebStorageMigrationNamespaceHandle,
  type WebStorageMigrationNamespaceIdentity,
} from "./web-storage-migration.ts";

interface MemoryStorage extends KeyValueStorageLike, Storage {
  readonly map: Map<string, string>;
  setWriteInterceptor(fn: ((key: string, value: string) => void) | null): void;
}

function createMemoryStorage(): MemoryStorage {
  const map = new Map<string, string>();
  let interceptor: ((key: string, value: string) => void) | null = null;
  return {
    map,
    get length() {
      return map.size;
    },
    clear: () => {
      map.clear();
    },
    getItem: (key) => map.get(key) ?? null,
    key: (index) => [...map.keys()][index] ?? null,
    removeItem: (key) => {
      map.delete(key);
    },
    setItem: (key, value) => {
      interceptor?.(key, value);
      map.set(key, value);
    },
    setWriteInterceptor: (fn) => {
      interceptor = fn;
    },
  };
}

function createQuotaError(message = "Storage quota exceeded"): Error {
  const err = new Error(message);
  err.name = "QuotaExceededError";
  return err;
}

function createMemoryIdbFactory(): {
  readonly factory: IDBFactory;
  readonly dbs: Map<string, Map<string, unknown>>;
} {
  const dbs = new Map<string, Map<string, unknown>>();

  const makeRequest = <T>(execute: () => T): IDBRequest<T> => {
    const req = {
      result: undefined as unknown as T,
      error: null as DOMException | null,
      onsuccess: null as ((ev: Event) => void) | null,
      onerror: null as ((ev: Event) => void) | null,
      onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
      onblocked: null as ((ev: Event) => void) | null,
    };
    queueMicrotask(() => {
      try {
        req.result = execute();
        req.onsuccess?.(new Event("success"));
      } catch (err) {
        req.error = err as DOMException;
        req.onerror?.(new Event("error"));
      }
    });
    return req as unknown as IDBRequest<T>;
  };

  const makeDatabase = (store: Map<string, unknown>): IDBDatabase => {
    const objectStoreNames = {
      contains: (name: string) => name === "blobs",
    };
    return {
      objectStoreNames,
      close: () => undefined,
      transaction: () => ({
        objectStore: () => ({
          getAllKeys: () => makeRequest(() => [...store.keys()]),
          get: (key: string) => makeRequest(() => store.get(key)),
          put: (value: unknown, key: string) =>
            makeRequest(() => {
              store.set(key, value instanceof Uint8Array ? new Uint8Array(value) : value);
              return key;
            }),
          delete: (key: string) =>
            makeRequest(() => {
              store.delete(key);
              return undefined;
            }),
          clear: () =>
            makeRequest(() => {
              store.clear();
              return undefined;
            }),
        }),
      }),
    } as unknown as IDBDatabase;
  };

  const factory = {
    databases: () => Promise.resolve([...dbs.keys()].map((name) => ({ name, version: 1 }))),
    open: (dbName: string) => {
      let store = dbs.get(dbName);
      const isNew = store === undefined;
      if (!store) {
        store = new Map();
        dbs.set(dbName, store);
      }
      const db = makeDatabase(store);
      const req = {
        result: db,
        error: null as DOMException | null,
        onsuccess: null as ((ev: Event) => void) | null,
        onerror: null as ((ev: Event) => void) | null,
        onupgradeneeded: null as ((ev: IDBVersionChangeEvent) => void) | null,
        onblocked: null as ((ev: Event) => void) | null,
      };
      queueMicrotask(() => {
        if (isNew) req.onupgradeneeded?.(new Event("upgradeneeded") as IDBVersionChangeEvent);
        req.onsuccess?.(new Event("success"));
      });
      return req as unknown as IDBOpenDBRequest;
    },
    deleteDatabase: (dbName: string) =>
      makeRequest(() => {
        dbs.delete(dbName);
        return undefined;
      }),
  } as unknown as IDBFactory;

  return { factory, dbs };
}

function createIterableOpfsRoot(options?: {
  readonly onWrite?: ((path: string, bytes: Uint8Array) => void) | undefined;
}): {
  readonly root: OpfsDirectoryHandleLike;
  readonly files: Map<string, Uint8Array>;
  readonly dirs: Set<string>;
} {
  const base = createInMemoryOpfsRoot();
  const wrapDir = (prefix: string): OpfsDirectoryHandleLike & {
    entries(): Iterable<readonly [string, unknown]>;
  } => ({
    getDirectoryHandle: async (name, opts) => {
      await base.root.getDirectoryHandle(prefix ? `${prefix.split("/")[0]}` : name, opts);
      let cursor = base.root;
      if (prefix) {
        for (const seg of prefix.split("/")) {
          cursor = await cursor.getDirectoryHandle(seg, { create: true });
        }
      }
      await cursor.getDirectoryHandle(name, opts);
      return wrapDir(prefix ? `${prefix}/${name}` : name);
    },
    getFileHandle: async (name, opts) => {
      const fullPath = prefix ? `${prefix}/${name}` : name;
      let cursor = base.root;
      if (prefix) {
        for (const seg of prefix.split("/")) {
          cursor = await cursor.getDirectoryHandle(seg, { create: opts?.create ?? false });
        }
      }
      const inner: OpfsFileHandleLike = await cursor.getFileHandle(name, opts);
      return {
        name: inner.name,
        getFile: () => inner.getFile(),
        createWritable: async (wOpts) => {
          const stream = await inner.createWritable!(wOpts);
          const chunks: Uint8Array[] = [];
          const abortFn = typeof stream.abort === "function" ? stream.abort.bind(stream) : null;
          return {
            write: (data) => {
              const view = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data);
              chunks.push(view.slice());
              options?.onWrite?.(fullPath, view);
              return stream.write(data);
            },
            close: () => stream.close(),
            ...(abortFn ? { abort: (reason?: unknown) => abortFn(reason) } : {}),
          };
        },
      };
    },
    removeEntry: async (name, opts) => {
      let cursor = base.root;
      if (prefix) {
        for (const seg of prefix.split("/")) {
          cursor = await cursor.getDirectoryHandle(seg, { create: false });
        }
      }
      return cursor.removeEntry(name, opts);
    },
    *entries() {
      const dirPrefix = prefix ? `${prefix}/` : "";
      const seen = new Set<string>();
      for (const path of base.files.keys()) {
        if (!path.startsWith(dirPrefix)) continue;
        const rest = path.slice(dirPrefix.length);
        const seg = rest.split("/")[0];
        if (seg && !seen.has(seg)) {
          seen.add(seg);
          yield [seg, { name: seg }] as const;
        }
      }
    },
  });
  return { root: wrapDir(""), files: base.files, dirs: base.dirs };
}

function createSerializedWebLocks(): {
  readonly locks: WebLockManagerLike;
  readonly lockNames: string[];
  readonly maxConcurrent: () => number;
} {
  const tails = new Map<string, Promise<void>>();
  const lockNames: string[] = [];
  let active = 0;
  let peak = 0;
  return {
    lockNames,
    maxConcurrent: () => peak,
    locks: {
      async request<T>(
        name: string,
        _opts: { readonly signal?: AbortSignal; readonly ifAvailable?: boolean },
        callback: (lock: unknown) => Promise<T>,
      ): Promise<T> {
        lockNames.push(name);
        const prev = tails.get(name) ?? Promise.resolve();
        let release!: () => void;
        const next = new Promise<void>((resolve) => {
          release = resolve;
        });
        const chain = prev.then(() => next);
        tails.set(name, chain);
        await prev;
        active += 1;
        if (active > peak) peak = active;
        try {
          return await callback({ name });
        } finally {
          active -= 1;
          release();
          if (tails.get(name) === chain) tails.delete(name);
        }
      },
    },
  };
}

function createFakeBroadcastHub(): {
  readonly messages: Array<{ readonly channel: string; readonly data: unknown }>;
  readonly factory: (name: string) => BroadcastChannelLike;
} {
  const channels = new Map<string, Set<BroadcastChannelLike>>();
  const messages: Array<{ readonly channel: string; readonly data: unknown }> = [];
  return {
    messages,
    factory: (name: string) => {
      let set = channels.get(name);
      if (!set) {
        set = new Set();
        channels.set(name, set);
      }
      const ch: BroadcastChannelLike = {
        onmessage: null,
        postMessage: (data) => {
          messages.push({ channel: name, data });
          for (const peer of [...(channels.get(name) ?? [])]) {
            if (peer !== ch) peer.onmessage?.({ data });
          }
        },
        close: () => {
          channels.get(name)?.delete(ch);
          ch.onmessage = null;
        },
      };
      set.add(ch);
      return ch;
    },
  };
}

function makeMutation(mutationId: string, clientId: string, clientSeq: number): OutboxMutationRecord {
  return {
    mutationId,
    clientId,
    clientSeq,
    partitionKey: `doc_${clientSeq}`,
    groupId: null,
    dependsOn: [],
    op: {
      op: "object.patch",
      entityType: "document",
      entityId: asDocumentId(`doc_mig_${clientSeq}`),
      expectedVersion: 1,
      patch: { title: `Migrated ${clientSeq}` },
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
    derivedFromMutationId: null,
    sentContentSnapshot: null,
    lastErrorCode: null,
    lastErrorMessage: null,
    conflictDetail: null,
  };
}

function makeDeadLetter(mutationId: string, clientId: string, clientSeq: number): DeadLetterRecord {
  return {
    mutationId,
    clientId,
    clientSeq,
    partitionKey: "doc_dl",
    dependsOn: [],
    op: {
      op: "object.patch",
      entityType: "document",
      entityId: asDocumentId("doc_dl_1"),
      expectedVersion: 1,
      patch: { title: "Dead Letter" },
    },
    errorCode: "CONFLICT",
    errorMessage: "Conflict during test",
    failedAt: "2026-12-20T00:00:00.000Z",
    retryable: true,
  };
}

function makeMergeReview(): AutoMergeReviewRecord {
  return {
    id: "mr_mig_1",
    documentId: asDocumentId("doc_mig_7"),
    baseVersion: 1,
    mergedVersion: 2,
    baseContentMarkdown: "base",
    mergedContentMarkdown: "merged",
    orphanedCommentIds: [asEntityCommentId("cmt_1")],
    mergedAt: "2026-12-20T00:00:00.000Z",
    dismissed: false,
  };
}

function makeSampleExportBaseline(): WebMirrorExportBaseline {
  return {
    seq: 4,
    manifestSha256: sha256Hex("manifest-v3"),
    exportedAt: "2026-12-20T00:00:00.000Z",
    fileSha256ByPath: { "notes/a.md": sha256Hex("hello") },
    manifest: {
      manifestVersion: 1,
      kind: "inkade-markdown-export",
      scope: "markdown-only",
      mode: "full",
      seq: 4,
      baseManifestSha256: null,
      exportedAt: "2026-12-20T00:00:00.000Z",
      documentCount: 1,
      completeness: "complete",
      deletedPaths: [],
      files: [],
    },
  };
}

function makeTestIdentity(suffix = "main"): WebStorageMigrationNamespaceIdentity {
  return {
    serverInstanceId: `srv_${suffix}`,
    serverOrigin: "https://inkade.test",
    workspaceId: asWorkspaceId("ws_mig_1"),
    principalId: "user:usr_mig_1",
  };
}

interface MigrationFixture {
  readonly identity: WebStorageMigrationNamespaceIdentity;
  readonly storage: MemoryStorage;
  readonly registry: SyncNamespaceRegistry;
  readonly opfs: ReturnType<typeof createIterableOpfsRoot>;
  readonly idb: ReturnType<typeof createMemoryIdbFactory>;
  readonly caches: ReturnType<typeof createInMemoryCacheStorage>;
  readonly harnesses: Map<string, InMemorySqliteDatabaseHarness>;
  readonly opfsBlobStorage: ExternalBlobStorage;
  readonly openNamespace: (ns: string, mode: "read" | "write") => Promise<WebStorageMigrationNamespaceHandle>;
  readonly destroyNamespaceStorage: (ns: string) => Promise<void>;
  readonly cleanup: () => void;
}

function createMigrationFixture(options?: {
  readonly onOpfsWrite?: ((path: string, bytes: Uint8Array) => void) | undefined;
}): MigrationFixture {
  const identity = makeTestIdentity();
  const storage = createMemoryStorage();
  const registry = new SyncNamespaceRegistry({ storage });
  const opfs = createIterableOpfsRoot({ onWrite: options?.onOpfsWrite });
  const idb = createMemoryIdbFactory();
  const caches = createInMemoryCacheStorage();
  const harnesses = new Map<string, InMemorySqliteDatabaseHarness>();
  const opfsBlobStorage = createOpfsExternalBlobStorage({ getRoot: () => Promise.resolve(opfs.root) });

  const getHarness = (ns: string): InMemorySqliteDatabaseHarness => {
    let h = harnesses.get(ns);
    if (!h) {
      h = createInMemorySqliteDatabaseHarness();
      harnesses.set(ns, h);
    }
    return h;
  };

  const makeExternalStorage = (ns: string): ExternalBlobStorage => ({
    put: (namespace, attId, bytes) =>
      namespace === ns
        ? opfsBlobStorage.put(namespace, attId, bytes)
        : opfsBlobStorage.put(namespace, attId, bytes),
    get: async (ref) => {
      if (ref.startsWith("opfs:")) return opfsBlobStorage.get(ref);
      if (ref.startsWith("idb:")) {
        const rest = ref.slice("idb:".length);
        const slash = rest.indexOf("/");
        const dbNs = rest.slice(0, slash);
        const id = rest.slice(slash + 1);
        const val = idb.dbs.get(`${DEFAULT_IDB_BLOB_DB_PREFIX}${dbNs}`)?.get(id);
        if (val instanceof Uint8Array) return new Uint8Array(val);
        throw new Error(`Missing IDB sidecar blob ${ref}`);
      }
      throw new Error(`Unknown ref ${ref}`);
    },
    delete: async (ref) => {
      if (ref.startsWith("opfs:")) return opfsBlobStorage.delete(ref);
    },
    clearNamespace: async (namespace) => {
      await opfsBlobStorage.clearNamespace(namespace);
      idb.dbs.delete(`${DEFAULT_IDB_BLOB_DB_PREFIX}${namespace}`);
    },
  });

  const openNamespace = (ns: string): Promise<WebStorageMigrationNamespaceHandle> => {
    const h = getHarness(ns);
    const externalBlobStorage = makeExternalStorage(ns);
    return Promise.resolve({
      namespace: ns,
      executor: h.executor,
      outboxStore: new SqliteOutboxStore(h.executor, ns, {
        externalBlobStorage,
        externalBlobSpilloverBytes: 64,
      }),
      replicaStore: new SqliteReplicaStore(h.executor, ns),
      close: () => Promise.resolve(),
    });
  };

  const destroyNamespaceStorage = async (ns: string): Promise<void> => {
    const h = harnesses.get(ns);
    if (h) {
      h.close();
      harnesses.delete(ns);
    }
    await opfsBlobStorage.clearNamespace(ns);
    opfs.files.delete(getNamespaceSqliteFilename(ns));
    idb.dbs.delete(`${DEFAULT_IDB_BLOB_DB_PREFIX}${ns}`);
    await caches.delete(getNamespaceAttachmentCacheName(ns));
  };

  return {
    identity,
    storage,
    registry,
    opfs,
    idb,
    caches,
    harnesses,
    opfsBlobStorage,
    openNamespace,
    destroyNamespaceStorage,
    cleanup: () => {
      for (const h of harnesses.values()) h.close();
      harnesses.clear();
    },
  };
}

async function seedLegacyV3Namespace(
  fixture: MigrationFixture,
  fromNs: string,
  clientId = "cli_legacy_v3_keep_me",
): Promise<{
  readonly clientId: string;
  readonly inlineBytes: Uint8Array;
  readonly spilledBytes: Uint8Array;
  readonly idbBytes: Uint8Array;
  readonly baselineRaw: string;
}> {
  const handle = await fixture.openNamespace(fromNs, "write");
  await handle.outboxStore.enqueue(makeMutation("mut_a", clientId, 7));
  await handle.outboxStore.enqueue(makeMutation("mut_b", clientId, 19));
  await handle.outboxStore.putDeadLetter(makeDeadLetter("mut_dl", clientId, 3));
  await handle.outboxStore.putAlias("document", "doc_tmp_1", "doc_canon_1");
  await handle.outboxStore.putMergeReview(makeMergeReview());
  await handle.outboxStore.appendDiagnostic({
    id: "diag_1",
    timestamp: "2026-12-20T00:00:00.000Z",
    level: "warn",
    phase: "push",
    message: "Legacy v3 diagnostic",
  });

  const inlineBytes = new TextEncoder().encode("small-inline-blob");
  const inlineBlob: LocalPendingBlobRecord = {
    attachmentId: asAttachmentId("att_inline"),
    documentId: asDocumentId("doc_mig_7"),
    filename: "inline.txt",
    mimeType: "text/plain",
    byteSize: inlineBytes.byteLength,
    sha256: sha256Hex(inlineBytes),
    bytes: inlineBytes,
    status: "pending_upload",
    createdAt: "2026-12-20T00:00:00.000Z",
    orphanedAt: null,
  };
  await handle.outboxStore.putPendingBlob(inlineBlob);

  const spilledBytes = new Uint8Array(256);
  for (let i = 0; i < spilledBytes.byteLength; i += 1) spilledBytes[i] = (i * 17) & 0xff;
  const spilledBlob: LocalPendingBlobRecord = {
    attachmentId: asAttachmentId("att_opfs"),
    documentId: asDocumentId("doc_mig_7"),
    filename: "opfs.bin",
    mimeType: "application/octet-stream",
    byteSize: spilledBytes.byteLength,
    sha256: sha256Hex(spilledBytes),
    bytes: spilledBytes,
    status: "pending_upload",
    createdAt: "2026-12-20T00:00:01.000Z",
    orphanedAt: null,
  };
  await handle.outboxStore.putPendingBlob(spilledBlob);

  const idbBytes = new Uint8Array([9, 8, 7, 6, 5, 4, 3, 2, 1]);
  const idbStore = new Map<string, unknown>([["att_idb", idbBytes]]);
  fixture.idb.dbs.set(`${DEFAULT_IDB_BLOB_DB_PREFIX}${fromNs}`, idbStore);
  await handle.executor!.run(
    `INSERT INTO local_pending_blobs (
       attachment_id, document_id, filename, mime_type, byte_size, sha256,
       bytes_blob, status, created_at, orphaned_at, last_error, blob_storage_ref
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      "att_idb",
      "doc_mig_19",
      "idb.bin",
      "application/octet-stream",
      idbBytes.byteLength,
      sha256Hex(idbBytes),
      new Uint8Array(0),
      "pending_upload",
      "2026-12-20T00:00:02.000Z",
      null,
      null,
      `idb:${fromNs}/att_idb`,
    ],
  );
  await handle.close();

  const baselineRaw = JSON.stringify(makeSampleExportBaseline());
  fixture.storage.setItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${fromNs}`, clientId);
  fixture.storage.setItem(getWebMirrorExportBaselineNamespaceKey(fromNs), baselineRaw);
  fixture.storage.setItem(
    GENERATION_FENCE_STORAGE_KEY,
    JSON.stringify({
      generation: 2,
      endpoint: "https://inkade.test",
      accountId: "user:usr_mig_1",
      sessionId: "sess_1",
      ownerKey: "owner_1",
      reason: "identity_switch",
      retryPending: false,
      quarantinedNamespaces: [],
      fencedAt: "2026-12-20T00:00:00.000Z",
    }),
  );
  fixture.storage.setItem("inkade:isolated-owner-drafts:v1:owner_1", '[{"id":"iso_1"}]');
  fixture.storage.setItem("inkade:isolated-owner-escape-bundle:v1:owner_1", '{"ownerKey":"owner_1"}');
  fixture.storage.setItem("inkade:protocol-mismatch-blocked:v1:https://inkade.test", '{"blocked":false}');
  fixture.storage.setItem("inkade:session-exit-audit:v1", "[]");
  fixture.storage.setItem("inkade:new-doc-draft:v1:ws_mig_1:d1", '{"title":"Keep Draft"}');
  fixture.storage.setItem("inkade:offline-create-queue:v1:https://inkade.test", '[{"id":"q1"}]');
  fixture.opfs.files.set(getNamespaceSqliteFilename(fromNs), new Uint8Array([1, 2, 3]));
  await fixture.caches.open(getNamespaceAttachmentCacheName(fromNs));

  fixture.registry.setActiveNamespace({
    namespace: fromNs,
    serverInstanceId: fixture.identity.serverInstanceId ?? null,
    serverOrigin: fixture.identity.serverOrigin,
    workspaceId: fixture.identity.workspaceId,
    principalId: fixture.identity.principalId,
    updatedAt: "2026-12-20T00:00:00.000Z",
    protocolVersion: LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  });

  return { clientId, inlineBytes, spilledBytes, idbBytes, baselineRaw };
}

function withMockWindowLocalStorage<T>(storage: Storage, fn: () => T | Promise<T>): Promise<T> {
  const prevWindow = (globalThis as { window?: unknown }).window;
  (globalThis as { window?: unknown }).window = {
    localStorage: storage,
    location: { origin: "https://inkade.test" },
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  };
  return Promise.resolve(fn()).finally(() => {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      (globalThis as { window?: unknown }).window = prevWindow;
    }
  });
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("Expected promise to reject, but it resolved");
}

afterEach(() => {
  resetWebSessionLifecycleForTests();
});

describe("Web six-stage atomic storage migration (v3 -> v4)", () => {
  test("default v4 startup migrator is a lossless no-op on empty devices", async () => {
    expect(LOCAL_SYNC_STORAGE_VERSION).toBe(4);
    expect(LEGACY_LOCAL_SYNC_STORAGE_VERSION).toBe(3);
    const fixture = createMigrationFixture();
    let opened = 0;
    try {
      const res = await ensureWebStorageMigratedBeforeStart({
        identity: fixture.identity,
        storage: fixture.storage,
        registry: fixture.registry,
        openNamespace: (ns, mode) => {
          opened += 1;
          return fixture.openNamespace(ns, mode);
        },
      });
      expect(res.status).toBe("noop");
      expect(res.record).toBeNull();
      expect(opened).toBe(0);
    } finally {
      fixture.cleanup();
    }
  });

  test("executes all 6 stages end-to-end preserving mutationId, clientSeq, clientId, sidecar blobs, export baseline, and protected keys", async () => {
    const fixture = createMigrationFixture();
    const hub = createFakeBroadcastHub();
    const locks = createSerializedWebLocks();
    const phases: string[] = [];
    try {
      const [hex32, hex24] = deriveWebSyncNamespaceCandidates(fixture.identity, 3);
      const toNs = computeSyncNamespaceId("srv_main", "ws_mig_1", "user:usr_mig_1", 4);
      expect(hex32).toHaveLength(32);
      expect(hex24).toHaveLength(24);
      const seeded = await seedLegacyV3Namespace(fixture, hex32!);

      const result = await runWebStorageMigration({
        identity: fixture.identity,
        fromStorageVersion: 3,
        toStorageVersion: 4,
        storage: fixture.storage,
        registry: fixture.registry,
        webLocks: locks.locks,
        broadcastChannelFactory: hub.factory,
        openNamespace: fixture.openNamespace,
        destroyNamespaceStorage: fixture.destroyNamespaceStorage,
        opfsRoot: fixture.opfs.root,
        idbFactory: fixture.idb.factory,
        onPhaseCheckpoint: (phase) => {
          phases.push(phase);
        },
      });

      expect(result.status).toBe("migrated");
      expect(result.migratedFrom).toBe(hex32!);
      expect(result.activeNamespace).toBe(toNs);
      expect(phases).toEqual([
        "preparing",
        "copying",
        "reconciling",
        "committed",
        "post_switch_pre_verify",
        "verified",
        "post_cleanup_pre_complete",
        "completed",
      ]);
      expect(locks.lockNames).toContain(`inkade_sync_migrate_${hex32}_${toNs}`);
      expect(
        hub.messages.some(
          (m) =>
            m.channel === `${LEADER_CHANNEL_PREFIX}${hex32}` &&
            typeof m.data === "object" &&
            m.data !== null &&
            "type" in m.data &&
            m.data.type === "db_closing",
        ),
      ).toBe(true);

      const parsedRecord = parseStorageMigrationRecord(
        fixture.storage.getItem(getWebStorageMigrationRecordKey(toNs)),
      );
      expect(parsedRecord?.ok).toBe(true);
      if (parsedRecord?.ok) {
        expect(parsedRecord.value.schemaVersion).toBe(STORAGE_MIGRATION_RECORD_SCHEMA_VERSION);
        expect(parsedRecord.value.surface).toBe("web");
        expect(parsedRecord.value.phase).toBe("completed");
        expect(parsedRecord.value.committedAt).not.toBeNull();
        expect(parsedRecord.value.completedAt).not.toBeNull();
        expect(parsedRecord.value.clientIdHash).toBe(sha256Hex(seeded.clientId));
        expect(parsedRecord.value.counts).toEqual({
          outbox: 2,
          deadLetters: 1,
          pendingBlobs: 3,
          aliases: 1,
          drafts: 2,
        });
      }

      const target = await fixture.openNamespace(toNs, "read");
      const muts = await target.outboxStore.listMutations();
      expect(muts.map((m) => [m.mutationId, m.clientId, m.clientSeq])).toEqual([
        ["mut_a", seeded.clientId, 7],
        ["mut_b", seeded.clientId, 19],
      ]);
      expect(await target.outboxStore.nextClientSeq()).toBeGreaterThanOrEqual(20);
      expect((await target.outboxStore.listDeadLetters()).map((d) => d.mutationId)).toEqual(["mut_dl"]);
      expect(await target.outboxStore.listAliases()).toEqual([
        { entityType: "document", clientEntityId: "doc_tmp_1", canonicalEntityId: "doc_canon_1" },
      ]);
      expect((await target.outboxStore.listMergeReviews()).map((r) => r.id)).toEqual(["mr_mig_1"]);
      expect((await target.outboxStore.listDiagnostics()).map((d) => d.id)).toEqual(["diag_1"]);

      const inline = await target.outboxStore.getPendingBlob(asAttachmentId("att_inline"));
      const opfsBlob = await target.outboxStore.getPendingBlob(asAttachmentId("att_opfs"));
      const idbBlob = await target.outboxStore.getPendingBlob(asAttachmentId("att_idb"));
      expect(sha256Hex(inline!.bytes)).toBe(sha256Hex(seeded.inlineBytes));
      expect(sha256Hex(opfsBlob!.bytes)).toBe(sha256Hex(seeded.spilledBytes));
      expect(sha256Hex(idbBlob!.bytes)).toBe(sha256Hex(seeded.idbBytes));

      // Verify spilled refs point to toNs, not deleted fromNs.
      const opfsRefRow = await target.executor!.get<{ readonly blob_storage_ref: string | null }>(
        "SELECT blob_storage_ref FROM local_pending_blobs WHERE attachment_id = 'att_opfs'",
      );
      const idbRefRow = await target.executor!.get<{ readonly blob_storage_ref: string | null }>(
        "SELECT blob_storage_ref FROM local_pending_blobs WHERE attachment_id = 'att_idb'",
      );
      expect(opfsRefRow?.blob_storage_ref).toBe(`opfs:${DEFAULT_OPFS_BLOB_DIR}/${toNs}/att_opfs`);
      expect(idbRefRow?.blob_storage_ref).toBe(`idb:${toNs}/att_idb`);

      // Verify clientId & export baseline moved verbatim and v3 cleaned.
      expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${toNs}`)).toBe(seeded.clientId);
      expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${hex32}`)).toBeNull();
      expect(fixture.storage.getItem(getWebMirrorExportBaselineNamespaceKey(toNs))).toBe(seeded.baselineRaw);
      expect(fixture.storage.getItem(getWebMirrorExportBaselineNamespaceKey(hex32!))).toBeNull();
      expect(fixture.harnesses.has(hex32!)).toBe(false);
      expect(fixture.opfs.files.has(getNamespaceSqliteFilename(hex32!))).toBe(false);
      expect(fixture.idb.dbs.has(`${DEFAULT_IDB_BLOB_DB_PREFIX}${hex32}`)).toBe(false);
      expect(await fixture.caches.has(getNamespaceAttachmentCacheName(hex32!))).toBe(false);
      expect(fixture.registry.getLastActiveNamespace()?.namespace).toBe(toNs);

      // Protected keys must remain completely intact.
      expect(fixture.storage.getItem(GENERATION_FENCE_STORAGE_KEY)).not.toBeNull();
      expect(fixture.storage.getItem("inkade:isolated-owner-drafts:v1:owner_1")).toBe('[{"id":"iso_1"}]');
      expect(fixture.storage.getItem("inkade:isolated-owner-escape-bundle:v1:owner_1")).toBe('{"ownerKey":"owner_1"}');
      expect(fixture.storage.getItem("inkade:protocol-mismatch-blocked:v1:https://inkade.test")).toBe('{"blocked":false}');
      expect(fixture.storage.getItem("inkade:session-exit-audit:v1")).toBe("[]");
      expect(fixture.storage.getItem("inkade:new-doc-draft:v1:ws_mig_1:d1")).toBe('{"title":"Keep Draft"}');
      expect(fixture.storage.getItem("inkade:offline-create-queue:v1:https://inkade.test")).toBe('[{"id":"q1"}]');
      await target.close();
    } finally {
      fixture.cleanup();
    }
  });

  test("discovers and migrates legacy 24-hex embed/fallback v3 namespace (DEC-3)", async () => {
    const fixture = createMigrationFixture();
    try {
      const hex24 = computeSyncNamespace({
        serverInstanceId: fixture.identity.serverInstanceId,
        serverOrigin: fixture.identity.serverOrigin,
        workspaceId: fixture.identity.workspaceId,
        principalId: fixture.identity.principalId,
        storageVersion: 3,
      });
      const toNs = computeSyncNamespaceId("srv_main", "ws_mig_1", "user:usr_mig_1", 4);
      const seeded = await seedLegacyV3Namespace(fixture, hex24, "cli_embed_24hex");

      const res = await runWebStorageMigration({
        identity: fixture.identity,
        fromStorageVersion: 3,
        toStorageVersion: 4,
        storage: fixture.storage,
        registry: fixture.registry,
        webLocks: createSerializedWebLocks().locks,
        broadcastChannelFactory: createFakeBroadcastHub().factory,
        openNamespace: fixture.openNamespace,
        destroyNamespaceStorage: fixture.destroyNamespaceStorage,
        opfsRoot: fixture.opfs.root,
        idbFactory: fixture.idb.factory,
      });

      expect(res.status).toBe("migrated");
      expect(res.migratedFrom).toBe(hex24);
      expect(res.activeNamespace).toBe(toNs);
      expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${toNs}`)).toBe(seeded.clientId);
      expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${hex24}`)).toBeNull();
    } finally {
      fixture.cleanup();
    }
  });

  test("fails closed on corrupt generation fence without modifying or deleting any key", async () => {
    const fixture = createMigrationFixture();
    try {
      const [hex32] = deriveWebSyncNamespaceCandidates(fixture.identity, 3);
      await seedLegacyV3Namespace(fixture, hex32!);
      fixture.storage.setItem(GENERATION_FENCE_STORAGE_KEY, "{corrupt-fence");
      const before = new Map(fixture.storage.map);

      const err = await captureRejection(
        runWebStorageMigration({
          identity: fixture.identity,
          fromStorageVersion: 3,
          toStorageVersion: 4,
          storage: fixture.storage,
          registry: fixture.registry,
          openNamespace: fixture.openNamespace,
          destroyNamespaceStorage: fixture.destroyNamespaceStorage,
        }),
      );
      expect(err).toMatchObject({ code: "corrupt_fence" });

      expect(fixture.storage.map).toEqual(before);
    } finally {
      fixture.cleanup();
    }
  });

  test("refuses Stage 6 cleanup while an active handle still occupies v3", async () => {
    const fixture = createMigrationFixture();
    try {
      const [hex32] = deriveWebSyncNamespaceCandidates(fixture.identity, 3);
      await seedLegacyV3Namespace(fixture, hex32!);

      const err = await captureRejection(
        runWebStorageMigration({
          identity: fixture.identity,
          fromStorageVersion: 3,
          toStorageVersion: 4,
          storage: fixture.storage,
          registry: fixture.registry,
          webLocks: createSerializedWebLocks().locks,
          broadcastChannelFactory: createFakeBroadcastHub().factory,
          openNamespace: fixture.openNamespace,
          destroyNamespaceStorage: fixture.destroyNamespaceStorage,
          opfsRoot: fixture.opfs.root,
          idbFactory: fixture.idb.factory,
          hasActiveHandles: (ns) => ns === hex32,
        }),
      );
      expect(err).toMatchObject({ code: "old_handle_busy" });

      const v3Ns = deriveWebSyncNamespaceCandidates(fixture.identity, 3)[0]!;
      const v4Ns = computeSyncNamespaceId("srv_main", "ws_mig_1", "user:usr_mig_1", 4);
      const parsed = parseStorageMigrationRecord(
        fixture.storage.getItem(getWebStorageMigrationRecordKey(v4Ns)),
      );
      expect(parsed?.ok && parsed.value.phase).toBe("verified");
      expect(v3Ns).toBe(hex32!);
      expect(fixture.harnesses.has(hex32!)).toBe(true);
    } finally {
      fixture.cleanup();
    }
  });

  test("Fault injection 1a: pre-commit crashes (stages 2, 3, pre-committed) roll back cleanly to intact v3", async () => {
    for (const crashAt of ["copying", "reconciling"] as const) {
      const fixture = createMigrationFixture();
      try {
        const [hex32] = deriveWebSyncNamespaceCandidates(fixture.identity, 3);
        const toNs = computeSyncNamespaceId("srv_main", "ws_mig_1", "user:usr_mig_1", 4);
        const seeded = await seedLegacyV3Namespace(fixture, hex32!);

        const err = await captureRejection(
          runWebStorageMigration({
            identity: fixture.identity,
            fromStorageVersion: 3,
            toStorageVersion: 4,
            storage: fixture.storage,
            registry: fixture.registry,
            webLocks: createSerializedWebLocks().locks,
            broadcastChannelFactory: createFakeBroadcastHub().factory,
            openNamespace: fixture.openNamespace,
            destroyNamespaceStorage: fixture.destroyNamespaceStorage,
            opfsRoot: fixture.opfs.root,
            idbFactory: fixture.idb.factory,
            onPhaseCheckpoint: (phase) => {
              if (phase === crashAt) throw new Error(`SIGKILL at ${crashAt}`);
            },
          }),
        );
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toContain(`SIGKILL at ${crashAt}`);

        // Partial v4 removed; v3 completely intact.
        expect(fixture.harnesses.has(toNs)).toBe(false);
        expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${toNs}`)).toBeNull();
        expect(fixture.storage.getItem(getWebMirrorExportBaselineNamespaceKey(toNs))).toBeNull();
        expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${hex32}`)).toBe(seeded.clientId);
        expect(fixture.registry.getLastActiveNamespace()?.namespace).toBe(hex32);

        // Reopen with stuck pre-commit record rolls back cleanly to v3.
        const stuck = parseStorageMigrationRecord(fixture.storage.getItem(getWebStorageMigrationRecordKey(toNs)));
        expect(stuck?.ok).toBe(true);
        if (stuck?.ok) {
          fixture.storage.setItem(
            getWebStorageMigrationRecordKey(toNs),
            JSON.stringify({ ...stuck.value, phase: crashAt, committedAt: null, completedAt: null, lastError: null }),
          );
        }
        const reopen = await ensureWebStorageMigratedBeforeStart({
          identity: fixture.identity,
          fromStorageVersion: 3,
          toStorageVersion: 3,
          storage: fixture.storage,
          registry: fixture.registry,
          openNamespace: fixture.openNamespace,
          destroyNamespaceStorage: fixture.destroyNamespaceStorage,
        });
        expect(reopen.status).toBe("rolled_back");
        expect(reopen.activeNamespace).toBe(hex32!);
        const src = await fixture.openNamespace(hex32!, "read");
        expect((await src.outboxStore.listMutations()).length).toBe(2);
        expect((await src.outboxStore.listPendingBlobs()).length).toBe(3);
        expect(fixture.storage.getItem("inkade:new-doc-draft:v1:ws_mig_1:d1")).toBe('{"title":"Keep Draft"}');
        await src.close();
      } finally {
        fixture.cleanup();
      }
    }
  });

  test("Fault injection 1b: post-commit crashes (committed, post_switch_pre_verify, verified, post_cleanup_pre_complete) resume forward from Stage 5", async () => {
    for (const crashAt of [
      "committed",
      "post_switch_pre_verify",
      "verified",
      "post_cleanup_pre_complete",
    ] as const) {
      const fixture = createMigrationFixture();
      try {
        const [hex32] = deriveWebSyncNamespaceCandidates(fixture.identity, 3);
        const toNs = computeSyncNamespaceId("srv_main", "ws_mig_1", "user:usr_mig_1", 4);
        const seeded = await seedLegacyV3Namespace(fixture, hex32!);

        const err = await captureRejection(
          runWebStorageMigration({
            identity: fixture.identity,
            fromStorageVersion: 3,
            toStorageVersion: 4,
            storage: fixture.storage,
            registry: fixture.registry,
            webLocks: createSerializedWebLocks().locks,
            broadcastChannelFactory: createFakeBroadcastHub().factory,
            openNamespace: fixture.openNamespace,
            destroyNamespaceStorage: fixture.destroyNamespaceStorage,
            opfsRoot: fixture.opfs.root,
            idbFactory: fixture.idb.factory,
            onPhaseCheckpoint: (phase) => {
              if (phase === crashAt) throw new Error(`CRASH at ${crashAt}`);
            },
          }),
        );
        expect(err).toBeInstanceOf(Error);
        expect((err as Error).message).toContain(`CRASH at ${crashAt}`);

        const crashedRecord = parseStorageMigrationRecord(
          fixture.storage.getItem(getWebStorageMigrationRecordKey(toNs)),
        );
        expect(crashedRecord?.ok).toBe(true);
        if (crashedRecord?.ok) {
          expect(shouldResumeStorageMigrationForward(crashedRecord.value)).toBe(true);
        }

        // Simulate partial Stage 6 deletion before crash.
        if (crashAt === "post_cleanup_pre_complete") {
          fixture.opfs.files.delete(getNamespaceSqliteFilename(hex32!));
        }

        // Reopen (even while LOCAL_SYNC_STORAGE_VERSION === 3) MUST resume forward, never roll back.
        const resumed = await ensureWebStorageMigratedBeforeStart({
          identity: fixture.identity,
          fromStorageVersion: 3,
          toStorageVersion: 3,
          storage: fixture.storage,
          registry: fixture.registry,
          webLocks: createSerializedWebLocks().locks,
          broadcastChannelFactory: createFakeBroadcastHub().factory,
          openNamespace: fixture.openNamespace,
          destroyNamespaceStorage: fixture.destroyNamespaceStorage,
          opfsRoot: fixture.opfs.root,
          idbFactory: fixture.idb.factory,
        });

        expect(resumed.status).toBe("resumed");
        expect(resumed.activeNamespace).toBe(toNs);
        expect(resumed.record?.phase).toBe("completed");
        expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${toNs}`)).toBe(seeded.clientId);
        expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${hex32}`)).toBeNull();
        expect(fixture.harnesses.has(hex32!)).toBe(false);
        expect(fixture.registry.getLastActiveNamespace()?.namespace).toBe(toNs);
      } finally {
        fixture.cleanup();
      }
    }
  });

  test("Fault injection 2: QuotaExceededError in SQLite, OPFS sidecar, and KV aborts cleanly preserving v3", async () => {
    const scenarios = ["sqlite", "opfs", "kv_client_id", "kv_export_baseline"] as const;
    for (const mode of scenarios) {
      let armOpfsQuota = false;
      const fixture = createMigrationFixture({
        onOpfsWrite:
          mode === "opfs"
            ? (path) => {
                if (armOpfsQuota && path.includes(`${DEFAULT_OPFS_BLOB_DIR}/`)) {
                  throw createQuotaError("OPFS disk full");
                }
              }
            : undefined,
      });
      try {
        const [hex32] = deriveWebSyncNamespaceCandidates(fixture.identity, 3);
        const toNs = computeSyncNamespaceId("srv_main", "ws_mig_1", "user:usr_mig_1", 4);
        const seeded = await seedLegacyV3Namespace(fixture, hex32!);
        armOpfsQuota = true;

        if (mode === "kv_client_id") {
          fixture.storage.setWriteInterceptor((key) => {
            if (key === `${SYNC_CLIENT_ID_KEY_PREFIX}${toNs}`) {
              throw createQuotaError("KV full on clientId");
            }
          });
        } else if (mode === "kv_export_baseline") {
          fixture.storage.setWriteInterceptor((key) => {
            if (key.startsWith(WEB_MIRROR_EXPORT_BASELINE_STORAGE_KEY_PREFIX) && key.includes(toNs)) {
              throw createQuotaError("KV full on export baseline");
            }
          });
        }

        const openNamespace = async (ns: string, openMode: "read" | "write") => {
          const handle = await fixture.openNamespace(ns, openMode);
          if (mode === "sqlite" && ns === toNs && openMode === "write" && handle.executor) {
            const origExec = handle.executor;
            const wrapSqlExec = (inner: typeof origExec): typeof origExec => ({
              ...inner,
              run: (sql: string, params?: readonly unknown[]) => {
                if (sql.includes("INSERT INTO local_outbox_mutations")) {
                  throw createQuotaError("SQLite disk full");
                }
                return inner.run(sql, params);
              },
              ...(inner.transaction
                ? {
                    transaction: <T>(fn: (tx: typeof origExec) => Promise<T> | T) =>
                      inner.transaction!((tx) => fn(wrapSqlExec(tx))),
                  }
                : {}),
            });
            const wrappedExec = wrapSqlExec(origExec);
            return {
              ...handle,
              executor: wrappedExec,
              outboxStore: new SqliteOutboxStore(wrappedExec, ns),
            };
          }
          return handle;
        };

        let caught: unknown = null;
        try {
          await runWebStorageMigration({
            identity: fixture.identity,
            fromStorageVersion: 3,
            toStorageVersion: 4,
            storage: fixture.storage,
            registry: fixture.registry,
            webLocks: createSerializedWebLocks().locks,
            broadcastChannelFactory: createFakeBroadcastHub().factory,
            openNamespace,
            destroyNamespaceStorage: fixture.destroyNamespaceStorage,
            opfsRoot: fixture.opfs.root,
            idbFactory: fixture.idb.factory,
          });
        } catch (err) {
          caught = err;
        } finally {
          fixture.storage.setWriteInterceptor(null);
        }

        expect(caught).toBeInstanceOf(WebStorageMigrationError);
        expect((caught as WebStorageMigrationError).code).toBe("quota_exceeded");
        expect(fixture.harnesses.has(toNs)).toBe(false);
        expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${toNs}`)).toBeNull();
        expect(fixture.registry.getLastActiveNamespace()?.namespace).toBe(hex32);
        expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${hex32}`)).toBe(seeded.clientId);
        expect(fixture.storage.getItem(getWebMirrorExportBaselineNamespaceKey(hex32!))).toBe(seeded.baselineRaw);
        const src = await fixture.openNamespace(hex32!, "read");
        expect((await src.outboxStore.listMutations()).length).toBe(2);
        expect((await src.outboxStore.listPendingBlobs()).length).toBe(3);
        expect(fixture.storage.getItem("inkade:new-doc-draft:v1:ws_mig_1:d1")).toBe('{"title":"Keep Draft"}');
        await src.close();
      } finally {
        fixture.cleanup();
      }
    }
  });

  test("Fault injection 3: dual-tab concurrent launch serializes via Web Lock with identical clientId and zero split-brain", async () => {
    const fixture = createMigrationFixture();
    const locks = createSerializedWebLocks();
    const hub = createFakeBroadcastHub();
    let inCopyCount = 0;
    let maxCopyConcurrency = 0;
    try {
      const [hex32] = deriveWebSyncNamespaceCandidates(fixture.identity, 3);
      const toNs = computeSyncNamespaceId("srv_main", "ws_mig_1", "user:usr_mig_1", 4);
      const seeded = await seedLegacyV3Namespace(fixture, hex32!);

      const runOne = () =>
        runWebStorageMigration({
          identity: fixture.identity,
          fromStorageVersion: 3,
          toStorageVersion: 4,
          storage: fixture.storage,
          registry: fixture.registry,
          webLocks: locks.locks,
          broadcastChannelFactory: hub.factory,
          openNamespace: fixture.openNamespace,
          destroyNamespaceStorage: fixture.destroyNamespaceStorage,
          opfsRoot: fixture.opfs.root,
          idbFactory: fixture.idb.factory,
          onPhaseCheckpoint: async (phase) => {
            if (phase === "copying") {
              inCopyCount += 1;
              if (inCopyCount > maxCopyConcurrency) maxCopyConcurrency = inCopyCount;
              await new Promise((resolve) => setTimeout(resolve, 15));
              inCopyCount -= 1;
            }
          },
        });

      const [resA, resB] = await Promise.all([runOne(), runOne()]);
      expect(locks.maxConcurrent()).toBe(1);
      expect(maxCopyConcurrency).toBe(1);
      expect([resA.status, resB.status].sort()).toEqual(["already_completed", "migrated"]);
      expect(resA.activeNamespace).toBe(toNs);
      expect(resB.activeNamespace).toBe(toNs);
      expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${toNs}`)).toBe(seeded.clientId);
    } finally {
      fixture.cleanup();
    }
  });

  test("Fault injection 4: stale v3 writer is rejected across outbox putMutation, TabRPC, and export baseline after Stage 4 commit", async () => {
    const fixture = createMigrationFixture();
    const hub = createFakeBroadcastHub();
    try {
      const [hex32] = deriveWebSyncNamespaceCandidates(fixture.identity, 3);
      const toNs = computeSyncNamespaceId("srv_main", "ws_mig_1", "user:usr_mig_1", 4);
      const seeded = await seedLegacyV3Namespace(fixture, hex32!);

      await withMockWindowLocalStorage(fixture.storage, async () => {
        const oldHarness = createInMemorySqliteDatabaseHarness();
        const client = createTestInkadeClient();
        const oldRuntime = createWebSyncRuntime({
          client,
          embed: false,
          workspaceId: fixture.identity.workspaceId,
          principalId: fixture.identity.principalId,
          serverInstanceId: fixture.identity.serverInstanceId,
          serverOrigin: fixture.identity.serverOrigin,
          storage: fixture.storage,
          storageMigration: {
            fromStorageVersion: 3,
            toStorageVersion: 3,
          },
          sqliteExecutor: oldHarness.executor,
          tabRpcChannelFactory: hub.factory,
          webLocks: createSerializedWebLocks().locks,
        });
        expect(oldRuntime.namespace).toBe(hex32!);

        // Capture a TabRPC message sender against the old v3 namespace channel.
        const rpcMessages: unknown[] = [];
        const spyChannel = hub.factory(`inkade_tab_rpc_${hex32}`);
        spyChannel.onmessage = (event) => {
          rpcMessages.push(event.data);
        };
        await oldRuntime.start();

        // Advance through Stage 4 commit and pause right before Stage 6 cleanup.
        const pauseErr = await captureRejection(
          runWebStorageMigration({
            identity: fixture.identity,
            fromStorageVersion: 3,
            toStorageVersion: 4,
            storage: fixture.storage,
            registry: fixture.registry,
            webLocks: createSerializedWebLocks().locks,
            broadcastChannelFactory: hub.factory,
            openNamespace: fixture.openNamespace,
            destroyNamespaceStorage: fixture.destroyNamespaceStorage,
            opfsRoot: fixture.opfs.root,
            idbFactory: fixture.idb.factory,
            onPhaseCheckpoint: (phase) => {
              if (phase === "committed") throw new Error("PAUSE_AT_COMMITTED");
            },
          }),
        );
        expect(pauseErr).toBeInstanceOf(Error);
        expect((pauseErr as Error).message).toContain("PAUSE_AT_COMMITTED");

        // 1. Stale putMutation / assertWriteAllowed on old v3 runtime MUST throw fail-closed.
        expect(() => oldRuntime.assertWriteAllowed()).toThrow(WebStorageMigrationError);
        const staleErr = await captureRejection(
          oldRuntime.outboxStore.enqueue(makeMutation("mut_stale", seeded.clientId, 99)),
        );
        expect(staleErr).toMatchObject({ code: "stale_writer_blocked" });

        // 2. Stale incoming TabRPC mutation against old v3 host MUST fail closed without writing.
        const rpcResponse = await new Promise<Record<string, unknown>>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("TabRPC timeout")), 2_000);
          spyChannel.onmessage = (event) => {
            const data = event.data as Record<string, unknown>;
            if (data?.kind === "rpc_error_response" && data?.requestId === "req_stale_1") {
              clearTimeout(timer);
              resolve(data);
            }
          };
          spyChannel.postMessage({
            kind: "rpc_mutation_request",
            requestId: "req_stale_1",
            sessionGeneration: oldRuntime.writerGeneration,
            op: "outbox.enqueue",
            sentAtMs: Date.now(),
            senderTabId: "tab_old_stale",
            payload: { record: makeMutation("mut_stale_rpc", seeded.clientId, 100) },
          });
        });
        expect(rpcResponse.ok).toBe(false);
        expect(String(rpcResponse.errorMessage)).toContain("Stale writer blocked");
        expect(await oldHarness.executor.get("SELECT mutation_id FROM local_outbox_mutations WHERE mutation_id = 'mut_stale_rpc'")).toBeNull();

        // 3. Stale localStorage export baseline write targeting v3 MUST fail closed without polluting v3 or v4.
        expect(() =>
          writeWebMirrorExportBaseline(
            { ...makeSampleExportBaseline(), seq: 999 },
            { namespace: hex32 },
          ),
        ).toThrow(WebStorageMigrationError);
        expect(fixture.storage.getItem(getWebMirrorExportBaselineNamespaceKey(hex32!))).toBe(seeded.baselineRaw);
        expect(fixture.storage.getItem(getWebMirrorExportBaselineNamespaceKey(toNs))).toBe(seeded.baselineRaw);

        // 4. Fresh WebSyncRuntime constructed after Stage 4 commit binds straight to toNs and resumes Stage 5->6 on start().
        const freshHarness = createInMemorySqliteDatabaseHarness();
        const freshRuntime = createWebSyncRuntime({
          client,
          embed: false,
          workspaceId: fixture.identity.workspaceId,
          principalId: fixture.identity.principalId,
          serverInstanceId: fixture.identity.serverInstanceId,
          serverOrigin: fixture.identity.serverOrigin,
          storage: fixture.storage,
          sqliteExecutor: freshHarness.executor,
          webLocks: createSerializedWebLocks().locks,
          storageMigration: {
            openNamespace: fixture.openNamespace,
            destroyNamespaceStorage: fixture.destroyNamespaceStorage,
            opfsRoot: fixture.opfs.root,
            idbFactory: fixture.idb.factory,
            broadcastChannelFactory: hub.factory,
          },
        });
        expect(freshRuntime.namespace).toBe(toNs);
        await freshRuntime.start();
        const finalRecord = parseStorageMigrationRecord(
          fixture.storage.getItem(getWebStorageMigrationRecordKey(toNs)),
        );
        expect(finalRecord?.ok && finalRecord.value.phase).toBe("completed");
        await freshRuntime.dispose();
        await oldRuntime.dispose();
        spyChannel.close();
        oldHarness.close();
        freshHarness.close();
      });
    } finally {
      fixture.cleanup();
    }
  });

  test("F1/F2/F3/F4: worker OPFS lock isolation, clientId before start(), canonical client_seq, and per-namespace records", async () => {
    const fixture = createMigrationFixture();
    try {
      // F3: drained v3 DB with empty outbox but local_outbox_meta['client_seq'] = '42' must yield nextClientSeq() === 43.
      const wsAIdentity = fixture.identity;
      const [wsAV3] = deriveWebSyncNamespaceCandidates(wsAIdentity, 3);
      const wsAV4 = computeSyncNamespaceId("srv_main", wsAIdentity.workspaceId, wsAIdentity.principalId, 4);
      const srcA = await fixture.openNamespace(wsAV3!, "write");
      await ensureSqliteSyncSchema(srcA.executor!);
      await srcA.executor!.run(
        `INSERT INTO local_outbox_meta (key, value_text) VALUES ('client_seq', '42')
         ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text`,
      );
      await srcA.close();
      fixture.registry.setActiveNamespace({
        namespace: wsAV3!,
        serverInstanceId: wsAIdentity.serverInstanceId ?? null,
        serverOrigin: wsAIdentity.serverOrigin,
        workspaceId: wsAIdentity.workspaceId,
        principalId: wsAIdentity.principalId,
        updatedAt: "2026-12-20T00:00:00.000Z",
        protocolVersion: LEGACY_LOCAL_SYNC_STORAGE_VERSION,
      });
      fixture.storage.setItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${wsAV3}`, "cli_ws_a_v3");

      const resA = await runWebStorageMigration({
        identity: wsAIdentity,
        fromStorageVersion: 3,
        toStorageVersion: 4,
        storage: fixture.storage,
        registry: fixture.registry,
        webLocks: createSerializedWebLocks().locks,
        broadcastChannelFactory: createFakeBroadcastHub().factory,
        openNamespace: fixture.openNamespace,
        destroyNamespaceStorage: fixture.destroyNamespaceStorage,
        opfsRoot: fixture.opfs.root,
        idbFactory: fixture.idb.factory,
      });
      expect(resA.status).toBe("migrated");
      const tgtA = await fixture.openNamespace(wsAV4, "read");
      expect(await tgtA.outboxStore.nextClientSeq()).toBe(43);
      await tgtA.close();

      // F4: Workspace B in the same browser/storage MUST migrate independently after A completed!
      const wsBIdentity: WebStorageMigrationNamespaceIdentity = {
        ...wsAIdentity,
        workspaceId: asWorkspaceId("ws_mig_2"),
      };
      const [wsBV3] = deriveWebSyncNamespaceCandidates(wsBIdentity, 3);
      const wsBV4 = computeSyncNamespaceId("srv_main", wsBIdentity.workspaceId, wsBIdentity.principalId, 4);
      await seedLegacyV3Namespace(fixture, wsBV3!, "cli_ws_b_v3");

      const resB = await runWebStorageMigration({
        identity: wsBIdentity,
        fromStorageVersion: 3,
        toStorageVersion: 4,
        storage: fixture.storage,
        registry: fixture.registry,
        webLocks: createSerializedWebLocks().locks,
        broadcastChannelFactory: createFakeBroadcastHub().factory,
        openNamespace: fixture.openNamespace,
        destroyNamespaceStorage: fixture.destroyNamespaceStorage,
        opfsRoot: fixture.opfs.root,
        idbFactory: fixture.idb.factory,
      });
      expect(resB.status).toBe("migrated");
      expect(resB.migratedFrom).toBe(wsBV3!);
      expect(resB.activeNamespace).toBe(wsBV4);
      expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${wsBV4}`)).toBe("cli_ws_b_v3");

      // F2: createWebSyncRuntime must read legacy v3 clientId instead of generating a new random cli_* before start().
      const wsCIdentity: WebStorageMigrationNamespaceIdentity = {
        ...wsAIdentity,
        workspaceId: asWorkspaceId("ws_mig_3"),
      };
      const [wsCV3] = deriveWebSyncNamespaceCandidates(wsCIdentity, 3);
      const wsCV4 = computeSyncNamespaceId("srv_main", wsCIdentity.workspaceId, wsCIdentity.principalId, 4);
      fixture.storage.setItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${wsCV3}`, "cli_legacy_v3");
      await seedLegacyV3Namespace(fixture, wsCV3!, "cli_legacy_v3");

      await withMockWindowLocalStorage(fixture.storage, async () => {
        const harnessC = createInMemorySqliteDatabaseHarness();
        const runtimeC = createWebSyncRuntime({
          client: createTestInkadeClient(),
          embed: false,
          workspaceId: wsCIdentity.workspaceId,
          principalId: wsCIdentity.principalId,
          serverInstanceId: wsCIdentity.serverInstanceId,
          serverOrigin: wsCIdentity.serverOrigin,
          storage: fixture.storage,
          sqliteExecutor: harnessC.executor,
          webLocks: createSerializedWebLocks().locks,
          storageMigration: {
            fromStorageVersion: 3,
            toStorageVersion: 4,
            openNamespace: fixture.openNamespace,
            destroyNamespaceStorage: fixture.destroyNamespaceStorage,
            opfsRoot: fixture.opfs.root,
            idbFactory: fixture.idb.factory,
            broadcastChannelFactory: createFakeBroadcastHub().factory,
          },
        });
        await runtimeC.start();
        expect(runtimeC.namespace).toBe(wsCV4);
        const engineMut = await runtimeC.engine.enqueueMutation({
          op: "object.patch",
          entityType: "document",
          entityId: asDocumentId("doc_f2_check"),
          expectedVersion: 1,
          patch: { title: "F2 check" },
        });
        expect(engineMut.clientId).toBe("cli_legacy_v3");
        expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${wsCV4}`)).toBe("cli_legacy_v3");
        await runtimeC.dispose();
        harnessC.close();
      });

      // F1: openTemporaryWebSqliteNamespace in Worker mode uses ONE exclusive Worker handle (no self-collision).
      const wsDIdentity: WebStorageMigrationNamespaceIdentity = {
        ...wsAIdentity,
        workspaceId: asWorkspaceId("ws_mig_4"),
      };
      const [wsDV3] = deriveWebSyncNamespaceCandidates(wsDIdentity, 3);
      const wsDV4 = computeSyncNamespaceId("srv_main", wsDIdentity.workspaceId, wsDIdentity.principalId, 4);
      const openCounts = new Map<string, number>();
      const workerHarnesses = new Map<string, InMemorySqliteDatabaseHarness>();
      const makeWorkerPort = () => {
        let boundNs = "";
        let closed = true;
        let txCounter = 0;
        const port = {
          onmessage: null as ((event: { readonly data: unknown }) => void) | null,
          postMessage(raw: unknown) {
            const msg = raw as {
              readonly id: number;
              readonly kind: string;
              readonly options?: { readonly namespace?: string };
              readonly sql?: string;
              readonly params?: readonly unknown[];
              readonly statements?: readonly { readonly sql: string; readonly params?: readonly unknown[] }[];
            };
            const reply = (payload: Record<string, unknown>) => {
              queueMicrotask(() => port.onmessage?.({ data: { id: msg.id, ...payload } }));
            };
            try {
              if (msg.kind === "open" || msg.kind === "reopen") {
                boundNs = String(msg.options?.namespace ?? "");
                if (!closed && boundNs) {
                  openCounts.set(boundNs, Math.max(0, (openCounts.get(boundNs) ?? 1) - 1));
                }
                const count = (openCounts.get(boundNs) ?? 0) + 1;
                if (count > 1) {
                  throw Object.assign(new Error(`OpfsNamespaceLockedError: ${boundNs}`), {
                    name: "OpfsNamespaceLockedError",
                  });
                }
                openCounts.set(boundNs, count);
                closed = false;
                if (!workerHarnesses.has(boundNs)) {
                  workerHarnesses.set(boundNs, createInMemorySqliteDatabaseHarness());
                }
                reply({
                  ok: true,
                  result: {
                    namespace: boundNs,
                    sessionGeneration: 1,
                    vfsKind: "opfs",
                    wasmKind: "sync",
                    journalMode: "DELETE",
                    pragmas: {
                      journalMode: "DELETE",
                      cacheSize: -8000,
                      tempStore: 2,
                      foreignKeys: 1,
                      synchronous: 1,
                      autoVacuum: 2,
                    },
                    fallbackReason: null,
                    sqliteVersion: "3.46.0",
                    sqliteFilename: `inkade-sync-${boundNs}.sqlite`,
                  },
                });
                return;
              }
              if (msg.kind === "close") {
                if (!closed && boundNs) {
                  openCounts.set(boundNs, Math.max(0, (openCounts.get(boundNs) ?? 1) - 1));
                  closed = true;
                }
                reply({ ok: true, result: null });
                return;
              }
              const h = workerHarnesses.get(boundNs);
              if (!h) {
                reply({ ok: false, error: { name: "Error", message: `DB not open: ${boundNs}` } });
                return;
              }
              if (msg.kind === "tx_begin") {
                txCounter += 1;
                Promise.resolve(h.executor.exec("BEGIN IMMEDIATE")).then(
                  () => reply({ ok: true, result: { txId: `tx_${txCounter}` } }),
                  (e: unknown) => reply({ ok: false, error: { name: "Error", message: String(e) } }),
                );
                return;
              }
              if (msg.kind === "tx_commit") {
                Promise.resolve(h.executor.exec("COMMIT")).then(
                  () => reply({ ok: true, result: null }),
                  (e: unknown) => reply({ ok: false, error: { name: "Error", message: String(e) } }),
                );
                return;
              }
              if (msg.kind === "tx_rollback" || msg.kind === "tx_abort_active") {
                Promise.resolve(h.executor.exec("ROLLBACK")).then(
                  () => reply({ ok: true, result: null }),
                  () => reply({ ok: true, result: null }),
                );
                return;
              }
              if (msg.kind === "batch") {
                Promise.all(
                  (msg.statements ?? []).map((stmt) =>
                    Promise.resolve(h.executor.run(stmt.sql, stmt.params)),
                  ),
                ).then(
                  (results) => reply({ ok: true, result: results }),
                  (e: unknown) => reply({ ok: false, error: { name: "Error", message: String(e) } }),
                );
                return;
              }
              if (msg.kind === "exec") {
                Promise.resolve(h.executor.exec(String(msg.sql ?? ""))).then(
                  () => reply({ ok: true, result: null }),
                  (e: unknown) => reply({ ok: false, error: { name: "Error", message: String(e) } }),
                );
                return;
              }
              if (msg.kind === "run") {
                Promise.resolve(h.executor.run(String(msg.sql ?? ""), msg.params)).then(
                  (result) => reply({ ok: true, result }),
                  (e: unknown) => reply({ ok: false, error: { name: "Error", message: String(e) } }),
                );
                return;
              }
              if (msg.kind === "get") {
                Promise.resolve(h.executor.get(String(msg.sql ?? ""), msg.params)).then(
                  (result) => reply({ ok: true, result }),
                  (e: unknown) => reply({ ok: false, error: { name: "Error", message: String(e) } }),
                );
                return;
              }
              if (msg.kind === "all") {
                Promise.resolve(h.executor.all(String(msg.sql ?? ""), msg.params)).then(
                  (result) => reply({ ok: true, result }),
                  (e: unknown) => reply({ ok: false, error: { name: "Error", message: String(e) } }),
                );
                return;
              }
              reply({ ok: true, result: null });
            } catch (err) {
              const e = err instanceof Error ? err : new Error(String(err));
              reply({ ok: false, error: { name: e.name, message: e.message } });
            }
          },
          close() {
            if (!closed && boundNs) {
              openCounts.set(boundNs, Math.max(0, (openCounts.get(boundNs) ?? 1) - 1));
              closed = true;
            }
          },
        };
        return port;
      };

      const v3WorkerHarness = createInMemorySqliteDatabaseHarness();
      workerHarnesses.set(wsDV3!, v3WorkerHarness);
      await ensureSqliteSyncSchema(v3WorkerHarness.executor);
      const v3WorkerStore = new SqliteOutboxStore(v3WorkerHarness.executor, wsDV3);
      await v3WorkerStore.enqueue(makeMutation("mut_worker_f1", "cli_worker_v3", 15));
      await v3WorkerHarness.executor.run(
        `INSERT INTO local_outbox_meta (key, value_text) VALUES ('client_seq', '15')
         ON CONFLICT(key) DO UPDATE SET value_text = excluded.value_text`,
      );
      fixture.storage.setItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${wsDV3}`, "cli_worker_v3");
      fixture.registry.setActiveNamespace({
        namespace: wsDV3!,
        serverInstanceId: wsDIdentity.serverInstanceId ?? null,
        serverOrigin: wsDIdentity.serverOrigin,
        workspaceId: wsDIdentity.workspaceId,
        principalId: wsDIdentity.principalId,
        updatedAt: "2026-12-20T00:00:00.000Z",
        protocolVersion: LEGACY_LOCAL_SYNC_STORAGE_VERSION,
      });

      await withMockWindowLocalStorage(fixture.storage, async () => {
        const workerRuntime = createWebSyncRuntime({
          client: createTestInkadeClient(),
          embed: false,
          workspaceId: wsDIdentity.workspaceId,
          principalId: wsDIdentity.principalId,
          serverInstanceId: wsDIdentity.serverInstanceId,
          serverOrigin: wsDIdentity.serverOrigin,
          storage: fixture.storage,
          workerPortFactory: makeWorkerPort,
          webLocks: createSerializedWebLocks().locks,
          storageMigration: {
            fromStorageVersion: 3,
            toStorageVersion: 4,
            destroyNamespaceStorage: (ns) => {
              workerHarnesses.get(ns)?.close();
              workerHarnesses.delete(ns);
              return Promise.resolve();
            },
            opfsRoot: fixture.opfs.root,
            idbFactory: fixture.idb.factory,
            broadcastChannelFactory: createFakeBroadcastHub().factory,
          },
        });
        await workerRuntime.start();
        const v4WorkerHarness = workerHarnesses.get(wsDV4);
        expect(v4WorkerHarness).toBeDefined();
        expect(fixture.storage.getItem(`${SYNC_CLIENT_ID_KEY_PREFIX}${wsDV4}`)).toBe("cli_worker_v3");
        const v4ClientSeq = await v4WorkerHarness!.executor.get<{ readonly value_text: string }>(
          "SELECT value_text FROM local_outbox_meta WHERE key = 'client_seq'",
        );
        expect(v4ClientSeq?.value_text).toBe("15");
        await workerRuntime.dispose();
      });
      for (const h of workerHarnesses.values()) h.close();
    } finally {
      fixture.cleanup();
    }
  });
});
