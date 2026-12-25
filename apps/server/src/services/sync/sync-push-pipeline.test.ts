import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  classifyPushBatchAcks,
  createClientDeterministicId,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  ID_PREFIXES,
  InkadeError,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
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
import { buildScopedIdempotencyClientKey, extractOpAffectedEntityId, mapMutationErrorToRejectedResult } from "./sync-push-aliases.ts";
import { SyncPushService } from "./sync-push-service.ts";
import { createSyncGroupPrepareContext } from "./sync-push-inline-refs.ts";
import { recordPendingDocumentUpsertState } from "./sync-push-staged-auth.ts";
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
  return { clientId, protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations };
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
      "GROUP_ABORTED",
      "BLOB_NOT_FOUND",
    ]);
    expect(corrupt.results.map((result) => result.errorCode)).toEqual([
      "GROUP_ABORTED",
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
    const frozen = request(clientId, [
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
    ]);
    const res = await service.push(owner, frozen);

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
    // The server rewrites the patch before materializing its ACK. No local alias exists yet.
    expect(res.results[1]?.entityId).toBe(canonicalId);
    const classified = classifyPushBatchAcks(frozen.mutations, res.results.toReversed());
    expect(classified.mismatchedTargetMutationIds).toEqual([]);
    expect(classified.settled.map(({ result }) => result.status)).toEqual(["redirected", "applied"]);
    const replay = await service.push(owner, frozen);
    expect(replay.results.every((item) => item.idempotentReplay)).toBe(true);
    expect(classifyPushBatchAcks(frozen.mutations, replay.results).settled).toHaveLength(2);
    assertAllReadsLockFree(reads, 2);
    // One reindex for the inline seed push, one for the group's staged update of the canonical doc.
    expect(reindexed).toEqual([canonicalId, canonicalId]);
  });

  test("rejection ACKs retain the operation identity and distinguish key ownership from internal faults", () => {
    const op = { op: "object.patch", entityType: "task", entityId: asTaskId("tsk_failure"), patch: { title: "edit" } } as const;
    const rejected = (error: unknown) => mapMutationErrorToRejectedResult("m_failed", op, error);
    const identity = { mutationId: "m_failed", status: "rejected", entityType: "task", entityId: op.entityId };
    for (const error of [
      Object.assign(new Error("constraint"), { code: "SQLITE_CONSTRAINT_PRIMARYKEY" }),
      new Error("UNIQUE constraint failed: tasks.id"),
      new Error("PRIMARY KEY constraint failed"),
    ]) {
      const ack = rejected(error);
      expect(ack).toMatchObject({ ...identity, errorCode: "FORBIDDEN" });
      expect(ack.errorMessage).not.toContain(error.message);
    }
    for (const error of [new Error("UNIQUE constraint failed: tasks.slug"), new Error("failed to load tasks.id"), "untyped failure"]) {
      expect(rejected(error)).toMatchObject({ ...identity, errorCode: "INTERNAL_ERROR" });
    }
    expect(rejected(Object.assign(new Error("invalid fields"), { name: "ZodError" }))).toMatchObject({
      ...identity, errorCode: "VALIDATION_ERROR", errorMessage: "invalid fields",
    });
  });

  test("wire and direct push reject groupId whitespace collisions without a single write", async () => {
    const { instance, service, kernel } = await setupStagedPush();
    const owner = makeOwnerPrincipal();
    const clientId = "cli_group_collision";
    const ids = [asTaskId(createClientDeterministicId(ID_PREFIXES.task)), asTaskId(createClientDeterministicId(ID_PREFIXES.task))];
    const body = request(clientId, ids.map((id, i) => envelope(clientId, "tsk:" + id, {
      op: "object.upsert", entityType: "task", entityId: id,
      payload: { spaceId: DEFAULT_SPACE_IDS.inbox, title: "independent task" },
    }, { groupId: i === 0 ? "group" : " group" })));
    const resp = await instance.fetch(new Request("http://localhost/api/v1/sync/push", {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }));
    expect(resp.status).toBe(400);
    const directError = await service.push(owner, body).then(() => null, (error: unknown) => error);
    expect(directError).toMatchObject({ code: "VALIDATION_ERROR" });
    for (const id of ids) expect(await kernel.work.getTaskById(owner.workspaceId, id)).toBeNull();
  });

  test("a push one byte over the multi-envelope cap cannot commit either standalone document", async () => {
    const { service, kernel, pokes, reindexed } = await setupStagedPush();
    const owner = makeOwnerPrincipal();
    const clientId = "cli_budget_汉字";
    const ids = [0, 1].map(() => asDocumentId(createClientDeterministicId(ID_PREFIXES.document)));
    const empty = ids.map((entityId) => envelope(clientId, "doc:" + entityId, {
      op: "object.upsert", entityType: "document", entityId,
      payload: {
        kind: "article", spaceId: DEFAULT_SPACE_IDS.research, title: 'A "quote" 🎈',
        contentMarkdown: "", tags: [], pinned: false,
      },
    }));
    const size = (req: SyncPushRequest) => new TextEncoder().encode(JSON.stringify(req)).byteLength;
    const budget = 512 * 1024;
    const available = budget - size(request(clientId, empty));
    const build = (extra: number): SyncPushRequest => request(clientId, empty.map((row, i): SyncMutationEnvelope => {
      const firstLength = Math.floor(available / 2);
      const contentMarkdown = "a".repeat(i === 0 ? firstLength : available - firstLength + extra);
      return {
        ...row,
        op: {
          op: "object.upsert",
          entityType: "document",
          entityId: ids[i]!,
          payload: {
            kind: "article",
            spaceId: DEFAULT_SPACE_IDS.research,
            title: 'A "quote" 🎈',
            contentMarkdown,
            tags: [],
            pinned: false,
          },
        },
      };
    }));
    const tooBig = build(1);
    expect(size(tooBig)).toBe(budget + 1);
    const error = await service.push(owner, tooBig).then(() => null, (err: unknown) => err);
    expect(error).toMatchObject({ code: "VALIDATION_ERROR" });
    for (const id of ids) expect(await kernel.proseTree.getDocumentById(owner.workspaceId, id)).toBeNull();
    expect(pokes).toEqual([]);
    expect(reindexed).toEqual([]);
    const exact = build(0);
    expect(size(exact)).toBe(budget);
    const res = await service.push(owner, exact);
    expect(res.results.map((item) => item.status)).toEqual(["applied", "applied"]);
    expect(reindexed).toEqual(ids);
  });

  test("daily redirect measures the assembled article before commit and preserves the staged input on overflow", async () => {
    const dailyDate = "2099-12-21";
    const initial = "# Already saved";
    const incoming = "x".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH - initial.length - 1);
    expect(initial.length + 2 + incoming.length).toBe(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH + 1);
    const digest = sha256Hex(incoming);
    const { service, kernel, reads, reindexed, pokes, releases } = await setupStagedPush({
      bodies: new Map([[digest, incoming]]),
    });
    const owner = makeOwnerPrincipal();
    const canonical = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const local = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const write = (clientId: string, entityId: DocumentId, body: { contentMarkdown: string } | { contentBlobSha256: string }) =>
      service.push(owner, request(clientId, [envelope(clientId, "daily:" + dailyDate, {
        op: "object.upsert", entityType: "document", entityId,
        payload: {
          kind: "article", spaceId: DEFAULT_SPACE_IDS.daily, dailyDate, title: "Daily budget",
          tags: [], pinned: false, ...body,
        },
      })]));
    const seed = await write("cli_seed_daily", canonical, { contentMarkdown: initial });
    expect(seed.results[0]?.status).toBe("applied");
    const before = await kernel.proseTree.getDocumentById(owner.workspaceId, canonical);
    expect(before?.contentMarkdown).toBe(initial);
    const revision = await kernel.proseTree.getLatestRevision(canonical);
    const redirect = await write("cli_other_daily", local, { contentBlobSha256: digest });
    assertAllReadsLockFree(reads, 1);
    expect(redirect.results[0]).toMatchObject({ status: "rejected", errorCode: "VALIDATION_ERROR" });
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, canonical)).toEqual(before);
    expect(await kernel.proseTree.getLatestRevision(canonical)).toEqual(revision);
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, local)).toBeNull();
    expect(reindexed).toEqual([canonical]);
    expect(pokes).toHaveLength(1);
    expect(releases).toEqual([]);
  });

  test("invalid staged Markdown still spends its full group preparation budget before another read", async () => {
    const body = "x".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH + 1);
    const digest = sha256Hex(body);
    const { service, reads, releases, pokes } = await setupStagedPush({
      bodies: new Map([[digest, body]]), maxGroupPreparedBytes: body.length,
    });
    const clientId = "cli_invalid_budget";
    const rows = Array.from({ length: 3 }, () => {
      const entityId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      return envelope(clientId, "doc:" + entityId, {
        op: "object.upsert", entityType: "document", entityId,
        payload: { kind: "article", title: "Budget", spaceId: DEFAULT_SPACE_IDS.research,
          tags: [], pinned: false, contentBlobSha256: digest },
      }, { groupId: "grp_over_domain" });
    });
    const res = await service.push(makeOwnerPrincipal(), request(clientId, rows));
    expect(res.results.map((result) => result.status)).toEqual(["rejected", "rejected", "rejected"]);
    expect(res.results[0]?.errorCode).toBe("VALIDATION_ERROR");
    assertAllReadsLockFree(reads, 1);
    expect(releases).toEqual([]);
    expect(pokes).toEqual([]);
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
      "GROUP_ABORTED",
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

  test("HTTP push measures compact raw JSON before Zod defaults or trim and preserves protocol mismatch precedence", async () => {
    const { instance, kernel } = await setupStagedPush();
    const budget = 512 * 1024;
    const ids = [0, 1].map(() => asDocumentId(createClientDeterministicId(ID_PREFIXES.document)));
    const makeRaw = (clientId: string, omitDefaults: boolean, extra: number) => {
      const base = {
        clientId,
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: ids.map((entityId, i) => ({
          mutationId: `mut_http_${omitDefaults ? "omit" : "trim"}_${i}_${extra}`,
          clientId,
          clientSeq: i + 1,
          partitionKey: `doc:${entityId}`,
          createdAt: "2026-12-20T00:00:00.000Z",
          op: {
            op: "object.upsert",
            entityType: "document",
            entityId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              ...(omitDefaults ? {} : { title: "", tags: [], pinned: false }),
              contentMarkdown: "",
            },
          },
        })),
      };
      const available = budget - new TextEncoder().encode(JSON.stringify(base)).byteLength;
      const firstLen = Math.floor(available / 2);
      return {
        ...base,
        mutations: base.mutations.map((m, i) => ({
          ...m,
          op: {
            ...m.op,
            payload: {
              ...m.op.payload,
              contentMarkdown: "a".repeat(i === 0 ? firstLen : available - firstLen + extra),
            },
          },
        })),
      };
    };

    // Omitting Zod defaults: compact raw JSON == 512 KiB (Zod-defaulted would be > 512 KiB) MUST succeed!
    const omitExact = makeRaw("cli_raw_exact", true, 0);
    expect(new TextEncoder().encode(JSON.stringify(omitExact)).byteLength).toBe(budget);
    const prettyBody = JSON.stringify(omitExact, null, 2);
    const okRes = await instance.fetch(
      new Request("http://localhost/api/v1/sync/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: prettyBody,
      }),
    );
    expect(okRes.status).toBe(200);
    const okJson = (await okRes.json()) as { results: Array<{ status: string }> };
    expect(okJson.results.map((r) => r.status)).toEqual(["applied", "applied"]);

    // Whitespace inside clientId: compact raw JSON == 512 KiB + 1 (trimmed would be < 512 KiB) MUST reject 400!
    const trimOverflow = makeRaw("  cli_raw_trim  ", false, 1);
    expect(new TextEncoder().encode(JSON.stringify(trimOverflow)).byteLength).toBe(budget + 1);
    const badRes = await instance.fetch(
      new Request("http://localhost/api/v1/sync/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(trimOverflow),
      }),
    );
    expect(badRes.status).toBe(400);
    const badJson = (await badRes.json()) as { error: { code: string } };
    expect(badJson.error.code).toBe("VALIDATION_ERROR");

    // Protocol mismatch still wins before wire byte rejection.
    const mismatchPayload = { ...omitExact, protocolVersion: 2 };
    const mismatchRes = await instance.fetch(
      new Request("http://localhost/api/v1/sync/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          ...mismatchPayload,
          mutations: mismatchPayload.mutations.map((m, i) =>
            i === 0 ? { ...m, op: { ...m.op, payload: { ...m.op.payload, contentMarkdown: "a".repeat(300_000) } } } : m,
          ),
        }),
      }),
    );
    expect(mismatchRes.status).toBe(400);
    const mismatchJson = (await mismatchRes.json()) as { error: { code: string } };
    expect(mismatchJson.error.code).toBe("PROTOCOL_VERSION_MISMATCH");

    // Legacy pre-existing over-limit document remains readable, restorable, and metadata-patchable.
    const owner = makeOwnerPrincipal();
    const legacyId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    await kernel.proseTree.createDocument(
      owner.workspaceId,
      {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Legacy huge",
        contentMarkdown: "L".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH + 16),
      },
      { id: legacyId, actorType: "human", actorId: owner.actorId },
    );
    const readRes = await instance.fetch(new Request(`http://localhost/api/v1/documents/${legacyId}`));
    expect(readRes.status).toBe(200);
    const trashRes = await instance.fetch(new Request(`http://localhost/api/v1/documents/${legacyId}/trash`, { method: "POST" }));
    expect(trashRes.status).toBe(200);
    const restoreRes = await instance.fetch(new Request(`http://localhost/api/v1/documents/${legacyId}/restore`, { method: "POST" }));
    expect(restoreRes.status).toBe(200);
    const metaPushRes = await instance.fetch(
      new Request("http://localhost/api/v1/sync/push", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(
          request("cli_legacy_meta", [
            envelope("cli_legacy_meta", `doc:${legacyId}`, {
              op: "object.patch",
              entityType: "document",
              entityId: legacyId,
              patch: { title: "Legacy renamed" },
            }),
          ]),
        ),
      }),
    );
    expect(metaPushRes.status).toBe(200);
    expect((await kernel.proseTree.getDocumentById(owner.workspaceId, legacyId))?.title).toBe("Legacy renamed");
  });

  test("three-way auto-merge overflow rejects and rolls back the atomic group while preserving staged input and server doc", async () => {
    const ancestorLines = ["H1", "body-start", "mid", "body-end"];
    const baseText = ancestorLines.join("\n\n");
    const serverAdds = "S".repeat(1_200_000);
    const localAdds = "L".repeat(1_200_000);
    const serverText = `${serverAdds}\n\n${baseText}`;
    const localText = `${baseText}\n\n${localAdds}`;
    const localHash = sha256Hex(localText);

    const { service, kernel, releases, reindexed } = await setupStagedPush({
      bodies: new Map([[localHash, localText]]),
    });
    const owner = makeOwnerPrincipal();
    const docId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const companionTaskId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));

    await kernel.proseTree.createDocument(
      owner.workspaceId,
      { spaceId: DEFAULT_SPACE_IDS.research, kind: "article", title: "Merge base", contentMarkdown: baseText },
      { id: docId, actorType: "human", actorId: owner.actorId },
    );
    const serverUpdated = await kernel.proseTree.updateDocument(
      owner.workspaceId,
      docId,
      { contentMarkdown: serverText, expectedVersion: 1, changeSummary: "server_edit" },
      { actorType: "human", actorId: owner.actorId },
    );
    const revBefore = await kernel.proseTree.getLatestRevision(docId);

    const res = await service.push(
      owner,
      request("cli_merge_overflow", [
        envelope(
          "cli_merge_overflow",
          `doc:${companionTaskId}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: companionTaskId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Companion must roll back",
              contentMarkdown: "should not exist",
              tags: [],
              pinned: false,
            },
          },
          { groupId: "grp_merge_over" },
        ),
        envelope(
          "cli_merge_overflow",
          `doc:${docId}`,
          {
            op: "prose.patch",
            documentId: docId,
            baseVersion: 1,
            baseContentSha256: sha256Hex(baseText),
            contentSha256: localHash,
            contentBlobSha256: localHash,
            referencedAttachmentIds: [],
          },
          { groupId: "grp_merge_over" },
        ),
      ]),
    );

    expect(res.results[1]).toMatchObject({ status: "rejected", errorCode: "VALIDATION_ERROR" });
    expect(res.results[0]).toMatchObject({ status: "rejected" });
    expect((await kernel.proseTree.getDocumentById(owner.workspaceId, docId))?.contentMarkdown).toBe(
      serverUpdated.contentMarkdown,
    );
    expect(await kernel.proseTree.getLatestRevision(docId)).toEqual(revBefore);
    expect(await kernel.proseTree.getDocumentById(owner.workspaceId, companionTaskId)).toBeNull();
    expect(releases).toEqual([]);
    expect(reindexed).toEqual([]);
  });

  test("staged overflow checks authorization before reading and skips inline ref scanning on authorized overflow", async () => {
    const overBody = `${"x".repeat(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH)} att_01ARZ3NDEKTSV4RRFFQ69G5FA1`;
    const overHash = sha256Hex(overBody);
    const { service, kernel, reads, releases } = await setupStagedPush({
      bodies: new Map([[overHash, overBody]]),
    });
    const restricted = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
    });
    const hiddenDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const hiddenRes = await service.push(
      restricted,
      request("cli_auth_over", [
        envelope("cli_auth_over", `doc:${hiddenDocId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: hiddenDocId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.inbox,
            kind: "article",
            title: "Hidden",
            contentBlobSha256: overHash,
            tags: [],
            pinned: false,
          },
        }),
      ]),
    );
    expect(hiddenRes.results[0]).toMatchObject({ status: "rejected", errorCode: "NOT_FOUND" });
    expect(reads).toEqual([]);

    const origGetAttachment = kernel.blob.getAttachmentById.bind(kernel.blob);
    let blobRefLookups = 0;
    kernel.blob.getAttachmentById = (wsId, attachmentId, options) => {
      blobRefLookups += 1;
      return origGetAttachment(wsId, attachmentId, options);
    };
    try {
      const visibleDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const visRes = await service.push(
        restricted,
        request("cli_auth_over", [
          envelope("cli_auth_over", `doc:${visibleDocId}`, {
            op: "object.upsert",
            entityType: "document",
            entityId: visibleDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Visible overflow",
              contentBlobSha256: overHash,
              tags: [],
              pinned: false,
            },
          }),
        ]),
      );
      expect(visRes.results[0]).toMatchObject({ status: "rejected", errorCode: "VALIDATION_ERROR" });
      expect(blobRefLookups).toBe(0);
      expect(releases).toEqual([]);
      expect(await kernel.proseTree.getDocumentById(restricted.workspaceId, visibleDocId)).toBeNull();
    } finally {
      kernel.blob.getAttachmentById = origGetAttachment;
    }
  });

  test("daily redirect enforces inline tag scope even when incoming text is already included, updates group target tags, and rejects patch to missing space", async () => {
    const { service, kernel } = await setupStagedPush({ bodies: new Map() });
    const owner = makeOwnerPrincipal();
    const dailyDate = "2099-12-22";
    const canonicalDaily = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    await service.push(
      owner,
      request("cli_tag_seed", [
        envelope("cli_tag_seed", `daily:${dailyDate}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: canonicalDaily,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "article",
            dailyDate,
            title: dailyDate,
            tags: ["allowed"],
            pinned: false,
            contentMarkdown: "existing #secret note",
          },
        }),
        envelope("cli_tag_seed", `doc:${canonicalDaily}`, {
          op: "object.patch",
          entityType: "document",
          entityId: canonicalDaily,
          patch: { removeTags: ["secret"] },
        }),
      ]),
    );

    const restricted = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.daily],
      tagAllowlist: ["allowed"],
    });
    const localDaily = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const origGetDoc = kernel.proseTree.getDocumentById.bind(kernel.proseTree);
    // Simulate a document whose stored tags omit an inline `#secret` marker already present in body text.
    kernel.proseTree.getDocumentById = async (wsId, id) => {
      const doc = await origGetDoc(wsId, id);
      return doc && id === canonicalDaily ? { ...doc, tags: ["allowed"] } : doc;
    };
    let includesBypass;
    try {
      includesBypass = await service.push(
        restricted,
        request("cli_tag_attack", [
          envelope("cli_tag_attack", `daily:${dailyDate}`, {
            op: "object.upsert",
            entityType: "document",
            entityId: localDaily,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              dailyDate,
              title: dailyDate,
              tags: ["allowed"],
              pinned: false,
              contentMarkdown: "#secret",
            },
          }),
        ]),
      );
    } finally {
      kernel.proseTree.getDocumentById = origGetDoc;
    }
    expect(includesBypass.results[0]).toMatchObject({ status: "rejected", errorCode: "FORBIDDEN" });

    // Atomic group: patch moving doc to an existing space outside restricted token's scope marks target uncertain.
    const moveRestricted = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.daily],
    });
    const localDailyOk = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const grpOk = await service.push(
      moveRestricted,
      request("cli_grp_daily_tag", [
        envelope(
          "cli_grp_daily_tag",
          `daily:${dailyDate}`,
          {
            op: "object.upsert",
            entityType: "document",
            entityId: localDailyOk,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              dailyDate,
              title: dailyDate,
              tags: ["extra"],
              pinned: false,
              contentMarkdown: "redirected",
            },
          },
          { groupId: "grp_daily_tag" },
        ),
        envelope(
          "cli_grp_daily_tag",
          `doc:${canonicalDaily}`,
          {
            op: "object.patch",
            entityType: "document",
            entityId: canonicalDaily,
            patch: { spaceId: DEFAULT_SPACE_IDS.inbox },
          },
          { groupId: "grp_daily_tag" },
        ),
      ]),
    );
    expect(grpOk.results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    expect(grpOk.results[1]?.errorCode).toBe("NOT_FOUND");
    const unchanged = await kernel.proseTree.getDocumentById(owner.workspaceId, canonicalDaily);
    expect(unchanged?.tags).toEqual(["allowed", "secret"]);

    // Verify recordPendingDocumentUpsertState updates canonical doc tags on redirect.
    const groupCtx = createSyncGroupPrepareContext();
    await recordPendingDocumentUpsertState(
      kernel,
      owner,
      {
        op: "object.upsert",
        entityType: "document",
        entityId: localDailyOk,
        payload: {
          spaceId: DEFAULT_SPACE_IDS.daily,
          kind: "article",
          dailyDate,
          title: dailyDate,
          tags: ["extra"],
          pinned: false,
          contentMarkdown: "redirected",
        },
      },
      {
        kind: "authorized",
        targetDocId: canonicalDaily,
        redirectTo: { clientEntityId: localDailyOk, canonicalEntityId: canonicalDaily, dailyDate },
        nextTags: ["allowed", "secret", "extra"],
      },
      { kind: "none" },
      groupCtx,
    );
    const pendingTarget = groupCtx.pendingDocumentTargets.get(canonicalDaily);
    expect(pendingTarget).toMatchObject({ kind: "present", tags: ["allowed", "secret", "extra"] });
  });

  test("pushRaw rejects forged extra numeric field pushing raw compact JSON past 512 KiB and push rejects direct oversize requests", async () => {
    const { service, kernel } = await setupStagedPush({ bodies: new Map() });
    const owner = makeOwnerPrincipal();
    const taskA = asTaskId(createClientDeterministicId(ID_PREFIXES.task));
    const taskB = asTaskId(createClientDeterministicId(ID_PREFIXES.task));
    const baseRaw = {
      clientId: "cli_forged_wire",
      mutations: [
        envelope("cli_forged_wire", `tsk:${taskA}`, {
          op: "object.upsert",
          entityType: "task",
          entityId: taskA,
          payload: { spaceId: DEFAULT_SPACE_IDS.inbox, title: "A" },
        }),
        envelope("cli_forged_wire", `tsk:${taskB}`, {
          op: "object.upsert",
          entityType: "task",
          entityId: taskB,
          payload: { spaceId: DEFAULT_SPACE_IDS.inbox, title: "B" },
        }),
      ],
    };
    const forgedRaw = {
      ...baseRaw,
      extraPadding: "9".repeat(520 * 1024),
    };
    let rawErr: unknown = null;
    try {
      await service.pushRaw(owner, forgedRaw);
    } catch (err) {
      rawErr = err;
    }
    expect(rawErr).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await kernel.work.getTaskById(owner.workspaceId, taskA)).toBeNull();
    expect(await kernel.work.getTaskById(owner.workspaceId, taskB)).toBeNull();

    // Direct push ignores any forged extra 3rd argument and measures the request itself.
    const bigDirect = request("cli_direct_over", [
      envelope("cli_direct_over", `tsk:${taskA}`, {
        op: "object.upsert",
        entityType: "task",
        entityId: taskA,
        payload: { spaceId: DEFAULT_SPACE_IDS.inbox, title: "x".repeat(300 * 1024) },
      }),
      envelope("cli_direct_over", `tsk:${taskB}`, {
        op: "object.upsert",
        entityType: "task",
        entityId: taskB,
        payload: { spaceId: DEFAULT_SPACE_IDS.inbox, title: "y".repeat(300 * 1024) },
      }),
    ]);
    let directErr: unknown = null;
    try {
      await (service.push as (p: Principal, r: SyncPushRequest, extra?: unknown) => Promise<unknown>)(
        owner,
        bigDirect,
        { wireBytes: 0 },
      );
    } catch (err) {
      directErr = err;
    }
    expect(directErr).toMatchObject({ code: "VALIDATION_ERROR" });
    expect(await kernel.work.getTaskById(owner.workspaceId, taskA)).toBeNull();
    expect(await service.pushRaw(owner, "not-an-object").then(() => null, (e: unknown) => e)).toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });

  test("lock-free prepare offloads daily redirect combined body and 3-way prose merge parsing outside tx", async () => {
    const harness = await createTestApp({
      prefix: "inkade-sync-push-offload-",
      inMemory: true,
    });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const calls: Array<{ readonly len: number; readonly inTx: boolean }> = [];
    const origParse = services.computeJobRunner.parseDocument.bind(services.computeJobRunner);
    services.computeJobRunner.parseDocument = async (markdown) => {
      calls.push({ len: markdown.length, inTx: kernel.tx.isInTransaction() });
      return origParse(markdown);
    };
    try {
      // 1) Non-daily upsert calls parseDocument exactly once outside tx.
      const normalId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const normalRes = await services.syncPush.push(
        owner,
        request("cli_offload_1", [
          envelope("cli_offload_1", `doc:${normalId}`, {
            op: "object.upsert",
            entityType: "document",
            entityId: normalId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "Normal Offload",
              contentMarkdown: "# Normal\n\nBody text",
              tags: [],
              pinned: false,
            },
          }),
        ]),
      );
      expect(normalRes.results[0]?.status).toBe("applied");
      expect(calls).toHaveLength(1);
      expect(calls[0]?.inTx).toBe(false);

      // 2) Daily redirect on an article calls parseDocument outside tx for incoming + combined body.
      const dailyCanonical = await services.document.createDocument(owner, {
        spaceId: DEFAULT_SPACE_IDS.daily,
        kind: "article",
        title: "2026-09-14",
        dailyDate: "2026-09-14",
        contentMarkdown: "Canonical daily intro",
      });
      calls.length = 0;
      const redirectId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const redirectRes = await services.syncPush.push(
        owner,
        request("cli_offload_2", [
          envelope("cli_offload_2", `doc:${redirectId}`, {
            op: "object.upsert",
            entityType: "document",
            entityId: redirectId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              title: "2026-09-14",
              dailyDate: "2026-09-14",
              contentMarkdown: "Offline redirect note",
              tags: [],
              pinned: false,
            },
          }),
        ]),
      );
      expect(redirectRes.results[0]?.status).toBe("redirected");
      expect(redirectRes.results[0]?.canonicalEntityId).toBe(dailyCanonical.id);
      expect(calls).toHaveLength(2);
      expect(calls.every((c) => !c.inTx)).toBe(true);

      // 3) 3-way prose.patch merge parses both local and merged Markdown outside tx.
      const baseMd = "# Title\n\n## A\nalpha v1\n\n## B\nbeta v1\n";
      const serverMd = "# Title\n\n## A\nalpha v2 server\n\n## B\nbeta v1\n";
      const localMd = "# Title\n\n## A\nalpha v1\n\n## B\nbeta v2 local\n";
      const doc = await services.document.createDocument(owner, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: "article",
        title: "Merge Offload",
        contentMarkdown: baseMd,
      });
      await services.document.updateDocument(owner, doc.id, {
        contentMarkdown: serverMd,
      });
      calls.length = 0;
      const mergeRes = await services.syncPush.push(
        owner,
        request("cli_offload_3", [
          envelope("cli_offload_3", `doc:${doc.id}`, {
            op: "prose.patch",
            documentId: doc.id,
            baseVersion: doc.version,
            baseContentSha256: sha256Hex(baseMd),
            contentMarkdown: localMd,
            contentSha256: sha256Hex(localMd),
            referencedAttachmentIds: [],
          }),
        ]),
      );
      expect(mergeRes.results[0]?.status).toBe("merged");
      expect(calls).toHaveLength(2);
      expect(calls.every((c) => !c.inTx)).toBe(true);
      const saved = await services.document.getDocument(owner, doc.id);
      expect(saved.contentMarkdown).toContain("alpha v2 server");
      expect(saved.contentMarkdown).toContain("beta v2 local");

      // 4) Conflicting 3-way prose.patch skips mergedMarkdown re-parse (only 1 parseDocument call).
      calls.length = 0;
      const conflictLocalMd = "# Title\n\n## A\nalpha v2 conflicting local\n\n## B\nbeta v1\n";
      const conflictRes = await services.syncPush.push(
        owner,
        request("cli_offload_4", [
          envelope("cli_offload_4", `doc:${doc.id}`, {
            op: "prose.patch",
            documentId: doc.id,
            baseVersion: doc.version,
            baseContentSha256: sha256Hex(baseMd),
            contentMarkdown: conflictLocalMd,
            contentSha256: sha256Hex(conflictLocalMd),
            referencedAttachmentIds: [],
          }),
        ]),
      );
      expect(conflictRes.results[0]?.status).toBe("conflict");
      expect(calls).toHaveLength(1);
    } finally {
      services.computeJobRunner.parseDocument = origParse;
    }
  });

  test("B1 mapMutationErrorToRejectedResult masks hiddenResource (except space) and redacts unknown errors", () => {
    const dummyOp: SyncMutationOp = {
      op: "object.lifecycle",
      entityType: "document",
      entityId: asDocumentId("doc_b1_hidden"),
      transition: "trash",
    };
    const hiddenDoc = mapMutationErrorToRejectedResult(
      "mut_1",
      dummyOp,
      new InkadeError("FORBIDDEN", "Hidden secret doc", {
        hiddenResource: true,
        hiddenResourceType: "document",
      }),
    );
    expect(hiddenDoc.errorCode).toBe("NOT_FOUND");
    expect(hiddenDoc.errorMessage).toBe("Resource not found");

    const hiddenSpace = mapMutationErrorToRejectedResult(
      "mut_2",
      dummyOp,
      new InkadeError("FORBIDDEN", "Space denied", {
        hiddenResource: true,
        hiddenResourceType: "space",
      }),
    );
    expect(hiddenSpace.errorCode).toBe("FORBIDDEN");
    expect(hiddenSpace.errorMessage).toBe("Space denied");

    const unknownErr = mapMutationErrorToRejectedResult(
      "mut_3",
      dummyOp,
      new Error("SQLITE CANARY_SECRET leaked detail"),
    );
    expect(unknownErr.errorCode).toBe("INTERNAL_ERROR");
    expect(unknownErr.errorMessage).toBe("Internal server error");
    expect(unknownErr.errorMessage).not.toContain("CANARY_SECRET");
  });

  test("B1 Sync V3 hard_delete unifies visibility-first, denyHardDelete, non-admin FORBIDDEN, VERSION_CONFLICT, and zero absent-vs-hidden oracle", async () => {
    const { instance } = await createTestApp({ inMemory: true, seedMode: "structure_only" });
    const owner = makeOwnerPrincipal();
    const secretSpace = await instance.services.space.createSpace(owner, {
      name: "Sync B1 Secret",
      slug: "sync-b1-secret",
    });
    await instance.services.objectTypes.createType(owner, {
      typeId: "custom:sync_b1_card",
      name: "Sync B1 Card",
      pluralName: "Sync B1 Cards",
      allowAgentWrite: true,
    });
    const hiddenCard = await instance.services.objects.createObject(owner, {
      typeId: "custom:sync_b1_card",
      spaceId: secretSpace.id,
      title: "Hidden Card",
    });
    const visibleTask = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Visible Task",
    });
    const hiddenTask = await instance.services.task.createTask(owner, {
      spaceId: secretSpace.id,
      title: "Hidden Task",
    });
    const hiddenDoc = await instance.services.document.createDocument(owner, {
      spaceId: secretSpace.id,
      kind: "article",
      title: "Hidden Doc",
      contentMarkdown: "secret",
    });
    const hiddenTrashed = await instance.services.document.trashDocument(owner, hiddenDoc.id);

    const restrictedAdmin = makeScopedPrincipal({
      permission: "admin",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      denyHardDelete: false,
    });
    const restrictedDeny = makeScopedPrincipal({
      permission: "admin",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      denyHardDelete: true,
    });
    const writerAllowHard = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      denyHardDelete: false,
    });
    const absentCardId = createClientDeterministicId(ID_PREFIXES.object);
    const absentTaskId = asTaskId(createClientDeterministicId(ID_PREFIXES.task));
    const absentDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const validUuid = "00000000-0000-4000-8000-000000000099";

    const restrictedRes = await instance.services.syncPush.push(
      restrictedAdmin,
      request("cli_b1_r_admin", [
        envelope("cli_b1_r_admin", `obj:${hiddenCard.id}`, { op: "object.lifecycle", entityType: "custom:sync_b1_card", entityId: hiddenCard.id, transition: "hard_delete" }),
        envelope("cli_b1_r_admin", `obj:${absentCardId}`, { op: "object.lifecycle", entityType: "custom:sync_b1_card", entityId: absentCardId, transition: "hard_delete" }),
        envelope("cli_b1_r_admin", `task:${hiddenTask.id}`, { op: "object.lifecycle", entityType: "task", entityId: hiddenTask.id, transition: "hard_delete" }),
        envelope("cli_b1_r_admin", `task:${absentTaskId}`, { op: "object.lifecycle", entityType: "task", entityId: absentTaskId, transition: "hard_delete" }),
        envelope("cli_b1_r_admin", `doc:${hiddenDoc.id}`, { op: "object.lifecycle", entityType: "document", entityId: hiddenDoc.id, transition: "hard_delete", transitionParams: { expectedTrashGeneration: hiddenTrashed.trashGeneration! } }),
        envelope("cli_b1_r_admin", `doc:${absentDocId}`, { op: "object.lifecycle", entityType: "document", entityId: absentDocId, transition: "hard_delete", transitionParams: { expectedTrashGeneration: validUuid } }),
      ]),
    );
    expect(restrictedRes.results.map((r) => [r.status, r.errorCode])).toEqual([
      ["rejected", "NOT_FOUND"],
      ["rejected", "NOT_FOUND"],
      ["rejected", "NOT_FOUND"],
      ["rejected", "NOT_FOUND"],
      ["rejected", "NOT_FOUND"],
      ["rejected", "NOT_FOUND"],
    ]);

    const denyHiddenRes = await instance.services.syncPush.push(
      restrictedDeny,
      request("cli_b1_r_deny", [
        envelope("cli_b1_r_deny", `obj:${hiddenCard.id}`, { op: "object.lifecycle", entityType: "custom:sync_b1_card", entityId: hiddenCard.id, transition: "hard_delete" }),
        envelope("cli_b1_r_deny", `task:${hiddenTask.id}`, { op: "object.lifecycle", entityType: "task", entityId: hiddenTask.id, transition: "hard_delete" }),
        envelope("cli_b1_r_deny", `doc:${hiddenDoc.id}`, { op: "object.lifecycle", entityType: "document", entityId: hiddenDoc.id, transition: "hard_delete", transitionParams: { expectedTrashGeneration: validUuid } }),
      ]),
    );
    expect(denyHiddenRes.results.map((r) => [r.status, r.errorCode])).toEqual([
      ["rejected", "NOT_FOUND"],
      ["rejected", "NOT_FOUND"],
      ["rejected", "NOT_FOUND"],
    ]);

    const taskNonAdmin = await instance.services.syncPush.push(
      writerAllowHard,
      request("cli_b1_w_task", [
        envelope("cli_b1_w_task", `task:${visibleTask.id}`, { op: "object.lifecycle", entityType: "task", entityId: visibleTask.id, transition: "hard_delete" }),
      ]),
    );
    expect(taskNonAdmin.results[0]).toMatchObject({ status: "rejected", errorCode: "FORBIDDEN" });

    const taskVersionMismatch = await instance.services.syncPush.push(
      owner,
      request("cli_b1_o_ver", [
        envelope("cli_b1_o_ver", `task:${visibleTask.id}`, { op: "object.lifecycle", entityType: "task", entityId: visibleTask.id, transition: "hard_delete", expectedVersion: visibleTask.version + 9 }),
      ]),
    );
    expect(taskVersionMismatch.results[0]).toMatchObject({ status: "rejected", errorCode: "VERSION_CONFLICT" });

    const ownerAbsent = await instance.services.syncPush.push(
      owner,
      request("cli_b1_o_absent", [
        envelope("cli_b1_o_absent", `obj:${absentCardId}`, { op: "object.lifecycle", entityType: "custom:sync_b1_card", entityId: absentCardId, transition: "hard_delete" }),
        envelope("cli_b1_o_absent", `task:${absentTaskId}`, { op: "object.lifecycle", entityType: "task", entityId: absentTaskId, transition: "hard_delete" }),
        envelope("cli_b1_o_absent", `doc:${absentDocId}`, { op: "object.lifecycle", entityType: "document", entityId: absentDocId, transition: "hard_delete", transitionParams: { expectedTrashGeneration: validUuid } }),
      ]),
    );
    expect(ownerAbsent.results.map((r) => r.status)).toEqual(["applied", "applied", "applied"]);
  });

  test("B1 blind-review P2: REST and Sync V3 project hard delete enforce visibility-first, denyHardDelete, and zero absent oracle", async () => {
    const { instance } = await createTestApp({ inMemory: true, seedMode: "structure_only" });
    const owner = makeOwnerPrincipal();
    const secretSpace = await instance.services.space.createSpace(owner, {
      name: "Project B1 Secret",
      slug: "project-b1-secret",
    });
    const visibleProj = await instance.services.project.createProject(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      name: "Visible B1 Project",
      slug: "visible-b1-proj",
      keyPrefix: "VB1",
    });
    const hiddenProj = await instance.services.project.createProject(owner, {
      spaceId: secretSpace.id,
      name: "Hidden B1 Project",
      slug: "hidden-b1-proj",
      keyPrefix: "HB1",
    });
    const absentProjId = createClientDeterministicId(ID_PREFIXES.project);

    const readDeny = await instance.services.token.createToken(owner, {
      name: "proj-read-deny",
      scope: { permission: "read", spaceIds: [DEFAULT_SPACE_IDS.research], denyHardDelete: true },
    });
    const readAllow = await instance.services.token.createToken(owner, {
      name: "proj-read-allow",
      scope: { permission: "read", spaceIds: [DEFAULT_SPACE_IDS.research], denyHardDelete: false },
    });
    const restrictedAdmin = await instance.services.token.createToken(owner, {
      name: "proj-restricted-admin",
      scope: { permission: "admin", spaceIds: [DEFAULT_SPACE_IDS.research], denyHardDelete: false },
    });

    const restDelete = async (token: string, projectId: string) => {
      const res = await instance.fetch(
        new Request(`http://inkade.test/api/v1/projects/${projectId}`, {
          method: "DELETE",
          headers: { Authorization: `Bearer ${token}` },
        }),
      );
      const body = (await res.json()) as { error?: { code?: string } };
      return { status: res.status, code: body.error?.code };
    };

    expect(await restDelete(readDeny.rawToken, hiddenProj.id)).toEqual({ status: 404, code: "NOT_FOUND" });
    expect(await restDelete(readDeny.rawToken, visibleProj.id)).toEqual({ status: 403, code: "HARD_DELETE_BLOCKED" });
    expect(await restDelete(readAllow.rawToken, visibleProj.id)).toEqual({ status: 403, code: "FORBIDDEN" });

    const principalOf = (tok: typeof readDeny.token): Principal => ({
      kind: "token",
      tokenId: tok.id,
      tokenName: tok.name,
      workspaceId: owner.workspaceId,
      scope: tok.scope,
      actorType: "agent",
      actorId: tok.id,
    });

    for (const transition of ["delete", "hard_delete"] as const) {
      const roRes = await instance.services.syncPush.push(
        principalOf(readDeny.token),
        request(`cli_b1_proj_ro_${transition}`, [
          envelope(`cli_b1_proj_ro_${transition}`, `prj:${hiddenProj.id}`, { op: "object.lifecycle", entityType: "project", entityId: hiddenProj.id, transition }),
          envelope(`cli_b1_proj_ro_${transition}`, `prj:${visibleProj.id}`, { op: "object.lifecycle", entityType: "project", entityId: visibleProj.id, transition }),
          envelope(`cli_b1_proj_ro_${transition}`, `prj:${absentProjId}`, { op: "object.lifecycle", entityType: "project", entityId: absentProjId, transition }),
        ]),
      );
      expect(roRes.results.map((r) => [r.status, r.errorCode])).toEqual([
        ["rejected", "NOT_FOUND"],
        ["rejected", "HARD_DELETE_BLOCKED"],
        ["rejected", "NOT_FOUND"],
      ]);

      const raRes = await instance.services.syncPush.push(
        principalOf(readAllow.token),
        request(`cli_b1_proj_ra_${transition}`, [
          envelope(`cli_b1_proj_ra_${transition}`, `prj:${visibleProj.id}`, { op: "object.lifecycle", entityType: "project", entityId: visibleProj.id, transition }),
        ]),
      );
      expect(raRes.results[0]).toMatchObject({ status: "rejected", errorCode: "FORBIDDEN" });

      const rAdminRes = await instance.services.syncPush.push(
        principalOf(restrictedAdmin.token),
        request(`cli_b1_proj_adm_${transition}`, [
          envelope(`cli_b1_proj_adm_${transition}`, `prj:${hiddenProj.id}`, { op: "object.lifecycle", entityType: "project", entityId: hiddenProj.id, transition }),
          envelope(`cli_b1_proj_adm_${transition}`, `prj:${absentProjId}`, { op: "object.lifecycle", entityType: "project", entityId: absentProjId, transition }),
        ]),
      );
      expect(rAdminRes.results.map((r) => [r.status, r.errorCode])).toEqual([
        ["rejected", "NOT_FOUND"],
        ["rejected", "NOT_FOUND"],
      ]);

      const ownerAbsRes = await instance.services.syncPush.push(
        owner,
        request(`cli_b1_proj_own_${transition}`, [
          envelope(`cli_b1_proj_own_${transition}`, `prj:${absentProjId}`, { op: "object.lifecycle", entityType: "project", entityId: absentProjId, transition }),
        ]),
      );
      expect(ownerAbsRes.results[0]).toMatchObject({ status: "applied" });
    }

    expect((await instance.services.project.getProject(owner, visibleProj.id)).id).toBe(visibleProj.id);
    expect((await instance.services.project.getProject(owner, hiddenProj.id)).id).toBe(hiddenProj.id);
  });

  test("B1 review P3: Sync V3 custom object hard_delete enforces allowAgentWrite for agent principals while staying visibility-first", async () => {
    const { instance } = await createTestApp({ inMemory: true, seedMode: "structure_only" });
    const owner = makeOwnerPrincipal();
    const secretSpace = await instance.services.space.createSpace(owner, {
      name: "Locked Type Secret",
      slug: "locked-type-secret",
    });
    await instance.services.objectTypes.createType(owner, {
      typeId: "custom:sync_b1_locked",
      name: "Locked Card",
      pluralName: "Locked Cards",
      allowAgentWrite: false,
    });
    const visibleLocked = await instance.services.objects.createObject(owner, {
      typeId: "custom:sync_b1_locked",
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Visible Locked",
    });
    const hiddenLocked = await instance.services.objects.createObject(owner, {
      typeId: "custom:sync_b1_locked",
      spaceId: secretSpace.id,
      title: "Hidden Locked",
    });
    const agentAdmin = makeScopedPrincipal({
      permission: "admin",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      denyHardDelete: false,
    });
    const res = await instance.services.syncPush.push(
      agentAdmin,
      request("cli_b1_locked_agent", [
        envelope("cli_b1_locked_agent", `obj:${hiddenLocked.id}`, {
          op: "object.lifecycle",
          entityType: "custom:sync_b1_locked",
          entityId: hiddenLocked.id,
          transition: "hard_delete",
        }),
        envelope("cli_b1_locked_agent", `obj:${visibleLocked.id}`, {
          op: "object.lifecycle",
          entityType: "custom:sync_b1_locked",
          entityId: visibleLocked.id,
          transition: "hard_delete",
        }),
      ]),
    );
    expect(res.results.map((r) => [r.status, r.errorCode])).toEqual([
      ["rejected", "NOT_FOUND"],
      ["rejected", "FORBIDDEN"],
    ]);
    expect((await instance.services.objects.getObject(owner, visibleLocked.id)).id).toBe(visibleLocked.id);
    expect((await instance.services.objects.getObject(owner, hiddenLocked.id)).id).toBe(hiddenLocked.id);

    const ownerRes = await instance.services.syncPush.push(
      owner,
      request("cli_b1_locked_owner", [
        envelope("cli_b1_locked_owner", `obj:${visibleLocked.id}`, {
          op: "object.lifecycle",
          entityType: "custom:sync_b1_locked",
          entityId: visibleLocked.id,
          transition: "hard_delete",
        }),
      ]),
    );
    expect(ownerRes.results[0]).toMatchObject({ status: "applied" });
    let deletedCode: string | null = null;
    try {
      await instance.services.objects.getObject(owner, visibleLocked.id);
    } catch (err) {
      if (err instanceof InkadeError) {
        deletedCode = err.code;
      } else {
        throw err;
      }
    }
    expect(deletedCode).toBe("NOT_FOUND");
  });

  test("B4 entity-kernel mutation guards: project property schema requires scopeId, thread_binding delete verifies targetType, and retargeting authorizes old target", async () => {
    const { instance } = await createTestApp();
    const owner = makeOwnerPrincipal();
    const task = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Kernel Guard Task",
    });
    const task2 = await instance.services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      title: "Kernel Guard Target 2",
    });
    const binding = await instance.kernel.object.upsertThreadBinding(owner.workspaceId, {
      target: { entityType: "task", entityId: task.id },
      spaceId: DEFAULT_SPACE_IDS.research,
      adeKind: "bb",
      externalThreadId: "thr_b4_guard",
      title: "Guard binding",
      status: "running",
      unreadResult: false,
    });
    const researchOnly = makeScopedPrincipal({
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.projects],
    });
    const res = await instance.services.syncPush.push(
      owner,
      request("cli_b4_kernel_guards", [
        envelope("cli_b4_kernel_guards", "eps:missing", {
          op: "relation.mutate",
          relation: "entity_property_schema",
          action: "upsert",
          entityId: createClientDeterministicId(ID_PREFIXES.entityPropertySchema),
          entityType: "document",
          scopeType: "project",
          scopeId: null,
          fields: [],
        }),
        envelope("cli_b4_kernel_guards", `bnd:${binding.id}`, {
          op: "relation.mutate",
          relation: "thread_binding",
          action: "delete",
          entityId: binding.id,
          targetType: "document",
          targetId: task.id,
        }),
      ]),
    );
    expect(res.results.map((r) => [r.status, r.errorCode])).toEqual([
      ["rejected", "VALIDATION_ERROR"],
      ["rejected", "NOT_FOUND"],
    ]);

    // Retargeting a binding from an inaccessible space must fail closed on old target authorization
    const retarget = await instance.services.syncPush.push(
      researchOnly,
      request("cli_b4_kernel_retarget", [
        envelope("cli_b4_kernel_retarget", `bnd:${binding.id}`, {
          op: "relation.mutate",
          relation: "thread_binding",
          action: "upsert",
          entityId: binding.id,
          targetType: "task",
          targetId: task2.id,
          input: { title: "Hijack attempt" },
        }),
      ]),
    );
    expect(retarget.results[0]).toMatchObject({ status: "rejected", errorCode: "NOT_FOUND" });

    // Matching targetType & targetId deletes cleanly
    const delOk = await instance.services.syncPush.push(
      owner,
      request("cli_b4_kernel_del_ok", [
        envelope("cli_b4_kernel_del_ok", `bnd:${binding.id}`, {
          op: "relation.mutate",
          relation: "thread_binding",
          action: "delete",
          entityId: binding.id,
          targetType: "task",
          targetId: task.id,
        }),
      ]),
    );
    expect(delOk.results[0]).toMatchObject({ status: "applied" });
  });

  test("extractOpAffectedEntityId distinguishes daily.append nodeId from prose.patch documentId and object.upsert entityId", () => {
    const nodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
    const docId = createClientDeterministicId(ID_PREFIXES.document);
    expect(
      extractOpAffectedEntityId({
        op: "daily.append",
        entityId: "daily:2026-12-21",
        date: "2026-12-21",
        nodeId,
        input: { contentMarkdown: "entry" },
      }),
    ).toBe(nodeId);
    expect(
      extractOpAffectedEntityId({
        op: "prose.patch",
        documentId: docId,
        baseVersion: 1,
        baseContentSha256: "a".repeat(64),
        contentMarkdown: "body",
        referencedAttachmentIds: [],
      }),
    ).toBe(docId);
    expect(
      extractOpAffectedEntityId({
        op: "object.upsert",
        entityType: "document",
        entityId: docId,
        payload: {
          spaceId: DEFAULT_SPACE_IDS.inbox,
          kind: "article",
          title: "Doc",
          contentMarkdown: "",
        },
      }),
    ).toBe(docId);
  });
});
