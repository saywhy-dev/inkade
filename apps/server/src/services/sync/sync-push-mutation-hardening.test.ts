import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import {
  asApiTokenId,
  asDocumentId,
  asEntityCommentId,
  asLinkId,
  asSpaceId,
  asTaskId,
  createClientDeterministicId,
  ID_PREFIXES,
  InkadeError,
  sha256Hex,
  SYNC_WIRE_PROTOCOL_VERSION,
  type AttachmentId,
  type InkadeEvent,
  type SyncMutationEnvelope,
  type SyncMutationOp,
  type SyncPushMutationResult,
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
import { createPostCommitQueue } from "../../application/post-commit.ts";
import { createTestApp, makeOwnerPrincipal } from "../../test/harness.ts";
import type { Principal } from "../../types.ts";
import { buildClientAliasKey, buildScopedIdempotencyClientKey } from "./sync-push-aliases.ts";
import {
  createSyncMutationCommand,
  type SyncPushCommandRuntime,
} from "./sync-push-commands.ts";
import { handleCommentLinkSyncOp } from "./sync-push-comments-links.ts";
import { createSyncGroupPrepareContext } from "./sync-push-inline-refs.ts";
import { SyncPushService } from "./sync-push-service.ts";
import { handleTaskSyncOp, prepareSyncTaskOp } from "./sync-push-tasks.ts";
import type { SyncOpHandledResult } from "./sync-push-entity-types.ts";
import type { PreparedSyncBlobRead, SyncBlobKey, SyncBlobReader } from "./types.ts";

class MemoryBlobReader implements SyncBlobReader {
  private readonly blobs = new Map<string, string>();
  readonly reads: string[] = [];

  set(workspaceId: string, sha256: string, utf8: string): void {
    this.blobs.set(`${workspaceId}:${sha256.toLowerCase()}`, utf8);
  }

  clear(): void {
    this.blobs.clear();
  }

  readAssembledUtf8(key: SyncBlobKey): Promise<PreparedSyncBlobRead | null> {
    this.reads.push(key.sha256);
    const markdown = this.blobs.get(`${key.workspaceId}:${key.sha256.toLowerCase()}`);
    if (markdown === undefined) return Promise.resolve(null);
    return Promise.resolve({
      markdown,
      receipt: { key, generation: "00000000-0000-4000-8000-000000000001" },
    });
  }

  releaseAssembledBlob(): Promise<boolean> {
    return Promise.resolve(true);
  }
}

let seqCounter = 1;

function makeEnvelope(
  clientId: string,
  partitionKey: string,
  op: SyncMutationOp,
  options: { readonly mutationId?: string; readonly groupId?: string } = {},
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

function makeScopedResearchToken(workspaceId: WorkspaceId): Principal {
  const tokenId = asApiTokenId("tok_mutation_research_only");
  return {
    kind: "token",
    tokenId,
    tokenName: "mutation-research-only",
    workspaceId,
    scope: {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: false,
      denyHardDelete: true,
    },
    actorType: "agent",
    actorId: tokenId,
  };
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (err) {
    return err;
  }
  throw new Error("Expected promise to reject");
}

function makeStubCommandRuntime(
  deps: SyncPushCommandRuntime["deps"],
): SyncPushCommandRuntime {
  return {
    deps,
    loadReplayResult: () => Promise.resolve(null),
    rewriteWithCurrentAliases: (_ws, _aliasKey, op) => Promise.resolve(op),
    materializeHandledResult: (_ws, env, _op, handled: SyncOpHandledResult) =>
      Promise.resolve({
        mutationId: env.mutationId,
        status: "applied",
        entityType: "document",
        entityId: handled.canonicalEntityId ?? "doc_stub",
      }),
    persistAppliedOutcome: () => Promise.resolve(),
  };
}

function makeFakeComputeJobRunner() {
  const parseCalls: string[] = [];
  const runner = {
    parseDocument: (markdown: string) => {
      parseCalls.push(markdown);
      return Promise.resolve({
        contentText: markdown,
        excerpt: markdown.slice(0, 60),
        headings: [],
        wikilinks: [],
        tasks: [],
        wordCount: markdown.trim().length === 0 ? 0 : markdown.trim().split(/\s+/).length,
      });
    },
  };
  return { runner: runner as unknown as NonNullable<SyncPushCommandRuntime["deps"]["computeJobRunner"]>, parseCalls };
}

class CustomPipeline implements CommandPipeline {
  readonly groupEntryInputs: unknown[] = [];

  constructor(
    private readonly inner: CommandPipeline,
    private readonly onRun?: () => Promise<unknown>,
  ) {}

  run<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    input: Input,
    execCtx: ExecutionContext,
    options?: CommandRunOptions,
  ): Promise<Output> {
    if (this.onRun) return this.onRun() as Promise<Output>;
    return this.inner.run(command, principal, input, execCtx, options);
  }

  runGroup<Output>(
    members: readonly CommandGroupMember<Output>[],
    principal: Principal,
    execCtx: ExecutionContext,
    options?: CommandRunOptions,
  ): Promise<readonly Output[]> {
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
    this.groupEntryInputs.push(input);
    return this.inner.groupEntry(command, input);
  }
}

describe("sync-push mutation hardening", () => {
  let harness: Awaited<ReturnType<typeof createTestApp>>;
  let blobReader: MemoryBlobReader;
  let owner: Principal;
  let wsId: WorkspaceId;

  beforeAll(async () => {
    harness = await createTestApp({ prefix: "inkade-sync-mut-hardening-", inMemory: true });
    blobReader = new MemoryBlobReader();
    owner = makeOwnerPrincipal();
    wsId = owner.workspaceId;
  });

  afterAll(async () => {
    await harness.cleanup();
  });

  test("sync-push-commands: inline group preflight, empty daily redirect, merge skip, denied/oversized short-circuit, and resolved staged inlineRefs", async () => {
    const { kernel, services, sseHub } = harness.instance;
    const { runner, parseCalls } = makeFakeComputeJobRunner();
    const deps: SyncPushCommandRuntime["deps"] = {
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
      blobReader,
      computeJobRunner: runner,
    };
    const command = createSyncMutationCommand(makeStubCommandRuntime(deps));
    const prepare = command.prepare;
    if (!prepare) throw new Error("Expected sync mutation command prepare handler");
    const postCommit = createPostCommitQueue();
    const aliasKey = buildClientAliasKey(owner, "cli_cmd_hardening");
    const idempotencyClientKey = buildScopedIdempotencyClientKey(owner, "cli_cmd_hardening");

    // 1. L346: inline document upsert inside a group reuses authorized preflight verdict for parseDocument.
    const inlineDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    parseCalls.length = 0;
    const groupCtx = createSyncGroupPrepareContext();
    const inlinePrepared = await prepare({
      kernel,
      principal: owner,
      input: {
        envelope: makeEnvelope("cli_cmd_hardening", `doc:${inlineDocId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: inlineDocId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Inline Authorized",
            contentMarkdown: "# Authorized inline body",
            tags: [],
            pinned: false,
          },
        }),
        idempotencyClientKey,
        aliasKey,
        replay: null,
        groupContext: groupCtx,
      },
      execCtx: { transport: "system", suppressAudit: true },
      postCommit,
    });
    expect(inlinePrepared.parsedMarkdown?.markdown).toBe("# Authorized inline body");
    expect(parseCalls).toEqual(["# Authorized inline body"]);

    // 2. L462: daily redirect into an existing empty daily article must NOT prepend "\n\n".
    const emptyDaily = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "article",
      dailyDate: "2026-12-01",
      title: "2026-12-01",
      contentMarkdown: "   ",
    });
    const incomingDailyId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    parseCalls.length = 0;
    const redirectPrepared = await prepare({
      kernel,
      principal: owner,
      input: {
        envelope: makeEnvelope("cli_cmd_hardening", "daily:2026-12-01", {
          op: "object.upsert",
          entityType: "document",
          entityId: incomingDailyId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "article",
            dailyDate: "2026-12-01",
            title: "2026-12-01",
            contentMarkdown: "Fresh entry",
            tags: [],
            pinned: false,
          },
        }),
        idempotencyClientKey,
        aliasKey,
        replay: null,
      },
      execCtx: { transport: "system", suppressAudit: true },
      postCommit,
    });
    expect(redirectPrepared.parsedMarkdown?.dailyRedirect?.canonicalDocumentId).toBe(emptyDaily.id);
    expect(redirectPrepared.parsedMarkdown?.dailyRedirect?.nextArticleContent).toBe("Fresh entry");
    expect(parseCalls).toEqual(["Fresh entry", "Fresh entry"]);

    // 3. L483: prose.patch at serverDoc.version === op.baseVersion skips getRevision completely.
    const mergeDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Fast Path Patch",
      contentMarkdown: "base content",
    });
    let getRevisionCalls = 0;
    const origGetRevision = kernel.proseTree.getRevision.bind(kernel.proseTree);
    kernel.proseTree.getRevision = (...args) => {
      getRevisionCalls += 1;
      return origGetRevision(...args);
    };
    try {
      const sameVerPrepared = await prepare({
        kernel,
        principal: owner,
        input: {
          envelope: makeEnvelope("cli_cmd_hardening", `doc:${mergeDoc.id}`, {
            op: "prose.patch",
            documentId: mergeDoc.id,
            baseVersion: mergeDoc.version,
            baseContentSha256: sha256Hex("base content"),
            contentMarkdown: "updated content",
            contentSha256: sha256Hex("updated content"),
            referencedAttachmentIds: [],
          }),
          idempotencyClientKey,
          aliasKey,
          replay: null,
        },
        execCtx: { transport: "system", suppressAudit: true },
        postCommit,
      });
      expect(sameVerPrepared.parsedMarkdown?.mergePreview).toBeUndefined();
      expect(getRevisionCalls).toBe(0);
    } finally {
      kernel.proseTree.getRevision = origGetRevision;
    }

    // 4. L617: denied staged body short-circuits before prepareSyncInlineRefs / recordPendingDocumentPatchState.
    const scopedToken = makeScopedResearchToken(wsId);
    const deniedDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const deniedSha = sha256Hex("denied secret body");
    blobReader.set(wsId, deniedSha, "denied secret body");
    let getSpacesCalls = 0;
    const origGetCachedSpaces = kernel.getCachedWorkspaceSpaces.bind(kernel);
    let blobLookupCalls = 0;
    const origGetBlob = kernel.blob.getAttachmentById.bind(kernel.blob);
    kernel.blob.getAttachmentById = (...args) => {
      blobLookupCalls += 1;
      return origGetBlob(...args);
    };
    kernel.getCachedWorkspaceSpaces = (...args) => {
      getSpacesCalls += 1;
      return origGetCachedSpaces(...args);
    };
    try {
      const deniedCtx = createSyncGroupPrepareContext();
      const deniedPrepared = await prepare({
        kernel,
        principal: scopedToken,
        input: {
          envelope: makeEnvelope("cli_cmd_hardening", `doc:${deniedDocId}`, {
            op: "object.upsert",
            entityType: "document",
            entityId: deniedDocId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.projects,
              kind: "article",
              title: "Denied",
              contentBlobSha256: deniedSha,
              tags: [],
              pinned: false,
            },
          }),
          idempotencyClientKey,
          aliasKey,
          replay: null,
          groupContext: deniedCtx,
        },
        execCtx: { transport: "system", suppressAudit: true },
        postCommit,
      });
      expect(deniedPrepared.stagedBody.kind).toBe("denied");
      expect(deniedPrepared.inlineRefs.size).toBe(0);
      expect(blobLookupCalls).toBe(0);
      expect(getSpacesCalls).toBeGreaterThanOrEqual(0);
      // With `||` mutated to `&&`, denied would fall through to `prepareSyncInlineRefs` (which sets an entry).
      expect(deniedPrepared.parsedMarkdown).toBeUndefined();
    } finally {
      kernel.blob.getAttachmentById = origGetBlob;
      kernel.getCachedWorkspaceSpaces = origGetCachedSpaces;
    }

    // 5. L641: resolved staged markdown passes stagedMarkdown into prepareSyncInlineRefs.
    const stagedDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
    const fakeAttId = createClientDeterministicId(ID_PREFIXES.attachment) as AttachmentId;
    const stagedMarkdown = `![img](inkade-blob://${fakeAttId})`;
    const stagedSha = sha256Hex(stagedMarkdown);
    blobReader.set(wsId, stagedSha, stagedMarkdown);
    const resolvedPrepared = await prepare({
      kernel,
      principal: owner,
      input: {
        envelope: makeEnvelope("cli_cmd_hardening", `doc:${stagedDocId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: stagedDocId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "Staged Inline Ref",
            contentBlobSha256: stagedSha,
            tags: [],
            pinned: false,
          },
        }),
        idempotencyClientKey,
        aliasKey,
        replay: null,
      },
      execCtx: { transport: "system", suppressAudit: true },
      postCommit,
    });
    expect(resolvedPrepared.stagedBody.kind).toBe("resolved");
    const entry = resolvedPrepared.inlineRefs.get(`document:${stagedDocId}`);
    expect(entry?.hasBlobMarker).toBe(true);
  });

  test("sync-push-service: pushRaw, string primaryError, collectSpaceIds, legacy conflict/rejected replay guard, conflict canonicalEntityId, and empty redirected warnings", async () => {
    const { kernel, services, sseHub } = harness.instance;
    const pokes: Array<InkadeEvent<"sync.poke">> = [];
    const unsub = sseHub.onPublish((ev) => {
      if (ev.type === "sync.poke") pokes.push(ev);
    });
    const service = new SyncPushService({
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
      blobReader,
    });

    try {
      // 1. L265 + L172: pushRaw succeeds on valid body; affectedSpaceIds contains ONLY spaceId values, never titles/ids.
      const docId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      pokes.length = 0;
      const rawRes = await service.pushRaw(owner, {
        clientId: "cli_svc_hardening",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          makeEnvelope("cli_svc_hardening", `doc:${docId}`, {
            op: "object.upsert",
            entityType: "document",
            entityId: docId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.research,
              kind: "article",
              title: "NotASpaceIdTitle",
              contentMarkdown: "Body text",
              tags: ["not-a-space"],
              pinned: false,
            },
          }),
        ],
      });
      expect(rawRes.results[0]?.status).toBe("applied");
      expect(pokes).toHaveLength(1);
      const affected = (pokes[0]?.payload as unknown as { affectedSpaceIds?: string[] }).affectedSpaceIds;
      expect(affected).toEqual([DEFAULT_SPACE_IDS.research]);

      // 2. L442: string thrown from unit is surfaced directly as InkadeError message.
      const stringThrowSvc = new SyncPushService({
        kernel,
        sseHub,
        commandPipeline: new CustomPipeline(createCommandPipeline({ kernel, sseHub }), () =>
          // eslint-disable-next-line @typescript-eslint/prefer-promise-reject-errors
          Promise.reject("raw string push boom"),
        ),
        documentService: services.document,
        outlineService: services.outline,
      });
      const thrown = await captureRejection(
        stringThrowSvc.push(owner, {
          clientId: "cli_svc_str_err",
          protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
          mutations: [
            makeEnvelope("cli_svc_str_err", `doc:${docId}`, {
              op: "object.patch",
              entityType: "document",
              entityId: docId,
              patch: { title: "Boom" },
            }),
          ],
        }),
      );
      expect(thrown).toBeInstanceOf(InkadeError);
      expect((thrown as InkadeError).message).toBe("raw string push boom");

      // 3. L690: legacy non-slim stored row with status="rejected" or "conflict" inside resultJson is NOT replayed.
      const legacyClientId = "cli_svc_legacy_rej";
      const legacyKey = buildScopedIdempotencyClientKey(owner, legacyClientId);
      const legacyRejectedMutId = "mut_legacy_inner_rejected";
      const legacyConflictMutId = "mut_legacy_inner_conflict";
      await kernel.syncAudit.saveAppliedMutation(wsId, {
        clientId: legacyKey,
        mutationId: legacyRejectedMutId,
        clientSeq: 1,
        status: "applied",
        resultJson: JSON.stringify({
          mutationId: legacyRejectedMutId,
          status: "rejected",
          entityType: "document",
          entityId: docId,
          errorCode: "CONFLICT",
          errorMessage: "old rejection",
        } satisfies SyncPushMutationResult),
      });
      await kernel.syncAudit.saveAppliedMutation(wsId, {
        clientId: legacyKey,
        mutationId: legacyConflictMutId,
        clientSeq: 2,
        status: "applied",
        resultJson: JSON.stringify({
          mutationId: legacyConflictMutId,
          status: "conflict",
          entityType: "document",
          entityId: docId,
          canonicalEntityId: docId,
        } satisfies SyncPushMutationResult),
      });
      const freshDocA = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const freshDocB = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const legacyRes = await service.push(owner, {
        clientId: legacyClientId,
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          makeEnvelope(
            legacyClientId,
            `doc:${freshDocA}`,
            {
              op: "object.upsert",
              entityType: "document",
              entityId: freshDocA,
              payload: {
                spaceId: DEFAULT_SPACE_IDS.research,
                kind: "article",
                title: "Fresh A",
                contentMarkdown: "a",
                tags: [],
                pinned: false,
              },
            },
            { mutationId: legacyRejectedMutId },
          ),
          makeEnvelope(
            legacyClientId,
            `doc:${freshDocB}`,
            {
              op: "object.upsert",
              entityType: "document",
              entityId: freshDocB,
              payload: {
                spaceId: DEFAULT_SPACE_IDS.research,
                kind: "article",
                title: "Fresh B",
                contentMarkdown: "b",
                tags: [],
                pinned: false,
              },
            },
            { mutationId: legacyConflictMutId },
          ),
        ],
      });
      expect(legacyRes.results.map((r) => r.status)).toEqual(["applied", "applied"]);
      expect(legacyRes.results[0]?.idempotentReplay).toBeUndefined();
      expect(legacyRes.results[1]?.idempotentReplay).toBeUndefined();

      // 4. L753: conflict result carries canonicalEntityId.
      const task = await services.task.createTask(owner, {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Conflict Task",
      });
      await services.task.updateTask(owner, task.id, { title: "Conflict Task v2" });
      const conflictRes = await service.push(owner, {
        clientId: "cli_svc_conflict_canon",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          makeEnvelope("cli_svc_conflict_canon", `tsk:${task.id}`, {
            op: "object.patch",
            entityType: "task",
            entityId: task.id,
            expectedVersion: task.version,
            patch: { title: "Stale patch" },
          }),
        ],
      });
      expect(conflictRes.results[0]?.status).toBe("conflict");
      expect(conflictRes.results[0]?.canonicalEntityId).toBe(task.id);

      // 5. L765: redirected result with empty warnings omits `warnings` property.
      const canonicalDaily = await services.document.createDocument(owner, {
        spaceId: DEFAULT_SPACE_IDS.daily,
        kind: "article",
        dailyDate: "2026-12-02",
        title: "2026-12-02",
        contentMarkdown: "Existing daily note",
      });
      const dupDailyId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const redirRes = await service.push(owner, {
        clientId: "cli_svc_redir_no_warn",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          makeEnvelope("cli_svc_redir_no_warn", "daily:2026-12-02", {
            op: "object.upsert",
            entityType: "document",
            entityId: dupDailyId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              dailyDate: "2026-12-02",
              title: "2026-12-02",
              contentMarkdown: "Redirected body",
              tags: [],
              pinned: false,
            },
          }),
        ],
      });
      expect(redirRes.results[0]?.status).toBe("redirected");
      expect(redirRes.results[0]?.canonicalEntityId).toBe(canonicalDaily.id);
      expect(redirRes.results[0]?.warnings).toBeUndefined();
      // Also test materializeHandledResult directly when handled.warnings is `[]`.
      const mat = await (
        service as unknown as {
          materializeHandledResult: (
            w: WorkspaceId,
            env: SyncMutationEnvelope,
            op: SyncMutationOp,
            handled: SyncOpHandledResult,
          ) => Promise<SyncPushMutationResult>;
        }
      ).materializeHandledResult(
        wsId,
        makeEnvelope("cli_svc_mat", `doc:${dupDailyId}`, {
          op: "object.upsert",
          entityType: "document",
          entityId: dupDailyId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "article",
            title: "Redir",
            contentMarkdown: "x",
            tags: [],
            pinned: false,
          },
        }),
        {
          op: "object.upsert",
          entityType: "document",
          entityId: dupDailyId,
          payload: {
            spaceId: DEFAULT_SPACE_IDS.daily,
            kind: "article",
            title: "Redir",
            contentMarkdown: "x",
            tags: [],
            pinned: false,
          },
        },
        {
          status: "redirected",
          canonicalEntityId: canonicalDaily.id,
          warnings: [],
          mutated: false,
        },
      );
      expect("warnings" in mat).toBe(false);

      // 6. L591: atomic group with no prose.patch must NOT attach isDailyRedirectSuperseded.
      const spyPipeline = new CustomPipeline(createCommandPipeline({ kernel, sseHub }));
      const spySvc = new SyncPushService({
        kernel,
        sseHub,
        commandPipeline: spyPipeline,
        documentService: services.document,
        outlineService: services.outline,
      });
      const grpDocId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const grpTaskId = asTaskId(createClientDeterministicId(ID_PREFIXES.task));
      const grpRes = await spySvc.push(owner, {
        clientId: "cli_svc_no_patch_grp",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          makeEnvelope(
            "cli_svc_no_patch_grp",
            `doc:${grpDocId}`,
            {
              op: "object.upsert",
              entityType: "document",
              entityId: grpDocId,
              payload: {
                spaceId: DEFAULT_SPACE_IDS.research,
                kind: "article",
                title: "Grp Doc",
                contentMarkdown: "body",
                tags: [],
                pinned: false,
              },
            },
            { groupId: "grp_no_prose_patch" },
          ),
          makeEnvelope(
            "cli_svc_no_patch_grp",
            `tsk:${grpTaskId}`,
            {
              op: "object.upsert",
              entityType: "task",
              entityId: grpTaskId,
              payload: {
                spaceId: DEFAULT_SPACE_IDS.research,
                title: "Grp Task",
                tags: [],
                parseQuickSyntax: false,
              },
            },
            { groupId: "grp_no_prose_patch" },
          ),
        ],
      });
      expect(grpRes.results.map((r) => r.status)).toEqual(["applied", "applied"]);
      // L788: applied task upsert includes assignedFields (sequenceNumber + taskKey).
      expect(grpRes.results[1]?.assignedFields?.taskKey).toBeDefined();
      expect(grpRes.results[1]?.assignedFields?.sequenceNumber).toBeGreaterThan(0);
      for (const entryInput of spyPipeline.groupEntryInputs) {
        expect("isDailyRedirectSuperseded" in (entryInput as Record<string, unknown>)).toBe(false);
      }

      // 7. L705: rewriteWithCurrentAliases applies non-empty pendingAliases map.
      const pendingDocClientId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const pendingDocCanonicalId = asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const rewritten = await (
        service as unknown as {
          rewriteWithCurrentAliases: (
            w: WorkspaceId,
            ak: ReturnType<typeof buildClientAliasKey>,
            op: SyncMutationOp,
            pa?: ReadonlyMap<
              string,
              {
                readonly entityType: "document";
                readonly clientEntityId: string;
                readonly canonicalEntityId: string;
              }
            >,
          ) => Promise<SyncMutationOp>;
        }
      ).rewriteWithCurrentAliases(
        wsId,
        buildClientAliasKey(owner, "cli_svc_pending_alias"),
        {
          op: "object.patch",
          entityType: "document",
          entityId: pendingDocClientId,
          patch: { title: "Renamed" },
        },
        new Map([
          [
            `document:${pendingDocClientId}`,
            {
              entityType: "document",
              clientEntityId: pendingDocClientId,
              canonicalEntityId: pendingDocCanonicalId,
            },
          ],
        ]),
      );
      expect(
        rewritten.op === "object.patch" ? rewritten.entityId : undefined,
      ).toBe(pendingDocCanonicalId);
    } finally {
      unsub();
    }
  });

  test("sync-push-comments-links: non-doc text_quote skip, comment update keeps resolvedByType, wikilink slot guards, and idempotent link scope", async () => {
    const { kernel, services, sseHub } = harness.instance;
    const deps = {
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
    };

    // 1. L176: text_quote comment targeting a task must NOT call getDocumentById.
    const task = await services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      title: "Commentable Task",
    });
    const commentId = asEntityCommentId(createClientDeterministicId(ID_PREFIXES.entityComment));
    let getDocCalls = 0;
    const origGetDoc = kernel.proseTree.getDocumentById.bind(kernel.proseTree);
    kernel.proseTree.getDocumentById = (...args) => {
      getDocCalls += 1;
      return origGetDoc(...args);
    };
    try {
      const created = await handleCommentLinkSyncOp(deps, owner, {
        op: "relation.mutate",
        relation: "entity_comment",
        action: "create",
        entityId: commentId,
        targetType: "task",
        targetId: task.id,
        input: {
          targetType: "task",
          targetId: task.id,
          anchorKind: "text_quote",
          anchor: { quote: "Commentable" },
          bodyMarkdown: "Quote on task",
        },
      });
      expect(created.status).toBe("applied");
      expect(created.mutated).toBe(true);
      expect(getDocCalls).toBe(0);
    } finally {
      kernel.proseTree.getDocumentById = origGetDoc;
    }

    // 2. L302: editing body of a resolved comment (status omitted) must preserve resolvedByType.
    const resolved = await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: commentId,
      patch: { status: "resolved" },
    });
    expect((resolved.entity as { resolvedByType?: string | null }).resolvedByType).toBe("human");
    const edited = await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: commentId,
      patch: { bodyMarkdown: "Edited while resolved" },
    });
    expect((edited.entity as { resolvedByType?: string | null }).resolvedByType).toBe("human");
    const reopened = await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: commentId,
      patch: { status: "open" },
    });
    expect((reopened.entity as { resolvedByType?: string | null }).resolvedByType).toBeNull();

    // 3. L359: non-wikilink link whose id mimics lnk_w_<digest> must NOT be treated as a server-derived wikilink slot.
    const srcDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Link Source",
      contentMarkdown: "source",
    });
    const dstDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Link Target",
      contentMarkdown: "target",
    });
    const targetKey = "link-target";
    const fakeDerivedDigest = sha256Hex(
      `document\0${srcDoc.id}\0wikilink\0${targetKey}\0\0${0}`,
    ).slice(0, 20);
    const mimickedRefId = asLinkId(`${ID_PREFIXES.link}_w_${fakeDerivedDigest}`);
    await kernel.object.createLink(wsId, {
      id: mimickedRefId,
      srcType: "document",
      srcId: srcDoc.id,
      srcSpaceId: srcDoc.spaceId,
      dstType: "document",
      dstId: dstDoc.id,
      dstSpaceId: dstDoc.spaceId,
      dstUnresolvedKey: targetKey,
      relationKind: "relates_to",
    });
    const incomingWikiId = asLinkId(
      `${ID_PREFIXES.link}_w_${sha256Hex(`incoming:${srcDoc.id}:${targetKey}`).slice(0, 20)}`,
    );
    await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: incomingWikiId,
      input: {
        srcType: "document",
        srcId: srcDoc.id,
        dstType: "document",
        dstId: dstDoc.id,
        dstUnresolvedKey: targetKey,
        relationKind: "wikilink",
      },
    });
    expect(await kernel.object.getLinkById(wsId, mimickedRefId)).not.toBeNull();

    // 4. L394: unresolved outgoing wikilink (dstId === null) must NOT match another unresolved wikilink with dstId === null.
    const otherTargetKey = "other-unresolved-page";
    const otherDerivedDigest = sha256Hex(
      `document\0${srcDoc.id}\0wikilink\0${otherTargetKey}\0\0${0}`,
    ).slice(0, 20);
    const otherDerivedId = asLinkId(`${ID_PREFIXES.link}_w_${otherDerivedDigest}`);
    await kernel.object.createLink(wsId, {
      id: otherDerivedId,
      srcType: "document",
      srcId: srcDoc.id,
      srcSpaceId: srcDoc.spaceId,
      dstType: "document",
      dstId: null,
      dstSpaceId: null,
      dstUnresolvedKey: otherTargetKey,
      relationKind: "wikilink",
    });
    const newUnresolvedId = asLinkId(
      `${ID_PREFIXES.link}_w_${sha256Hex(`unrelated:${srcDoc.id}:fresh`).slice(0, 20)}`,
    );
    await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: newUnresolvedId,
      input: {
        srcType: "document",
        srcId: srcDoc.id,
        dstType: "document",
        dstId: null,
        dstUnresolvedKey: "brand-new-unresolved",
        relationKind: "wikilink",
      },
    });
    expect(await kernel.object.getLinkById(wsId, otherDerivedId)).not.toBeNull();

    // 5. L424: idempotent entity_link.create for owner succeeds (mutated: false); out-of-scope token throws CONFLICT.
    const replayOk = await handleCommentLinkSyncOp(deps, owner, {
      op: "relation.mutate",
      relation: "entity_link",
      action: "create",
      entityId: newUnresolvedId,
      input: {
        srcType: "document",
        srcId: srcDoc.id,
        dstType: "document",
        dstId: null,
        dstUnresolvedKey: "brand-new-unresolved",
        relationKind: "wikilink",
      },
    });
    expect(replayOk.status).toBe("applied");
    expect(replayOk.mutated).toBe(false);

    const projectOnlyDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "article",
      title: "Project Only",
      contentMarkdown: "secret",
    });
    const projectLinkId = asLinkId(createClientDeterministicId(ID_PREFIXES.link));
    await kernel.object.createLink(wsId, {
      id: projectLinkId,
      srcType: "document",
      srcId: projectOnlyDoc.id,
      srcSpaceId: projectOnlyDoc.spaceId,
      dstType: "document",
      dstId: null,
      dstSpaceId: null,
      dstUnresolvedKey: "proj-link",
      relationKind: "wikilink",
    });
    const denied = await captureRejection(
      handleCommentLinkSyncOp(deps, makeScopedResearchToken(wsId), {
        op: "relation.mutate",
        relation: "entity_link",
        action: "create",
        entityId: projectLinkId,
        input: {
          srcType: "document",
          srcId: projectOnlyDoc.id,
          dstType: "document",
          dstId: null,
          dstUnresolvedKey: "proj-link",
          relationKind: "wikilink",
        },
      }),
    );
    expect(denied).toBeInstanceOf(InkadeError);
    expect((denied as InkadeError).code).toBe("CONFLICT");
  });

  test("sync-push-tasks: prepareSyncTaskOp scheduleSpanError, idempotent active create, trashed patch guard, and valid spaceId move", async () => {
    const { kernel, services, sseHub } = harness.instance;
    const deps = {
      kernel,
      sseHub,
      documentService: services.document,
      outlineService: services.outline,
    };

    // 1. L191: invalid schedule span in quick syntax defers VALIDATION_ERROR via scheduleSpanError.
    const badSpanTaskId = asTaskId(createClientDeterministicId(ID_PREFIXES.task));
    const prepared = await prepareSyncTaskOp(owner, {
      op: "object.upsert",
      entityType: "task",
      entityId: badSpanTaskId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Bad span task tomorrow",
        tags: [],
        parseQuickSyntax: true,
        referenceDate: "2026-12-19",
        scheduledEndDate: "2026-12-10",
      },
    });
    expect(prepared?.scheduleSpanError).toBeInstanceOf(InkadeError);
    expect((prepared?.scheduleSpanError as InkadeError).code).toBe("VALIDATION_ERROR");

    // 2. L244: duplicate object.upsert on an active task returns applied with mutated=false.
    const taskId = asTaskId(createClientDeterministicId(ID_PREFIXES.task));
    const firstCreate = await handleTaskSyncOp(deps, owner, {
      op: "object.upsert",
      entityType: "task",
      entityId: taskId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Idempotent Task",
        tags: [],
        parseQuickSyntax: false,
      },
    });
    expect(firstCreate.mutated).toBe(true);
    const secondCreate = await handleTaskSyncOp(deps, owner, {
      op: "object.upsert",
      entityType: "task",
      entityId: taskId,
      payload: {
        spaceId: DEFAULT_SPACE_IDS.research,
        title: "Idempotent Task Again",
        tags: [],
        parseQuickSyntax: false,
      },
    });
    expect(secondCreate.status).toBe("applied");
    expect(secondCreate.mutated).toBe(false);
    expect(secondCreate.canonicalEntityId).toBe(taskId);

    // 3. L390: moving a task to a valid, accessible spaceId succeeds; moving to missing spaceId throws NOT_FOUND.
    const moved = await handleTaskSyncOp(deps, owner, {
      op: "object.patch",
      entityType: "task",
      entityId: taskId,
      patch: { spaceId: DEFAULT_SPACE_IDS.projects },
    });
    expect(moved.status).toBe("applied");
    expect((moved.entity as { spaceId: string }).spaceId).toBe(DEFAULT_SPACE_IDS.projects);
    const missingSpaceErr = await captureRejection(
      handleTaskSyncOp(deps, owner, {
        op: "object.patch",
        entityType: "task",
        entityId: taskId,
        patch: { spaceId: asSpaceId("spc_missing_move_target") },
      }),
    );
    expect(missingSpaceErr).toBeInstanceOf(InkadeError);
    expect((missingSpaceErr as InkadeError).code).toBe("NOT_FOUND");

    // 4. L373: patching a trashed task without trashed=false fails NOT_FOUND; trashed=false restores it.
    await kernel.work.trashTaskTree(wsId, taskId);
    const trashedPatchErr = await captureRejection(
      handleTaskSyncOp(deps, owner, {
        op: "object.patch",
        entityType: "task",
        entityId: taskId,
        patch: { title: "Should fail while trashed" },
      }),
    );
    expect(trashedPatchErr).toBeInstanceOf(InkadeError);
    expect((trashedPatchErr as InkadeError).code).toBe("NOT_FOUND");
    const restored = await handleTaskSyncOp(deps, owner, {
      op: "object.patch",
      entityType: "task",
      entityId: taskId,
      patch: { trashed: false },
    });
    expect(restored.status).toBe("applied");
    expect((restored.entity as { trashedAt: string | null }).trashedAt).toBeNull();
  });
});
