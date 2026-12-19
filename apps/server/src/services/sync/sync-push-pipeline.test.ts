import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  type DocumentId,
  type InkadeEvent,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushRequest,
  type WorkspaceId,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createCommandPipeline,
  type CommandBulkOptions,
  type CommandGroupMember,
  type CommandPipeline,
  type CommandRunOptions,
} from "../../application/command-pipeline.ts";
import type { DomainCommand } from "../../application/command-contract.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  makeScopedPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import type { Principal } from "../../types.ts";
import { buildScopedIdempotencyClientKey } from "./sync-push-aliases.ts";
import { SyncPushService } from "./sync-push-service.ts";
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

class NoopBlobReader implements SyncBlobReader {
  readAssembledUtf8(): Promise<null> {
    return Promise.resolve(null);
  }

  releaseAssembledBlob(): Promise<boolean> {
    return Promise.resolve(false);
  }
}

interface PipelineCallCounts {
  run: number;
  runGroup: number;
  transports: Array<string | undefined>;
}

/** Wraps the real pipeline to prove which execution mode and ingress Sync Push actually uses. */
class RecordingPipeline implements CommandPipeline {
  readonly calls: PipelineCallCounts = { run: 0, runGroup: 0, transports: [] };

  constructor(private readonly inner: CommandPipeline) {}

  run<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    input: Input,
    execCtx: ExecutionContext,
    options?: CommandRunOptions,
  ): Promise<Output> {
    this.calls.run += 1;
    this.calls.transports.push(execCtx.commandTransport);
    return this.inner.run(command, principal, input, execCtx, options);
  }

  runGroup<Output>(
    members: readonly CommandGroupMember<Output>[],
    principal: Principal,
    execCtx: ExecutionContext,
    options?: CommandRunOptions,
  ): Promise<readonly Output[]> {
    this.calls.runGroup += 1;
    this.calls.transports.push(execCtx.commandTransport);
    return this.inner.runGroup(members, principal, execCtx, options);
  }

  runBulkChunked<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    inputs: readonly Input[],
    execCtx: ExecutionContext,
    options?: CommandBulkOptions,
  ): Promise<readonly Output[]> {
    return this.inner.runBulkChunked(command, principal, inputs, execCtx, options);
  }

  groupEntry<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    input: Input,
  ): CommandGroupMember<Output> {
    return this.inner.groupEntry(command, input);
  }
}

let seqCounter = 1;

function envelope(
  clientId: string,
  partitionKey: string,
  op: SyncMutationOp,
  options: { readonly mutationId?: string | undefined; readonly groupId?: string | undefined } = {},
): SyncMutationEnvelope {
  return {
    mutationId:
      options.mutationId ?? `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
    clientId,
    clientSeq: seqCounter++,
    partitionKey,
    createdAt: new Date().toISOString(),
    op,
    ...(options.groupId !== undefined ? { groupId: options.groupId } : {}),
  };
}

function request(clientId: string, mutations: readonly SyncMutationEnvelope[]): SyncPushRequest {
  return { clientId, protocolVersion: 3, mutations };
}

async function setup(sharedPipeline: boolean) {
  const harness = await createTestApp({ prefix: "inkade-sync-push-pipeline-", inMemory: true });
  const { kernel, services, sseHub } = harness.instance;
  const recording = new RecordingPipeline(createCommandPipeline({ kernel, sseHub }));
  const pokes: InkadeEvent<"sync.poke">[] = [];
  sseHub.onPublish((event) => {
    if (event.type === "sync.poke") pokes.push(event);
  });
  const service = new SyncPushService({
    kernel,
    sseHub,
    documentService: services.document,
    outlineService: services.outline,
    blobReader: new NoopBlobReader(),
    ...(sharedPipeline ? { commandPipeline: recording } : {}),
  });
  return { instance: harness.instance, service, recording, pokes };
}

/**
 * Same wiring as the production server: a pipeline that owns the audit service plus the shared
 * reindex hook. Sync Push itself must stay audit-silent and still trigger the reindex.
 */
async function setupAudited(options: {
  readonly onDocumentChanged?:
    | ((workspaceId: WorkspaceId, documentId: DocumentId) => void)
    | undefined;
}) {
  const harness = await createTestApp({ prefix: "inkade-sync-push-audit-", inMemory: true });
  const { kernel, services, sseHub } = harness.instance;
  const pipeline = createCommandPipeline({
    kernel,
    sseHub,
    auditService: services.audit,
    ...(options.onDocumentChanged !== undefined
      ? { onDocumentChanged: options.onDocumentChanged }
      : {}),
  });
  const pokes: InkadeEvent<"sync.poke">[] = [];
  sseHub.onPublish((event) => {
    if (event.type === "sync.poke") pokes.push(event);
  });
  const service = new SyncPushService({
    kernel,
    sseHub,
    documentService: services.document,
    outlineService: services.outline,
    blobReader: new NoopBlobReader(),
    commandPipeline: pipeline,
    ...(options.onDocumentChanged !== undefined
      ? { onDocumentChanged: options.onDocumentChanged }
      : {}),
  });
  return { instance: harness.instance, service, pokes };
}

describe("SyncPushService → CommandPipeline cutover", () => {
  test("reads staged bodies before the write lock, preserving group order, replays and failure isolation", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const { kernel, services, sseHub } = instance;
    const reads: boolean[] = [];
    const initial = "# First\n\n" + "a".repeat(500_000);
    const changed = "# Second";
    const bodies = new Map([initial, changed].map((body) => [sha256Hex(body), body]));
    const service = new SyncPushService({
      kernel, sseHub, documentService: services.document, outlineService: services.outline,
      commandPipeline: services.commandPipeline,
      blobReader: {
        readAssembledUtf8: (key) => {
          reads.push(kernel.tx.isInTransaction());
          const markdown = bodies.get(key.sha256);
          if (markdown === undefined) return Promise.resolve(null);
          return Promise.resolve({
            markdown,
            receipt: { key, generation: "00000000-0000-4000-8000-000000000001" },
          });
        },
        releaseAssembledBlob: () => Promise.resolve(true),
      },
    });
    const owner = makeOwnerPrincipal();
    const clientId = "cli_body";
    const entityId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const groupId = "group_body";
    const create = envelope(clientId, `doc:${entityId}`, {
      op: "object.upsert", entityType: "document", entityId,
      payload: { kind: "article", spaceId: DEFAULT_SPACE_IDS.research, title: "Staged", contentBlobSha256: sha256Hex(initial), tags: [], pinned: false },
    }, { groupId });
    const update = envelope(clientId, `doc:${entityId}`, {
      op: "prose.patch", documentId: entityId, baseVersion: 1, baseContentSha256: sha256Hex(initial),
      contentSha256: sha256Hex(changed), contentBlobSha256: sha256Hex(changed), referencedAttachmentIds: [],
    }, { groupId });
    const group = request(clientId, [create, update]);
    const applied = await service.push(owner, group);
    expect(applied.results.map((result) => result.status)).toEqual(["applied", "applied"]);
    expect((await kernel.proseTree.getDocumentById(owner.workspaceId, entityId))?.contentMarkdown).toBe(changed);
    expect(reads).toEqual([false, false]);
    bodies.clear();
    const replay = await service.push(owner, request(clientId, [{ ...create, groupId: undefined }]));
    expect(replay.results[0]?.idempotentReplay).toBe(true);
    expect(reads).toHaveLength(2);
    const rejected = await service.push(owner, request(clientId, [envelope(clientId, `doc:${entityId}`, {
      op: "prose.patch", documentId: entityId, baseVersion: 2, baseContentSha256: sha256Hex(changed),
      contentSha256: sha256Hex(initial), contentBlobSha256: sha256Hex(initial), referencedAttachmentIds: [],
    })]));
    expect(rejected.results[0]?.errorCode).toBe("BLOB_NOT_FOUND");
    expect(reads).toEqual([false, false, false]);
  });

  test("runs singles through run, groupId batches through runGroup, and flushes exactly one sync_push poke", async () => {
    const { service, recording, pokes } = await setup(true);
    const owner = makeOwnerPrincipal();
    const clientId = "cli_pipeline_mixed";

    const projectId = createClientDeterministicId(ID_PREFIXES.project);
    const milestoneId = createClientDeterministicId(ID_PREFIXES.projectMilestone);
    const taskId = createClientDeterministicId(ID_PREFIXES.task);
    const spaceId = createClientDeterministicId(ID_PREFIXES.space);

    const res = await service.push(
      owner,
      request(clientId, [
        envelope(clientId, "topo:spaces", {
          op: "object.upsert",
          entityType: "space",
          entityId: spaceId,
          payload: { name: "Pipeline Space", parentId: null },
        }),
        envelope(
          clientId,
          `prj:${projectId}`,
          {
            op: "object.upsert",
            entityType: "project",
            entityId: projectId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              name: "Pipeline Project",
              slug: "pipeline-project",
              keyPrefix: "PLN",
            },
          },
          { groupId: "grp_pipeline_mixed" },
        ),
        envelope(
          clientId,
          `prj:${projectId}`,
          {
            op: "object.upsert",
            entityType: "project_milestone",
            entityId: milestoneId,
            payload: { projectId, name: "Pipeline Milestone" },
          },
          { groupId: "grp_pipeline_mixed" },
        ),
        envelope(
          clientId,
          `prj:${projectId}`,
          {
            op: "object.upsert",
            entityType: "task",
            entityId: taskId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              projectId,
              milestoneId,
              title: "Pipeline task",
            },
          },
          { groupId: "grp_pipeline_mixed" },
        ),
      ]),
    );

    expect(res.results.every((result) => result.status === "applied")).toBe(true);
    expect(recording.calls.run).toBe(1);
    expect(recording.calls.runGroup).toBe(1);
    expect(recording.calls.transports).toEqual(["sync", "sync"]);
    expect(pokes).toHaveLength(1);
    expect(pokes[0]?.payload.reason).toBe("sync_push");
    expect(pokes[0]?.payload.syncSeq).toBe(res.serverCurrentSeq);
    expect(pokes[0]?.payload.syncEpoch).toBe(res.syncEpoch);
    expect(pokes[0]?.actorType).toBe(owner.actorType);
  });

  test("publishes zero pokes when the whole batch is an idempotent replay or a rejection", async () => {
    const { service, pokes } = await setup(false);
    const owner = makeOwnerPrincipal();
    const clientId = "cli_pipeline_noop";
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const replayEnvelope = envelope(clientId, `doc:${docId}`, {
      op: "object.upsert",
      entityType: "document",
      entityId: docId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Replay target",
        contentMarkdown: "replay me",
        tags: [],
        pinned: false,
      },
    });

    const first = await service.push(owner, request(clientId, [replayEnvelope]));
    expect(first.results[0]?.status).toBe("applied");
    expect(pokes).toHaveLength(1);

    const missingId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const noop = await service.push(
      owner,
      request(clientId, [
        replayEnvelope,
        envelope(clientId, `doc:${missingId}`, {
          op: "prose.patch",
          documentId: missingId,
          baseVersion: 1,
          baseContentSha256: sha256Hex(""),
          contentMarkdown: "missing",
          contentSha256: sha256Hex("missing"),
          referencedAttachmentIds: [],
        }),
      ]),
    );

    expect(noop.results[0]?.idempotentReplay).toBe(true);
    expect(noop.results[1]?.status).toBe("rejected");
    // The replay emitted nothing and the rejected mutation wrote nothing: the batch queue stayed
    // empty, so the earlier batch's single poke is still the only one.
    expect(pokes).toHaveLength(1);
  });

  test("a rolled-back atomic group leaks neither rows nor a sync.poke from its committed-in-tx members", async () => {
    const { instance, service, pokes } = await setup(true);
    const owner = makeOwnerPrincipal();
    const clientId = "cli_pipeline_rollback";
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const taskId = createClientDeterministicId(ID_PREFIXES.task);

    const res = await service.push(
      owner,
      request(clientId, [
        envelope(
          clientId,
          "grp:rollback",
          {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Must roll back",
              contentMarkdown: "atomic body",
              tags: [],
              pinned: false,
            },
          },
          { groupId: "grp_pipeline_rollback" },
        ),
        envelope(
          clientId,
          "grp:rollback",
          {
            op: "object.upsert",
            entityType: "task",
            entityId: taskId,
            payload: { spaceId: asSpaceId("spc_missing_for_rollback"), title: "Boom" },
          },
          { groupId: "grp_pipeline_rollback" },
        ),
      ]),
    );

    expect(res.results.every((result) => result.status === "rejected")).toBe(true);
    expect(await instance.kernel.proseTree.getDocumentById(owner.workspaceId, docId)).toBeNull();
    expect(await instance.kernel.work.getTaskById(owner.workspaceId, taskId)).toBeNull();
    expect(pokes).toHaveLength(0);
  });

  test("resolves an intra-group alias to a document created earlier in the same groupId", async () => {
    const { instance, service } = await setup(false);
    const owner = makeOwnerPrincipal();
    const dailyDate = "2099-11-23";

    // Seed the canonical Daily document from one device.
    const canonicalDocId = createClientDeterministicId(ID_PREFIXES.document);
    const seed = await service.push(
      owner,
      request("cli_pipeline_alias_seed", [
        envelope("cli_pipeline_alias_seed", `daily:${dailyDate}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: canonicalDocId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "outline",
            title: `Daily · ${dailyDate}`,
            dailyDate,
            contentMarkdown: "",
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    expect(seed.results[0]?.status).toBe("applied");

    // The same groupId creates a redirecting Daily document and immediately comments on it using
    // the local (pre-redirect) ID: member 2's alias rewrite must see member 1's alias row.
    const redirectDocId = createClientDeterministicId(ID_PREFIXES.document);
    const commentId = createClientDeterministicId(ID_PREFIXES.entityComment);
    const clientId = "cli_pipeline_alias_group";

    const res = await service.push(
      owner,
      request(clientId, [
        envelope(
          clientId,
          `daily:${dailyDate}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: redirectDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "outline",
              title: `Daily · ${dailyDate}`,
              dailyDate,
              contentMarkdown: "",
              tags: [],
              pinned: false,
            },
          },
          { groupId: "grp_pipeline_alias" },
        ),
        envelope(
          clientId,
          `daily:${dailyDate}`,
          {
            op: "relation.mutate",
            relation: "entity_comment",
            action: "create",
            entityId: commentId,
            targetType: "document",
            targetId: redirectDocId,
            input: {
              targetType: "document",
              targetId: redirectDocId,
              anchorKind: "entity",
              color: "amber",
              bodyMarkdown: "Alias-resolved comment",
            },
          },
          { groupId: "grp_pipeline_alias" },
        ),
      ]),
    );

    expect(res.results[0]?.status).toBe("redirected");
    expect(res.results[0]?.canonicalEntityId).toBe(canonicalDocId);
    expect(res.results[1]?.status).toBe("applied");
    const saved = await instance.kernel.object.getCommentById(owner.workspaceId, commentId);
    expect(saved?.targetId).toBe(canonicalDocId);
  });

  test("serializes concurrent duplicates through sync_applied_mutations so only one mutation applies", async () => {
    const { instance, service, pokes } = await setup(false);
    const owner = makeOwnerPrincipal();
    const clientId = "cli_pipeline_concurrent";
    const taskId = createClientDeterministicId(ID_PREFIXES.task);
    const mutationId = "mut_pipeline_concurrent_task";
    const duplicate = envelope(
      clientId,
      "prj:concurrent",
      {
        op: "object.upsert",
        entityType: "task",
        entityId: taskId,
        payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Concurrent task" },
      },
      { mutationId },
    );

    const [first, second] = await Promise.all([
      service.push(owner, request(clientId, [duplicate])),
      service.push(owner, request(clientId, [duplicate])),
    ]);

    const replays = [first.results[0], second.results[0]].filter(
      (result) => result?.idempotentReplay === true,
    );
    expect(replays).toHaveLength(1);
    expect(first.results[0]?.status).toBe("applied");
    expect(second.results[0]?.status).toBe("applied");
    const { tasks } = await instance.kernel.work.listTasks(owner.workspaceId, {
      spaceId: DEFAULT_SPACE_IDS.research,
    });
    expect(tasks.filter((task) => task.id === taskId)).toHaveLength(1);
    // The replay path emits nothing, so the two concurrent batches still yield one poke.
    expect(pokes).toHaveLength(1);
  });
});

describe("SyncPushService audit silence and post-commit reindex", () => {
  test("a mixed applied/replay/rejected batch writes zero sync.push_mutation audit rows", async () => {
    const { instance, service } = await setupAudited({});
    const owner = makeOwnerPrincipal();
    const clientId = "cli_pipeline_audit_silence";
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const createEnvelope = envelope(clientId, `doc:${docId}`, {
      op: "object.upsert",
      entityType: "document",
      entityId: docId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Audit-silent document",
        contentMarkdown: "sync push body",
        tags: [],
        pinned: false,
      },
    });

    const first = await service.push(owner, request(clientId, [createEnvelope]));
    expect(first.results[0]?.status).toBe("applied");

    const missingId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const taskId = createClientDeterministicId(ID_PREFIXES.task);
    const projectId = createClientDeterministicId(ID_PREFIXES.project);
    const milestoneId = createClientDeterministicId(ID_PREFIXES.projectMilestone);
    const mixed = await service.push(
      owner,
      request(clientId, [
        createEnvelope,
        envelope(clientId, `doc:${missingId}`, {
          op: "prose.patch",
          documentId: missingId,
          baseVersion: 1,
          baseContentSha256: sha256Hex(""),
          contentMarkdown: "missing",
          contentSha256: sha256Hex("missing"),
          referencedAttachmentIds: [],
        }),
        envelope(clientId, `task:${taskId}`, {
          op: "object.upsert",
          entityType: "task",
          entityId: taskId,
          payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Applied in a mixed batch" },
        }),
        // An atomic group exercises `runGroup`, where every member gets a private audit sink:
        // only the `suppressAudit` short-circuit keeps those members out of the ledger.
        envelope(
          clientId,
          `prj:${projectId}`,
          {
            op: "object.upsert",
            entityType: "project",
            entityId: projectId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              name: "Audit-silent project",
              slug: "audit-silent-project",
              keyPrefix: "ASL",
            },
          },
          { groupId: "grp_pipeline_audit_silence" },
        ),
        envelope(
          clientId,
          `prj:${projectId}`,
          {
            op: "object.upsert",
            entityType: "project_milestone",
            entityId: milestoneId,
            payload: { projectId, name: "Audit-silent milestone" },
          },
          { groupId: "grp_pipeline_audit_silence" },
        ),
      ]),
    );

    expect(mixed.results[0]?.idempotentReplay).toBe(true);
    expect(mixed.results[1]?.status).toBe("rejected");
    expect(mixed.results[2]?.status).toBe("applied");
    expect(mixed.results[3]?.status).toBe("applied");
    expect(mixed.results[4]?.status).toBe("applied");
    // The applied mutations really committed: the silence below is the audit contract, not a no-op.
    expect(await instance.kernel.work.getTaskById(owner.workspaceId, taskId)).not.toBeNull();
    expect(await instance.kernel.work.getProjectById(owner.workspaceId, projectId)).not.toBeNull();

    const logs = await instance.kernel.syncAudit.listAuditLogs(owner.workspaceId, { limit: 500 });
    expect(logs.filter((log) => log.action === "sync.push_mutation")).toEqual([]);
  });

  test("a committed document mutation triggers the reindex once, at batch flush", async () => {
    const indexed: Array<{ readonly workspaceId: WorkspaceId; readonly documentId: DocumentId }> = [];
    const { service, pokes } = await setupAudited({
      onDocumentChanged: (workspaceId, documentId) => {
        indexed.push({ workspaceId, documentId });
      },
    });
    const owner = makeOwnerPrincipal();
    const clientId = "cli_pipeline_reindex";
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const createEnvelope = envelope(clientId, `doc:${docId}`, {
      op: "object.upsert",
      entityType: "document",
      entityId: docId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Reindexed document",
        contentMarkdown: "offline body",
        tags: [],
        pinned: false,
      },
    });

    const applied = await service.push(owner, request(clientId, [createEnvelope]));
    expect(applied.results[0]?.status).toBe("applied");
    expect(indexed).toEqual([{ workspaceId: owner.workspaceId, documentId: docId }]);
    expect(pokes).toHaveLength(1);

    // A replay-only batch writes nothing, so it must not reindex anything either.
    indexed.length = 0;
    const replay = await service.push(owner, request(clientId, [createEnvelope]));
    expect(replay.results[0]?.idempotentReplay).toBe(true);
    expect(indexed).toEqual([]);
    expect(pokes).toHaveLength(1);
  });

  test("a rolled-back atomic group enqueues no reindex trigger", async () => {
    const indexed: DocumentId[] = [];
    const { service } = await setupAudited({
      onDocumentChanged: (_workspaceId, documentId) => {
        indexed.push(documentId);
      },
    });
    const owner = makeOwnerPrincipal();
    const clientId = "cli_pipeline_reindex_rollback";
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    const taskId = createClientDeterministicId(ID_PREFIXES.task);

    const res = await service.push(
      owner,
      request(clientId, [
        envelope(
          clientId,
          "grp:reindex",
          {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Never reindexed",
              contentMarkdown: "atomic body",
              tags: [],
              pinned: false,
            },
          },
          { groupId: "grp_pipeline_reindex_rollback" },
        ),
        envelope(
          clientId,
          "grp:reindex",
          {
            op: "object.upsert",
            entityType: "task",
            entityId: taskId,
            payload: { spaceId: asSpaceId("spc_missing_for_reindex"), title: "Boom" },
          },
          { groupId: "grp_pipeline_reindex_rollback" },
        ),
      ]),
    );

    expect(res.results.every((result) => result.status === "rejected")).toBe(true);
    expect(indexed).toEqual([]);
  });
});

interface StagedPushOptions {
  readonly bodies?: ReadonlyMap<string, string> | undefined;
  readonly maxGroupPreparedBytes?: number | undefined;
  readonly readerHook?: ((hash: string, readIndex: number) => Promise<void>) | undefined;
}

/** Real kernel + real pipeline with an instrumented staged-body reader. */
async function setupStagedPush(options: StagedPushOptions = {}) {
  const harness = await createTestApp({
    prefix: "inkade-sync-push-staged-",
    inMemory: true,
  });
  const { kernel, services, sseHub } = harness.instance;
  const bodies = new Map(options.bodies ?? []);
  const releases: Array<{ readonly hash: string; readonly inTransaction: boolean }> = [];
  const reads: Array<{ readonly hash: string; readonly inTransaction: boolean }> = [];
  const reindexed: DocumentId[] = [];
  const pokes: InkadeEvent<"sync.poke">[] = [];
  sseHub.onPublish((event) => {
    if (event.type === "sync.poke") pokes.push(event);
  });
  const service = new SyncPushService({
    kernel,
    sseHub,
    documentService: services.document,
    outlineService: services.outline,
    commandPipeline: services.commandPipeline,
    blobReader: {
      readAssembledUtf8: async (key) => {
        reads.push({ hash: key.sha256, inTransaction: kernel.tx.isInTransaction() });
        await options.readerHook?.(key.sha256, reads.length);
        const markdown = bodies.get(key.sha256);
        if (markdown === undefined) return null;
        return {
          markdown,
          receipt: { key, generation: "00000000-0000-4000-8000-000000000001" },
        };
      },
      releaseAssembledBlob: (receipt) => {
        releases.push({ hash: receipt.key.sha256, inTransaction: kernel.tx.isInTransaction() });
        return Promise.resolve(true);
      },
    },
    ...(options.maxGroupPreparedBytes !== undefined
      ? { maxGroupPreparedBytes: options.maxGroupPreparedBytes }
      : {}),
    onDocumentChanged: (_workspaceId, documentId) => {
      reindexed.push(documentId);
    },
  });
  return { instance: harness.instance, kernel, services, service, reads, bodies, reindexed, pokes, releases };
}

function assertAllReadsLockFree(
  reads: readonly { readonly inTransaction: boolean }[],
  expectedCount: number,
): void {
  expect(reads).toHaveLength(expectedCount);
  expect(reads.every((read) => !read.inTransaction)).toBe(true);
}

describe("SyncPushService staged-body preparation (D0)", () => {
  test("rejects missing and corrupt staged bodies for singles with zero writes, pokes or reindexes", async () => {
    const missingHash = sha256Hex("# never staged");
    const corruptHash = sha256Hex("# corrupt staged body");
    const { kernel, service, reads, bodies, reindexed, pokes } = await setupStagedPush({
      // The reader returns bytes under `corruptHash` that hash to a different value.
      bodies: new Map([[corruptHash, "# tampered bytes"]]),
    });
    const owner = makeOwnerPrincipal();
    const clientId = "cli_staged_singles";
    const missingId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const corruptId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));

    const missing = await service.push(
      owner,
      request(clientId, [
        envelope(clientId, `doc:${missingId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: missingId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Missing body",
            contentBlobSha256: missingHash,
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    const corrupt = await service.push(
      owner,
      request(clientId, [
        envelope(clientId, `doc:${corruptId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: corruptId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Corrupt body",
            contentBlobSha256: corruptHash,
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );

    expect(missing.results[0]?.errorCode).toBe("BLOB_NOT_FOUND");
    expect(corrupt.results[0]?.errorCode).toBe("VALIDATION_ERROR");
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, missingId)).toBeNull();
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, corruptId)).toBeNull();
    assertAllReadsLockFree(reads, 2);
    expect(bodies.size).toBe(1);
    expect(pokes).toHaveLength(0);
    expect(reindexed).toEqual([]);
    const scopedKey = buildScopedIdempotencyClientKey(owner, clientId);
    for (const mutation of [missing, corrupt]) {
      const mutationId = mutation.results[0]?.mutationId ?? "";
      expect(
        await kernel.syncAudit.getAppliedMutation(owner.workspaceId, scopedKey, mutationId),
      ).toBeNull();
    }
  });

  test("a successful existing-id upsert ignores its staged body; an unchanged patch consumes it", async () => {
    const body = "# same bytes";
    const digest = sha256Hex(body);
    const { service, releases, services } = await setupStagedPush({ bodies: new Map([[digest, body]]) });
    const owner = makeOwnerPrincipal();
    const clientId = "cli_body_receipts";
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Saved", contentMarkdown: body,
    });
    const partition = `doc:${doc.id}`;
    const ignored = await service.push(owner, request(clientId, [envelope(clientId, partition, {
      op: "object.upsert", entityType: "document", entityId: doc.id,
      payload: { spaceId: doc.spaceId, kind: "article", title: "Ignored", contentBlobSha256: digest, tags: [], pinned: false },
    })]));
    expect(ignored.results[0]?.status).toBe("applied");
    expect(releases).toEqual([]);
    const patch = () => envelope(clientId, partition, {
      op: "prose.patch", documentId: doc.id, baseVersion: doc.version, baseContentSha256: digest,
      contentSha256: digest, contentBlobSha256: digest, referencedAttachmentIds: [],
    }, { groupId: "grp_receipts" });
    const group = request(clientId, [patch(), patch()]);
    const applied = await service.push(owner, group);
    expect(applied.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    expect(releases).toEqual([{ hash: digest, inTransaction: false }]);
    const replayed = await service.push(owner, group);
    expect(replayed.results.map((r) => r.idempotentReplay)).toEqual([true, true]);
    expect(releases).toHaveLength(1);
  });

  test("rolls back an atomic group whose second member has a missing or corrupt staged body", async () => {
    const validBody = "# staged create\n\nvalid body";
    const validHash = sha256Hex(validBody);
    const corruptBody = "# corrupt update";
    const corruptHash = sha256Hex(corruptBody);
    const missingHash = sha256Hex("# never staged update");
    const { kernel, service, reads, reindexed, pokes, releases } = await setupStagedPush({
      bodies: new Map([
        [validHash, validBody],
        [corruptHash, "# bytes that do not match the hash"],
      ]),
    });
    const owner = makeOwnerPrincipal();
    const clientId = "cli_staged_group_failures";
    const missingGroupId = "grp_staged_missing";
    const corruptGroupId = "grp_staged_corrupt";
    const missingDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const corruptDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));

    const missing = await service.push(
      owner,
      request(clientId, [
        envelope(
          clientId,
          `doc:${missingDocId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: missingDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Will roll back",
              contentBlobSha256: validHash,
              tags: [],
              pinned: false,
            },
          },
          { groupId: missingGroupId },
        ),
        envelope(
          clientId,
          `doc:${missingDocId}`,
          {
            op: "prose.patch",
            documentId: missingDocId,
            baseVersion: 1,
            baseContentSha256: validHash,
            contentSha256: sha256Hex("# replacement"),
            contentBlobSha256: missingHash,
            referencedAttachmentIds: [],
          },
          { groupId: missingGroupId },
        ),
      ]),
    );
    const corrupt = await service.push(
      owner,
      request(clientId, [
        envelope(
          clientId,
          `doc:${corruptDocId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: corruptDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Will also roll back",
              contentBlobSha256: validHash,
              tags: [],
              pinned: false,
            },
          },
          { groupId: corruptGroupId },
        ),
        envelope(
          clientId,
          `doc:${corruptDocId}`,
          {
            op: "prose.patch",
            documentId: corruptDocId,
            baseVersion: 1,
            baseContentSha256: validHash,
            contentSha256: sha256Hex(corruptBody),
            contentBlobSha256: corruptHash,
            referencedAttachmentIds: [],
          },
          { groupId: corruptGroupId },
        ),
      ]),
    );

    expect(missing.results.map((result) => result.errorCode)).toEqual([
      "BLOB_NOT_FOUND",
      "BLOB_NOT_FOUND",
    ]);
    expect(corrupt.results.map((result) => result.errorCode)).toEqual([
      "VALIDATION_ERROR",
      "VALIDATION_ERROR",
    ]);
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, missingDocId)).toBeNull();
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, corruptDocId)).toBeNull();
    assertAllReadsLockFree(reads, 4);
    expect(releases).toEqual([]);
    expect(pokes).toHaveLength(0);
    expect(reindexed).toEqual([]);
  });

  test("keeps denied-target error precedence over a missing staged body", async () => {
    const owner = makeOwnerPrincipal();
    const { kernel, services, service, reads, reindexed, pokes } = await setupStagedPush();
    const hiddenDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Restricted target",
      contentMarkdown: "# restricted",
    });
    const token = makeScopedPrincipal(
      { permission: "write", spaceIds: [DEFAULT_SPACE_IDS.inbox] },
      { tokenId: "tok_staged_denied" },
    );
    const clientId = "cli_staged_denied";
    const missingHash = sha256Hex("# never staged for denied target");

    const res = await service.push(
      token,
      request(clientId, [
        envelope(clientId, `doc:${hiddenDoc.id}`, {
          op: "prose.patch",
          documentId: hiddenDoc.id,
          baseVersion: hiddenDoc.version,
          baseContentSha256: sha256Hex("# restricted"),
          contentSha256: sha256Hex("# replacement"),
          contentBlobSha256: missingHash,
          referencedAttachmentIds: [],
        }),
      ]),
    );

    expect(res.results[0]?.errorCode).toBe("NOT_FOUND");
    expect(res.results[0]?.errorMessage).toContain("Document not found");
    expect(reads).toHaveLength(0);
    const unchanged = await kernel.proseTree.getDocumentById(owner.workspaceId, hiddenDoc.id);
    expect(unchanged?.version).toBe(hiddenDoc.version);
    expect(unchanged?.contentMarkdown).toBe("# restricted");
    expect(pokes).toHaveLength(0);
    expect(reindexed).toEqual([]);
  });

  test("applies only one of two staged pushes that miss the replay ledger concurrently", async () => {
    const body = "# concurrent staged body";
    const bodyHash = sha256Hex(body);
    let releaseFirstRead!: () => void;
    const firstReadGate = new Promise<void>((resolve) => {
      releaseFirstRead = resolve;
    });
    let markSecondRead!: () => void;
    const secondRead = new Promise<void>((resolve) => {
      markSecondRead = resolve;
    });
    const { kernel, service, reads, reindexed, pokes, releases } = await setupStagedPush({
      bodies: new Map([[bodyHash, body]]),
      readerHook: async (_hash, readIndex) => {
        if (readIndex === 2) markSecondRead();
        if (readIndex === 1) await firstReadGate;
      },
    });
    const owner = makeOwnerPrincipal();
    const clientId = "cli_staged_concurrent_replay";
    const mutationId = "mut_staged_concurrent_replay";
    const docId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const duplicate = envelope(
      clientId,
      `doc:${docId}`,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: {
          spaceId: DEFAULT_SPACE_IDS.research,
          kind: "article",
          title: "Concurrent staged",
          contentBlobSha256: bodyHash,
          tags: [],
          pinned: false,
        },
      },
      { mutationId },
    );

    const pending = Promise.all([
      service.push(owner, request(clientId, [duplicate])),
      service.push(owner, request(clientId, [duplicate])),
    ]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      // Both lock-free prepares must reach the reader before either write lock is taken.
      await Promise.race([
        secondRead,
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("second staged-body read never happened lock-free")),
            5_000,
          );
        }),
      ]);
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      releaseFirstRead();
    }
    const [first, second] = await pending;

    expect([first.results[0]?.idempotentReplay, second.results[0]?.idempotentReplay]).toEqual([
      undefined,
      true,
    ]);
    assertAllReadsLockFree(reads, 2);
    expect(releases).toEqual([{ hash: bodyHash, inTransaction: false }]);
    const saved = await kernel.proseTree.getDocumentById(owner.workspaceId, docId);
    expect(saved?.contentMarkdown).toBe(body);
    const changelog = await kernel.syncAudit.listChangelogSince(owner.workspaceId, 0, {
      limit: 500,
      entityTypes: ["document"],
    });
    expect(changelog.filter((entry) => entry.entityId === docId)).toHaveLength(1);
    expect(pokes).toHaveLength(1);
    expect(reindexed).toEqual([docId]);
  });

  test("resolves a group alias in member order with staged bodies from the lock-free reader", async () => {
    const dailyDate = "2099-12-24";
    const initial = "# Daily initial";
    const changed = "# Daily changed";
    const changedHash = sha256Hex(changed);
    const ignoredHash = sha256Hex("# redirected create body");
    const { service, kernel, reads, bodies, reindexed, releases } = await setupStagedPush({
      bodies: new Map([
        [ignoredHash, "# redirected create body"],
        [changedHash, changed],
      ]),
    });
    const owner = makeOwnerPrincipal();
    const seedClient = "cli_staged_alias_seed";
    const canonicalId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const seed = await service.push(
      owner,
      request(seedClient, [
        envelope(seedClient, `daily:${dailyDate}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: canonicalId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "article",
            title: `Daily · ${dailyDate}`,
            dailyDate,
            contentMarkdown: initial,
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    expect(seed.results[0]?.status).toBe("applied");

    const clientId = "cli_staged_alias_group";
    const localId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const res = await service.push(
      owner,
      request(clientId, [
        envelope(
          clientId,
          `daily:${dailyDate}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: localId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              title: `Daily · ${dailyDate}`,
              dailyDate,
              contentBlobSha256: ignoredHash,
              tags: [],
              pinned: false,
            },
          },
          { groupId: "grp_staged_alias" },
        ),
        envelope(
          clientId,
          `daily:${dailyDate}`,
          {
            op: "prose.patch",
            documentId: localId,
            baseVersion: 1,
            baseContentSha256: sha256Hex(initial),
            contentSha256: changedHash,
            contentBlobSha256: changedHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_staged_alias" },
        ),
      ]),
    );

    expect(res.results[0]?.status).toBe("redirected");
    expect(res.results[0]?.canonicalEntityId).toBe(canonicalId);
    expect(res.results[1]?.status).toBe("applied");
    expect((await kernel.proseTree.getDocumentById(owner.workspaceId, canonicalId))?.contentMarkdown).toBe(
      changed,
    );
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, localId)).toBeNull();
    assertAllReadsLockFree(reads, 2);
    expect(bodies.size).toBe(2);
    expect(releases).toEqual([{ hash: changedHash, inTransaction: false }]);
    // One reindex for the inline seed push, one for the group's staged update of the canonical doc.
    expect(reindexed).toEqual([canonicalId, canonicalId]);
  });

  test("rejects an over-budget atomic group without lock-internal reads or persisted rows", async () => {
    const firstBody = "# first";
    const secondBody = "# second body over budget";
    const firstHash = sha256Hex(firstBody);
    const secondHash = sha256Hex(secondBody);
    const { kernel, service, reads, reindexed, pokes } = await setupStagedPush({
      bodies: new Map([
        [firstHash, firstBody],
        [secondHash, secondBody],
      ]),
      maxGroupPreparedBytes: 10,
    });
    const owner = makeOwnerPrincipal();
    const clientId = "cli_staged_budget";
    const docId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));

    const res = await service.push(
      owner,
      request(clientId, [
        envelope(
          clientId,
          `doc:${docId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Budgeted create",
              contentBlobSha256: firstHash,
              tags: [],
              pinned: false,
            },
          },
          { groupId: "grp_staged_budget" },
        ),
        envelope(
          clientId,
          `doc:${docId}`,
          {
            op: "prose.patch",
            documentId: docId,
            baseVersion: 1,
            baseContentSha256: firstHash,
            contentSha256: secondHash,
            contentBlobSha256: secondHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_staged_budget" },
        ),
      ]),
    );

    expect(res.results.map((result) => result.errorCode)).toEqual([
      "VALIDATION_ERROR",
      "VALIDATION_ERROR",
    ]);
    expect(res.results[1]?.errorMessage).toContain("byte budget");
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, docId)).toBeNull();
    assertAllReadsLockFree(reads, 2);
    expect(pokes).toHaveLength(0);
    expect(reindexed).toEqual([]);
  });

  test("does not block an unrelated write while a staged body is being read lock-free", async () => {
    const body = "# held staged body";
    const bodyHash = sha256Hex(body);
    let releaseReader!: () => void;
    const readerGate = new Promise<void>((resolve) => {
      releaseReader = resolve;
    });
    let markReaderEntered!: () => void;
    const readerEntered = new Promise<void>((resolve) => {
      markReaderEntered = resolve;
    });
    const { kernel, services, service, reads } = await setupStagedPush({
      bodies: new Map([[bodyHash, body]]),
      readerHook: async () => {
        markReaderEntered();
        await readerGate;
      },
    });
    const owner = makeOwnerPrincipal();
    const clientId = "cli_staged_unrelated_write";
    const docId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));

    const pending = service.push(
      owner,
      request(clientId, [
        envelope(clientId, `doc:${docId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: docId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Held staged write",
            contentBlobSha256: bodyHash,
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    await readerEntered;
    expect(kernel.tx.isInTransaction()).toBe(false);

    let unrelatedCompleted = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unrelated = services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.inbox,
      kind: "article",
      title: "Unrelated in-flight write",
      contentMarkdown: "# unrelated",
    });
    try {
      const created = await Promise.race([
        unrelated.then((doc) => {
          unrelatedCompleted = true;
          return doc;
        }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new Error("unrelated write was blocked by staged-body preparation")),
            5_000,
          );
        }),
      ]);
      // This must already be true before the staged reader is released.
      expect(unrelatedCompleted).toBe(true);
      expect(created.contentMarkdown).toBe("# unrelated");
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      releaseReader();
    }

    const result = await pending;
    expect(result.results[0]?.status).toBe("applied");
    expect((await kernel.proseTree.getDocumentById(owner.workspaceId, docId))?.contentMarkdown).toBe(
      body,
    );
    assertAllReadsLockFree(reads, 1);
  });
});
