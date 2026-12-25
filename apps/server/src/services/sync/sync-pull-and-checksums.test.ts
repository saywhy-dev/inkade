import { afterEach, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asDocumentId,
  asEntityCommentId,
  asEventId,
  asLinkId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asUserId,
  asWorkspaceId,
  computeScopeHash,
  computeSyncEntityChecksum,
  ENTITY_REGISTRY,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  SYNC_OVERSIZE_ENTITY_BYTES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type InkadeEvent,
  type Space,
  type SyncEntityType,
  type TokenScope,
} from "@inkade/core";
import {
  createInkadeDbKernel,
  createSqliteDatabase,
  DEFAULT_SPACE_IDS,
  seedDefaultWorkspace,
  type InkadeDbKernel,
  type SqliteDatabaseBundle,
  type SyncAuditStore,
} from "@inkade/db";
import { isEventVisibleToScope, SseHub } from "../../realtime/sse-hub.ts";
import { expectInkadeError, makeOwnerPrincipal, makeScopedPrincipal } from "../../test/harness.ts";
import type { Principal } from "../../types.ts";
import { cvrPutTierRank, redactPullEntityData } from "./pull/scope.ts";
import { SyncChecksumsService } from "./sync-checksums-service.ts";
import { SyncPullService } from "./sync-pull-service.ts";

interface TestDbCtx {
  readonly bundle: SqliteDatabaseBundle;
  readonly kernel: InkadeDbKernel;
  readonly owner: Principal;
  readonly wsId: Principal["workspaceId"];
  readonly pullService: SyncPullService;
  readonly checksumsService: SyncChecksumsService;
  setNow(ms: number): void;
}

const openBundles: SqliteDatabaseBundle[] = [];

afterEach(() => {
  while (openBundles.length > 0) {
    openBundles.pop()?.sqlite.close();
  }
});

async function setupSyncCtx(options?: {
  readonly cooldownMs?: number | undefined;
  readonly maxConcurrent?: number | undefined;
  readonly syncAuditOverride?: SyncAuditStore | undefined;
}): Promise<TestDbCtx> {
  const bundle = createSqliteDatabase(":memory:");
  openBundles.push(bundle);
  const kernel = createInkadeDbKernel(bundle.sqlite, bundle.db);
  const seeded = await seedDefaultWorkspace(kernel);
  const owner = makeOwnerPrincipal({
    workspaceId: seeded.workspace.id,
    userId: seeded.workspace.ownerUserId,
  });
  let currentNow = 1_700_000_000_000;
  const scopedKernel = options?.syncAuditOverride
    ? { ...kernel, syncAudit: options.syncAuditOverride }
    : kernel;
  const pullService = new SyncPullService({
    kernel: scopedKernel,
    getServerInstanceId: () => "srv_test_instance_01",
  });
  const checksumsService = new SyncChecksumsService({
    kernel: scopedKernel,
    cooldownMs: options?.cooldownMs,
    maxConcurrent: options?.maxConcurrent,
    now: () => currentNow,
  });
  return {
    bundle,
    kernel,
    owner,
    wsId: seeded.workspace.id,
    pullService,
    checksumsService,
    setNow: (ms: number) => {
      currentNow = ms;
    },
  };
}

describe("SyncPullService, SyncChecksumsService & SseHub sync.poke", () => {
  test("rejects incompatible protocol versions with PROTOCOL_VERSION_MISMATCH and negotiates intersecting range", async () => {
    const ctx = await setupSyncCtx();

    await expectInkadeError(
      ctx.pullService.pull(ctx.owner, {
        clientId: "cli_proto",
        minProtocolVersion: 1,
        maxProtocolVersion: 1,
        mode: "delta",
        lastSyncSeq: 0,
      }),
      { code: "PROTOCOL_VERSION_MISMATCH", status: 400 },
    );

    await expectInkadeError(
      ctx.pullService.pull(ctx.owner, {
        clientId: "cli_proto",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION + 1,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION + 2,
        mode: "delta",
        lastSyncSeq: 0,
      }),
      { code: "PROTOCOL_VERSION_MISMATCH", status: 400 },
    );

    await expectInkadeError(
      ctx.pullService.pull(ctx.owner, {
        clientId: "cli_proto",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION - 1,
        mode: "delta",
        lastSyncSeq: 0,
      }),
      { code: "VALIDATION_ERROR", status: 400 },
    );

    const ok = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_proto",
      minProtocolVersion: 1,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: 0,
    });
    expect(ok.protocolVersion).toBe(SYNC_WIRE_PROTOCOL_VERSION);
    expect(ok.workspaceSchemaVersion).toBeGreaterThanOrEqual(1);
    expect(ok.entityTypeManifestHash).toBe(ENTITY_TYPE_MANIFEST_HASH);
    expect(ok.serverInstanceId).toBe("srv_test_instance_01");
    expect(ok.scopeHash).toBe(computeScopeHash(ctx.owner.scope));
  });

  test("Two-Stage Bootstrap locks bootstrapStartSeq so concurrent writes during pagination are never lost", async () => {
    const ctx = await setupSyncCtx();
    const docs = await ctx.kernel.tx.runInTx(async () => {
      const created = [];
      for (let i = 0; i < 6; i += 1) {
        created.push(
          await ctx.kernel.proseTree.createDocument(ctx.wsId, {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: `Bootstrap Doc ${i}`,
            contentMarkdown: `Body content for bootstrap item ${i} ${"x".repeat(400)}`,
          }),
        );
      }
      return created;
    });

    // Page 1 locks bootstrapStartSeq before any concurrent mutation
    const page1 = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_boot",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
      maxBytes: 1200,
    });
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();
    expect(page1.entries.length).toBeGreaterThanOrEqual(1);
    expect(page1.bootstrapStartSeq).toBeDefined();
    const lockedStartSeq = page1.bootstrapStartSeq!;

    // Verify cursor decodes cleanly and contains expected bootstrap metadata
    const decodedCursor = JSON.parse(
      Buffer.from(page1.nextCursor!, "base64url").toString("utf8"),
    ) as { kind: string; mode: string; snapshotSeq: number; syncEpoch: string; offset: number };
    expect(decodedCursor.kind).toBe("bootstrap");
    expect(decodedCursor.mode).toBe("bootstrap_full");
    expect(decodedCursor.snapshotSeq).toBe(lockedStartSeq);
    expect(decodedCursor.syncEpoch).toBe(page1.syncEpoch);
    expect(decodedCursor.offset).toBeGreaterThan(0);

    // Concurrent writes occur AFTER Page 1 locked bootstrapStartSeq:
    // 1) Mutate the first document (moving its sync_seq > lockedStartSeq)
    // 2) Create a brand-new document (sync_seq > lockedStartSeq)
    const firstDoc = docs[0]!;
    await ctx.kernel.proseTree.updateDocument(ctx.wsId, firstDoc.id, {
      contentMarkdown: "Concurrent edit during bootstrap pagination",
    });
    const concurrentDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Concurrent New Doc",
      contentMarkdown: "Created while Page 1 was in flight",
    });

    // Finish remaining bootstrap_full pages
    const bootstrappedEntities = [...page1.entries];
    let cursor = page1.nextCursor;
    let finalBootstrapPage = page1;
    while (cursor !== null) {
      finalBootstrapPage = await ctx.pullService.pull(ctx.owner, {
        clientId: "cli_boot",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
        cursor,
        maxBytes: 1200,
      });
      expect(finalBootstrapPage.entries.length).toBeGreaterThanOrEqual(1);
      bootstrappedEntities.push(...finalBootstrapPage.entries);
      cursor = finalBootstrapPage.nextCursor;
    }

    expect(finalBootstrapPage.hasMore).toBe(false);
    expect(finalBootstrapPage.bootstrapStartSeq).toBe(lockedStartSeq);
    // Final appliedSeq MUST stay at lockedStartSeq, NOT jump to serverCurrentSeq!
    expect(finalBootstrapPage.appliedSeq).toBe(lockedStartSeq);
    expect(finalBootstrapPage.serverCurrentSeq).toBeGreaterThan(lockedStartSeq);

    // Every pre-snapshot document (including docs[1..5] despite docs[0] shifting seq) must have been delivered
    const bootstrappedDocIds = new Set(
      bootstrappedEntities
        .filter((e) => e.entityType === "document")
        .map((e) => e.entityId),
    );
    for (const d of docs) {
      expect(bootstrappedDocIds.has(d.id)).toBe(true);
    }

    // Immediate Mode B delta catch-up from appliedSeq (= lockedStartSeq) retrieves BOTH concurrent writes
    const deltaCatchUp = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_boot",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: finalBootstrapPage.appliedSeq,
      lastSyncEpoch: finalBootstrapPage.syncEpoch,
    });
    const deltaDocIds = new Set(
      deltaCatchUp.entries.filter((e) => e.entityType === "document").map((e) => e.entityId),
    );
    expect(deltaDocIds.has(firstDoc.id)).toBe(true);
    expect(deltaDocIds.has(concurrentDoc.id)).toBe(true);
    expect(deltaCatchUp.appliedSeq).toBe(deltaCatchUp.serverCurrentSeq);
  });

  test("bootstrap_hot prioritizes hot docs and guarantees >= 1 entry even when maxBytes is smaller than one record", async () => {
    const ctx = await setupSyncCtx();
    const pinnedDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Pinned Hot Doc",
      pinned: true,
      contentMarkdown: "P".repeat(2000),
    });

    const page = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_hot",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_hot",
      lastSyncSeq: 0,
      maxBytes: 100,
    });
    expect(page.entries.length).toBe(1);
    expect(page.hasMore).toBe(true);
    expect(page.nextCursor).not.toBeNull();

    // Drain remaining pages and verify pinnedDoc is included
    const allEntries = [...page.entries];
    let next = page.nextCursor;
    while (next) {
      const p = await ctx.pullService.pull(ctx.owner, {
        clientId: "cli_hot",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "bootstrap_hot",
        lastSyncSeq: 0,
        cursor: next,
        maxBytes: 64 * 1024,
      });
      allEntries.push(...p.entries);
      next = p.nextCursor;
    }
    expect(allEntries.some((e) => e.entityType === "document" && e.entityId === pinnedDoc.id)).toBe(
      true,
    );
  });

  test("returns oversize streaming pointer for >400KB entity and serves verified full payload via getOversizeEntity", async () => {
    const ctx = await setupSyncCtx();
    const bigBody = "A".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 25_000);
    const bigDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Oversize Research Paper",
      tags: ["public"],
      contentMarkdown: bigBody,
    });

    const pullRes = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_big",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
      maxBytes: 64 * 1024,
    });
    const bigEntry = pullRes.entries.find(
      (e) => e.entityType === "document" && e.entityId === bigDoc.id,
    );
    expect(bigEntry).toBeDefined();
    expect(bigEntry?.op).toBe("put");
    if (!bigEntry || bigEntry.op !== "put" || bigEntry.oversize !== true) {
      throw new Error("Expected oversize put pointer for >400KB document");
    }

    expect(bigEntry.contentUrl).toBe(
      `/api/v1/sync/entities/document/${encodeURIComponent(bigDoc.id)}`,
    );
    expect(bigEntry.byteSize).toBeGreaterThan(SYNC_OVERSIZE_ENTITY_BYTES);
    expect(bigEntry.meta?.title).toBe("Oversize Research Paper");
    expect(bigEntry.meta?.version).toBe(1);
    expect(bigEntry.meta?.kind).toBe("article");

    // Download via getOversizeEntity and verify SHA-256 matches pointer
    const downloaded = await ctx.pullService.getOversizeEntity(ctx.owner, "document", bigDoc.id);
    expect(downloaded.entityType).toBe("document");
    expect(downloaded.entityId).toBe(bigDoc.id);
    expect(downloaded.contentSha256).toBe(bigEntry.contentSha256);
    expect(sha256Hex(JSON.stringify(downloaded.data))).toBe(bigEntry.contentSha256);
    expect((downloaded.data as { contentMarkdown: string }).contentMarkdown).toBe(bigBody);

    // Denied scope cannot fetch oversize entity -> NOT_FOUND
    const deniedPrincipal = makeScopedPrincipal(
      { spaceIds: [DEFAULT_SPACE_IDS.daily] },
      { workspaceId: ctx.wsId },
    );
    await expectInkadeError(
      ctx.pullService.getOversizeEntity(deniedPrincipal, "document", bigDoc.id),
      { code: "NOT_FOUND", status: 404 },
    );

    // Missing entity -> NOT_FOUND
    await expectInkadeError(
      ctx.pullService.getOversizeEntity(ctx.owner, "document", asDocumentId("doc_does_not_exist")),
      { code: "NOT_FOUND", status: 404 },
    );
  });

  test("Mode B handles delta put/del tombstones, bucketFilter repair, and rebootstrapRequired triggers", async () => {
    const ctx = await setupSyncCtx();
    const baseline = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_delta",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });

    const doc1 = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Delta One",
      contentMarkdown: "First",
    });
    const doc2 = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Delta Two",
      contentMarkdown: "Second",
    });
    await ctx.kernel.proseTree.trashDocument(ctx.wsId, doc1.id);

    // Paginate delta with tight maxBytes
    const delta1 = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_delta",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: baseline.appliedSeq,
      lastSyncEpoch: baseline.syncEpoch,
      maxBytes: 128,
    });
    expect(delta1.entries.length).toBe(1);
    expect(delta1.hasMore).toBe(true);
    expect(delta1.nextCursor).not.toBeNull();

    const collected = [...delta1.entries];
    let cur = delta1.nextCursor;
    let lastDelta = delta1;
    while (cur !== null) {
      lastDelta = await ctx.pullService.pull(ctx.owner, {
        clientId: "cli_delta",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "delta",
        lastSyncSeq: baseline.appliedSeq,
        lastSyncEpoch: baseline.syncEpoch,
        cursor: cur,
        maxBytes: 128,
      });
      collected.push(...lastDelta.entries);
      cur = lastDelta.nextCursor;
    }
    expect(lastDelta.hasMore).toBe(false);
    expect(lastDelta.appliedSeq).toBe(lastDelta.serverCurrentSeq);

    const doc1Tombstone = collected.find(
      (e) => e.entityType === "document" && e.entityId === doc1.id,
    );
    const doc2Put = collected.find(
      (e) => e.entityType === "document" && e.entityId === doc2.id,
    );
    expect(doc1Tombstone?.op).toBe("del");
    expect(doc2Put?.op).toBe("put");

    // bucketFilter repairs only matching bucket
    const { bucket } = computeSyncEntityChecksum(doc2.id, 0);
    const bucketRes = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_delta",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: lastDelta.appliedSeq,
      lastSyncEpoch: lastDelta.syncEpoch,
      bucketFilter: { entityType: "document", buckets: [bucket] },
    });
    expect(bucketRes.entries.some((e) => e.entityId === doc2.id && e.op === "put")).toBe(true);

    // 1) seq_ahead_of_server
    const aheadRes = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_delta",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: lastDelta.serverCurrentSeq + 50,
      lastSyncEpoch: lastDelta.syncEpoch,
    });
    expect(aheadRes.rebootstrapRequired).toBe(true);
    expect(aheadRes.rebootstrapReason).toBe("seq_ahead_of_server");
    expect(aheadRes.entries).toEqual([]);

    // 2) seq_pruned
    await ctx.kernel.syncAudit.setMinRetainedSeq(ctx.wsId, lastDelta.serverCurrentSeq);
    const prunedRes = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_delta",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: Math.max(0, lastDelta.serverCurrentSeq - 1),
      lastSyncEpoch: lastDelta.syncEpoch,
    });
    expect(prunedRes.rebootstrapRequired).toBe(true);
    expect(prunedRes.rebootstrapReason).toBe("seq_pruned");

    // 3) epoch_mismatch
    await ctx.kernel.syncAudit.bumpSyncEpoch(ctx.wsId);
    const epochRes = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_delta",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: lastDelta.serverCurrentSeq,
      lastSyncEpoch: lastDelta.syncEpoch,
    });
    expect(epochRes.rebootstrapRequired).toBe(true);
    expect(epochRes.rebootstrapReason).toBe("epoch_mismatch");
  });

  test("Mode C cvr_reconcile emits root del on scope narrowing and hydrates new spaces, docs & active children on widening with <=512-char cursor pagination", async () => {
    const ctx = await setupSyncCtx();
    const spA = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Space A" });
    const spB = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Space B" });
    const spC = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Space C" });

    const docA = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: spA.id,
      kind: "article",
      title: "Doc A",
    });
    const docB = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: spB.id,
      kind: "article",
      title: "Doc B",
    });
    const docC = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: spC.id,
      kind: "outline",
      title: "Doc C Outline",
    });
    const nodeC = await ctx.kernel.proseTree.createOutlineNode(ctx.wsId, {
      documentId: docC.id,
      parentNodeId: null,
      contentMarkdown: "Child outline node in C",
    });
    const commentC = await ctx.kernel.object.createComment(ctx.wsId, {
      spaceId: spC.id,
      targetType: "document",
      targetId: docC.id,
      anchorKind: "text_quote",
      anchor: { quote: "Child", prefixContext: "", suffixContext: "" },
      color: "amber",
      bodyMarkdown: "cmt note",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: ctx.owner.actorId,
      authorName: ctx.owner.actorId,
    });
    const schemaC = await ctx.kernel.object.upsertPropertySchema(ctx.wsId, {
      entityType: "document",
      scopeType: "space",
      scopeId: spC.id,
      spaceId: spC.id,
      fields: [
        {
          key: "status",
          label: "Status",
          type: "text",
          options: [],
          showInTable: true,
          showInCard: true,
          requiredByAgent: false,
        },
      ],
    });

    // Suppose client previously held spA + docA + spB + docB at seq 10,
    // and now token scope changed from {spA, spB} -> {spA, spC}.
    const newPrincipal = makeScopedPrincipal(
      { spaceIds: [spA.id, spC.id] },
      { workspaceId: ctx.wsId },
    );
    const cvrRoots = {
      roots: [
        { entityType: "space" as const, entityIds: [spA.id, spB.id] },
        { entityType: "document" as const, entityIds: [docA.id, docB.id] },
      ],
    };

    const page1 = await ctx.pullService.pull(newPrincipal, {
      clientId: "cli_cvr",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: 10,
      cvrRoots,
      maxBytes: 256,
    });
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();
    expect(page1.nextCursor!.length).toBeLessThanOrEqual(512);

    const allEntries = [...page1.entries];
    let cur = page1.nextCursor;
    let lastPage = page1;
    while (cur !== null) {
      lastPage = await ctx.pullService.pull(newPrincipal, {
        clientId: "cli_cvr",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 10,
        cursor: cur,
        maxBytes: 256,
      });
      if (lastPage.nextCursor !== null) {
        expect(lastPage.nextCursor.length).toBeLessThanOrEqual(512);
      }
      allEntries.push(...lastPage.entries);
      cur = lastPage.nextCursor;
    }

    // Preserves lastSyncSeq so concurrent updates to already-visible docA are not skipped
    expect(lastPage.appliedSeq).toBe(10);

    // Narrowed root deletions (spB, docB)
    expect(
      allEntries.some((e) => e.entityType === "space" && e.entityId === spB.id && e.op === "del"),
    ).toBe(true);
    expect(
      allEntries.some(
        (e) => e.entityType === "document" && e.entityId === docB.id && e.op === "del",
      ),
    ).toBe(true);

    // Widened space, property schema, document, and active children
    expect(
      allEntries.some((e) => e.entityType === "space" && e.entityId === spC.id && e.op === "put"),
    ).toBe(true);
    expect(
      allEntries.some(
        (e) =>
          e.entityType === "entity_property_schema" &&
          e.entityId === schemaC.id &&
          e.op === "put",
      ),
    ).toBe(true);
    expect(
      allEntries.some(
        (e) => e.entityType === "document" && e.entityId === docC.id && e.op === "put",
      ),
    ).toBe(true);
    expect(
      allEntries.some(
        (e) => e.entityType === "outline_node" && e.entityId === nodeC.id && e.op === "put",
      ),
    ).toBe(true);
    expect(
      allEntries.some(
        (e) => e.entityType === "entity_comment" && e.entityId === commentC.id && e.op === "put",
      ),
    ).toBe(true);

    // Unchanged docA should not be re-emitted in CVR
    expect(allEntries.some((e) => e.entityId === docA.id)).toBe(false);
  });

  test("enforces server-side Scope & strict user_preferences isolation across Pull and Checksums", async () => {
    const ctx = await setupSyncCtx();
    const spAllowed = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Allowed" });
    const spDenied = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Denied" });

    const docVisible = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: spAllowed.id,
      kind: "article",
      title: "Visible",
      tags: ["public"],
    });
    const docDeniedSpace = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: spDenied.id,
      kind: "article",
      title: "Secret Space Doc",
      tags: ["public"],
    });
    const docDeniedTag = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: spAllowed.id,
      kind: "article",
      title: "Secret Tag Doc",
      tags: ["internal"],
    });
    const taskDeniedType = await ctx.kernel.work.createTask(ctx.wsId, {
      spaceId: spAllowed.id,
      title: "Denied Type Task",
      tags: ["public"],
    });

    await ctx.kernel.workspaceAuth.upsertUserPreferences(
      ctx.wsId,
      `user:${ctx.owner.actorId}`,
      { reader: { paper: "sepia" } },
    );

    const tokenId = asApiTokenId("tok_restricted_sync");
    const restrictedToken: Principal = {
      kind: "token",
      tokenId,
      tokenName: "restricted-agent",
      workspaceId: ctx.wsId,
      actorType: "agent",
      actorId: tokenId,
      scope: {
        permission: "read",
        spaceIds: [spAllowed.id],
        includeDescendants: true,
        allowedEntityTypes: ["document", "user_preferences"],
        tagAllowlist: ["public"],
        denyHardDelete: true,
      },
    };
    await ctx.kernel.workspaceAuth.upsertUserPreferences(ctx.wsId, `token:${tokenId}`, {
      layout: { workspaceCanvasWidth: "centered" },
    });

    // Delete denied doc to ensure even tombstones from unauthorized spaces are never leaked
    await ctx.kernel.proseTree.trashDocument(ctx.wsId, docDeniedSpace.id);

    const boot = await ctx.pullService.pull(restrictedToken, {
      clientId: "cli_sec",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });
    const delta = await ctx.pullService.pull(restrictedToken, {
      clientId: "cli_sec",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: 0,
    });

    for (const res of [boot, delta]) {
      const entityIds = new Set(res.entries.map((e) => e.entityId));
      expect(entityIds.has(docVisible.id)).toBe(true);
      expect(entityIds.has(docDeniedSpace.id)).toBe(false);
      expect(entityIds.has(docDeniedTag.id)).toBe(false);
      expect(entityIds.has(taskDeniedType.id)).toBe(false);
      expect(entityIds.has(`user:${ctx.owner.actorId}`)).toBe(false);
      expect(entityIds.has(`token:${tokenId}`)).toBe(true);
    }

    // Cannot fetch owner preferences or denied document via getOversizeEntity
    await expectInkadeError(
      ctx.pullService.getOversizeEntity(
        restrictedToken,
        "user_preferences",
        `user:${ctx.owner.actorId}`,
      ),
      { code: "NOT_FOUND", status: 404 },
    );
    await expectInkadeError(
      ctx.pullService.getOversizeEntity(restrictedToken, "document", docDeniedTag.id),
      { code: "NOT_FOUND", status: 404 },
    );

    // Checksums only include restricted token's own user_preferences + visible documents
    const state = await ctx.kernel.syncAudit.ensureWorkspaceState(ctx.wsId);
    const prefChecksums = await ctx.checksumsService.computeChecksums(restrictedToken, {
      clientId: "cli_sec",
      clientSyncSeq: state.currentSeq,
      syncEpoch: state.syncEpoch,
      entityTypes: ["user_preferences", "document"],
    });
    expect(prefChecksums.stale).toBe(false);
    const prefCount = prefChecksums.buckets
      .filter((b) => b.entityType === "user_preferences")
      .reduce((sum, b) => sum + b.count, 0);
    const docCount = prefChecksums.buckets
      .filter((b) => b.entityType === "document")
      .reduce((sum, b) => sum + b.count, 0);
    expect(prefCount).toBe(1);
    expect(docCount).toBe(1);
  });

  test("removing the only matching tag emits a content-free del tombstone on the next delta page", async () => {
    const ctx = await setupSyncCtx();
    const doc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Tag scoped secret",
      contentMarkdown: "body only a tag-scoped token could read",
      tags: ["work"],
    });
    const token = makeScopedPrincipal(
      { permission: "read", spaceIds: "*", tagAllowlist: ["work"] },
      { workspaceId: ctx.wsId },
    );

    const boot = await ctx.pullService.pull(token, {
      clientId: "cli_tag_revoke",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });
    expect(
      boot.entries.some(
        (entry) => entry.entityType === "document" && entry.entityId === doc.id && entry.op === "put",
      ),
    ).toBe(true);

    const stateBefore = await ctx.kernel.syncAudit.ensureWorkspaceState(ctx.wsId);
    await ctx.kernel.proseTree.updateDocument(ctx.wsId, doc.id, { tags: [] });

    const delta = await ctx.pullService.pull(token, {
      clientId: "cli_tag_revoke",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: stateBefore.currentSeq,
      lastSyncEpoch: boot.syncEpoch,
    });
    const tombstone = delta.entries.find(
      (entry) => entry.entityType === "document" && entry.entityId === doc.id,
    );
    expect(tombstone?.op).toBe("del");
    // Content-free: no title, body, tags or space of the revoked document leaks.
    expect(tombstone?.spaceId).toBeNull();
    expect(tombstone?.scopeRootType).toBe("document");
    expect(tombstone?.scopeRootId).toBe(doc.id);
    expect(Object.keys(tombstone ?? {}).sort()).toEqual(
      ["entityId", "entityType", "op", "scopeRootId", "scopeRootType", "spaceId", "syncSeq"].sort(),
    );

    // Nothing else was revoked, and a token that never matched gets no existence oracle at all.
    expect(delta.entries.filter((entry) => entry.op === "del")).toHaveLength(1);

    const otherDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Never matched",
      contentMarkdown: "unrelated",
      tags: ["misc"],
    });
    const otherToken = makeScopedPrincipal(
      { permission: "read", spaceIds: "*", tagAllowlist: ["never-present"] },
      { workspaceId: ctx.wsId },
    );
    const otherDelta = await ctx.pullService.pull(otherToken, {
      clientId: "cli_tag_no_oracle",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: 0,
    });
    expect(otherDelta.entries.some((entry) => entry.entityId === otherDoc.id)).toBe(false);
  });

  test("SyncChecksumsService enforces stale fast-path (no cooldown consumed), 15min cooldown, concurrency <= 2 with finally release, and <15ms over 2,000 entities", async () => {
    const ctx = await setupSyncCtx();
    const state0 = await ctx.kernel.syncAudit.ensureWorkspaceState(ctx.wsId);

    // 1. Stale check returns immediately without consuming cooldown
    const staleRes = await ctx.checksumsService.computeChecksums(ctx.owner, {
      clientId: "cli_chk",
      clientSyncSeq: state0.currentSeq + 999,
      syncEpoch: state0.syncEpoch,
    });
    expect(staleRes.stale).toBe(true);
    expect(staleRes.buckets).toEqual([]);

    const staleEpochRes = await ctx.checksumsService.computeChecksums(ctx.owner, {
      clientId: "cli_chk",
      clientSyncSeq: state0.currentSeq,
      syncEpoch: "evt_wrong_epoch",
    });
    expect(staleEpochRes.stale).toBe(true);

    // Cooldown must NOT have been consumed by stale responses
    const freshRes = await ctx.checksumsService.computeChecksums(ctx.owner, {
      clientId: "cli_chk",
      clientSyncSeq: state0.currentSeq,
      syncEpoch: state0.syncEpoch,
    });
    expect(freshRes.stale).toBe(false);

    // 2. 15-minute per-client cooldown blocks immediate repeat, permits after 15min, isolates other clientId
    await expectInkadeError(
      ctx.checksumsService.computeChecksums(ctx.owner, {
        clientId: "cli_chk",
        clientSyncSeq: state0.currentSeq,
        syncEpoch: state0.syncEpoch,
      }),
      { code: "RATE_LIMITED", status: 429 },
    );

    const otherClientRes = await ctx.checksumsService.computeChecksums(ctx.owner, {
      clientId: "cli_other",
      clientSyncSeq: state0.currentSeq,
      syncEpoch: state0.syncEpoch,
    });
    expect(otherClientRes.stale).toBe(false);

    ctx.setNow(1_700_000_000_000 + 15 * 60 * 1000);
    const afterCooldownRes = await ctx.checksumsService.computeChecksums(ctx.owner, {
      clientId: "cli_chk",
      clientSyncSeq: state0.currentSeq,
      syncEpoch: state0.syncEpoch,
    });
    expect(afterCooldownRes.stale).toBe(false);

    // 3. Concurrency limit <= 2 and finally release even when a scan rejects
    let releaseFirst!: () => void;
    let rejectSecond!: (err: Error) => void;
    let markFirstStarted!: () => void;
    let markSecondStarted!: () => void;
    const firstStarted = new Promise<void>((resolve) => {
      markFirstStarted = resolve;
    });
    const secondStarted = new Promise<void>((resolve) => {
      markSecondStarted = resolve;
    });
    let callNum = 0;
    const gateSyncAudit: SyncAuditStore = {
      ...ctx.kernel.syncAudit,
      ensureWorkspaceState: (wsId) => ctx.kernel.syncAudit.ensureWorkspaceState(wsId),
      computeScopedChecksumBuckets: async (wsId, scope, entityTypes) => {
        callNum += 1;
        if (callNum === 1) {
          markFirstStarted();
          await new Promise<void>((resolve) => {
            releaseFirst = resolve;
          });
        } else if (callNum === 2) {
          markSecondStarted();
          await new Promise<void>((_, reject) => {
            rejectSecond = reject;
          });
        }
        return ctx.kernel.syncAudit.computeScopedChecksumBuckets(wsId, scope, entityTypes);
      },
    };
    const gatedSvc = new SyncChecksumsService({
      kernel: { ...ctx.kernel, syncAudit: gateSyncAudit },
      cooldownMs: 0,
      maxConcurrent: 2,
    });

    const p1 = gatedSvc.computeChecksums(ctx.owner, {
      clientId: "c1",
      clientSyncSeq: state0.currentSeq,
      syncEpoch: state0.syncEpoch,
    });
    const p2 = gatedSvc.computeChecksums(ctx.owner, {
      clientId: "c2",
      clientSyncSeq: state0.currentSeq,
      syncEpoch: state0.syncEpoch,
    });
    await Promise.all([firstStarted, secondStarted]);

    await expectInkadeError(
      gatedSvc.computeChecksums(ctx.owner, {
        clientId: "c3",
        clientSyncSeq: state0.currentSeq,
        syncEpoch: state0.syncEpoch,
      }),
      { code: "RATE_LIMITED", status: 429 },
    );

    releaseFirst();
    rejectSecond(new Error("synthetic scan failure"));
    await p1;
    let p2Error: unknown;
    try {
      await p2;
    } catch (err) {
      p2Error = err;
    }
    expect(p2Error instanceof Error ? p2Error.message : "").toBe("synthetic scan failure");

    // Both slots released via finally -> c3 succeeds immediately
    const p3 = await gatedSvc.computeChecksums(ctx.owner, {
      clientId: "c3",
      clientSyncSeq: state0.currentSeq,
      syncEpoch: state0.syncEpoch,
    });
    expect(p3.stale).toBe(false);

    // 4. 2,000-entity < 15ms performance benchmark
    const preBenchChecksums = await ctx.checksumsService.computeChecksums(ctx.owner, {
      clientId: "cli_bench_pre",
      clientSyncSeq: state0.currentSeq,
      syncEpoch: state0.syncEpoch,
      entityTypes: ["outline_node"],
    });
    const baselineNodes = preBenchChecksums.buckets.reduce((sum, b) => sum + b.count, 0);

    const batchEntries: Array<{
      entityType: SyncEntityType;
      entityId: string;
      op: "put";
      scopeRootType: SyncEntityType;
      scopeRootId: string;
      spaceId: ReturnType<typeof asSpaceId>;
      entitySubtype: string;
      visibility: "user";
    }> = [];
    for (let i = 0; i < 2000; i += 1) {
      batchEntries.push({
        entityType: "outline_node",
        entityId: `nod_bench_${String(i).padStart(5, "0")}`,
        op: "put",
        scopeRootType: "document",
        scopeRootId: "doc_bench_root",
        spaceId: asSpaceId(DEFAULT_SPACE_IDS.research),
        entitySubtype: "outline",
        visibility: "user",
      });
    }
    const benchSeq = await ctx.kernel.syncAudit.recordChanges(ctx.wsId, batchEntries);
    const benchState = await ctx.kernel.syncAudit.ensureWorkspaceState(ctx.wsId);

    const benchService = new SyncChecksumsService({
      kernel: ctx.kernel,
      cooldownMs: 0,
    });
    // Warm up once, then measure actual computeChecksums latency
    await benchService.computeChecksums(ctx.owner, {
      clientId: "cli_bench_warm",
      clientSyncSeq: benchSeq,
      syncEpoch: benchState.syncEpoch,
    });
    const started = performance.now();
    const benchRes = await benchService.computeChecksums(ctx.owner, {
      clientId: "cli_bench_run",
      clientSyncSeq: benchSeq,
      syncEpoch: benchState.syncEpoch,
    });
    const elapsedMs = performance.now() - started;

    expect(benchRes.stale).toBe(false);
    const nodeCount = benchRes.buckets
      .filter((b) => b.entityType === "outline_node")
      .reduce((sum, b) => sum + b.count, 0);
    expect(nodeCount).toBe(baselineNodes + 2000);
    expect(elapsedMs).toBeLessThan(15);
  });

  test("SseHub explicitly allows sync.poke for active restricted subscribers (space/kind/tagAllowlist) while blocking revoked or foreign subscribers", async () => {
    const ctx = await setupSyncCtx();
    const spaces: readonly Pick<Space, "id" | "parentId">[] = [
      { id: DEFAULT_SPACE_IDS.research, parentId: null },
      { id: DEFAULT_SPACE_IDS.daily, parentId: null },
    ];
    const restrictedScope: TokenScope = {
      permission: "read",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: false,
      allowedEntityTypes: ["document"],
      tagAllowlist: ["strict-only"],
      denyHardDelete: true,
    };

    const pokeNullSpace: InkadeEvent<"sync.poke"> = {
      seq: 1,
      eventId: asEventId("evt_poke_1"),
      workspaceId: ctx.wsId,
      spaceId: null,
      actorType: "human",
      timestamp: new Date().toISOString(),
      type: "sync.poke",
      payload: { syncSeq: 42, syncEpoch: "evt_epoch_1", reason: "mutation" },
    };
    const pokeWithSpace: InkadeEvent<"sync.poke"> = {
      ...pokeNullSpace,
      seq: 2,
      eventId: asEventId("evt_poke_2"),
      spaceId: DEFAULT_SPACE_IDS.daily,
      entityType: "document",
      documentKind: "outline",
      tags: ["unrelated"],
    };

    // Pure scope visibility check bypasses spaceId:null admin check and tagAllowlist/allowedEntityTypes fail-closed checks
    expect(
      isEventVisibleToScope(pokeNullSpace, restrictedScope, spaces, {
        tokenId: asApiTokenId("tok_sub"),
      }),
    ).toBe(true);
    expect(
      isEventVisibleToScope(pokeWithSpace, restrictedScope, spaces, {
        tokenId: asApiTokenId("tok_sub"),
      }),
    ).toBe(true);

    // Live SseHub publish + dispatch + revocation check
    const hub = new SseHub({ spaces: ctx.kernel });
    const receivedActive: InkadeEvent[] = [];
    const receivedRevoked: InkadeEvent[] = [];
    const receivedForeignWs: InkadeEvent[] = [];
    let revokedNotified = false;

    hub.subscribe({
      id: "sub_active_restricted",
      workspaceId: ctx.wsId,
      tokenId: asApiTokenId("tok_active"),
      resolveScope: () => Promise.resolve(restrictedScope),
      send: (evt) => {
        receivedActive.push(evt);
      },
    });
    hub.subscribe({
      id: "sub_revoked",
      workspaceId: ctx.wsId,
      tokenId: asApiTokenId("tok_revoked"),
      resolveScope: () => Promise.resolve(null),
      onRevoked: () => {
        revokedNotified = true;
      },
      send: (evt) => {
        receivedRevoked.push(evt);
      },
    });
    hub.subscribe({
      id: "sub_foreign_ws",
      workspaceId: asWorkspaceId("ws_other"),
      userId: asUserId("usr_other"),
      resolveScope: () => Promise.resolve(ctx.owner.scope),
      send: (evt) => {
        receivedForeignWs.push(evt);
      },
    });

    hub.publish({
      type: "sync.poke",
      workspaceId: ctx.wsId,
      spaceId: null,
      actorType: "agent",
      payload: { syncSeq: 99, syncEpoch: "evt_epoch_2", reason: "push" },
    });

    // Wait for async dispatch microtasks/promises
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(receivedActive.some((e) => e.type === "sync.poke" && e.payload.syncSeq === 99)).toBe(
      true,
    );
    expect(revokedNotified).toBe(true);
    expect(receivedRevoked).toHaveLength(0);
    expect(receivedForeignWs).toHaveLength(0);

    // filterEventsForScope replay also passes sync.poke to restricted subscribers
    const missed = hub.getEventsSince(0, ctx.wsId);
    const replayed = await hub.filterEventsForScope(missed, ctx.wsId, restrictedScope, {
      tokenId: asApiTokenId("tok_active"),
    });
    expect(replayed.some((e) => e.type === "sync.poke" && e.payload.syncSeq === 99)).toBe(true);
  });

  test("handles oversize document_artifact, malformed cursors, cold-cache pagination fallback, and Mode C epoch_mismatch", async () => {
    const ctx = await setupSyncCtx();
    const doc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Host Doc",
    });
    const bigHtml = `<div>${"Z".repeat(SYNC_OVERSIZE_ENTITY_BYTES + 10_000)}</div>`;
    const artifact = await ctx.kernel.blob.createDocumentArtifact(ctx.wsId, {
      documentId: doc.id,
      title: "Big Interactive Chart",
      htmlSource: bigHtml,
      capabilities: {},
      sources: [],
      fallbackMarkdown: "# Chart Fallback",
      heightPx: 420,
      sha256: sha256Hex(bigHtml),
    });

    const pullRes = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_art",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: 0,
    });
    const artEntry = pullRes.entries.find(
      (e) => e.entityType === "document_artifact" && e.entityId === artifact.id,
    );
    expect(artEntry?.op).toBe("put");
    if (!artEntry || artEntry.op !== "put" || artEntry.oversize !== true) {
      throw new Error("Expected oversize pointer for >400KB document_artifact");
    }
    expect(artEntry.contentUrl).toBe(
      `/api/v1/sync/entities/document_artifact/${encodeURIComponent(artifact.id)}`,
    );
    expect(artEntry.meta?.title).toBe("Big Interactive Chart");

    const downloadedArt = await ctx.pullService.getOversizeEntity(
      ctx.owner,
      "document_artifact",
      artifact.id,
    );
    expect(downloadedArt.contentSha256).toBe(artEntry.contentSha256);

    // Malformed / mode-mismatched cursors -> VALIDATION_ERROR
    await expectInkadeError(
      ctx.pullService.pull(ctx.owner, {
        clientId: "cli_art",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "delta",
        lastSyncSeq: 0,
        cursor: "not!valid!base64url",
      }),
      { code: "VALIDATION_ERROR", status: 400 },
    );

    const bootPage1 = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_cold",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
      maxBytes: 256,
    });
    expect(bootPage1.hasMore).toBe(true);

    // Mode mismatch cursor -> VALIDATION_ERROR
    await expectInkadeError(
      ctx.pullService.pull(ctx.owner, {
        clientId: "cli_cold",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "delta",
        lastSyncSeq: 0,
        cursor: bootPage1.nextCursor,
      }),
      { code: "VALIDATION_ERROR", status: 400 },
    );

    // Cold-cache continuation on a fresh SyncPullService instance recovers all items
    const coldPullService = new SyncPullService({
      kernel: ctx.kernel,
      getServerInstanceId: () => "srv_test_instance_01",
    });
    const coldEntries = [...bootPage1.entries];
    let bootCur = bootPage1.nextCursor;
    while (bootCur) {
      const p = await coldPullService.pull(ctx.owner, {
        clientId: "cli_cold",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "bootstrap_full",
        lastSyncSeq: 0,
        cursor: bootCur,
        maxBytes: 256,
      });
      coldEntries.push(...p.entries);
      bootCur = p.nextCursor;
    }
    expect(coldEntries.some((e) => e.entityId === doc.id)).toBe(true);
    expect(coldEntries.some((e) => e.entityId === artifact.id)).toBe(true);

    // Mode C zero-diff and cold-cache CVR pagination + epoch mismatch
    const visibleRoots = await ctx.kernel.syncAudit.listVisibleRootIds(ctx.wsId, {
      allowedSpaceIds: "*",
      principalKey: `user:${ctx.owner.actorId}`,
    });
    const roots = { roots: visibleRoots.roots };
    const state = await ctx.kernel.syncAudit.ensureWorkspaceState(ctx.wsId);
    const noDiffCvr = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_cvr_cold",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: state.currentSeq,
      lastSyncEpoch: state.syncEpoch,
      cvrRoots: roots,
    });
    expect(noDiffCvr.entries).toEqual([]);
    expect(noDiffCvr.hasMore).toBe(false);
    expect(noDiffCvr.appliedSeq).toBe(state.currentSeq);

    const cvrPage1 = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_cvr_cold",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: 3,
      cvrRoots: { roots: [] },
      maxBytes: 256,
    });
    expect(cvrPage1.hasMore).toBe(true);

    // Cold CVR without cvrRoots fails gracefully with VALIDATION_ERROR
    await expectInkadeError(
      coldPullService.pull(ctx.owner, {
        clientId: "cli_cvr_cold",
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mode: "cvr_reconcile",
        lastSyncSeq: 3,
        cursor: cvrPage1.nextCursor,
      }),
      { code: "VALIDATION_ERROR", status: 400 },
    );

    // Cold CVR WITH cvrRoots succeeds
    const cvrColdPage2 = await coldPullService.pull(ctx.owner, {
      clientId: "cli_cvr_cold",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: 3,
      cursor: cvrPage1.nextCursor,
      cvrRoots: { roots: [] },
      maxBytes: 64 * 1024,
    });
    expect(cvrColdPage2.entries.length).toBeGreaterThanOrEqual(1);

    // Mode C epoch_mismatch
    await ctx.kernel.syncAudit.bumpSyncEpoch(ctx.wsId);
    const cvrEpochMismatch = await ctx.pullService.pull(ctx.owner, {
      clientId: "cli_cvr_cold",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: state.currentSeq,
      lastSyncEpoch: state.syncEpoch,
      cvrRoots: roots,
    });
    expect(cvrEpochMismatch.rebootstrapRequired).toBe(true);
    expect(cvrEpochMismatch.rebootstrapReason).toBe("epoch_mismatch");
  });

  test("SyncChecksumsService separates manual burst cooldown (10s) from auto poll cooldown (15m), resets on epoch bump, and returns empty buckets for zero-space scope", async () => {
    const ctx = await setupSyncCtx();
    const state0 = await ctx.kernel.syncAudit.ensureWorkspaceState(ctx.wsId);

    // 1. Background automatic poll starts 15-min auto cooldown, NOT blocking an explicit manual check
    const auto1 = await ctx.checksumsService.computeChecksums(ctx.owner, {
      clientId: "cli_manual_sep",
      clientSyncSeq: state0.currentSeq,
      syncEpoch: state0.syncEpoch,
    });
    expect(auto1.stale).toBe(false);

    const manualAfterAuto = await ctx.checksumsService.computeChecksums(ctx.owner, {
      clientId: "cli_manual_sep",
      clientSyncSeq: state0.currentSeq,
      syncEpoch: state0.syncEpoch,
      manual: true,
    });
    expect(manualAfterAuto.stale).toBe(false);

    // Immediate repeated manual spam within 10s IS burst-limited, while after 10s succeeds
    await expectInkadeError(
      ctx.checksumsService.computeChecksums(ctx.owner, {
        clientId: "cli_manual_sep",
        clientSyncSeq: state0.currentSeq,
        syncEpoch: state0.syncEpoch,
        manual: true,
      }),
      { code: "RATE_LIMITED", status: 429 },
    );

    ctx.setNow(1_700_000_000_000 + 11_000);
    const manualAfter11s = await ctx.checksumsService.computeChecksums(ctx.owner, {
      clientId: "cli_manual_sep",
      clientSyncSeq: state0.currentSeq,
      syncEpoch: state0.syncEpoch,
      manual: true,
    });
    expect(manualAfter11s.stale).toBe(false);

    // Auto poll still respects 15-min cooldown under same epoch, then clears immediately after epoch bump
    await expectInkadeError(
      ctx.checksumsService.computeChecksums(ctx.owner, {
        clientId: "cli_manual_sep",
        clientSyncSeq: state0.currentSeq,
        syncEpoch: state0.syncEpoch,
      }),
      { code: "RATE_LIMITED", status: 429 },
    );

    const state1 = await ctx.kernel.syncAudit.bumpSyncEpoch(ctx.wsId);
    const autoNewEpoch = await ctx.checksumsService.computeChecksums(ctx.owner, {
      clientId: "cli_manual_sep",
      clientSyncSeq: state1.currentSeq,
      syncEpoch: state1.syncEpoch,
    });
    expect(autoNewEpoch.stale).toBe(false);

    // 2. Zero-space token receives 0 buckets (fail-closed)
    const zeroTokId = asApiTokenId("tok_zero_chk");
    const zeroToken: Principal = {
      kind: "token",
      tokenId: zeroTokId,
      tokenName: "zero-chk",
      workspaceId: ctx.wsId,
      actorType: "agent",
      actorId: zeroTokId,
      scope: {
        permission: "write",
        spaceIds: [],
        includeDescendants: true,
        denyHardDelete: true,
      },
    };
    const zeroCheck = await ctx.checksumsService.computeChecksums(zeroToken, {
      clientId: "cli_zero_chk",
      clientSyncSeq: state1.currentSeq,
      syncEpoch: state1.syncEpoch,
    });
    expect(zeroCheck.stale).toBe(false);
    expect(zeroCheck.buckets).toEqual([]);
  });

  test("V2 CVR tier rank reads ENTITY_REGISTRY.dependencyTier, redacts cross-space entity_link, and tombstones Class A task/project/comment/link on permission loss", async () => {
    const ctx = await setupSyncCtx();
    expect(cvrPutTierRank("space")).toBe(ENTITY_REGISTRY.space.dependencyTier);
    expect(cvrPutTierRank("project")).toBe(ENTITY_REGISTRY.project.dependencyTier);
    expect(cvrPutTierRank("workflow_state")).toBe(ENTITY_REGISTRY.workflow_state.dependencyTier);
    expect(cvrPutTierRank("document")).toBe(ENTITY_REGISTRY.document.dependencyTier);
    expect(cvrPutTierRank("task")).toBe(ENTITY_REGISTRY.task.dependencyTier);
    expect(cvrPutTierRank("entity_comment")).toBe(ENTITY_REGISTRY.entity_comment.dependencyTier);

    const spVisible = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Visible V2 Space" });
    const spHidden = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Hidden V2 Space" });
    const visDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: spVisible.id,
      kind: "article",
      title: "Visible Link Src",
      tags: ["vis"],
    });
    const secretDoc = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: spHidden.id,
      kind: "article",
      title: "Top Secret Target",
      tags: ["vis"],
    });
    const project = await ctx.kernel.work.createProject(ctx.wsId, {
      spaceId: spVisible.id,
      name: "Visible Project",
      slug: "visible-project",
      keyPrefix: "VIS",
    });
    const task = await ctx.kernel.work.createTask(ctx.wsId, {
      spaceId: spVisible.id,
      projectId: project.id,
      title: "Visible Task",
      tags: ["vis"],
    });
    const comment = await ctx.kernel.object.createComment(ctx.wsId, {
      spaceId: spVisible.id,
      targetType: "task",
      targetId: task.id,
      anchorKind: "entity",
      bodyMarkdown: "Task comment",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: ctx.owner.actorId,
      authorName: ctx.owner.actorId,
    });
    const crossLink = await ctx.kernel.object.createLink(ctx.wsId, {
      srcType: "document",
      srcId: visDoc.id,
      srcSpaceId: spVisible.id,
      dstType: "document",
      dstId: secretDoc.id,
      dstSpaceId: spHidden.id,
      relationKind: "wikilink",
    });

    const visPrincipal = makeScopedPrincipal(
      { spaceIds: [spVisible.id], tagAllowlist: ["vis"] },
      { workspaceId: ctx.wsId },
    );
    const boot = await ctx.pullService.pull(visPrincipal, {
      clientId: "cli_v2_class_a",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });

    // SQLite hydration excludes links to out-of-scope targets, AND pull-layer redactPullEntityData strips target metadata on defense-in-depth
    expect(JSON.stringify(boot)).not.toContain(secretDoc.id);
    expect(JSON.stringify(boot)).not.toContain("Top Secret Target");
    const redactedLink = redactPullEntityData("entity_link", crossLink, {
      allowedSpaceIds: [spVisible.id],
      tagAllowlist: ["vis"],
      principalKey: `token:${visPrincipal.actorId}`,
    }) as { dstId: unknown; dstSpaceId: unknown; dstUnresolvedKey: unknown; anchor: unknown };
    expect(redactedLink.dstId).toBeNull();
    expect(redactedLink.dstSpaceId).toBeNull();
    expect(redactedLink.dstUnresolvedKey).toBeNull();
    expect(redactedLink.anchor).toBeNull();

    // Move task & move document (and its comment) out of visible space -> Class A bidirectional tombstones + CVR revocation
    const seqBeforeRevoke = boot.serverCurrentSeq;
    await ctx.kernel.work.updateTask(ctx.wsId, task.id, { spaceId: spHidden.id, projectId: null });
    await ctx.kernel.proseTree.updateDocument(ctx.wsId, visDoc.id, { spaceId: spHidden.id });
    await ctx.kernel.object.deleteComment(ctx.wsId, comment.id);

    const delta = await ctx.pullService.pull(visPrincipal, {
      clientId: "cli_v2_class_a",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "delta",
      lastSyncSeq: seqBeforeRevoke,
      lastSyncEpoch: boot.syncEpoch,
    });
    const taskDel = delta.entries.find((e) => e.entityType === "task" && e.entityId === task.id);
    expect(taskDel?.op).toBe("del");

    // Space-only narrowing keeps Mode C root CVR incremental `del` revocation for out-of-scope roots
    const spaceOnlyPrincipal = makeScopedPrincipal(
      { spaceIds: [spVisible.id] },
      { workspaceId: ctx.wsId },
    );
    const cvr = await ctx.pullService.pull(spaceOnlyPrincipal, {
      clientId: "cli_v2_class_a",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: delta.serverCurrentSeq,
      cvrRoots: {
        roots: [
          { entityType: "space", entityIds: [spVisible.id, spHidden.id] },
          { entityType: "project", entityIds: [project.id] },
          { entityType: "task", entityIds: [task.id] },
          { entityType: "document", entityIds: [visDoc.id] },
        ],
      },
    });
    expect(cvr.entries.some((e) => e.entityType === "space" && e.entityId === spHidden.id && e.op === "del")).toBe(true);
    expect(cvr.entries.some((e) => e.entityType === "task" && e.entityId === task.id && e.op === "del")).toBe(true);
    expect(cvr.entries.some((e) => e.entityType === "document" && e.entityId === visDoc.id && e.op === "del")).toBe(true);
    expect(cvr.entries.some((e) => e.entityType === "entity_comment" && e.entityId === comment.id)).toBe(false);

    // Narrowing with tagAllowlist forces clean rebootstrap so non-root entities cannot linger on client
    const tagCvr = await ctx.pullService.pull(visPrincipal, {
      clientId: "cli_v2_class_a",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: delta.serverCurrentSeq,
      cvrRoots: {
        roots: [
          { entityType: "space", entityIds: [spVisible.id] },
          { entityType: "project", entityIds: [project.id] },
          { entityType: "task", entityIds: [] },
          { entityType: "document", entityIds: [] },
        ],
      },
    });
    expect(tagCvr.rebootstrapRequired).toBe(true);
    expect(asProjectId(project.id)).toBe(project.id);
    expect(asTaskId(task.id)).toBe(task.id);
    expect(asEntityCommentId(comment.id)).toBe(comment.id);
    expect(asLinkId(crossLink.id)).toBe(crossLink.id);
  });

  test("[P1-2 / Probe 2D] Mode C cvr_reconcile triggers rebootstrapRequired when allowedEntityTypes drops non-root Class A types or tagAllowlist narrows", async () => {
    const ctx = await setupSyncCtx();
    const spPub = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Pub CVR Space" });
    const docPub = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: spPub.id,
      kind: "article",
      title: "CVR NonRoot Doc",
      tags: ["pub"],
      contentMarkdown: "body",
    });
    const docPeer = await ctx.kernel.proseTree.createDocument(ctx.wsId, {
      spaceId: spPub.id,
      kind: "article",
      title: "CVR Peer Doc",
      tags: ["pub"],
      contentMarkdown: "peer",
    });
    const project = await ctx.kernel.work.createProject(ctx.wsId, {
      spaceId: spPub.id,
      name: "CVR Project",
      slug: "cvr-prj",
      keyPrefix: "CVR",
    });
    const task = await ctx.kernel.work.createTask(ctx.wsId, {
      spaceId: spPub.id,
      projectId: project.id,
      title: "CVR Task",
    });
    await ctx.kernel.object.createComment(ctx.wsId, {
      spaceId: spPub.id,
      targetType: "document",
      targetId: docPub.id,
      anchorKind: "entity",
      bodyMarkdown: "Secret comment once narrowed",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: ctx.owner.actorId,
      authorName: ctx.owner.actorId,
    });
    await ctx.kernel.object.createLink(ctx.wsId, {
      srcType: "document",
      srcId: docPub.id,
      srcSpaceId: spPub.id,
      dstType: "document",
      dstId: docPeer.id,
      dstSpaceId: spPub.id,
      relationKind: "wikilink",
    });
    await ctx.kernel.work.createWorkflowState(ctx.wsId, {
      scopeType: "space",
      scopeId: spPub.id,
      name: "CVR Custom State",
      category: "started",
      position: 99,
    });
    await ctx.kernel.object.upsertTagMeta(ctx.wsId, "pub", { displayName: "Pub" });

    const broadTok = makeScopedPrincipal(
      { spaceIds: [spPub.id], allowedEntityTypes: ["*"] },
      { workspaceId: ctx.wsId },
    );
    const boot = await ctx.pullService.pull(broadTok, {
      clientId: "cli_probe_2d",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });
    const hydratedTypes = new Set(boot.entries.map((e) => e.entityType));
    expect(hydratedTypes.has("entity_comment")).toBe(true);
    expect(hydratedTypes.has("entity_link")).toBe(true);
    expect(hydratedTypes.has("workflow_state")).toBe(true);
    expect(hydratedTypes.has("workspace_tag")).toBe(true);

    const narrowedEntityTypesTok = makeScopedPrincipal(
      { spaceIds: [spPub.id], allowedEntityTypes: ["space", "project", "document", "task"] },
      { workspaceId: ctx.wsId },
    );
    const cvrNarrow = await ctx.pullService.pull(narrowedEntityTypesTok, {
      clientId: "cli_probe_2d",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: boot.serverCurrentSeq,
      cvrRoots: {
        roots: [
          { entityType: "space", entityIds: [spPub.id] },
          { entityType: "project", entityIds: [project.id] },
          { entityType: "document", entityIds: [docPub.id, docPeer.id] },
          { entityType: "task", entityIds: [task.id] },
        ],
      },
    });
    expect(cvrNarrow.rebootstrapRequired).toBe(true);
    expect(cvrNarrow.entries).toEqual([]);

    const narrowedTagTok = makeScopedPrincipal(
      { spaceIds: [spPub.id], allowedEntityTypes: ["*"], tagAllowlist: ["pub"] },
      { workspaceId: ctx.wsId },
    );
    const cvrTag = await ctx.pullService.pull(narrowedTagTok, {
      clientId: "cli_probe_2d",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: boot.serverCurrentSeq,
      cvrRoots: {
        roots: [
          { entityType: "space", entityIds: [spPub.id] },
          { entityType: "project", entityIds: [project.id] },
          { entityType: "document", entityIds: [docPub.id, docPeer.id] },
          { entityType: "task", entityIds: [task.id] },
        ],
      },
    });
    expect(cvrTag.rebootstrapRequired).toBe(true);

    // Expanding from a non-root-restricted ("nr:") scope back to unrestricted must also rebootstrap
    // so non-root Class A entities (comments, links, workflow_state, tags) on existing roots converge.
    const narrowBoot = await ctx.pullService.pull(narrowedEntityTypesTok, {
      clientId: "cli_probe_2d",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "bootstrap_full",
      lastSyncSeq: 0,
    });
    expect(narrowBoot.scopeHash.startsWith("nr:")).toBe(true);
    const cvrExpandFromNr = await ctx.pullService.pull(broadTok, {
      clientId: "cli_probe_2d",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: narrowBoot.serverCurrentSeq,
      lastScopeHash: narrowBoot.scopeHash,
      cvrRoots: {
        roots: [
          { entityType: "space", entityIds: [spPub.id] },
          { entityType: "project", entityIds: [project.id] },
          { entityType: "document", entityIds: [docPub.id, docPeer.id] },
          { entityType: "task", entityIds: [task.id] },
        ],
      },
    });
    expect(cvrExpandFromNr.rebootstrapRequired).toBe(true);
    expect(cvrExpandFromNr.entries).toEqual([]);

    // Pure space-set transitions (no "nr:" prefix on old or new scopeHash) stay on incremental Mode C CVR.
    const spOther = await ctx.kernel.workspaceAuth.createSpace(ctx.wsId, { name: "Other CVR Space" });
    const broadTwoSpacesTok = makeScopedPrincipal(
      { spaceIds: [spPub.id, spOther.id], allowedEntityTypes: ["*"] },
      { workspaceId: ctx.wsId },
    );
    expect(boot.scopeHash.startsWith("nr:")).toBe(false);
    const cvrPureSpaceExpand = await ctx.pullService.pull(broadTwoSpacesTok, {
      clientId: "cli_probe_2d",
      minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mode: "cvr_reconcile",
      lastSyncSeq: boot.serverCurrentSeq,
      lastScopeHash: boot.scopeHash,
      cvrRoots: {
        roots: [
          { entityType: "space", entityIds: [spPub.id] },
          { entityType: "project", entityIds: [project.id] },
          { entityType: "document", entityIds: [docPub.id, docPeer.id] },
          { entityType: "task", entityIds: [task.id] },
        ],
      },
    });
    expect(cvrPureSpaceExpand.rebootstrapRequired).toBe(false);
    expect(cvrPureSpaceExpand.scopeHash.startsWith("nr:")).toBe(false);
  });

  test("pullRaw, checksumsRaw, and computeChecksums reject incompatible protocol versions before state/cooldown checks", async () => {
    let ensureStateCalls = 0;
    const ctx = await setupSyncCtx({ cooldownMs: 60_000 });
    const origEnsure = ctx.kernel.syncAudit.ensureWorkspaceState.bind(ctx.kernel.syncAudit);
    const wrappedChecksums = new SyncChecksumsService({
      kernel: {
        ...ctx.kernel,
        syncAudit: {
          ...ctx.kernel.syncAudit,
          ensureWorkspaceState: (...args) => {
            ensureStateCalls += 1;
            return origEnsure(...args);
          },
        },
      },
      cooldownMs: 60_000,
    });

    await expectInkadeError(
      wrappedChecksums.computeChecksums(ctx.owner, {
        clientId: "cli_chk_proto",
        protocolVersion: 2,
        clientSyncSeq: 0,
        syncEpoch: "ep_any",
      }),
      { code: "PROTOCOL_VERSION_MISMATCH", status: 400 },
    );
    await expectInkadeError(
      wrappedChecksums.computeChecksums(ctx.owner, {
        clientId: "cli_chk_proto",
        protocolVersion: 0,
        clientSyncSeq: 0,
        syncEpoch: "ep_any",
      }),
      { code: "VALIDATION_ERROR", status: 400 },
    );
    await expectInkadeError(
      wrappedChecksums.checksumsRaw(ctx.owner, {
        clientId: "cli_chk_proto",
        protocolVersion: 2,
        entityTypes: ["legacy_foo"],
      }),
      { code: "PROTOCOL_VERSION_MISMATCH", status: 400 },
    );
    expect(ensureStateCalls).toBe(0);

    await expectInkadeError(
      ctx.pullService.pullRaw(ctx.owner, { maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION - 1, mode: "legacy_full" }),
      { code: "PROTOCOL_VERSION_MISMATCH", status: 400 },
    );
    await expectInkadeError(
      ctx.pullService.pullRaw(ctx.owner, { minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION + 1, mode: "legacy_full" }),
      { code: "PROTOCOL_VERSION_MISMATCH", status: 400 },
    );
    await expectInkadeError(
      ctx.pullService.pullRaw(ctx.owner, {
        minProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION + 1,
        maxProtocolVersion: SYNC_WIRE_PROTOCOL_VERSION - 1,
      }),
      { code: "VALIDATION_ERROR", status: 400 },
    );
    await expectInkadeError(
      ctx.pullService.pullRaw(ctx.owner, "not-an-object"),
      { code: "VALIDATION_ERROR", status: 400 },
    );
    await expectInkadeError(
      wrappedChecksums.checksumsRaw(ctx.owner, null),
      { code: "VALIDATION_ERROR", status: 400 },
    );
  });
});
