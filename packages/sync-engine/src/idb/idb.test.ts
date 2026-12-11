import { describe, expect, test } from "bun:test";
import {
  asAttachmentId,
  asDocumentId,
  asEntityCommentId,
  asSpaceId,
  asWorkspaceId,
  computeSyncEntityChecksum,
  type AttachmentId,
  type DocumentId,
  type SpaceId,
  type SyncChecksumBucket,
  type SyncEntityType,
} from "@inkade/core";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  base64ToUint8Array,
  buildOutboxDatabaseName,
  buildReplicaDatabaseName,
  DexieOutboxStore,
  DexieReplicaStore,
  isQuotaExceededError,
  isReplicaCorruptionError,
  makeReplicaEntityKey,
  migrateOutboxBetweenNamespaces,
  requestPersistentStorage,
  resolveSyncNamespace,
  runQuotaDegradationChain,
  SyncNamespaceRegistry,
  WebLocksLeaderElector,
  type AutoMergeReviewRecord,
  type BroadcastChannelLike,
  type DeadLetterRecord,
  type KeyValueStorageLike,
  type LeaderElectionEvent,
  type LifecycleTargetLike,
  type LocalPendingBlobRecord,
  type OutboxMutationRecord,
  type PageLifecycleEventLike,
  type ReplicaSyncMeta,
  type StoredSyncEntity,
  type SyncDiagnosticEntry,
  type SyncNamespaceMeta,
  type WebLockManagerLike,
} from "../idb.ts";

function createTestIdbEnv() {
  return {
    indexedDB: new IDBFactory(),
    IDBKeyRange,
  };
}

function makeMutation(
  id: string,
  clientSeq: number,
  overrides?: Partial<OutboxMutationRecord>,
): OutboxMutationRecord {
  const docId = asDocumentId(`doc_01ARZ3NDEKTSV4RRFFQ69G${id.padStart(4, "0")}`);
  return {
    mutationId: `mut_${id}`,
    clientId: "cli_test_1",
    clientSeq,
    partitionKey: `doc:${docId}`,
    dependsOn: [],
    op: {
      kind: "document.update_content",
      entityId: docId,
      baseVersion: 1,
      contentMarkdown: `# Doc ${id}`,
      contentSha256: `sha_${id}`,
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-07T00:00:00.000Z",
    updatedAt: "2026-12-07T00:00:00.000Z",
    ...overrides,
  };
}

function makeDeadLetter(id: string, clientSeq = 1): DeadLetterRecord {
  const docId = asDocumentId(`doc_01ARZ3NDEKTSV4RRFFQ69G${id.padStart(4, "0")}`);
  return {
    mutationId: `dl_${id}`,
    clientId: "cli_test_1",
    clientSeq,
    partitionKey: `doc:${docId}`,
    dependsOn: [],
    op: { kind: "document.trash", entityId: docId },
    errorCode: "FORBIDDEN",
    errorMessage: "Out of scope",
    failedAt: `2026-12-07T00:00:${String(clientSeq).padStart(2, "0")}.000Z`,
    retryable: false,
  };
}

function makePendingBlob(id: string, bytes: Uint8Array, docId?: DocumentId): LocalPendingBlobRecord {
  const attachmentId = asAttachmentId(`att_01ARZ3NDEKTSV4RRFFQ69G${id.padStart(4, "0")}`);
  return {
    attachmentId,
    documentId: docId ?? asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G0001"),
    filename: `file_${id}.bin`,
    mimeType: "application/octet-stream",
    byteSize: bytes.byteLength,
    sha256: `blobsha_${id}`,
    bytes,
    status: "pending_upload",
    createdAt: "2026-12-07T00:00:00.000Z",
    orphanedAt: null,
  };
}

function makeReplicaEntity<T = Record<string, unknown>>(
  entityType: SyncEntityType,
  entityId: string,
  syncSeq: number,
  version: number | null,
  options?: {
    readonly spaceId?: SpaceId | null;
    readonly scopeRootType?: SyncEntityType | null;
    readonly scopeRootId?: string | null;
    readonly updatedAt?: string;
    readonly data?: T;
  },
): StoredSyncEntity<T> {
  return {
    key: makeReplicaEntityKey(entityType, entityId),
    entityType,
    entityId,
    spaceId: options?.spaceId ?? null,
    scopeRootType: options?.scopeRootType ?? null,
    scopeRootId: options?.scopeRootId ?? null,
    syncSeq,
    version,
    updatedAt: options?.updatedAt ?? "2026-12-07T00:00:00.000Z",
    data: (options?.data ?? { id: entityId }) as T,
  };
}

function createMemoryStorage(): KeyValueStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
    removeItem: (key) => {
      map.delete(key);
    },
  };
}

class FakeWebLockManager implements WebLockManagerLike {
  private readonly held = new Set<string>();
  private readonly waiters = new Map<
    string,
    Array<{
      readonly signal?: AbortSignal | undefined;
      readonly start: () => void;
      readonly reject: (err: Error) => void;
    }>
  >();

  request<T>(
    name: string,
    options: { readonly signal?: AbortSignal },
    callback: (lock: unknown) => Promise<T>,
  ): Promise<T> {
    if (options.signal?.aborted) {
      return Promise.reject(new DOMException("Aborted", "AbortError"));
    }

    return new Promise<T>((resolve, reject) => {
      const execute = () => {
        if (options.signal?.aborted) {
          reject(new DOMException("Aborted", "AbortError"));
          this.pump(name);
          return;
        }
        this.held.add(name);
        Promise.resolve()
          .then(() => callback({ name, mode: "exclusive" }))
          .then(
            (res) => {
              this.held.delete(name);
              this.pump(name);
              resolve(res);
            },
            (err) => {
              this.held.delete(name);
              this.pump(name);
              reject(err instanceof Error ? err : new Error(String(err)));
            },
          );
      };

      if (!this.held.has(name)) {
        this.held.add(name);
        Promise.resolve()
          .then(() => callback({ name, mode: "exclusive" }))
          .then(
            (res) => {
              this.held.delete(name);
              this.pump(name);
              resolve(res);
            },
            (err) => {
              this.held.delete(name);
              this.pump(name);
              reject(err instanceof Error ? err : new Error(String(err)));
            },
          );
        return;
      }

      const queue = this.waiters.get(name) ?? [];
      const entry = {
        signal: options.signal,
        start: execute,
        reject,
      };
      queue.push(entry);
      this.waiters.set(name, queue);

      options.signal?.addEventListener(
        "abort",
        () => {
          const currentQueue = this.waiters.get(name);
          if (currentQueue) {
            const idx = currentQueue.indexOf(entry);
            if (idx >= 0) {
              currentQueue.splice(idx, 1);
            }
          }
          reject(new DOMException("Aborted", "AbortError"));
        },
        { once: true },
      );
    });
  }

  private pump(name: string): void {
    if (this.held.has(name)) {
      return;
    }
    const queue = this.waiters.get(name);
    while (queue && queue.length > 0) {
      const next = queue.shift();
      if (!next) continue;
      if (next.signal?.aborted) {
        continue;
      }
      next.start();
      return;
    }
  }
}

function createFakeBroadcastHub(): (name: string) => BroadcastChannelLike {
  const channelsByName = new Map<string, Set<BroadcastChannelLike>>();
  return (name: string) => {
    const peers = channelsByName.get(name) ?? new Set<BroadcastChannelLike>();
    channelsByName.set(name, peers);
    const channel: BroadcastChannelLike = {
      onmessage: null,
      postMessage(message: unknown) {
        for (const peer of peers) {
          if (peer !== channel && peer.onmessage !== null) {
            peer.onmessage({ data: message });
          }
        }
      },
      close() {
        peers.delete(channel);
      },
    };
    peers.add(channel);
    return channel;
  };
}

class FakeLifecycleTarget implements LifecycleTargetLike {
  private readonly listeners = new Map<string, Set<(event: PageLifecycleEventLike) => void>>();

  addEventListener(type: string, listener: (event: PageLifecycleEventLike) => void): void {
    const set = this.listeners.get(type) ?? new Set();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: (event: PageLifecycleEventLike) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  dispatch(type: string, event: PageLifecycleEventLike = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener(event);
    }
  }

  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }
}

describe("@inkade/sync-engine/idb", () => {
  test("1. Dual physical DB isolation: replica selfHealReset wipes replica without touching outbox", async () => {
    const env = createTestIdbEnv();
    const ns = "ns_isolation_test";
    const outbox = new DexieOutboxStore(ns, env);
    const replica = new DexieReplicaStore(ns, env);

    try {
      expect(outbox.dbName).toBe(buildOutboxDatabaseName(ns));
      expect(replica.dbName).toBe(buildReplicaDatabaseName(ns));
      expect(outbox.dbName).toBe(`inkade_outbox_${ns}`);
      expect(replica.dbName).toBe(`inkade_replica_${ns}`);

      const mut1 = makeMutation("001", 1);
      const dl1 = makeDeadLetter("002", 2);
      const blob1 = makePendingBlob("003", new Uint8Array([1, 2, 3, 4]));
      const diag1: SyncDiagnosticEntry = {
        id: "diag_1",
        timestamp: "2026-12-07T00:00:00.000Z",
        level: "info",
        phase: "push",
        message: "queued",
      };

      await outbox.enqueue(mut1);
      await outbox.putDeadLetter(dl1);
      await outbox.putPendingBlob(blob1);
      await outbox.appendDiagnostic(diag1);

      const meta: ReplicaSyncMeta = {
        key: "primary",
        syncEpoch: "evt_epoch_1",
        lastSeq: 42,
        scopeHash: "scope_abc",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapStartSeq: 1,
        bootstrapCursor: null,
        lastChecksumAt: 1000,
        lastPullAt: 1000,
        lastPushAt: 1000,
        serverInstanceId: "srv_1",
      };
      await replica.putMeta(meta);
      await replica.applyEntriesMonotonic([
        makeReplicaEntity("document", "doc_1", 42, 3, {
          spaceId: asSpaceId("spc_1"),
          scopeRootType: "document",
          scopeRootId: "doc_1",
        }),
      ]);
      await replica.saveSearchIndexChunks("gen_1", 42, ["chunk-a", "chunk-b"]);

      await replica.selfHealReset();

      expect(await replica.getMeta()).toBeNull();
      expect(await replica.listAllEntities()).toEqual([]);
      expect(await replica.loadSearchIndexChunks()).toBeNull();

      // Reopened replica accepts fresh writes cleanly
      await replica.applyEntriesMonotonic([makeReplicaEntity("space", "spc_fresh", 1, null)]);
      expect(await replica.getEntity("space", "spc_fresh")).not.toBeNull();

      // Outbox remained 100% intact across replica deletion
      expect(await outbox.getMutation(mut1.mutationId)).toEqual(mut1);
      const fetchedDl = await outbox.listDeadLetters();
      expect(fetchedDl).toEqual([dl1]);
      // P1-3: DeadLetterRecord preserves optional groupId & derivedFromMutationId in IndexedDB
      const groupedDl: DeadLetterRecord = {
        ...makeDeadLetter("002_grp", 3),
        groupId: "grp_idb_1",
        derivedFromMutationId: "mut_parent_idb",
      };
      await outbox.putDeadLetter(groupedDl);
      const afterGroupDl = await outbox.listDeadLetters();
      expect(afterGroupDl.find((d) => d.mutationId === groupedDl.mutationId)).toEqual(groupedDl);
      await outbox.deleteDeadLetter(groupedDl.mutationId);
      const fetchedBlob = await outbox.getPendingBlob(blob1.attachmentId);
      expect(fetchedBlob?.bytes).toEqual(new Uint8Array([1, 2, 3, 4]));
      expect(await outbox.listDiagnostics()).toEqual([diag1]);
    } finally {
      await outbox.close();
      await replica.close();
    }
  });

  test("1b. Outbox durability middleware falls back when IDB rejects { durability: 'strict' } and handles versionchange", async () => {
    const baseFactory = new IDBFactory();
    let strictThrowsCount = 0;
    const rejectingStrictFactory: IDBFactory = {
      cmp: baseFactory.cmp.bind(baseFactory),
      databases: baseFactory.databases.bind(baseFactory),
      deleteDatabase: baseFactory.deleteDatabase.bind(baseFactory),
      open(name: string, version?: number) {
        const req = baseFactory.open(name, version);
        const origSuccessDesc = Object.getOwnPropertyDescriptor(req, "onsuccess");
        const origUpgradeDesc = Object.getOwnPropertyDescriptor(req, "onupgradeneeded");
        void origSuccessDesc;
        void origUpgradeDesc;
        req.addEventListener("success", () => {
          const idb = req.result;
          const origTx = idb.transaction.bind(idb);
          idb.transaction = ((
            storeNames: string | Iterable<string>,
            mode?: IDBTransactionMode,
            options?: IDBTransactionOptions,
          ) => {
            if (options?.durability === "strict") {
              strictThrowsCount += 1;
              throw new TypeError("Unsupported durability option");
            }
            return origTx(storeNames, mode, options);
          }) as typeof idb.transaction;
        });
        return req;
      },
    };

    let versionChangeEvents = 0;
    const outbox = new DexieOutboxStore("ns_durability_fallback", {
      indexedDB: rejectingStrictFactory,
      IDBKeyRange,
      onVersionChange: () => {
        versionChangeEvents += 1;
      },
    });

    try {
      const mut = makeMutation("fb1", 1);
      await outbox.enqueue(mut);
      expect(strictThrowsCount).toBeGreaterThan(0);
      expect(await outbox.getMutation(mut.mutationId)).toEqual(mut);

      // A sibling tab opening a higher schema version (native IDB version 40 = Dexie verno 4)
      // triggers versionchange and closes the old handle cleanly.
      await new Promise<void>((resolve, reject) => {
        const upgradeReq = baseFactory.open(outbox.dbName, 40);
        upgradeReq.onupgradeneeded = () => {
          // Schema upgrade simulated by sibling tab
        };
        upgradeReq.onsuccess = () => {
          upgradeReq.result.close();
          resolve();
        };
        upgradeReq.onerror = () => {
          reject(upgradeReq.error ?? new Error("upgrade failed"));
        };
        upgradeReq.onblocked = () => {
          reject(new Error("upgrade blocked by stale handle"));
        };
      });
      expect(versionChangeEvents).toBe(1);
    } finally {
      await outbox.close();
    }
  });

  test("2. Monotonic version guard rejects stale versions and stale seqs while accepting newer versions", async () => {
    const env = createTestIdbEnv();
    const replica = new DexieReplicaStore("ns_monotonic", env);

    try {
      const docId = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G1001");
      const initial = makeReplicaEntity("document", docId, 50, 5, {
        data: { title: "v5 seq 50" },
      });
      const r1 = await replica.applyEntriesMonotonic([initial]);
      expect(r1).toEqual({ appliedCount: 1, skippedStaleCount: 0 });

      const staleLowerVersionHigherSeq = makeReplicaEntity("document", docId, 60, 4, {
        data: { title: "v4 seq 60" },
      });
      const staleSameVersionLowerSeq = makeReplicaEntity("document", docId, 40, 5, {
        data: { title: "v5 seq 40" },
      });

      const r2 = await replica.applyEntriesMonotonic([
        staleLowerVersionHigherSeq,
        staleSameVersionLowerSeq,
      ]);
      expect(r2).toEqual({ appliedCount: 0, skippedStaleCount: 2 });

      const storedAfterStale = await replica.getEntity<{ readonly title: string }>(
        "document",
        docId,
      );
      expect(storedAfterStale?.version).toBe(5);
      expect(storedAfterStale?.syncSeq).toBe(50);
      expect(storedAfterStale?.data.title).toBe("v5 seq 50");

      const newer = makeReplicaEntity("document", docId, 55, 6, {
        data: { title: "v6 seq 55" },
      });
      const r3 = await replica.applyEntriesMonotonic(
        [newer, makeReplicaEntity("document", docId, 52, 6, { data: { title: "stale within batch" } })],
        undefined,
        { lastSeq: 55, bootstrapPhase: "ready", bootstrapComplete: true },
      );
      expect(r3).toEqual({ appliedCount: 1, skippedStaleCount: 1 });

      const storedAfterUpgrade = await replica.getEntity<{ readonly title: string }>(
        "document",
        docId,
      );
      expect(storedAfterUpgrade?.version).toBe(6);
      expect(storedAfterUpgrade?.syncSeq).toBe(55);
      expect(storedAfterUpgrade?.data.title).toBe("v6 seq 55");

      const meta = await replica.getMeta();
      expect(meta?.lastSeq).toBe(55);
      expect(meta?.bootstrapPhase).toBe("ready");
      expect(meta?.bootstrapComplete).toBe(true);

      // Versionless entity falls back to syncSeq monotonic guard
      await replica.applyEntriesMonotonic([makeReplicaEntity("outline_node", "nod_1", 20, null)]);
      const r4 = await replica.applyEntriesMonotonic([
        makeReplicaEntity("outline_node", "nod_1", 19, null),
        makeReplicaEntity("outline_node", "nod_1", 21, null),
      ]);
      expect(r4).toEqual({ appliedCount: 1, skippedStaleCount: 1 });
      expect((await replica.getEntity("outline_node", "nod_1"))?.syncSeq).toBe(21);
    } finally {
      await replica.close();
    }
  });

  test("3. Atomic runAtomicOutboxTx rolls back all tables on throw and commits multi-table updates atomically", async () => {
    const env = createTestIdbEnv();
    const outbox = new DexieOutboxStore("ns_atomic_tx", env);

    try {
      const mutA = makeMutation("A", 1);
      const mutB = makeMutation("B", 2, { derivedFromMutationId: "mut_A" });
      await outbox.enqueue(mutA);
      await outbox.enqueue(mutB);

      const dl = makeDeadLetter("X", 9);
      const review: AutoMergeReviewRecord = {
        id: "rev_1",
        documentId: asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G0001"),
        baseVersion: 1,
        mergedVersion: 3,
        baseContentMarkdown: "base",
        mergedContentMarkdown: "merged",
        orphanedCommentIds: [asEntityCommentId("cmt_1")],
        mergedAt: "2026-12-07T01:00:00.000Z",
        dismissed: false,
      };

      let rollbackError: Error | null = null;
      try {
        await outbox.runAtomicOutboxTx(async (tx) => {
          await tx.deleteMutation(mutA.mutationId);
          await tx.putMutation({ ...mutB, status: "in_flight" });
          await tx.putDeadLetter(dl);
          await tx.putAlias("document", "doc_client_1", "doc_canonical_1");
          await tx.putMergeReview(review);
          throw new Error("Simulated crash mid-transaction");
        });
      } catch (err) {
        rollbackError = err instanceof Error ? err : new Error(String(err));
      }
      expect(rollbackError?.message).toBe("Simulated crash mid-transaction");

      expect(await outbox.getMutation(mutA.mutationId)).toEqual(mutA);
      expect((await outbox.getMutation(mutB.mutationId))?.status).toBe("pending");
      expect(await outbox.listDeadLetters()).toEqual([]);
      expect(await outbox.listAliases()).toEqual([]);
      expect(await outbox.listMergeReviews()).toEqual([]);

      await outbox.runAtomicOutboxTx(async (tx) => {
        const all = await tx.getAllMutations();
        expect(all.map((m) => m.mutationId)).toEqual(["mut_A", "mut_B"]);
        await tx.deleteMutation(mutA.mutationId);
        await tx.putMutation({ ...mutB, derivedFromMutationId: null, status: "pending" });
        await tx.putDeadLetter(dl);
        await tx.putAlias("document", "doc_client_1", "doc_canonical_1");
        await tx.putMergeReview(review);
      });

      expect(await outbox.getMutation(mutA.mutationId)).toBeNull();
      const updatedB = await outbox.getMutation(mutB.mutationId);
      expect(updatedB?.derivedFromMutationId).toBeNull();
      expect(await outbox.listDeadLetters()).toEqual([dl]);
      expect(await outbox.listAliases()).toEqual([
        {
          entityType: "document",
          clientEntityId: "doc_client_1",
          canonicalEntityId: "doc_canonical_1",
        },
      ]);
      expect(await outbox.listMergeReviews()).toEqual([review]);

      await outbox.dismissMergeReview("rev_1");
      const reviews = await outbox.listMergeReviews();
      expect(reviews[0]?.dismissed).toBe(true);

      // Concurrency check for nextClientSeq & listMutations filtering
      const seqs = await Promise.all([
        outbox.nextClientSeq(),
        outbox.nextClientSeq(),
        outbox.nextClientSeq(),
        outbox.nextClientSeq(),
      ]);
      expect(seqs).toEqual([1, 2, 3, 4]);
      expect(await outbox.getPendingCount()).toBe(1);
    } finally {
      await outbox.close();
    }
  });

  test("4. deleteByRoot cascades deletions across space and document subtrees", async () => {
    const env = createTestIdbEnv();
    const replica = new DexieReplicaStore("ns_delete_root", env);

    try {
      const spc1 = asSpaceId("spc_1");
      const spc2 = asSpaceId("spc_2");
      const doc1 = asDocumentId("doc_1");
      const doc2 = asDocumentId("doc_2");
      const doc3 = asDocumentId("doc_3");

      await replica.applyEntriesMonotonic([
        makeReplicaEntity("space", spc1, 1, null, {
          spaceId: spc1,
          scopeRootType: "space",
          scopeRootId: spc1,
        }),
        makeReplicaEntity("space", spc2, 2, null, {
          spaceId: spc2,
          scopeRootType: "space",
          scopeRootId: spc2,
        }),
        makeReplicaEntity("entity_property_schema", "eps_1", 3, null, {
          spaceId: spc1,
          scopeRootType: "space",
          scopeRootId: spc1,
        }),
        makeReplicaEntity("document", doc1, 4, 1, {
          spaceId: spc1,
          scopeRootType: "document",
          scopeRootId: doc1,
        }),
        makeReplicaEntity("outline_node", "nod_1", 5, null, {
          spaceId: spc1,
          scopeRootType: "document",
          scopeRootId: doc1,
        }),
        makeReplicaEntity("entity_comment", "cmt_parent_1", 6, null, {
          spaceId: spc1,
          scopeRootType: "document",
          scopeRootId: doc1,
          data: { id: "cmt_parent_1", targetType: "document", targetId: doc1, parentId: null },
        }),
        makeReplicaEntity("entity_comment", "cmt_reply_1", 7, null, {
          spaceId: spc1,
          scopeRootType: "document",
          scopeRootId: doc1,
          data: {
            id: "cmt_reply_1",
            targetType: "document",
            targetId: doc1,
            parentId: "cmt_parent_1",
          },
        }),
        makeReplicaEntity("document", doc2, 8, 1, {
          spaceId: spc1,
          scopeRootType: "document",
          scopeRootId: doc2,
        }),
        // Child whose spaceId is null, linked only via scopeRootType/scopeRootId
        makeReplicaEntity("entity_attachment", "eatt_doc2", 9, null, {
          spaceId: null,
          scopeRootType: "document",
          scopeRootId: doc2,
          data: { id: "eatt_doc2", entityType: "document", entityId: doc2 },
        }),
        makeReplicaEntity("document_artifact", "art_doc2", 10, null, {
          spaceId: spc1,
          scopeRootType: "document",
          scopeRootId: doc2,
        }),
        makeReplicaEntity("document", doc3, 11, 1, {
          spaceId: spc2,
          scopeRootType: "document",
          scopeRootId: doc3,
        }),
        makeReplicaEntity("outline_node", "nod_3", 12, null, {
          spaceId: spc2,
          scopeRootType: "document",
          scopeRootId: doc3,
        }),
      ]);

      const deletedDoc1 = await replica.deleteByRoot("document", doc1);
      expect(deletedDoc1).toBe(4);
      expect(await replica.getEntity("document", doc1)).toBeNull();
      expect(await replica.getEntity("outline_node", "nod_1")).toBeNull();
      expect(await replica.getEntity("entity_comment", "cmt_parent_1")).toBeNull();
      expect(await replica.getEntity("entity_comment", "cmt_reply_1")).toBeNull();
      expect(await replica.getEntity("document", doc2)).not.toBeNull();

      const deletedSpc1 = await replica.deleteByRoot("space", spc1);
      // spc1 + eps_1 + doc2 + eatt_doc2 + art_doc2 = 5
      expect(deletedSpc1).toBe(5);
      expect(await replica.getEntity("space", spc1)).toBeNull();
      expect(await replica.getEntity("entity_property_schema", "eps_1")).toBeNull();
      expect(await replica.getEntity("document", doc2)).toBeNull();
      expect(await replica.getEntity("entity_attachment", "eatt_doc2")).toBeNull();
      expect(await replica.getEntity("document_artifact", "art_doc2")).toBeNull();

      // Space 2 subtree remains untouched
      const remaining = await replica.listAllEntities();
      expect(remaining.map((r) => r.key).sort()).toEqual([
        "document:doc_3",
        "outline_node:nod_3",
        "space:spc_2",
      ]);
    } finally {
      await replica.close();
    }
  });

  test("4b. applyEntriesMonotonic tombstones cascade like Memory/SQLite replicas (no Web↔Mobile orphan divergence)", async () => {
    const env = createTestIdbEnv();
    const replica = new DexieReplicaStore("ns_tombstone_cascade", env);

    try {
      const doc = asDocumentId("doc_tombstone_1");
      const otherDoc = asDocumentId("doc_tombstone_2");
      const comment = asEntityCommentId("cmt_tombstone_1");

      await replica.applyEntriesMonotonic([
        makeReplicaEntity("document", doc, 10, 1, {
          scopeRootType: "document",
          scopeRootId: doc,
        }),
        makeReplicaEntity("outline_node", "nod_tomb_1", 11, null, {
          scopeRootType: "document",
          scopeRootId: doc,
        }),
        makeReplicaEntity("outline_node", "nod_tomb_2", 12, null, {
          scopeRootType: "document",
          scopeRootId: doc,
        }),
        makeReplicaEntity("entity_comment", comment, 13, null, {
          scopeRootType: "document",
          scopeRootId: doc,
          data: { id: comment, targetType: "document", targetId: doc, parentId: null },
        }),
        makeReplicaEntity("entity_comment", "cmt_reply_tomb_1", 14, null, {
          scopeRootType: "document",
          scopeRootId: doc,
          data: { id: "cmt_reply_tomb_1", targetType: "document", targetId: doc, parentId: comment },
        }),
        makeReplicaEntity("entity_attachment", "eatt_tomb_1", 15, null, {
          scopeRootType: "document",
          scopeRootId: doc,
          data: { id: "eatt_tomb_1", entityType: "document", entityId: doc },
        }),
        makeReplicaEntity("document_asset", "ast_tomb_1", 16, null, {
          scopeRootType: "document",
          scopeRootId: doc,
        }),
        makeReplicaEntity("document", otherDoc, 17, 1, {
          scopeRootType: "document",
          scopeRootId: otherDoc,
        }),
        makeReplicaEntity("outline_node", "nod_other", 18, null, {
          scopeRootType: "document",
          scopeRootId: otherDoc,
        }),
      ]);

      await replica.applyEntriesMonotonic([], [{ entityType: "document", entityId: doc }]);

      for (const [entityType, entityId] of [
        ["document", doc],
        ["outline_node", "nod_tomb_1"],
        ["outline_node", "nod_tomb_2"],
        ["entity_comment", comment],
        ["entity_comment", "cmt_reply_tomb_1"],
        ["entity_attachment", "eatt_tomb_1"],
        ["document_asset", "ast_tomb_1"],
      ] as const) {
        expect(await replica.getEntity(entityType, entityId)).toBeNull();
      }
      expect(await replica.getEntity("document", otherDoc)).not.toBeNull();
      expect(await replica.getEntity("outline_node", "nod_other")).not.toBeNull();

      // An entity_comment tombstone must also drop its reply comments (parity with MemoryReplicaStore).
      await replica.applyEntriesMonotonic([
        makeReplicaEntity("entity_comment", comment, 20, null, {
          scopeRootType: "document",
          scopeRootId: otherDoc,
          data: { id: comment, targetType: "document", targetId: otherDoc, parentId: null },
        }),
        makeReplicaEntity("entity_comment", "cmt_tomb_2", 21, null, {
          scopeRootType: "document",
          scopeRootId: otherDoc,
          data: { id: "cmt_tomb_2", targetType: "document", targetId: otherDoc, parentId: comment },
        }),
      ]);
      await replica.applyEntriesMonotonic(
        [],
        [{ entityType: "entity_comment", entityId: comment }],
      );
      expect(await replica.getEntity("entity_comment", comment)).toBeNull();
      expect(await replica.getEntity("entity_comment", "cmt_tomb_2")).toBeNull();
    } finally {
      await replica.close();
    }
  });

  test("5. computeLocalBucketChecksums matches computeSyncEntityChecksum parity and deterministic sorting", async () => {
    const env = createTestIdbEnv();
    const replica = new DexieReplicaStore("ns_checksums", env);

    try {
      const inputs: Array<{ readonly entityType: SyncEntityType; readonly entityId: string; readonly syncSeq: number }> = [
        { entityType: "document", entityId: "doc_alpha", syncSeq: 10 },
        { entityType: "document", entityId: "doc_beta", syncSeq: 15 },
        { entityType: "document", entityId: "doc_gamma", syncSeq: 22 },
        { entityType: "outline_node", entityId: "nod_1", syncSeq: 30 },
        { entityType: "space", entityId: "spc_1", syncSeq: 5 },
      ];

      await replica.applyEntriesMonotonic(
        inputs.map((item) => makeReplicaEntity(item.entityType, item.entityId, item.syncSeq, 1)),
      );

      const expectedMap = new Map<string, SyncChecksumBucket>();
      for (const item of inputs) {
        const { bucket, hashHi, hashLo } = computeSyncEntityChecksum(item.entityId, item.syncSeq);
        const k = `${item.entityType}:${bucket}`;
        const prev = expectedMap.get(k);
        if (prev) {
          expectedMap.set(k, {
            entityType: prev.entityType,
            bucket: prev.bucket,
            count: prev.count + 1,
            hashHiSum: prev.hashHiSum + hashHi,
            hashLoSum: prev.hashLoSum + hashLo,
          });
        } else {
          expectedMap.set(k, {
            entityType: item.entityType,
            bucket,
            count: 1,
            hashHiSum: hashHi,
            hashLoSum: hashLo,
          });
        }
      }
      const expectedAll = [...expectedMap.values()].sort((a, b) =>
        a.entityType < b.entityType ? -1 : a.entityType > b.entityType ? 1 : a.bucket - b.bucket,
      );

      const actualAll = await replica.computeLocalBucketChecksums();
      expect(actualAll).toEqual(expectedAll);

      const docsOnly = await replica.computeLocalBucketChecksums(["document"]);
      expect(docsOnly).toEqual(expectedAll.filter((b) => b.entityType === "document"));
    } finally {
      await replica.close();
    }
  });

  test("6. 50-entry diagnostic ring buffer retains latest 50 entries on overflow", async () => {
    const env = createTestIdbEnv();
    const outbox = new DexieOutboxStore("ns_diagnostics_ring", env);

    try {
      for (let i = 1; i <= 75; i += 1) {
        await outbox.appendDiagnostic({
          id: `diag_${i}`,
          timestamp: `2026-12-07T00:00:${String(i).padStart(2, "0")}.000Z`,
          level: i % 10 === 0 ? "error" : "info",
          phase: "pull",
          message: `event ${i}`,
          detail: { idx: i },
        });
      }

      const retained = await outbox.listDiagnostics();
      expect(retained).toHaveLength(50);
      expect(retained[0]?.id).toBe("diag_75");
      expect(retained[49]?.id).toBe("diag_26");
    } finally {
      await outbox.close();
    }
  });

  test("7. exportEscapeBundle serializes mutations, dead letters, and base64 blobs without Buffer", async () => {
    const env = createTestIdbEnv();
    const outbox = new DexieOutboxStore("ns_escape_bundle", env);

    try {
      const mut = makeMutation("esc1", 1);
      const dl = makeDeadLetter("esc2", 2);
      const smallBytes = new Uint8Array([0x00, 0x7f, 0x80, 0xff, 0x42]);
      const largeBytes = new Uint8Array(40 * 1024);
      for (let i = 0; i < largeBytes.length; i += 1) {
        largeBytes[i] = (i * 31) & 0xff;
      }

      await outbox.enqueue(mut);
      await outbox.putDeadLetter(dl);
      await outbox.putPendingBlob(makePendingBlob("sm", smallBytes));
      await outbox.putPendingBlob(makePendingBlob("lg", largeBytes));

      const bundle = await outbox.exportEscapeBundle();
      expect(bundle.namespace).toBe("ns_escape_bundle");
      expect(bundle.mutations).toEqual([mut]);
      expect(bundle.deadLetters).toEqual([dl]);
      expect(bundle.pendingBlobs).toHaveLength(2);

      const smallOut = bundle.pendingBlobs.find((b) => b.filename === "file_sm.bin");
      const largeOut = bundle.pendingBlobs.find((b) => b.filename === "file_lg.bin");
      expect(smallOut).toBeDefined();
      expect(largeOut).toBeDefined();
      expect(base64ToUint8Array(smallOut!.base64)).toEqual(smallBytes);
      expect(base64ToUint8Array(largeOut!.base64)).toEqual(largeBytes);
    } finally {
      await outbox.close();
    }
  });

  test("8. QuotaExceededError detection and 3-level degradation preserves pinned docs and outbox", async () => {
    const env = createTestIdbEnv();
    const ns = "ns_quota";
    const outbox = new DexieOutboxStore(ns, env);
    const replica = new DexieReplicaStore(ns, env);

    try {
      const domQuota = new DOMException("Quota exceeded", "QuotaExceededError");
      const ffQuota = new DOMException("Quota reached", "NS_ERROR_DOM_QUOTA_REACHED");
      const wrappedQuota = { name: "AbortError", inner: domQuota };
      const unknownCorruption = new DOMException("SQLite I/O error", "UnknownError");

      expect(isQuotaExceededError(domQuota)).toBe(true);
      expect(isQuotaExceededError(ffQuota)).toBe(true);
      expect(isQuotaExceededError(wrappedQuota)).toBe(true);
      expect(isQuotaExceededError(unknownCorruption)).toBe(false);

      expect(isReplicaCorruptionError(unknownCorruption)).toBe(true);
      expect(isReplicaCorruptionError(wrappedQuota)).toBe(false);

      const outboxMut = makeMutation("q_out", 1);
      await outbox.enqueue(outboxMut);
      await replica.saveSearchIndexChunks("gen_q", 1, ["c1", "c2"]);

      const pinnedId = asDocumentId("doc_pinned_oldest");
      await replica.applyEntriesMonotonic([
        makeReplicaEntity("document", pinnedId, 1, 1, {
          scopeRootType: "document",
          scopeRootId: pinnedId,
          updatedAt: "2026-01-01T00:00:00.000Z",
          data: { pinned: true },
        }),
      ]);

      for (let i = 1; i <= 5; i += 1) {
        const docId = asDocumentId(`doc_cold_${i}`);
        await replica.applyEntriesMonotonic([
          makeReplicaEntity("document", docId, i + 1, 1, {
            scopeRootType: "document",
            scopeRootId: docId,
            updatedAt: `2026-12-0${i}T00:00:00.000Z`,
            data: { pinned: false },
          }),
          makeReplicaEntity("outline_node", `nod_cold_${i}`, i + 10, null, {
            scopeRootType: "document",
            scopeRootId: docId,
          }),
        ]);
      }

      // Level 1: clears search chunks + attachment cache, keeps docs intact
      let attachmentCacheCleared = false;
      const lvl1 = await runQuotaDegradationChain({
        replicaStore: replica,
        clearAttachmentCache: () => {
          attachmentCacheCleared = true;
          return Promise.resolve(true);
        },
        maxWarmDocs: 2,
      });
      expect(lvl1).toBe(1);
      expect(attachmentCacheCleared).toBe(true);
      expect(await replica.loadSearchIndexChunks()).toBeNull();
      expect(await replica.listEntities("document")).toHaveLength(6);

      // Level 2: trims oldest cold docs beyond maxWarmDocs=2 while keeping pinned & newest 2 cold
      const lvl2 = await runQuotaDegradationChain({
        replicaStore: replica,
        clearAttachmentCache: () => Promise.resolve(false),
        maxWarmDocs: 2,
      });
      expect(lvl2).toBe(2);

      const remainingDocs = await replica.listEntities("document");
      const remainingDocIds = remainingDocs.map((d) => d.entityId).sort();
      expect(remainingDocIds).toEqual([pinnedId, "doc_cold_4", "doc_cold_5"].sort());
      // Children of evicted cold doc_cold_1 were also cascaded
      expect(await replica.getEntity("outline_node", "nod_cold_1")).toBeNull();
      expect(await replica.getEntity("outline_node", "nod_cold_5")).not.toBeNull();

      // Level 3: nothing left to trim -> signals degraded read-only replica mode
      const lvl3 = await runQuotaDegradationChain({
        replicaStore: replica,
        maxWarmDocs: 2,
      });
      expect(lvl3).toBe(3);

      // Outbox remained completely untouched across all 3 levels
      expect(await outbox.getMutation(outboxMut.mutationId)).toEqual(outboxMut);
    } finally {
      await outbox.close();
      await replica.close();
    }
  });

  test("9. WebLocksLeaderElector handles two-tab handoff, BroadcastChannel sync_poke, bfcache, and fallback", async () => {
    const locks = new FakeWebLockManager();
    const channelFactory = createFakeBroadcastHub();
    const tab1Lifecycle = new FakeLifecycleTarget();
    const tab2Lifecycle = new FakeLifecycleTarget();

    const tab1LeaderChanges: boolean[] = [];
    const tab2LeaderChanges: boolean[] = [];
    const tab1Messages: LeaderElectionEvent[] = [];
    const tab2Messages: LeaderElectionEvent[] = [];

    let tab2HiddenCount = 0;
    let tab2RestoredCount = 0;

    const tab1 = new WebLocksLeaderElector({
      namespace: "ns_leader",
      locks,
      broadcastChannelFactory: channelFactory,
      lifecycleTarget: tab1Lifecycle,
    });
    const tab2 = new WebLocksLeaderElector({
      namespace: "ns_leader",
      locks,
      broadcastChannelFactory: channelFactory,
      lifecycleTarget: tab2Lifecycle,
      onPageHide: () => {
        tab2HiddenCount += 1;
      },
      onPageShowPersisted: () => {
        tab2RestoredCount += 1;
      },
    });

    await tab1.start(
      (isLeader) => tab1LeaderChanges.push(isLeader),
      (evt) => tab1Messages.push(evt),
    );
    await tab2.start(
      (isLeader) => tab2LeaderChanges.push(isLeader),
      (evt) => tab2Messages.push(evt),
    );

    expect(tab1.isLeader).toBe(true);
    expect(tab2.isLeader).toBe(false);

    // BroadcastChannel delivers sync_poke to peer tab only (no self-echo)
    tab1.broadcast({ type: "sync_poke", sourceClientId: "cli_1" });
    expect(tab2Messages).toEqual([{ type: "sync_poke", sourceClientId: "cli_1" }]);
    expect(tab1Messages).toEqual([]);

    // Releasing Tab 1 hands leadership over to queued Tab 2
    await tab1.release();
    await Promise.resolve();
    await Promise.resolve();
    expect(tab1.isLeader).toBe(false);
    expect(tab2.isLeader).toBe(true);
    expect(tab2LeaderChanges).toEqual([true]);

    // bfcache pagehide releases Tab 2's Web Lock, broadcasts db_closing, and invokes onPageHide
    const tab3 = new WebLocksLeaderElector({
      namespace: "ns_leader",
      locks,
      broadcastChannelFactory: channelFactory,
      lifecycleTarget: new FakeLifecycleTarget(),
    });
    const tab3Messages: LeaderElectionEvent[] = [];
    await tab3.start(
      () => undefined,
      (evt) => tab3Messages.push(evt),
    );
    expect(tab3.isLeader).toBe(false);

    tab2Lifecycle.dispatch("pagehide", { persisted: true });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(tab2HiddenCount).toBe(1);
    expect(tab2.isLeader).toBe(false);
    expect(tab3Messages.some((m) => m.type === "db_closing")).toBe(true);
    expect(tab3.isLeader).toBe(true);

    // Non-persisted pageshow is ignored
    tab2Lifecycle.dispatch("pageshow", { persisted: false });
    await Promise.resolve();
    expect(tab2RestoredCount).toBe(0);

    // Tab 3 releases, then Tab 2 wakes from bfcache (pageshow persisted=true) and re-acquires leadership
    await tab3.release();
    tab2Lifecycle.dispatch("pageshow", { persisted: true });
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();

    expect(tab2RestoredCount).toBe(1);
    expect(tab2.isLeader).toBe(true);
    await tab2.release();
    expect(tab2Lifecycle.listenerCount("pagehide")).toBe(0);
    expect(tab2Lifecycle.listenerCount("pageshow")).toBe(0);

    // Single-tab fallback when navigator.locks is unavailable
    const fallbackElector = new WebLocksLeaderElector({
      namespace: "ns_fallback",
      locks: null,
      broadcastChannelFactory: null,
      lifecycleTarget: null,
    });
    const fallbackEvents: boolean[] = [];
    await fallbackElector.start((v) => fallbackEvents.push(v));
    expect(fallbackElector.isLeader).toBe(true);
    expect(fallbackEvents).toEqual([true]);
    await fallbackElector.release();
    expect(fallbackElector.isLeader).toBe(false);
  });

  test("10. SyncNamespaceRegistry cold-boot persistence & migrateOutboxBetweenNamespaces", async () => {
    const storage = createMemoryStorage();
    const registry = new SyncNamespaceRegistry({ storage });

    const wsId = asWorkspaceId("ws_default");
    const nsOld = resolveSyncNamespace({
      serverInstanceId: "srv_prod_1",
      serverOrigin: "https://old.inkade.local",
      workspaceId: wsId,
      principalId: "usr_alice",
    });
    const nsNew = resolveSyncNamespace({
      serverInstanceId: "srv_prod_1",
      serverOrigin: "https://new.inkade.local",
      workspaceId: wsId,
      principalId: "usr_alice",
    });
    // Same serverInstanceId yields deterministic namespace; test distinct namespaces for domain/origin fallback
    expect(nsOld).toBe(nsNew);

    const originOld = resolveSyncNamespace({
      serverOrigin: "https://old.inkade.local",
      workspaceId: wsId,
      principalId: "usr_alice",
    });
    const originNew = resolveSyncNamespace({
      serverOrigin: "https://new.inkade.local",
      workspaceId: wsId,
      principalId: "usr_alice",
    });
    expect(originOld).not.toBe(originNew);

    const metaOld: SyncNamespaceMeta = {
      namespace: originOld,
      serverInstanceId: "srv_prod_1",
      serverOrigin: "https://old.inkade.local",
      workspaceId: wsId,
      principalId: "usr_alice",
      updatedAt: "2026-12-07T00:00:00.000Z",
    };
    const metaNew: SyncNamespaceMeta = {
      namespace: originNew,
      serverInstanceId: "srv_prod_1",
      serverOrigin: "https://new.inkade.local",
      workspaceId: wsId,
      principalId: "usr_alice",
      updatedAt: "2026-12-07T01:00:00.000Z",
    };

    registry.setActiveNamespace(metaOld);
    registry.setActiveNamespace(metaNew);

    // 0ms cold boot from fresh SyncNamespaceRegistry reading same storage
    const coldRegistry = new SyncNamespaceRegistry({ storage });
    expect(coldRegistry.getLastActiveNamespace()).toEqual(metaNew);
    expect(coldRegistry.findNamespacesByServerInstanceId("srv_prod_1")).toHaveLength(2);

    coldRegistry.removeNamespace(originNew);
    expect(coldRegistry.getLastActiveNamespace()).toEqual(metaOld);

    // Migrate outbox from originOld -> originNew
    const env = createTestIdbEnv();
    const sourceOutbox = new DexieOutboxStore(originOld, env);
    const targetOutbox = new DexieOutboxStore(originNew, env);

    try {
      await targetOutbox.enqueue(makeMutation("existing", await targetOutbox.nextClientSeq()));

      await sourceOutbox.enqueue(makeMutation("m1", await sourceOutbox.nextClientSeq()));
      await sourceOutbox.enqueue(makeMutation("m2", await sourceOutbox.nextClientSeq()));
      await sourceOutbox.putDeadLetter(makeDeadLetter("d1", 1));
      const blobId: AttachmentId = asAttachmentId("att_01ARZ3NDEKTSV4RRFFQ69G9999");
      await sourceOutbox.putPendingBlob({
        ...makePendingBlob("mig", new Uint8Array([9, 8, 7])),
        attachmentId: blobId,
      });
      await sourceOutbox.putAlias("document", "doc_tmp", "doc_real");
      await sourceOutbox.appendDiagnostic({
        id: "diag_mig",
        timestamp: "2026-12-07T00:10:00.000Z",
        level: "info",
        phase: "storage",
        message: "before migrate",
      });

      const migrated = await migrateOutboxBetweenNamespaces(sourceOutbox, targetOutbox);
      expect(migrated).toEqual({ movedMutations: 2, movedDeadLetters: 1, movedBlobs: 1 });

      const targetMutations = await targetOutbox.listMutations();
      expect(targetMutations.map((m) => m.mutationId)).toEqual([
        "mut_existing",
        "mut_m1",
        "mut_m2",
      ]);
      expect(targetMutations.map((m) => m.clientSeq)).toEqual([1, 2, 3]);
      expect(await targetOutbox.listDeadLetters()).toHaveLength(1);
      expect((await targetOutbox.getPendingBlob(blobId))?.bytes).toEqual(new Uint8Array([9, 8, 7]));
      expect(await targetOutbox.listAliases()).toEqual([
        { entityType: "document", clientEntityId: "doc_tmp", canonicalEntityId: "doc_real" },
      ]);
      expect((await targetOutbox.listDiagnostics())[0]?.id).toBe("diag_mig");

      // Source was cleanly cleared after migration committed
      expect(await sourceOutbox.getPendingCount()).toBe(0);
      expect(await sourceOutbox.listDeadLetters()).toEqual([]);
      expect(await sourceOutbox.listPendingBlobs()).toEqual([]);
    } finally {
      await sourceOutbox.close();
      await targetOutbox.close();
    }
  });

  test("11. Outbox/Replica CRUD helpers, compound filters, corruption variants, and requestPersistentStorage", async () => {
    const env = createTestIdbEnv();
    const outbox = new DexieOutboxStore("ns_crud", env);
    const replica = new DexieReplicaStore("ns_crud", env);

    try {
      const m1 = makeMutation("c1", 5, { partitionKey: "doc:a", status: "pending" });
      const m2 = makeMutation("c2", 2, { partitionKey: "doc:a", status: "conflict" });
      const m3 = makeMutation("c3", 1, { partitionKey: "doc:b", status: "blocked_by_dependency" });
      await outbox.enqueue(m1);
      await outbox.enqueue(m2);
      await outbox.enqueue(m3);

      expect((await outbox.listMutations({ partitionKey: "doc:a" })).map((m) => m.mutationId)).toEqual([
        "mut_c2",
        "mut_c1",
      ]);
      expect(
        (await outbox.listMutations({ status: ["pending", "blocked_by_dependency"] })).map(
          (m) => m.mutationId,
        ),
      ).toEqual(["mut_c3", "mut_c1"]);

      const updated = await outbox.updateMutation(m1.mutationId, (prev) => ({
        ...prev,
        retryCount: prev.retryCount + 1,
      }));
      expect(updated?.retryCount).toBe(1);
      expect(await outbox.updateMutation("mut_missing", (prev) => prev)).toBeNull();

      const dl = makeDeadLetter("cdl", 1);
      await outbox.putDeadLetter(dl);
      await outbox.deleteDeadLetter(dl.mutationId);
      expect(await outbox.listDeadLetters()).toEqual([]);

      const blob = makePendingBlob("cblob", new Uint8Array([10, 20]));
      await outbox.putPendingBlob(blob);
      await outbox.updatePendingBlob(blob.attachmentId, { status: "uploading", orphanedAt: "2026-12-07T02:00:00.000Z" });
      expect((await outbox.getPendingBlob(blob.attachmentId))?.status).toBe("uploading");
      await outbox.deletePendingBlob(blob.attachmentId);
      expect(await outbox.listPendingBlobs()).toEqual([]);

      await outbox.clearAll();
      expect(await outbox.getPendingCount()).toBe(0);

      const spcA = asSpaceId("spc_a");
      const docA = asDocumentId("doc_a");
      await replica.applyEntriesMonotonic([
        makeReplicaEntity("outline_node", "nod_a1", 1, null, {
          spaceId: spcA,
          scopeRootType: "document",
          scopeRootId: docA,
        }),
        makeReplicaEntity("outline_node", "nod_b1", 2, null, {
          spaceId: asSpaceId("spc_b"),
          scopeRootType: "document",
          scopeRootId: asDocumentId("doc_b"),
        }),
      ]);
      expect((await replica.listEntities("outline_node", { spaceId: spcA })).map((e) => e.entityId)).toEqual(["nod_a1"]);
      expect(
        (await replica.listEntities("outline_node", { scopeRootType: "document", scopeRootId: docA })).map(
          (e) => e.entityId,
        ),
      ).toEqual(["nod_a1"]);
      await replica.deleteEntity("outline_node", "nod_a1");
      expect(await replica.getEntity("outline_node", "nod_a1")).toBeNull();
      await replica.clearAll();
      expect(await replica.listAllEntities()).toEqual([]);

      expect(isReplicaCorruptionError(new DOMException("corrupt", "DataError"))).toBe(true);
      expect(isReplicaCorruptionError(new DOMException("invalid", "InvalidStateError"))).toBe(true);
      expect(isReplicaCorruptionError(new DOMException("aborted", "AbortError"))).toBe(true);

      const storageStatus = await requestPersistentStorage();
      expect(typeof storageStatus.persisted).toBe("boolean");
    } finally {
      await outbox.close();
      await replica.close();
    }
  });
});
