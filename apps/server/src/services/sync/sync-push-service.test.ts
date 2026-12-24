import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asTaskId,
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  LOCAL_SYNC_STORAGE_VERSION,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentId,
  type InkadeEvent,
  type ProjectId,
  type TaskId,
  type TokenScope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createInkadeClient } from "@inkade/sdk";
import { createSdkSyncTransport, SyncEngine } from "@inkade/sync-engine";
import {
  createSqliteSyncAdapters,
  type SqliteExecutor,
} from "@inkade/sync-engine/sqlite-adapter";
import type { ServerLogger } from "../../logger.ts";
import { isEventVisibleToScope } from "../../realtime/sse-hub.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  startTestServer,
} from "../../test/harness.ts";
import type { Principal } from "../../types.ts";
import { SyncPushService } from "./sync-push-service.ts";
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

function makeScopedTokenPrincipal(
  workspaceId: Principal["workspaceId"],
  tokenId: string,
  spaceIds: TokenScope["spaceIds"],
): Principal {
  const id = asApiTokenId(tokenId);
  return {
    kind: "token",
    tokenId: id,
    tokenName: tokenId,
    workspaceId,
    scope: {
      permission: "write",
      spaceIds,
      includeDescendants: true,
      denyHardDelete: true,
    },
    actorType: "agent",
    actorId: id,
  };
}

function createRecordingLogger(): {
  readonly logger: ServerLogger;
  readonly warnings: Array<{ readonly obj: unknown; readonly message: string }>;
} {
  const warnings: Array<{ readonly obj: unknown; readonly message: string }> = [];
  const logger = {
    warn: (obj: unknown, message?: string) => {
      warnings.push({ obj, message: message ?? "" });
    },
  } as unknown as ServerLogger;
  return { logger, warnings };
}

describe("SyncPushService project space resolution & logger fault handling", () => {
  test("project patch without inline spaceId resolves via getProjectById and scopes sync.poke", async () => {
    const harness = await createTestApp({ prefix: "inkade-sync-project-poke-", inMemory: true });
    const { kernel, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const projectId = createClientDeterministicId(ID_PREFIXES.project) as ProjectId;
    await kernel.work.createProject(
      owner.workspaceId,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        name: "Scoped Poke Project",
        slug: "scoped-poke-project",
        keyPrefix: "SPP",
      },
      { id: projectId },
    );

    let getTaskByIdCalls = 0;
    let getProjectByIdCalls = 0;
    const origGetTaskById = kernel.work.getTaskById.bind(kernel.work);
    const origGetProjectById = kernel.work.getProjectById.bind(kernel.work);
    kernel.work.getTaskById = (...args) => {
      getTaskByIdCalls += 1;
      return origGetTaskById(...args);
    };
    kernel.work.getProjectById = (...args) => {
      getProjectByIdCalls += 1;
      return origGetProjectById(...args);
    };

    const pokes: Array<InkadeEvent<"sync.poke">> = [];
    sseHub.onPublish((event) => {
      if (event.type === "sync.poke") pokes.push(event);
    });

    const service = new SyncPushService({
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
    });

    const researchToken = makeScopedTokenPrincipal(
      owner.workspaceId,
      "tok_project_research",
      [DEFAULT_SPACE_IDS.research],
    );
    const inboxToken = makeScopedTokenPrincipal(
      owner.workspaceId,
      "tok_project_inbox",
      [DEFAULT_SPACE_IDS.inbox],
    );

    const response = await service.push(researchToken, {
      clientId: "cli_project_poke",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_project_poke",
          clientSeq: 1,
          partitionKey: `project:${projectId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.patch",
            entityType: "project",
            entityId: projectId,
            patch: { name: "Scoped Poke Project Renamed" },
          },
        },
      ],
    });

    expect(response.results[0]?.status).toBe("applied");
    expect(getProjectByIdCalls).toBeGreaterThanOrEqual(1);
    expect(getTaskByIdCalls).toBe(0);
    expect(pokes).toHaveLength(1);
    const poke = pokes[0]!;
    expect(poke.payload.reason).toBe("sync_push");
    expect(
      (poke.payload as { readonly affectedSpaceIds?: readonly string[] }).affectedSpaceIds,
    ).toEqual([DEFAULT_SPACE_IDS.research]);

    const spaces = await kernel.getCachedWorkspaceSpaces(owner.workspaceId);
    expect(isEventVisibleToScope(poke, researchToken.scope, spaces)).toBe(true);
    expect(isEventVisibleToScope(poke, inboxToken.scope, spaces)).toBe(false);
  });

  test("logs staged blob cleanup failures through deps.logger instead of silently swallowing", async () => {
    const harness = await createTestApp({ prefix: "inkade-sync-blob-log-", inMemory: true });
    const { kernel, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const { logger, warnings } = createRecordingLogger();
    const content = "# Blob cleanup warning test\n";
    const contentHash = sha256Hex(content);
    const releaseError = new Error("staged blob unlink failed");
    const blobReader: SyncBlobReader = {
      readAssembledUtf8: (key) =>
        Promise.resolve({
          markdown: content,
          receipt: { key, generation: "00000000-0000-4000-8000-000000000001" },
        }),
      releaseAssembledBlob: () => Promise.reject(releaseError),
    };

    const service = new SyncPushService({
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
      blobReader,
      logger,
    });

    const docId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const response = await service.push(owner, {
      clientId: "cli_blob_cleanup_log",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_blob_cleanup_log",
          clientSeq: 1,
          partitionKey: `doc:${docId}`,
          createdAt: new Date().toISOString(),
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Blob Cleanup Warning",
              contentBlobSha256: contentHash,
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });

    expect(response.results[0]?.status).toBe("applied");
    expect(warnings.some((entry) => entry.message.includes("assembled sync blob"))).toBe(true);
    expect(
      warnings.some((entry) => (entry.obj as { err?: unknown })?.err === releaseError),
    ).toBe(true);
  });

  test("atomic group backward scan supersedes daily redirect body only when a strictly later prose.patch targets that doc", async () => {
    const harness = await createTestApp({ prefix: "inkade-sync-superseded-", inMemory: true });
    const { kernel, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const service = new SyncPushService({
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
    });

    const dailyDate = "2026-12-15";
    const canonicalDailyId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const nowIso = new Date().toISOString();
    const seedRes = await service.push(owner, {
      clientId: "cli_daily_seed",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_daily_seed",
          clientSeq: 1,
          partitionKey: `daily:${dailyDate}`,
          createdAt: nowIso,
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: canonicalDailyId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              title: `Daily · ${dailyDate}`,
              dailyDate,
              contentMarkdown: "INITIAL_DAILY",
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });
    expect(seedRes.results[0]?.status).toBe("applied");
    const seededDaily = await kernel.proseTree.getDocumentById(owner.workspaceId, canonicalDailyId);
    expect(seededDaily).not.toBeNull();
    const baseVersion = seededDaily!.version;

    const localSupersededId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const localKeptId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const groupId = "grp_daily_superseded";

    const response = await service.push(owner, {
      clientId: "cli_daily_superseded",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_daily_superseded",
          clientSeq: 1,
          groupId,
          partitionKey: `daily:${dailyDate}`,
          createdAt: nowIso,
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: localSupersededId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              title: `Daily · ${dailyDate}`,
              dailyDate,
              contentMarkdown: "SHOULD_BE_SUPERSEDED",
              tags: [],
              pinned: false,
            },
          },
        },
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_daily_superseded",
          clientSeq: 2,
          groupId,
          partitionKey: `doc:${canonicalDailyId}`,
          createdAt: nowIso,
          op: {
            op: "prose.patch",
            documentId: localSupersededId,
            baseVersion,
            baseContentSha256: sha256Hex("INITIAL_DAILY"),
            contentMarkdown: "AUTHORITATIVE_PATCH",
            contentSha256: sha256Hex("AUTHORITATIVE_PATCH"),
            referencedAttachmentIds: [],
          },
        },
        {
          mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
          clientId: "cli_daily_superseded",
          clientSeq: 3,
          groupId,
          partitionKey: `daily:${dailyDate}`,
          createdAt: nowIso,
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId: localKeptId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              title: `Daily · ${dailyDate}`,
              dailyDate,
              contentMarkdown: "KEPT_AFTER_PATCH",
              tags: [],
              pinned: false,
            },
          },
        },
      ],
    });

    expect(
      response.results.map((r) => ({ status: r.status, errorCode: r.errorCode, errorMessage: r.errorMessage })),
    ).toEqual([
      { status: "redirected", errorCode: undefined, errorMessage: undefined },
      { status: "applied", errorCode: undefined, errorMessage: undefined },
      { status: "redirected", errorCode: undefined, errorMessage: undefined },
    ]);
    const updatedDaily = await kernel.proseTree.getDocumentById(owner.workspaceId, canonicalDailyId);
    expect(updatedDaily?.contentMarkdown).toContain("AUTHORITATIVE_PATCH");
    expect(updatedDaily?.contentMarkdown).toContain("KEPT_AFTER_PATCH");
    expect(updatedDaily?.contentMarkdown).not.toContain("SHOULD_BE_SUPERSEDED");
  });

  test("atomic group rollback emits GROUP_ABORTED on innocent siblings and settles rejected/conflict roots cleanly via SyncEngine", async () => {
    const createBunExecutor = (db: Database): SqliteExecutor => ({
      exec: (sql) => {
        db.exec(sql);
      },
      run(sql, params) {
        const stmt = db.query(sql);
        const res = params && params.length > 0 ? stmt.run(...(params as never[])) : stmt.run();
        return { changes: res.changes, lastInsertRowid: res.lastInsertRowid };
      },
      get<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
        const stmt = db.query<T, never[]>(sql);
        return (params && params.length > 0 ? stmt.get(...(params as never[])) : stmt.get()) ?? null;
      },
      all<T = Record<string, unknown>>(sql: string, params?: readonly unknown[]) {
        const stmt = db.query<T, never[]>(sql);
        return params && params.length > 0 ? stmt.all(...(params as never[])) : stmt.all();
      },
    });

    const { baseUrl, instance } = await startTestServer({ prefix: "inkade-grp-abort-e2e-" });
    const owner = makeOwnerPrincipal();
    const replicaDb = new Database(":memory:");
    const adapters = createSqliteSyncAdapters(createBunExecutor(replicaDb), "ns_grp_abort");
    const transport = createSdkSyncTransport(createInkadeClient({ baseUrl }));
    const engine = new SyncEngine({
      namespace: "ns_grp_abort",
      replicaStore: adapters.replica,
      outboxStore: adapters.outbox,
      namespaceProtocolVersion: LOCAL_SYNC_STORAGE_VERSION,
      initialOnline: true,
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 3600_000,
      transport,
    });

    try {
      await engine.start();
      await engine.syncNow();

      // Case 1: Non-first member (index 1) REJECTED -> server emits GROUP_ABORTED on M0,
      // client dead-letters M1 (real failure) and blocks innocent M0 (DEPENDENCY_DEAD_LETTERED).
      const tRejOk = createClientDeterministicId(ID_PREFIXES.task) as TaskId;
      const missingDoc = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
      const [mRej0, mRej1] = await engine.enqueueMutationGroup(
        [
          {
            op: "object.upsert",
            entityType: "task",
            entityId: tRejOk,
            payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Innocent Task M0" },
          },
          {
            op: "object.patch",
            entityType: "document",
            entityId: missingDoc,
            patch: { title: "Missing Doc M1" },
          },
        ],
        "grp_reject_idx1",
      );
      await engine.syncNow();

      const dlAfterReject = await adapters.outbox.listDeadLetters();
      expect(dlAfterReject.map((d) => d.mutationId)).toEqual([mRej1!.mutationId]);
      const mutsAfterReject = await adapters.outbox.listMutations();
      const blockedRej0 = mutsAfterReject.find((m) => m.mutationId === mRej0!.mutationId);
      expect(blockedRej0?.status).toBe("blocked_by_dependency");
      expect(blockedRej0?.lastErrorCode).toBe("DEPENDENCY_DEAD_LETTERED");
      expect(await instance.kernel.work.getTaskById(owner.workspaceId, tRejOk)).toBeNull();

      // Clean up case 1 group before testing conflict cases
      const preview = await engine.previewDiscardDeadLetter(mRej1!.mutationId);
      await engine.discardDeadLetter(mRej1!.mutationId, {
        dependentAction: "drop",
        expectedAffectedIds: preview.affectedMutationIds,
      });

      // Verify server directly returns GROUP_ABORTED on innocent sibling (index 0)
      const directRes = await instance.services.syncPush.push(owner, {
        clientId: "cli_grp_direct",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          {
            mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
            clientId: "cli_grp_direct",
            clientSeq: 1,
            groupId: "grp_direct_check",
            partitionKey: `task:${createClientDeterministicId(ID_PREFIXES.task)}`,
            createdAt: new Date().toISOString(),
            op: {
              op: "object.upsert",
              entityType: "task",
              entityId: createClientDeterministicId(ID_PREFIXES.task),
              payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Sibling M0" },
            },
          },
          {
            mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
            clientId: "cli_grp_direct",
            clientSeq: 2,
            groupId: "grp_direct_check",
            partitionKey: `doc:${missingDoc}`,
            createdAt: new Date().toISOString(),
            op: {
              op: "object.patch",
              entityType: "document",
              entityId: missingDoc,
              patch: { title: "Bad M1" },
            },
          },
        ],
      });
      expect(directRes.results[0]?.status).toBe("rejected");
      expect(directRes.results[0]?.errorCode).toBe("GROUP_ABORTED");
      expect(directRes.results[1]?.status).toBe("rejected");
      expect(directRes.results[1]?.errorCode).toBe("NOT_FOUND");

      // Case 2: Non-first member (index 1) CONFLICT + KeepLocal -> M0 enters blocked_by_dependency (DEPENDENCY_CONFLICT),
      // zero dead letters; KeepLocal unblocks M0 and rebases M1 so both commit atomically!
      const conflictTask = await instance.services.task.createTask(owner, {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Server Task v1",
      });
      await instance.services.task.updateTask(owner, conflictTask.id, { title: "Server Task v2" });
      await engine.syncNow();

      const tKeepOk = createClientDeterministicId(ID_PREFIXES.task) as TaskId;
      const [mKeep0, mKeep1] = await engine.enqueueMutationGroup(
        [
          {
            op: "object.upsert",
            entityType: "task",
            entityId: tKeepOk,
            payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Sibling Kept M0" },
          },
          {
            op: "object.patch",
            entityType: "task",
            entityId: asTaskId(conflictTask.id),
            expectedVersion: 1,
            patch: { title: "Local Stale Patch M1" },
          },
        ],
        "grp_conflict_keep",
      );
      await engine.syncNow();

      expect(await adapters.outbox.listDeadLetters()).toEqual([]);
      const mutsConflict = await adapters.outbox.listMutations();
      expect(mutsConflict.find((m) => m.mutationId === mKeep1!.mutationId)?.status).toBe("conflict");
      const blockedKeep0 = mutsConflict.find((m) => m.mutationId === mKeep0!.mutationId);
      expect(blockedKeep0?.status).toBe("blocked_by_dependency");
      expect(blockedKeep0?.lastErrorCode).toBe("DEPENDENCY_CONFLICT");
      expect(await instance.kernel.work.getTaskById(owner.workspaceId, tKeepOk)).toBeNull();

      await engine.resolveConflictKeepLocal(mKeep1!.mutationId);
      await engine.syncNow();

      expect(await adapters.outbox.listDeadLetters()).toEqual([]);
      expect(await adapters.outbox.listMutations()).toEqual([]);
      expect((await instance.kernel.work.getTaskById(owner.workspaceId, tKeepOk))?.title).toBe("Sibling Kept M0");
      expect((await instance.kernel.work.getTaskById(owner.workspaceId, conflictTask.id))?.title).toBe(
        "Local Stale Patch M1",
      );

      // Case 3: Non-first member (index 1) CONFLICT + AcceptServer -> M0 transitions to CONFLICT_DISCARDED_DEPENDENCY (not dead-lettered)
      const tAccOk = createClientDeterministicId(ID_PREFIXES.task) as TaskId;
      const [mAcc0, mAcc1] = await engine.enqueueMutationGroup(
        [
          {
            op: "object.upsert",
            entityType: "task",
            entityId: tAccOk,
            payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Sibling Discarded M0" },
          },
          {
            op: "object.patch",
            entityType: "task",
            entityId: asTaskId(conflictTask.id),
            expectedVersion: 1,
            patch: { title: "Local Discarded Patch M1" },
          },
        ],
        "grp_conflict_accept",
      );
      await engine.syncNow();
      expect(await adapters.outbox.listDeadLetters()).toEqual([]);
      await engine.resolveConflictAcceptServer(mAcc1!.mutationId);
      const afterAcceptMuts = await adapters.outbox.listMutations();
      expect(await adapters.outbox.listDeadLetters()).toEqual([]);
      const blockedAcc0 = afterAcceptMuts.find((m) => m.mutationId === mAcc0!.mutationId);
      expect(blockedAcc0?.status).toBe("blocked_by_dependency");
      expect(blockedAcc0?.lastErrorCode).toBe("CONFLICT_DISCARDED_DEPENDENCY");
      expect(await instance.kernel.work.getTaskById(owner.workspaceId, tAccOk)).toBeNull();

      // Clean up case 3 blocked mutation before testing case 4
      const previewAcc0 = await engine.previewDiscardBlockedMutation(mAcc0!.mutationId);
      await engine.discardBlockedMutation(mAcc0!.mutationId, {
        dependentAction: "drop",
        expectedAffectedIds: previewAcc0.affectedMutationIds,
      });

      // Case 4: Non-first member (index 1) is an LWW project object.patch rejected with VERSION_CONFLICT.
      // Server rolls back M0 with GROUP_ABORTED; client auto-rebases M1 AND re-queues innocent M0 to pending
      // (zero dead letters) so the re-queued atomic group commits both mutations cleanly!
      const staleProject = await instance.services.project.createProject(owner, {
        spaceId: DEFAULT_SPACE_IDS.research,
        name: "Server Project v1",
      });
      await instance.services.project.updateProject(owner, staleProject.id, {
        name: "Server Project v2",
      });
      await engine.syncNow();

      const tRebaseOk = createClientDeterministicId(ID_PREFIXES.task) as TaskId;
      await engine.enqueueMutationGroup(
        [
          {
            op: "object.upsert",
            entityType: "task",
            entityId: tRebaseOk,
            payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Sibling Auto-Rebased M0" },
          },
          {
            op: "object.patch",
            entityType: "project",
            entityId: staleProject.id,
            expectedVersion: 1,
            patch: { name: "Local Rebased Project Name" },
          },
        ],
        "grp_reject_lww_rebase",
      );
      await engine.syncNow();
      await engine.syncNow();

      expect(await adapters.outbox.listDeadLetters()).toEqual([]);
      expect(await adapters.outbox.listMutations()).toEqual([]);
      expect((await instance.kernel.work.getTaskById(owner.workspaceId, tRebaseOk))?.title).toBe(
        "Sibling Auto-Rebased M0",
      );
      expect((await instance.kernel.work.getProjectById(owner.workspaceId, staleProject.id))?.name).toBe(
        "Local Rebased Project Name",
      );
    } finally {
      await engine.stop();
      replicaDb.close();
    }
  });

  test("bounds lastPrunedAtByWorkspace LRU cache so evicted workspaces re-run pruning while retained workspaces stay throttled", async () => {
    const harness = await createTestApp({ prefix: "inkade-sync-prune-lru-", inMemory: true });
    const { kernel, services, sseHub } = harness.instance;
    const prunedWorkspaces: string[] = [];
    const origPrune = kernel.syncAudit.pruneAppliedMutationsOlderThan.bind(kernel.syncAudit);
    const origEnsureState = kernel.syncAudit.ensureWorkspaceState.bind(kernel.syncAudit);
    kernel.syncAudit.pruneAppliedMutationsOlderThan = (workspaceId, cutoffIso) => {
      prunedWorkspaces.push(workspaceId);
      return Promise.resolve(workspaceId.startsWith("ws_prune_") ? 0 : origPrune(workspaceId, cutoffIso));
    };
    kernel.syncAudit.ensureWorkspaceState = (workspaceId) =>
      workspaceId.startsWith("ws_prune_")
        ? Promise.resolve({
            workspaceId,
            syncEpoch: "ep_prune",
            currentSeq: 0,
            minRetainedSeq: 0,
            schemaVersion: 1,
            updatedAt: new Date().toISOString(),
          })
        : origEnsureState(workspaceId);

    const service = new SyncPushService({
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
      maxTrackedPruneWorkspaces: 2,
    });

    const pushEmpty = (workspaceId: string) =>
      service.push(
        { ...makeOwnerPrincipal(), workspaceId: workspaceId as Principal["workspaceId"] },
        {
          clientId: "cli_prune_lru",
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: [],
        },
      );

    await pushEmpty("ws_prune_1");
    await pushEmpty("ws_prune_2");
    await pushEmpty("ws_prune_1"); // throttled
    expect(prunedWorkspaces).toEqual(["ws_prune_1", "ws_prune_2"]);

    // Pushing ws_prune_3 evicts LRU ws_prune_2 (since ws_prune_1 was inserted first, then read with touchLru:false -> ws_prune_1 is evicted).
    await pushEmpty("ws_prune_3");
    await pushEmpty("ws_prune_2"); // still retained, stays throttled
    await pushEmpty("ws_prune_1"); // evicted, prunes again
    expect(prunedWorkspaces).toEqual([
      "ws_prune_1",
      "ws_prune_2",
      "ws_prune_3",
      "ws_prune_1",
    ]);
  });
});
