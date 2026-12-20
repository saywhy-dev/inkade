import { describe, expect, spyOn, test } from "bun:test";
import { resolve } from "node:path";
import ts from "typescript";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  computeSyncEntityChecksum,
  computeSyncNamespaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  LEGACY_LOCAL_SYNC_STORAGE_VERSION,
  LOCAL_SYNC_STORAGE_VERSION,
  sha256Hex,
  SYNC_MAX_PROTOCOL_VERSION,
  SYNC_MIN_PROTOCOL_VERSION,
  type SyncChecksumsResponse,
  type SyncPullResponse,
  type SyncPushRequest,
  type SyncPushResponse,
} from "@inkade/core";
import {
  computeWorkerSafeSyncNamespaceId,
  resolveSyncNamespace,
} from "../browser/namespace-registry.ts";
import type {
  OutboxMutationRecord,
  ReplicaSyncMeta,
  StoredSyncEntity,
  SyncTransport,
} from "../types/index.ts";
import { AttachmentSyncManager } from "./attachment-gc.ts";
import { SyncEngine } from "./engine.ts";
import { MemoryOutboxStore } from "./memory-outbox-store.ts";
import { MemoryReplicaStore } from "./memory-replica-store.ts";
import { computeSyncNamespace } from "./namespace.ts";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const WS_ID = asWorkspaceId("ws_ver_boundary");
const SPC_ID = asSpaceId("spc_ver_boundary");
const DOC_ID = asDocumentId("doc_01ARZ3NDEKTSV4RRFFQ69G5VB1");
const ATT_ID = asAttachmentId("att_01ARZ3NDEKTSV4RRFFQ69G5VB2");

const BUCKET_1_LOCAL_FILES = [
  "packages/core/src/sync/deterministic-ids.ts",
  "packages/sync-engine/src/core/namespace.ts",
  "packages/sync-engine/src/browser/namespace-registry.ts",
  "packages/sync-engine/src/sqlite/replica-mappers.ts",
  "packages/sync-engine/src/core/memory-replica-store.ts",
  "packages/sync-engine/src/core/protocol-mismatch-guard.ts",
  "packages/sync-engine/src/core/engine-helpers.ts",
  "packages/sync-engine/src/core/engine-lifecycle.ts",
  "apps/mobile/src/storage/sync-sqlite-store.ts",
  "apps/mobile/src/api/offline-sync-controller.ts",
  "apps/web/src/lib/sync-runtime/env-and-namespace.ts",
  "apps/web/src/lib/sync-runtime/runtime-methods.ts",
] as const;

const WIRE_PROTOCOL_IDENTIFIERS = new Set<string>([
  "SYNC_MIN_PROTOCOL_VERSION",
  "SYNC_MAX_PROTOCOL_VERSION",
  "SYNC_SCHEMA_VERSION",
  "PROTOCOL_LITE_SYNC_PROTOCOL_VERSION",
]);

function collectReferencedIdentifiers(source: string, fileName: string): Set<string> {
  const sf = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const found = new Set<string>();
  const visit = (node: ts.Node): void => {
    if (ts.isIdentifier(node)) {
      found.add(node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return found;
}

function makeReadyMeta(overrides?: Partial<ReplicaSyncMeta>): ReplicaSyncMeta {
  return {
    key: "primary",
    syncEpoch: "ep_vb",
    lastSeq: 10,
    scopeHash: "scope_vb",
    bootstrapComplete: true,
    bootstrapPhase: "ready",
    bootstrapStartSeq: 10,
    bootstrapCursor: null,
    lastChecksumAt: 999_999,
    lastPullAt: 1000,
    lastPushAt: 1000,
    serverInstanceId: "srv_vb",
    protocolVersion: 3,
    workspaceSchemaVersion: 3,
    ...overrides,
  };
}

function makeSeedDoc(): StoredSyncEntity<Record<string, unknown>> {
  return {
    key: `document:${DOC_ID}`,
    entityType: "document",
    entityId: DOC_ID,
    spaceId: SPC_ID,
    scopeRootType: "document",
    scopeRootId: DOC_ID,
    syncSeq: 10,
    version: 1,
    updatedAt: "2026-12-20T00:00:00.000Z",
    data: {
      id: DOC_ID,
      spaceId: SPC_ID,
      title: "Preserved Doc",
      kind: "article",
      contentMarkdown: "Keep me intact",
    },
  };
}

function makeOutboxMutation(): OutboxMutationRecord {
  return {
    mutationId: "mut_vb_1",
    clientId: "cli_vb",
    clientSeq: 1,
    partitionKey: `doc:${DOC_ID}`,
    dependsOn: [],
    op: {
      op: "object.patch",
      entityType: "document",
      entityId: DOC_ID,
      expectedVersion: 1,
      patch: { title: "Pending edit" },
    },
    status: "pending",
    retryCount: 0,
    nextRetryAt: 0,
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedAt: "2026-12-20T00:00:00.000Z",
  };
}

async function seedPendingBlob(outbox: MemoryOutboxStore): Promise<void> {
  const bytes = new TextEncoder().encode("offline-attachment");
  await outbox.putPendingBlob({
    attachmentId: ATT_ID,
    documentId: DOC_ID,
    filename: "note.txt",
    mimeType: "text/plain",
    byteSize: bytes.byteLength,
    sha256: sha256Hex(bytes),
    bytes,
    status: "pending_upload",
    createdAt: "2026-12-20T00:00:00.000Z",
    orphanedAt: null,
  });
}

function makePullResponse(overrides?: Partial<SyncPullResponse>): SyncPullResponse {
  return {
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 3,
    serverInstanceId: "srv_vb",
    syncEpoch: "ep_vb",
    serverCurrentSeq: 10,
    scopeHash: "scope_vb",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 10,
    ...overrides,
  };
}

function makePushResponse(
  req: SyncPushRequest,
  overrides?: Partial<SyncPushResponse>,
): SyncPushResponse {
  return {
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    workspaceSchemaVersion: 3,
    syncEpoch: "ep_vb",
    serverCurrentSeq: 10,
    results: req.mutations.map((m) => ({
      mutationId: m.mutationId,
      status: "applied" as const,
      canonicalEntityId: DOC_ID,
      newVersion: 2,
      syncSeq: 11,
    })),
    ...overrides,
  };
}

function makeTransport(partial: {
  readonly push: SyncTransport["push"];
  readonly pull: SyncTransport["pull"];
  readonly checksums?: SyncTransport["checksums"];
}): SyncTransport {
  const unused = () => Promise.reject(new Error("unused in test"));
  return {
    push: partial.push,
    pull: partial.pull,
    checksums: partial.checksums ?? unused,
    uploadBlobChunk: unused,
    getOversizeEntity: unused,
    uploadAttachment: unused,
  };
}

describe("Red #8: Local vs Wire version isolation and parameterized namespace hashing", () => {
  test("Bucket 1 local production files have zero references to wire protocol constants", async () => {
    const violations: string[] = [];
    for (const relPath of BUCKET_1_LOCAL_FILES) {
      const content = await Bun.file(resolve(REPO_ROOT, relPath)).text();
      const identifiers = collectReferencedIdentifiers(content, relPath);
      for (const ident of WIRE_PROTOCOL_IDENTIFIERS) {
        if (identifiers.has(ident)) {
          violations.push(`${relPath}: references ${ident}`);
        }
      }
    }
    expect(violations).toEqual([]);
  });

  test("namespace helpers preserve exact 32-hex / 24-hex v3 formulas and distinguish storageVersion 3 vs 4", () => {
    expect(LOCAL_SYNC_STORAGE_VERSION).toBe(3);
    expect(LEGACY_LOCAL_SYNC_STORAGE_VERSION).toBe(3);

    const expected32V3 = sha256Hex(`https://notes.example.com|${WS_ID}|usr_1|v3`).slice(0, 32);
    const expected32V4 = sha256Hex(`https://notes.example.com|${WS_ID}|usr_1|v4`).slice(0, 32);
    const expected24V3 = sha256Hex(`3|srv_1|${WS_ID}|usr_1`).slice(0, 24);
    const expected24V4 = sha256Hex(`4|srv_1|${WS_ID}|usr_1`).slice(0, 24);

    expect(computeSyncNamespaceId("https://Notes.Example.com/", WS_ID, "usr_1")).toBe(expected32V3);
    expect(computeSyncNamespaceId("https://Notes.Example.com/", WS_ID, "usr_1", 3)).toBe(
      expected32V3,
    );
    expect(computeSyncNamespaceId("https://Notes.Example.com/", WS_ID, "usr_1", 4)).toBe(
      expected32V4,
    );
    expect(expected32V3).not.toBe(expected32V4);

    expect(computeWorkerSafeSyncNamespaceId("https://Notes.Example.com/", WS_ID, "usr_1")).toBe(
      expected32V3,
    );
    expect(computeWorkerSafeSyncNamespaceId("https://Notes.Example.com/", WS_ID, "usr_1", 4)).toBe(
      expected32V4,
    );

    expect(
      resolveSyncNamespace({
        serverOrigin: "https://Notes.Example.com/",
        serverInstanceId: null,
        workspaceId: WS_ID,
        principalId: "usr_1",
      }),
    ).toBe(expected32V3);
    expect(
      resolveSyncNamespace({
        serverOrigin: "https://Notes.Example.com/",
        serverInstanceId: null,
        workspaceId: WS_ID,
        principalId: "usr_1",
        storageVersion: 3,
      }),
    ).toBe(expected32V3);
    expect(
      resolveSyncNamespace({
        serverOrigin: "https://Notes.Example.com/",
        serverInstanceId: null,
        workspaceId: WS_ID,
        principalId: "usr_1",
        storageVersion: 4,
      }),
    ).toBe(expected32V4);

    expect(
      computeSyncNamespace({
        serverOrigin: "https://notes.example.com",
        serverInstanceId: "srv_1",
        workspaceId: WS_ID,
        principalId: "usr_1",
      }),
    ).toBe(expected24V3);
    expect(
      computeSyncNamespace({
        serverOrigin: "https://notes.example.com",
        serverInstanceId: "srv_1",
        workspaceId: WS_ID,
        principalId: "usr_1",
        storageVersion: 3,
      }),
    ).toBe(expected24V3);
    expect(
      computeSyncNamespace({
        serverOrigin: "https://notes.example.com",
        serverInstanceId: "srv_1",
        workspaceId: WS_ID,
        principalId: "usr_1",
        storageVersion: 4,
      }),
    ).toBe(expected24V4);
    expect(expected24V3).not.toBe(expected24V4);
  });
});

describe("Red #9: D5 fail-closed bidirectional protocol checks, workspace_schema_regression, and escape bundle drafts", () => {
  for (const badVersion of [SYNC_MIN_PROTOCOL_VERSION - 1, 99] as const) {
    test(`push blocks D5 fail-closed without wiping replica/outbox/blob on protocolVersion=${badVersion}`, async () => {
      const replica = new MemoryReplicaStore(`ns_vb_push_${badVersion}`);
      const outbox = new MemoryOutboxStore(`ns_vb_push_${badVersion}`);
      await replica.applyEntriesMonotonic([makeSeedDoc()], [], makeReadyMeta());
      await outbox.enqueue(makeOutboxMutation());
      await seedPendingBlob(outbox);
      let selfHealCalls = 0;
      const origReset = replica.selfHealReset.bind(replica);
      replica.selfHealReset = () => {
        selfHealCalls += 1;
        return origReset();
      };
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport({
          push: (req) => Promise.resolve(makePushResponse(req, { protocolVersion: badVersion })),
          pull: () => Promise.resolve(makePullResponse()),
        }),
        fallbackPullIntervalMs: 0,
      });
      await engine.start();
      await engine.syncNow();
      expect(selfHealCalls).toBe(0);
      expect(engine.getState().protocolMismatchBlocked).toBe(true);
      expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
      expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion).toBe(
        badVersion,
      );
      expect(await replica.getEntity("document", DOC_ID)).not.toBeNull();
      expect((await outbox.listMutations()).map((m) => [m.status, m.retryCount])).toEqual([
        ["pending", 0],
      ]);
      expect(await outbox.getPendingBlob(ATT_ID)).not.toBeNull();
      await engine.stop();
    });

    test(`pull blocks D5 fail-closed without wiping replica/outbox/blob on protocolVersion=${badVersion}`, async () => {
      const replica = new MemoryReplicaStore(`ns_vb_pull_${badVersion}`);
      const outbox = new MemoryOutboxStore(`ns_vb_pull_${badVersion}`);
      await replica.applyEntriesMonotonic([makeSeedDoc()], [], makeReadyMeta());
      await seedPendingBlob(outbox);
      let selfHealCalls = 0;
      const origReset = replica.selfHealReset.bind(replica);
      replica.selfHealReset = () => {
        selfHealCalls += 1;
        return origReset();
      };
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport({
          push: (req) => Promise.resolve(makePushResponse(req)),
          pull: () => Promise.resolve(makePullResponse({ protocolVersion: badVersion })),
        }),
        fallbackPullIntervalMs: 0,
      });
      await engine.start();
      await engine.syncNow();
      expect(selfHealCalls).toBe(0);
      expect(engine.getState().protocolMismatchBlocked).toBe(true);
      expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
      expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion).toBe(
        badVersion,
      );
      expect(await replica.getEntity("document", DOC_ID)).not.toBeNull();
      expect(await outbox.getPendingBlob(ATT_ID)).not.toBeNull();
      await engine.stop();
    });

    test(`checksum repair pull blocks D5 fail-closed without wiping replica on protocolVersion=${badVersion}`, async () => {
      const replica = new MemoryReplicaStore(`ns_vb_chk_${badVersion}`);
      const outbox = new MemoryOutboxStore(`ns_vb_chk_${badVersion}`);
      await replica.applyEntriesMonotonic(
        [makeSeedDoc()],
        [],
        makeReadyMeta({ lastChecksumAt: null }),
      );
      await seedPendingBlob(outbox);
      let selfHealCalls = 0;
      const origReset = replica.selfHealReset.bind(replica);
      replica.selfHealReset = () => {
        selfHealCalls += 1;
        return origReset();
      };
      const { bucket } = computeSyncEntityChecksum(DOC_ID, 10);
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport({
          push: (req) => Promise.resolve(makePushResponse(req)),
          pull: (req) => {
            if (req.bucketFilter) {
              return Promise.resolve(makePullResponse({ protocolVersion: badVersion }));
            }
            return Promise.resolve(makePullResponse());
          },
          checksums: () =>
            Promise.resolve({
              syncEpoch: "ep_vb",
              serverCurrentSeq: 10,
              stale: false,
              buckets: [
                { entityType: "document", bucket, count: 9, hashHiSum: 1, hashLoSum: 2 },
              ],
            } satisfies SyncChecksumsResponse),
        }),
        fallbackPullIntervalMs: 0,
        checksumCooldownMs: 0,
      });
      await engine.start();
      await engine.syncNow();
      expect(selfHealCalls).toBe(0);
      expect(engine.getState().protocolMismatchBlocked).toBe(true);
      expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
      expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion).toBe(
        badVersion,
      );
      expect(await replica.getEntity("document", DOC_ID)).not.toBeNull();
      expect(await outbox.getPendingBlob(ATT_ID)).not.toBeNull();
      await engine.stop();
    });

    for (const stage of ["hot", "full"] as const) {
      test(`bootstrap (${stage}) blocks D5 fail-closed on protocolVersion=${badVersion}`, async () => {
        const replica = new MemoryReplicaStore(`ns_vb_boot_${stage}_${badVersion}`);
        const outbox = new MemoryOutboxStore(`ns_vb_boot_${stage}_${badVersion}`);
        await outbox.enqueue(makeOutboxMutation());
        await seedPendingBlob(outbox);
        let selfHealCalls = 0;
        const origReset = replica.selfHealReset.bind(replica);
        replica.selfHealReset = () => {
          selfHealCalls += 1;
          return origReset();
        };
        const targetMode = stage === "hot" ? "bootstrap_hot" : "bootstrap_full";
        const engine = new SyncEngine({
          namespace: replica.namespace,
          replicaStore: replica,
          outboxStore: outbox,
          transport: makeTransport({
            push: () => Promise.reject(new Error("must not push when blocked")),
            pull: (req) =>
              Promise.resolve(
                makePullResponse({
                  protocolVersion: req.mode === targetMode ? badVersion : SYNC_MAX_PROTOCOL_VERSION,
                }),
              ),
          }),
          fallbackPullIntervalMs: 0,
        });
        await engine.start();
        await engine.syncNow();
        expect(selfHealCalls).toBe(0);
        expect(engine.getState().protocolMismatchBlocked).toBe(true);
        expect(engine.getState().blockedReason).toBe("protocol_version_mismatch");
        expect(engine.getState().protocolMismatch?.namespaces[0]?.detectedProtocolVersion).toBe(
          badVersion,
        );
        expect((await outbox.listMutations()).map((m) => [m.status, m.retryCount])).toEqual([
          ["pending", 0],
        ]);
        expect(await outbox.getPendingBlob(ATT_ID)).not.toBeNull();
        await engine.stop();
      });
    }
  }

  test("all 4 phases separate workspace_schema_regression from protocol_version_mismatch", async () => {
    for (const phase of [
      "bootstrap_hot",
      "bootstrap_full",
      "pull",
      "pull_cvr",
      "push",
      "checksum",
    ] as const) {
      const replica = new MemoryReplicaStore(`ns_vb_schema_${phase}`);
      const outbox = new MemoryOutboxStore(`ns_vb_schema_${phase}`);
      if (phase === "bootstrap_hot" || phase === "bootstrap_full") {
        await replica.putMeta(
          makeReadyMeta({
            bootstrapComplete: false,
            bootstrapPhase: phase === "bootstrap_hot" ? "hot" : "full",
            workspaceSchemaVersion: 3,
          }),
        );
      } else {
        await replica.applyEntriesMonotonic(
          [makeSeedDoc()],
          [],
          makeReadyMeta({
            workspaceSchemaVersion: 3,
            lastChecksumAt: phase === "checksum" ? null : 999_999,
          }),
        );
      }
      if (phase === "push") {
        await outbox.enqueue(makeOutboxMutation());
      }
      let selfHealCalls = 0;
      const origReset = replica.selfHealReset.bind(replica);
      replica.selfHealReset = () => {
        selfHealCalls += 1;
        return origReset();
      };
      const { bucket } = computeSyncEntityChecksum(DOC_ID, 10);
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        transport: makeTransport({
          push: (req) =>
            Promise.resolve(
              makePushResponse(req, {
                workspaceSchemaVersion: phase === "push" ? 2 : 3,
              }),
            ),
          pull: (req) => {
            if (phase === "pull_cvr" && req.mode === "delta") {
              return Promise.resolve(makePullResponse({ scopeHash: "scope_changed" }));
            }
            const shouldRegress =
              (phase === "bootstrap_hot" && req.mode === "bootstrap_hot") ||
              (phase === "bootstrap_full" && req.mode === "bootstrap_full") ||
              (phase === "pull" && req.mode === "delta") ||
              (phase === "pull_cvr" && req.mode === "cvr_reconcile") ||
              (phase === "checksum" && req.bucketFilter !== undefined);
            return Promise.resolve(
              makePullResponse({
                workspaceSchemaVersion: shouldRegress ? 2 : 3,
              }),
            );
          },
          checksums: () =>
            Promise.resolve({
              syncEpoch: "ep_vb",
              serverCurrentSeq: 10,
              stale: false,
              buckets: [
                { entityType: "document", bucket, count: 9, hashHiSum: 1, hashLoSum: 2 },
              ],
            } satisfies SyncChecksumsResponse),
        }),
        fallbackPullIntervalMs: 0,
        checksumCooldownMs: 0,
      });
      await engine.start();
      await engine.syncNow();
      expect(selfHealCalls, phase).toBe(0);
      const state = engine.getState();
      expect(state.protocolMismatchBlocked, phase).toBe(true);
      expect(state.blockedReason, phase).toBe("workspace_schema_regression");
      expect(state.protocolMismatch?.expectedProtocolVersion, phase).toBeNull();
      expect(state.protocolMismatch?.expectedWorkspaceSchemaVersion, phase).toBe(3);
      expect(state.protocolMismatch?.actualWorkspaceSchemaVersion, phase).toBe(2);
      expect((await replica.getMeta())?.workspaceSchemaVersion, phase).toBe(3);
      if (phase === "push") {
        expect((await outbox.listMutations()).map((m) => [m.status, m.retryCount])).toEqual([
          ["pending", 0],
        ]);
      }
      await engine.stop();
    }
  });

  test("exportEscapeBundle includes un-flushed in-memory pendingLocalDrafts while blocked without clearing or writing DB", async () => {
    const replica = new MemoryReplicaStore("ns_vb_escape_draft");
    const outbox = new MemoryOutboxStore("ns_vb_escape_draft");
    await replica.applyEntriesMonotonic([makeSeedDoc()], [], makeReadyMeta());
    let engineRef: SyncEngine | null = null;
    const engine = new SyncEngine({
      namespace: replica.namespace,
      replicaStore: replica,
      outboxStore: outbox,
      localDebounceMs: 60_000,
      fallbackPullIntervalMs: 0,
      transport: makeTransport({
        push: (req) => Promise.resolve(makePushResponse(req)),
        pull: () => {
          // User types in the editor while the pull request is in flight, right before
          // the server responds with an incompatible protocol version and blocks D5.
          engineRef?.enqueueDraftContent({
            documentId: DOC_ID,
            baseVersion: 1,
            baseContentSha256: "b".repeat(64),
            contentMarkdown: "Unsaved memory draft preserved on D5 block",
          });
          return Promise.resolve(makePullResponse({ protocolVersion: 2 }));
        },
      }),
    });
    engineRef = engine;
    await engine.start();
    await engine.syncNow();
    expect(engine.getState().protocolMismatchBlocked).toBe(true);
    expect(await outbox.listMutations()).toHaveLength(0);

    const bundle1 = await engine.exportEscapeBundle();
    const bundle2 = await engine.exportEscapeBundle();
    expect(await outbox.listMutations()).toHaveLength(0);

    const found1 = bundle1.mutations.find(
      (m) => m.op.op === "prose.patch" && m.op.documentId === DOC_ID,
    );
    const found2 = bundle2.mutations.find(
      (m) => m.op.op === "prose.patch" && m.op.documentId === DOC_ID,
    );
    expect(found1?.op.op).toBe("prose.patch");
    if (found1?.op.op === "prose.patch") {
      expect(found1.op.contentMarkdown).toBe("Unsaved memory draft preserved on D5 block");
    }
    expect(found2?.op.op).toBe("prose.patch");
    await engine.stop();
  });

  test("checksum D5 block stops cycle before orphan blob GC and preserves state.lastError", async () => {
    const replica = new MemoryReplicaStore("ns_vb_checksum_d5_gc");
    const outbox = new MemoryOutboxStore("ns_vb_checksum_d5_gc");
    await replica.applyEntriesMonotonic(
      [makeSeedDoc()],
      [],
      makeReadyMeta({ lastChecksumAt: null, workspaceSchemaVersion: 3 }),
    );
    await seedPendingBlob(outbox);

    const { bucket } = computeSyncEntityChecksum(DOC_ID, 10);
    const engine = new SyncEngine({
      namespace: replica.namespace,
      replicaStore: replica,
      outboxStore: outbox,
      transport: makeTransport({
        push: (req) => Promise.resolve(makePushResponse(req)),
        pull: (req) =>
          Promise.resolve(
            makePullResponse({
              protocolVersion: req.bucketFilter !== undefined ? 2 : SYNC_MAX_PROTOCOL_VERSION,
              workspaceSchemaVersion: 3,
            }),
          ),
        checksums: () =>
          Promise.resolve({
            syncEpoch: "ep_vb",
            serverCurrentSeq: 10,
            stale: false,
            buckets: [{ entityType: "document", bucket, count: 9, hashHiSum: 1, hashLoSum: 2 }],
          } satisfies SyncChecksumsResponse),
      }),
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 0,
    });

    const gcSpy = spyOn(AttachmentSyncManager.prototype, "runOrphanBlobGc");
    try {
      await engine.start();
      await engine.syncNow();
      const state = engine.getState();
      expect(state.protocolMismatchBlocked).toBe(true);
      expect(state.blockedReason).toBe("protocol_version_mismatch");
      expect(gcSpy).not.toHaveBeenCalled();
      expect(state.lastError).toBeTruthy();
      expect(await outbox.getPendingBlob(ATT_ID)).not.toBeNull();
    } finally {
      gcSpy.mockRestore();
      await engine.stop();
    }
  });

  test("verifyAndRepairReplica aborts with PROTOCOL_MISMATCH_BLOCKED on push, pull, checksum, and stale-retry D5 blocks", async () => {
    for (const scenario of ["push", "pull", "checksum_pull", "stale_retry_pull"] as const) {
      const replica = new MemoryReplicaStore(`ns_vb_verify_${scenario}`);
      const outbox = new MemoryOutboxStore(`ns_vb_verify_${scenario}`);
      await replica.applyEntriesMonotonic(
        [makeSeedDoc()],
        [],
        makeReadyMeta({ lastChecksumAt: null, workspaceSchemaVersion: 3 }),
      );
      if (scenario === "push" || scenario === "pull") {
        await outbox.enqueue(makeOutboxMutation());
        await seedPendingBlob(outbox);
      }
      const { bucket } = computeSyncEntityChecksum(DOC_ID, 10);
      let checksumCalls = 0;
      const uploadSpy = spyOn(AttachmentSyncManager.prototype, "flushPendingBlobs");
      const engine = new SyncEngine({
        namespace: replica.namespace,
        replicaStore: replica,
        outboxStore: outbox,
        fallbackPullIntervalMs: 0,
        checksumCooldownMs: 0,
        transport: makeTransport({
          push: (req) =>
            Promise.resolve(
              makePushResponse(req, {
                protocolVersion: scenario === "push" ? 2 : SYNC_MAX_PROTOCOL_VERSION,
                workspaceSchemaVersion: 3,
              }),
            ),
          pull: (req) => {
            const block =
              (scenario === "pull" && req.mode === "delta" && req.bucketFilter === undefined) ||
              (scenario === "checksum_pull" && req.bucketFilter !== undefined) ||
              (scenario === "stale_retry_pull" &&
                req.mode === "delta" &&
                req.bucketFilter === undefined);
            return Promise.resolve(
              makePullResponse({
                protocolVersion: block ? 2 : SYNC_MAX_PROTOCOL_VERSION,
                workspaceSchemaVersion: 3,
              }),
            );
          },
          checksums: () => {
            checksumCalls += 1;
            return Promise.resolve({
              syncEpoch: "ep_vb",
              serverCurrentSeq: 10,
              stale: scenario === "stale_retry_pull",
              buckets: [{ entityType: "document", bucket, count: 9, hashHiSum: 1, hashLoSum: 2 }],
            } satisfies SyncChecksumsResponse);
          },
        }),
      });
      await engine.start();
      try {
        let caught: unknown = null;
        try {
          await engine.verifyAndRepairReplica();
        } catch (err) {
          caught = err;
        }
        expect(caught, scenario).toBeInstanceOf(Error);
        expect((caught as { readonly code?: string }).code, scenario).toBe(
          "PROTOCOL_MISMATCH_BLOCKED",
        );
        expect(engine.getState().protocolMismatchBlocked, scenario).toBe(true);
        if (scenario === "push") {
          expect(uploadSpy, scenario).not.toHaveBeenCalled();
          expect(checksumCalls, scenario).toBe(0);
        } else if (scenario === "pull") {
          expect(checksumCalls, scenario).toBe(0);
        } else if (scenario === "stale_retry_pull") {
          expect(checksumCalls, scenario).toBe(1);
        }
      } finally {
        uploadSpy.mockRestore();
        await engine.stop();
      }
    }
  });
});
