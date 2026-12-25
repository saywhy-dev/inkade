import { describe, expect, test } from "bun:test";
import type { SyncPushRequest, SyncPushResponse } from "@inkade/core";
import {
  asAttachmentId,
  asDocumentId,
  asSpaceId,
  asTaskId,
  ENTITY_TYPE_MANIFEST_HASH,
  sha256Hex,
  SYNC_LOCAL_INBOX_SPACE_ID,
  SYNC_MAX_PROTOCOL_VERSION,
} from "@inkade/core/pure";
import { InMemoryMigrationCheckpointStore } from "./checkpoint.ts";
import type { MigrationTargetPreflightInfo } from "./preflight.ts";
import {
  MigrationOrchestratorError,
  runMigrationOrchestrator,
  type MigrationEntityRecord,
  type MigrationSourceAdapter,
  type MigrationTargetAdapter,
} from "./orchestrator.ts";

function makeFakeTarget(options?: {
  readonly preflight?: Partial<MigrationTargetPreflightInfo>;
  readonly initialEntities?: readonly MigrationEntityRecord[];
  readonly failOnBatch?: number;
  readonly redirectEntityIds?: ReadonlyMap<string, string>;
  readonly onPush?: (req: SyncPushRequest, info: { tier: number; idempotencyKey: string }) => void;
  readonly onUpload?: (localId: string) => Promise<void>;
}) {
  const entities = new Map<string, MigrationEntityRecord>(
    (options?.initialEntities ?? []).map((e) => [`${e.entityType}:${e.id}`, e]),
  );
  const purgedSeeds: string[] = [];
  let seedsRemaining = [...(options?.preflight?.pristineSeedDocumentIds ?? [])];
  let pushCalls = 0;
  let activeUploads = 0;
  let maxActiveUploads = 0;
  const seenIdempotencyKeys = new Set<string>();
  const uploadedAttachments = new Map<string, string>();

  const adapter: MigrationTargetAdapter = {
    getPreflightInfo() {
      return Promise.resolve({
        targetWorkspaceId: "ws_remote",
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 4,
        canWrite: true,
        userDocumentCount: 0,
        userTaskCount: 0,
        userProjectCount: 0,
        ...options?.preflight,
        pristineSeedDocumentIds: seedsRemaining,
      });
    },
    listEntities() {
      return Promise.resolve([...entities.values()]);
    },
    purgePristineSeeds(documentIds) {
      purgedSeeds.push(...documentIds);
      seedsRemaining = [];
      return Promise.resolve();
    },
    async uploadAttachment(input) {
      activeUploads += 1;
      maxActiveUploads = Math.max(maxActiveUploads, activeUploads);
      try {
        await options?.onUpload?.(input.localId);
        const remoteId = input.mappedId;
        uploadedAttachments.set(input.localId, remoteId);
        return { remoteId };
      } finally {
        activeUploads -= 1;
      }
    },
    pushBatch(request, context) {
      pushCalls += 1;
      if (options?.failOnBatch === pushCalls) {
        return Promise.reject(new Error("Simulated transient network failure"));
      }
      seenIdempotencyKeys.add(context.idempotencyKey);
      options?.onPush?.(request, { tier: context.tier, idempotencyKey: context.idempotencyKey });

      const results = request.mutations.map((env) => {
        const op = env.op;
        if (op.op === "object.upsert") {
          const redirected = options?.redirectEntityIds?.get(op.entityId);
          const finalId = redirected ?? op.entityId;
          entities.set(`${op.entityType}:${finalId}`, {
            entityType: op.entityType,
            id: finalId,
          });
          if (redirected) {
            return {
              mutationId: env.mutationId,
              status: "redirected" as const,
              entityType: op.entityType,
              entityId: op.entityId,
              canonicalEntityId: redirected,
            };
          }
          return {
            mutationId: env.mutationId,
            status: "applied" as const,
            entityType: op.entityType,
            entityId: op.entityId,
          };
        }
        return {
          mutationId: env.mutationId,
          status: "applied" as const,
        };
      });

      const response: SyncPushResponse = {
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        workspaceSchemaVersion: 4,
        syncEpoch: "ep_1",
        serverCurrentSeq: pushCalls * 10,
        results,
      };
      return Promise.resolve(response);
    },
  };

  return {
    adapter,
    entities,
    purgedSeeds,
    seenIdempotencyKeys,
    uploadedAttachments,
    getPushCalls: () => pushCalls,
    getMaxActiveUploads: () => maxActiveUploads,
  };
}

function makeSource(entities: readonly MigrationEntityRecord[], attachments: readonly { localId: string; filename: string }[] = []): MigrationSourceAdapter {
  return {
    listEntities() {
      return Promise.resolve(entities);
    },
    listAttachments() {
      return Promise.resolve(attachments);
    },
    readAttachmentBytes() {
      return Promise.resolve(new Uint8Array([1, 2, 3, 4]));
    },
    buildMutationOps(record, ctx) {
      if (record.entityType === "space") {
        return {
          op: "object.upsert",
          entityType: "space",
          entityId: asSpaceId(ctx.mappedEntityId),
          payload: {
            name: record.slug ?? record.id,
            slug: ctx.slugOverride ?? record.slug ?? record.id,
          },
        };
      }
      if (record.entityType === "task") {
        const rawSpace = typeof ctx.remappedData?.["spaceId"] === "string"
          ? ctx.remappedData["spaceId"]
          : "spc_inbox";
        return {
          op: "object.upsert",
          entityType: "task",
          entityId: asTaskId(ctx.mappedEntityId),
          payload: {
            spaceId: asSpaceId(rawSpace),
            title: typeof ctx.remappedData?.["title"] === "string" ? ctx.remappedData["title"] : record.id,
          },
        };
      }
      if (record.entityType === "document") {
        const rawSpace = typeof ctx.remappedData?.["spaceId"] === "string"
          ? ctx.remappedData["spaceId"]
          : "spc_inbox";
        return {
          op: "object.upsert",
          entityType: "document",
          entityId: asDocumentId(ctx.mappedEntityId),
          payload: {
            spaceId: asSpaceId(rawSpace),
            kind: "article",
            title: record.id,
            contentMarkdown: ctx.rewrittenMarkdown ?? "",
          },
        };
      }
      return null;
    },
  };
}

describe("migration-core orchestrator", () => {
  test("blank_remote purges pristine seeds when authorized, limits attachment concurrency, rewrites markdown safely, and reconciles 0 diff", async () => {
    const store = new InMemoryMigrationCheckpointStore();
    const capturedDocMarkdown = new Map<string, string>();
    const target = makeFakeTarget({
      preflight: { pristineSeedDocumentIds: ["doc_seed_1"] },
      onUpload: async () => {
        await new Promise((r) => setTimeout(r, 10));
      },
      onPush: (req) => {
        for (const env of req.mutations) {
          if (env.op.op === "object.upsert" && env.op.entityType === "document" && env.op.payload.contentMarkdown !== undefined) {
            capturedDocMarkdown.set(env.op.entityId, env.op.payload.contentMarkdown);
          }
        }
      },
    });

    const source = makeSource(
      [
        { entityType: "space", id: "spc_main", slug: "main" },
        {
          entityType: "document",
          id: "doc_1",
          data: { spaceId: "spc_main" },
          markdown:
            "Pic ![a](/api/v1/attachments/att_1/download)\n```\n/api/v1/attachments/att_1/download\n```",
        },
      ],
      [
        { localId: "att_1", filename: "a.png" },
        { localId: "att_2", filename: "b.png" },
        { localId: "att_3", filename: "c.png" },
        { localId: "att_4", filename: "d.png" },
      ],
    );

    // Fails closed without seed purge authorization.
    try {
      await runMigrationOrchestrator({
        mode: "blank_remote",
        runId: "run_blocked",
        source,
        target: target.adapter,
      });
      expect.unreachable("Expected pristine seed purge block");
    } catch (error) {
      expect(error).toBeInstanceOf(MigrationOrchestratorError);
      expect(String(error)).toContain("REMOTE_WORKSPACE_PRISTINE_SEEDS");
    }

    const result = await runMigrationOrchestrator({
      mode: "blank_remote",
      runId: "run_blank_ok",
      blankRemoteSeedPolicy: "clear_pristine_seeds",
      attachmentConcurrency: 2,
      source,
      target: target.adapter,
      checkpointStore: store,
      nowIso: () => "2026-12-24T00:00:00.000Z",
    });

    expect(target.purgedSeeds).toEqual(["doc_seed_1"]);
    expect(target.getMaxActiveUploads()).toBeLessThanOrEqual(2);
    expect(result.uploadedAttachments).toBe(4);
    expect(result.reconciliation.verified).toBe(true);
    expect(result.reconciliation.totalDiff).toBe(0);
    expect(result.checkpoint.phase).toBe("complete");
    expect(capturedDocMarkdown.get("doc_1")).toContain("/api/v1/attachments/att_1/download");
    expect(asAttachmentId("att_1")).toBe("att_1" as ReturnType<typeof asAttachmentId>);
  });

  test("merge_existing resolves spc_local_inbox + redirects + budget batching + interrupt/resume idempotently", async () => {
    const store = new InMemoryMigrationCheckpointStore();
    const seenTiers: number[] = [];
    const target = makeFakeTarget({
      preflight: {
        userDocumentCount: 1,
        targetSpaceIds: ["spc_inbox"],
      },
      initialEntities: [
        { entityType: "space", id: "spc_inbox", slug: "inbox" },
        { entityType: "document", id: "doc_existing" },
      ],
      redirectEntityIds: new Map([["doc_daily_local", "doc_daily_server"]]),
      failOnBatch: 2,
      onPush: (_req, info) => {
        seenTiers.push(info.tier);
      },
    });

    const source = makeSource([
      { entityType: "space", id: SYNC_LOCAL_INBOX_SPACE_ID, slug: "inbox" },
      { entityType: "space", id: "spc_work", slug: "work" },
      { entityType: "document", id: "doc_daily_local", data: { spaceId: SYNC_LOCAL_INBOX_SPACE_ID }, markdown: "a".repeat(280_000) },
      { entityType: "document", id: "doc_second", data: { spaceId: "spc_work" }, markdown: "b".repeat(280_000) },
    ]);

    // First attempt fails on push batch #2 (leaving batch #1 committed in checkpoint).
    try {
      await runMigrationOrchestrator({
        mode: "merge_existing",
        runId: "run_resume_1",
        source,
        target: target.adapter,
        checkpointStore: store,
        nowIso: () => "2026-12-24T00:00:00.000Z",
      });
      expect.unreachable("Expected transient push failure");
    } catch (error) {
      expect(error).toBeInstanceOf(MigrationOrchestratorError);
    }

    const saved = await store.load("run_resume_1");
    expect(saved).not.toBeNull();
    expect(saved!.completedMutationIds.length).toBeGreaterThan(0);

    // Resume succeeds cleanly without duplicating committed mutations.
    const resumed = await runMigrationOrchestrator({
      mode: "merge_existing",
      runId: "run_resume_1",
      source,
      target: target.adapter,
      checkpointStore: store,
      nowIso: () => "2026-12-24T00:00:01.000Z",
    });

    expect(resumed.reconciliation.verified).toBe(true);
    expect(resumed.reconciliation.totalDiff).toBe(0);
    expect(resumed.idMap.get(SYNC_LOCAL_INBOX_SPACE_ID)).toBe("spc_inbox");
    expect(resumed.idMap.get("doc_daily_local")).toBe("doc_daily_server");
    expect(resumed.checkpoint.phase).toBe("complete");
    // Tier 1 pushed strictly before Tier 4; both >280KB docs split into separate batches.
    expect(seenTiers).toEqual([1, 4, 4]);
  });

  test("Review #8 P1-1/2/3 & P2-8: redirected resume never duplicates committed mutation, same-tier redirects propagate into later batches, and resume still enforces security preflight", async () => {
    const store = new InMemoryMigrationCheckpointStore();
    const pushedMutationIds: string[] = [];
    const pushedDocsByEntityId = new Map<string, string>();
    const target = makeFakeTarget({
      preflight: { targetSpaceIds: ["spc_inbox"] },
      redirectEntityIds: new Map([["doc_a", "doc_canonical_a"]]),
      failOnBatch: 3, // batch 1 = space, batch 2 = doc_a (redirected!), batch 3 = doc_b (fails once!)
      onPush: (req) => {
        for (const env of req.mutations) {
          pushedMutationIds.push(env.mutationId);
          if (env.op.op === "object.upsert" && env.op.entityType === "document") {
            pushedDocsByEntityId.set(env.op.entityId, env.op.payload.contentMarkdown ?? "");
          }
        }
      },
    });

    const source = makeSource([
      { entityType: "space", id: "spc_inbox", slug: "inbox" },
      { entityType: "document", id: "doc_a", data: { spaceId: "spc_inbox" }, markdown: "Daily A" },
      {
        entityType: "document",
        id: "doc_b",
        data: { spaceId: "spc_inbox" },
        markdown: "Link to [[doc_a]] and inkade://doc/doc_a",
      },
    ]);

    try {
      await runMigrationOrchestrator({
        mode: "blank_remote",
        runId: "run_redirect_resume",
        maxBatchSize: 1,
        pushConcurrency: 4,
        source,
        target: target.adapter,
        checkpointStore: store,
        nowIso: () => "2026-12-24T00:00:00.000Z",
      });
      expect.unreachable("Expected batch 3 failure after doc_a redirect");
    } catch (error) {
      expect(error).toBeInstanceOf(MigrationOrchestratorError);
    }

    // P2-8: Even with blankTargetVerified=true in checkpoint, resume MUST fail closed if write permission is revoked.
    const readonlyTarget = makeFakeTarget({
      preflight: { canWrite: false, targetSpaceIds: ["spc_inbox"] },
    });
    try {
      await runMigrationOrchestrator({
        mode: "blank_remote",
        runId: "run_redirect_resume",
        maxBatchSize: 1,
        source,
        target: readonlyTarget.adapter,
        checkpointStore: store,
        nowIso: () => "2026-12-24T00:00:01.000Z",
      });
      expect.unreachable("Expected FORBIDDEN preflight block on resume");
    } catch (error) {
      expect(error).toBeInstanceOf(MigrationOrchestratorError);
      expect(String(error)).toContain("FORBIDDEN");
    }

    // Resume completes doc_b without re-pushing doc_a (P1-1), and doc_b's Markdown reflects doc_canonical_a (P1-3).
    const resumed = await runMigrationOrchestrator({
      mode: "blank_remote",
      runId: "run_redirect_resume",
      maxBatchSize: 1,
      pushConcurrency: 4,
      source,
      target: target.adapter,
      checkpointStore: store,
      nowIso: () => "2026-12-24T00:00:02.000Z",
    });

    expect(resumed.reconciliation.verified).toBe(true);
    expect(resumed.checkpoint.phase).toBe("complete");
    // Exactly 3 unique mutations pushed across both attempts (space, doc_a, doc_b) — zero duplicate push of doc_a!
    expect(pushedMutationIds.length).toBe(3);
    expect(new Set(pushedMutationIds).size).toBe(3);
    expect(pushedDocsByEntityId.get("doc_b")).toBe("Link to [[doc_canonical_a]] and inkade://doc/doc_canonical_a");
  });

  test("Review #9 P1-F1: propagates same-tier redirects into dependent document Markdown under default maxBatchSize=100", async () => {
    const pushedDocsByEntityId = new Map<string, string>();
    const target = makeFakeTarget({
      preflight: { targetSpaceIds: ["spc_inbox"] },
      redirectEntityIds: new Map([["doc_a", "doc_canonical_a"]]),
      onPush: (req) => {
        for (const env of req.mutations) {
          if (env.op.op === "object.upsert" && env.op.entityType === "document") {
            pushedDocsByEntityId.set(env.op.entityId, env.op.payload.contentMarkdown ?? "");
          }
        }
      },
    });

    const source = makeSource([
      { entityType: "space", id: "spc_inbox", slug: "inbox" },
      { entityType: "document", id: "doc_a", data: { spaceId: "spc_inbox" }, markdown: "Daily A" },
      {
        entityType: "document",
        id: "doc_b",
        data: { spaceId: "spc_inbox" },
        markdown: "Link to [[doc_a]] and inkade://doc/doc_a",
      },
    ]);

    // Intentionally omit `maxBatchSize` (defaults to 100) so doc_a and doc_b would otherwise share one batch.
    const result = await runMigrationOrchestrator({
      mode: "blank_remote",
      runId: "run_same_batch_redirect",
      source,
      target: target.adapter,
      nowIso: () => "2026-12-24T00:00:00.000Z",
    });

    expect(result.reconciliation.verified).toBe(true);
    expect(pushedDocsByEntityId.get("doc_b")).toBe("Link to [[doc_canonical_a]] and inkade://doc/doc_canonical_a");
  });

  test("Review #10 P1-1: rewrites earlier forward-referencing doc and intra-group member when a later doc is redirected", async () => {
    const pushedDocsByEntityId = new Map<string, string>();
    const target = makeFakeTarget({
      preflight: { targetSpaceIds: ["spc_inbox"] },
      redirectEntityIds: new Map([["doc_z", "doc_canonical_z"]]),
      onPush: (req) => {
        for (const env of req.mutations) {
          if (env.op.op === "object.upsert" && env.op.entityType === "document") {
            pushedDocsByEntityId.set(env.op.entityId, env.op.payload.contentMarkdown ?? "");
          }
        }
      },
    });

    const source = makeSource([
      { entityType: "space", id: "spc_inbox", slug: "inbox" },
      // Forward reference: doc_a sorts BEFORE doc_z and references doc_z!
      {
        entityType: "document",
        id: "doc_a",
        data: { spaceId: "spc_inbox" },
        markdown: "Forward link to [[doc_z]] and inkade://doc/doc_z",
      },
      // Intra-group reference: doc_g1 and doc_z share one groupId.
      {
        entityType: "document",
        id: "doc_g1",
        groupId: "grp_shared",
        data: { spaceId: "spc_inbox" },
        markdown: "Group link to [[doc_z]]",
      },
      {
        entityType: "document",
        id: "doc_z",
        groupId: "grp_shared",
        data: { spaceId: "spc_inbox" },
        markdown: "Redirected target Z",
      },
    ]);

    const result = await runMigrationOrchestrator({
      mode: "blank_remote",
      runId: "run_forward_and_group_redirect",
      source,
      target: target.adapter,
      nowIso: () => "2026-12-24T00:00:00.000Z",
    });

    expect(result.reconciliation.verified).toBe(true);
    expect(pushedDocsByEntityId.get("doc_a")).toBe(
      "Forward link to [[doc_canonical_z]] and inkade://doc/doc_canonical_z",
    );
    expect(pushedDocsByEntityId.get("doc_g1")).toBe("Group link to [[doc_canonical_z]]");
  });

  test("Review #11 P1-1: resumes interrupted redirect_rewrite idempotently and handles cross-tier doc->task redirects", async () => {
    const store = new InMemoryMigrationCheckpointStore();
    const pushedDocsByEntityId = new Map<string, string>();
    const target = makeFakeTarget({
      preflight: { targetSpaceIds: ["spc_inbox"] },
      redirectEntityIds: new Map([
        ["doc_z", "doc_canonical_z"],
        ["tsk_1", "tsk_canonical_1"],
      ]),
      // Batch 1 = space, Batch 2 = doc_a + doc_z (redirects doc_z), Batch 3 = tsk_1 (redirects tsk_1),
      // Batch 4 = redirect_rewrite of doc_a -> fail on Batch 4 to simulate crash right before rewrite!
      failOnBatch: 4,
      onPush: (req) => {
        for (const env of req.mutations) {
          if (env.op.op === "object.upsert" && env.op.entityType === "document") {
            pushedDocsByEntityId.set(env.op.entityId, env.op.payload.contentMarkdown ?? "");
          }
        }
      },
    });

    const source = makeSource([
      { entityType: "space", id: "spc_inbox", slug: "inbox" },
      {
        entityType: "document",
        id: "doc_a",
        data: { spaceId: "spc_inbox" },
        markdown: "See [[doc_z]] and task [[tsk_1]]",
      },
      { entityType: "document", id: "doc_z", data: { spaceId: "spc_inbox" }, markdown: "Target Z" },
      { entityType: "task", id: "tsk_1", data: { spaceId: "spc_inbox", title: "Task 1" } },
    ]);

    try {
      await runMigrationOrchestrator({
        mode: "blank_remote",
        runId: "run_resume_redirect_rewrite",
        source,
        target: target.adapter,
        checkpointStore: store,
        nowIso: () => "2026-12-24T00:00:00.000Z",
      });
      expect.unreachable("Expected interruption right before redirect_rewrite batch");
    } catch (error) {
      expect(error).toBeInstanceOf(MigrationOrchestratorError);
    }

    // Before resume, doc_a still had stale IDs.
    expect(pushedDocsByEntityId.get("doc_a")).toBe("See [[doc_z]] and task [[tsk_1]]");

    // Resume must pick up persisted redirects from checkpoint and execute redirect_rewrite for both doc_z & tsk_1!
    const resumed = await runMigrationOrchestrator({
      mode: "blank_remote",
      runId: "run_resume_redirect_rewrite",
      source,
      target: target.adapter,
      checkpointStore: store,
      nowIso: () => "2026-12-24T00:00:01.000Z",
    });
    expect(resumed.reconciliation.verified).toBe(true);
    expect(pushedDocsByEntityId.get("doc_a")).toBe("See [[doc_canonical_z]] and task [[tsk_canonical_1]]");
  });

  test("Review #12 P1-2: passes isRedirectRewrite and targetDocumentState (in-run and crash-resume seeded from targetBefore)", async () => {
    const store = new InMemoryMigrationCheckpointStore();
    const observedContexts: Array<{
      readonly id: string;
      readonly isRedirectRewrite?: boolean | undefined;
      readonly version?: number | undefined;
      readonly contentSha256?: string | undefined;
      readonly op: string;
    }> = [];
    const docVersions = new Map<string, number>();
    const docBodies = new Map<string, string>();

    const target = makeFakeTarget({
      preflight: { targetSpaceIds: ["spc_inbox"] },
      redirectEntityIds: new Map([["doc_z", "doc_canonical_z"]]),
      failOnBatch: 3, // batch 1 = space, batch 2 = doc_a + doc_z (redirects doc_z), batch 3 = redirect_rewrite -> fail once!
      onPush: (req) => {
        for (const env of req.mutations) {
          if (env.op.op === "object.upsert" && env.op.entityType === "document") {
            docVersions.set(env.op.entityId, 1);
            docBodies.set(env.op.entityId, env.op.payload.contentMarkdown ?? "");
          } else if (env.op.op === "prose.patch") {
            const nextV = (docVersions.get(env.op.documentId) ?? 1) + 1;
            docVersions.set(env.op.documentId, nextV);
            docBodies.set(env.op.documentId, env.op.contentMarkdown ?? "");
          }
        }
      },
    });
    const origPushBatch = target.adapter.pushBatch.bind(target.adapter);
    const wrappedTarget: MigrationTargetAdapter = {
      ...target.adapter,
      listEntities: () =>
        Promise.resolve(
          [...target.entities.values()].map((e) =>
            e.entityType === "document"
              ? {
                  ...e,
                  markdown: docBodies.get(e.id) ?? "",
                  data: { version: docVersions.get(e.id) ?? 1, contentMarkdown: docBodies.get(e.id) ?? "" },
                }
              : e,
          ),
        ),
      pushBatch: async (req, ctx) => {
        const res = await origPushBatch(req, ctx);
        const byId = new Map(req.mutations.map((m) => [m.mutationId, m]));
        return {
          ...res,
          results: res.results.map((r) => {
            const env = byId.get(r.mutationId);
            if (env?.op.op === "object.upsert" && env.op.entityType === "document" && r.status === "applied") {
              return { ...r, newVersion: 1 };
            }
            if (env?.op.op === "prose.patch" && r.status === "applied") {
              return { ...r, newVersion: (docVersions.get(env.op.documentId) ?? 1) };
            }
            return r;
          }),
        };
      },
    };

    const source: MigrationSourceAdapter = {
      listEntities: () =>
        Promise.resolve([
          { entityType: "space", id: "spc_inbox", slug: "inbox" },
          { entityType: "document", id: "doc_a", data: { spaceId: "spc_inbox" }, markdown: "See [[doc_z]]" },
          { entityType: "document", id: "doc_z", data: { spaceId: "spc_inbox" }, markdown: "Target Z" },
        ]),
      buildMutationOps(record, ctx) {
        if (record.entityType === "space") {
          return { op: "object.upsert", entityType: "space", entityId: asSpaceId(ctx.mappedEntityId), payload: { name: "Inbox", slug: "inbox" } };
        }
        if (record.entityType === "document") {
          if (ctx.isRedirectRewrite && ctx.targetDocumentState) {
            const nextMd = ctx.rewrittenMarkdown ?? "";
            const baseSha = ctx.targetDocumentState.contentSha256 ?? sha256Hex(ctx.targetDocumentState.contentMarkdown ?? "");
            observedContexts.push({ id: record.id, isRedirectRewrite: true, version: ctx.targetDocumentState.version, contentSha256: baseSha, op: "prose.patch" });
            return {
              op: "prose.patch",
              documentId: asDocumentId(ctx.mappedEntityId),
              baseVersion: ctx.targetDocumentState.version,
              baseContentSha256: baseSha,
              contentSha256: sha256Hex(nextMd),
              contentMarkdown: nextMd,
              referencedAttachmentIds: [],
            };
          }
          observedContexts.push({ id: record.id, isRedirectRewrite: ctx.isRedirectRewrite, version: ctx.targetDocumentState?.version, op: "object.upsert" });
          return {
            op: "object.upsert",
            entityType: "document",
            entityId: asDocumentId(ctx.mappedEntityId),
            payload: { spaceId: asSpaceId("spc_inbox"), kind: "article", title: record.id, contentMarkdown: ctx.rewrittenMarkdown ?? "" },
          };
        }
        return null;
      },
    };

    try {
      await runMigrationOrchestrator({
        mode: "blank_remote",
        runId: "run_p12_target_state",
        source,
        target: wrappedTarget,
        checkpointStore: store,
        nowIso: () => "2026-12-24T00:00:00.000Z",
      });
      expect.unreachable("Expected failure before redirect_rewrite");
    } catch (error) {
      expect(error).toBeInstanceOf(MigrationOrchestratorError);
    }

    const inRunRewrite = observedContexts.find((c) => c.id === "doc_a" && c.isRedirectRewrite);
    expect(inRunRewrite?.op).toBe("prose.patch");
    expect(inRunRewrite?.version).toBe(1);
    expect(inRunRewrite?.contentSha256).toBe(sha256Hex("See [[doc_z]]"));

    // Clear observedContexts and simulate crash-resume: targetBefore must seed doc_a version=1 and contentMarkdown="See [[doc_z]]".
    observedContexts.length = 0;
    const resumed = await runMigrationOrchestrator({
      mode: "blank_remote",
      runId: "run_p12_target_state",
      source,
      target: wrappedTarget,
      checkpointStore: store,
      nowIso: () => "2026-12-24T00:00:01.000Z",
    });
    expect(resumed.reconciliation.verified).toBe(true);
    const resumeRewrite = observedContexts.find((c) => c.id === "doc_a" && c.isRedirectRewrite);
    expect(resumeRewrite?.op).toBe("prose.patch");
    expect(resumeRewrite?.version).toBe(1);
    expect(resumeRewrite?.contentSha256).toBe(sha256Hex("See [[doc_z]]"));
    expect(docBodies.get("doc_a")).toBe("See [[doc_canonical_z]]");
  });

  test("Review #12-R2 R2-3: skips redirect_rewrite on mutually referencing redirected Daily docs without overwriting canonical bodies and emits explicit warnings", async () => {
    const prosePatches: string[] = [];
    const docUpserts: string[] = [];
    const target = makeFakeTarget({
      preflight: { targetSpaceIds: ["spc_inbox"] },
      redirectEntityIds: new Map([
        ["doc_daily_a", "doc_canon_a"],
        ["doc_daily_b", "doc_canon_b"],
      ]),
      onPush: (req) => {
        for (const env of req.mutations) {
          if (env.op.op === "prose.patch") prosePatches.push(env.op.documentId);
          if (env.op.op === "object.upsert" && env.op.entityType === "document") docUpserts.push(env.op.entityId);
        }
      },
    });
    const source: MigrationSourceAdapter = {
      listEntities: () =>
        Promise.resolve([
          { entityType: "space", id: "spc_inbox", slug: "inbox" },
          { entityType: "document", id: "doc_daily_a", data: { spaceId: "spc_inbox" }, markdown: "See [[doc_daily_b]]" },
          { entityType: "document", id: "doc_daily_b", data: { spaceId: "spc_inbox" }, markdown: "Back to [[doc_daily_a]]" },
        ]),
      buildMutationOps(record, ctx) {
        if (record.entityType === "space") {
          return { op: "object.upsert", entityType: "space", entityId: asSpaceId(ctx.mappedEntityId), payload: { name: "Inbox", slug: "inbox" } };
        }
        if (record.entityType === "document") {
          if (ctx.isRedirectRewrite) {
            prosePatches.push(`unexpected:${record.id}`);
            return {
              op: "prose.patch",
              documentId: asDocumentId(ctx.mappedEntityId),
              baseVersion: 1,
              baseContentSha256: sha256Hex(""),
              contentSha256: sha256Hex(ctx.rewrittenMarkdown ?? ""),
              contentMarkdown: ctx.rewrittenMarkdown ?? "",
              referencedAttachmentIds: [],
            };
          }
          return {
            op: "object.upsert",
            entityType: "document",
            entityId: asDocumentId(ctx.mappedEntityId),
            payload: { spaceId: asSpaceId("spc_inbox"), kind: "article", title: record.id, contentMarkdown: ctx.rewrittenMarkdown ?? "" },
          };
        }
        return null;
      },
    };

    const result = await runMigrationOrchestrator({
      mode: "blank_remote",
      runId: "run_r23_mutual_daily_redirects",
      source,
      target: target.adapter,
      nowIso: () => "2026-12-24T00:00:00.000Z",
    });

    expect(result.reconciliation.verified).toBe(true);
    expect(prosePatches).toEqual([]);
    expect(docUpserts).toEqual(["doc_daily_a", "doc_daily_b"]);
    const skipWarnings = result.warnings.filter((w) => w.includes("Skipped redirect_rewrite"));
    expect(skipWarnings).toHaveLength(2);
    expect(skipWarnings.some((w) => w.includes("doc_daily_a -> doc_canon_a") && w.includes("doc_daily_b -> doc_canon_b"))).toBe(true);
    expect(skipWarnings.some((w) => w.includes("doc_daily_b -> doc_canon_b") && w.includes("doc_daily_a -> doc_canon_a"))).toBe(true);
  });

  test("C-P1-41: extraToleratedEntityTypes tolerates server-derived object_blob extras while keeping missing IDs and entity_link extras strict", async () => {
    const baseTarget = makeFakeTarget({
      preflight: { targetSpaceIds: ["spc_inbox"] },
      onPush: (req) => {
        for (const env of req.mutations) {
          if (env.op.op === "object.upsert" && env.op.entityType === "document") {
            baseTarget.entities.set("object_blob:eat_server_derived_pdf", {
              entityType: "object_blob",
              id: "eat_server_derived_pdf",
            });
          }
        }
      },
    });
    const source = makeSource([
      { entityType: "space", id: "spc_inbox", slug: "inbox" },
      { entityType: "document", id: "doc_pdf", data: { spaceId: "spc_inbox" }, markdown: "[pdf](/api/v1/attachments/att_1/download)" },
    ]);

    // Default strict mode fails on server-derived extra object_blob.
    let strictErr: unknown;
    try {
      await runMigrationOrchestrator({
        mode: "blank_remote",
        runId: "run_strict_blob_fail",
        source,
        target: baseTarget.adapter,
        nowIso: () => "2026-12-24T00:00:00.000Z",
      });
    } catch (err) {
      strictErr = err;
    }
    expect(strictErr).toBeInstanceOf(MigrationOrchestratorError);
    expect((strictErr as MigrationOrchestratorError).code).toBe("RECONCILIATION_MISMATCH");

    // Tolerating object_blob passes cleanly when zero source entities are missing.
    const tolerated = await runMigrationOrchestrator({
      mode: "blank_remote",
      runId: "run_tolerate_object_blob",
      extraToleratedEntityTypes: new Set(["object_blob"]),
      source,
      target: baseTarget.adapter,
      nowIso: () => "2026-12-24T00:00:00.000Z",
    });
    expect(tolerated.reconciliation.verified).toBe(true);
    expect(tolerated.reconciliation.byEntityType.object_blob?.matched).toBe(true);

    // Extra entity_link is STILL rejected even when object_blob is tolerated.
    const linkTarget = makeFakeTarget({
      preflight: { targetSpaceIds: ["spc_inbox"] },
      onPush: (req) => {
        for (const env of req.mutations) {
          if (env.op.op === "object.upsert" && env.op.entityType === "document") {
            linkTarget.entities.set("object_blob:eat_derived", { entityType: "object_blob", id: "eat_derived" });
            linkTarget.entities.set("entity_link:lnk_extra", { entityType: "entity_link", id: "lnk_extra" });
          }
        }
      },
    });
    let linkErr: unknown;
    try {
      await runMigrationOrchestrator({
        mode: "blank_remote",
        runId: "run_link_still_strict",
        extraToleratedEntityTypes: new Set(["object_blob"]),
        source,
        target: linkTarget.adapter,
        nowIso: () => "2026-12-24T00:00:00.000Z",
      });
    } catch (err) {
      linkErr = err;
    }
    expect(linkErr).toBeInstanceOf(MigrationOrchestratorError);
    expect((linkErr as MigrationOrchestratorError).code).toBe("RECONCILIATION_MISMATCH");
    expect((linkErr as MigrationOrchestratorError).message).toContain("entity_link");

    // Missing object_blob from source is STILL rejected!
    const missingBlobTarget = makeFakeTarget({
      preflight: { targetSpaceIds: ["spc_inbox"] },
    });
    const missingBlobSource = makeSource([
      { entityType: "space", id: "spc_inbox", slug: "inbox" },
      { entityType: "document", id: "doc_pdf", data: { spaceId: "spc_inbox" }, markdown: "" },
      { entityType: "object_blob", id: "eat_missing_from_target" },
    ]);
    let missingErr: unknown;
    try {
      await runMigrationOrchestrator({
        mode: "blank_remote",
        runId: "run_missing_blob_strict",
        extraToleratedEntityTypes: new Set(["object_blob"]),
        source: missingBlobSource,
        target: missingBlobTarget.adapter,
        nowIso: () => "2026-12-24T00:00:00.000Z",
      });
    } catch (err) {
      missingErr = err;
    }
    expect(missingErr).toBeInstanceOf(MigrationOrchestratorError);
    expect((missingErr as MigrationOrchestratorError).code).toBe("RECONCILIATION_MISMATCH");
    expect((missingErr as MigrationOrchestratorError).message).toContain("object_blob");
  });
});
