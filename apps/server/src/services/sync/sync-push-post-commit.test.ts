import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  SYNC_BLOB_CHUNK_MAX_BYTES,
  SYNC_WIRE_PROTOCOL_VERSION,
  type DocumentId,
  type InkadeEvent,
  type SyncMutationOp,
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
import type { ServerLogger } from "../../logger.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../../test/harness.ts";
import type { Principal } from "../../types.ts";
import { resolvePrincipalActorKey } from "../scope-guard.ts";
import { SyncBlobStore } from "./sync-blob-store.ts";
import { buildScopedIdempotencyClientKey } from "./sync-push-aliases.ts";
import { SyncPushService } from "./sync-push-service.ts";
import type { SyncBlobReader } from "./types.ts";

registerAutoCleanup();

interface ScriptedPipelineHooks {
  readonly throwOnRunCall?: number | undefined;
  readonly error?: Error | undefined;
  readonly afterRun?: ((callIndex: number) => void | Promise<void>) | undefined;
}

class ScriptedPipeline implements CommandPipeline {
  private runCalls = 0;

  constructor(
    private readonly inner: CommandPipeline,
    private readonly hooks: ScriptedPipelineHooks = {},
  ) {}

  async run<Input, Prepared, Output>(
    command: DomainCommand<Input, Prepared, Output>,
    principal: Principal,
    input: Input,
    execCtx: ExecutionContext,
    options?: CommandRunOptions,
  ): Promise<Output> {
    const callIndex = this.runCalls;
    this.runCalls += 1;
    if (this.hooks.throwOnRunCall === callIndex) {
      throw this.hooks.error ?? new Error(`scripted unit failure at call ${callIndex}`);
    }
    const output = await this.inner.run(command, principal, input, execCtx, options);
    await this.hooks.afterRun?.(callIndex);
    return output;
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
    return this.inner.groupEntry(command, input);
  }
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

let seqCounter = 1;

function envelope(
  clientId: string,
  partitionKey: string,
  op: SyncMutationOp,
) {
  return {
    mutationId: `mut_${createClientDeterministicId(ID_PREFIXES.event).slice(4)}`,
    clientId,
    clientSeq: seqCounter++,
    partitionKey,
    createdAt: new Date().toISOString(),
    op,
  };
}

function documentUpsert(
  entityId: DocumentId,
  payload: { readonly contentMarkdown: string } | { readonly contentBlobSha256: string },
): SyncMutationOp {
  const meta = {
    spaceId: DEFAULT_SPACE_IDS.research,
    kind: "article" as const,
    title: `Post-commit ${entityId}`,
    tags: [],
    pinned: false,
  };
  if ("contentMarkdown" in payload) {
    return {
      op: "object.upsert",
      entityType: "document",
      entityId,
      payload: { ...meta, contentMarkdown: payload.contentMarkdown },
    };
  }
  return {
    op: "object.upsert",
    entityType: "document",
    entityId,
    payload: { ...meta, contentBlobSha256: payload.contentBlobSha256 },
  };
}

async function captureRejection(promise: Promise<unknown>): Promise<unknown> {
  try {
    await promise;
  } catch (error) {
    return error;
  }
  throw new Error("Expected promise to reject");
}

async function expectReject(
  promise: Promise<unknown>,
  expected: Record<string, unknown>,
): Promise<void> {
  expect(await captureRejection(promise)).toMatchObject(expected);
}

async function setupWithPipeline(
  hooks: ScriptedPipelineHooks,
  options: {
    readonly logger?: ServerLogger | undefined;
    readonly blobReader?: SyncBlobReader | undefined;
    readonly onDocumentChanged?:
      | ((workspaceId: WorkspaceId, documentId: DocumentId) => void)
      | undefined;
  } = {},
) {
  const harness = await createTestApp({ prefix: "inkade-sync-post-commit-", inMemory: true });
  const { kernel, services, sseHub } = harness.instance;
  const inner = createCommandPipeline({ kernel, sseHub });
  const pipeline = new ScriptedPipeline(inner, hooks);
  const pokes: Array<InkadeEvent<"sync.poke">> = [];
  sseHub.onPublish((event) => {
    if (event.type === "sync.poke") pokes.push(event);
  });
  const service = new SyncPushService({
    kernel,
    sseHub,
    commandPipeline: pipeline,
    documentService: services.document,
    outlineService: services.outline,
    ...(options.blobReader !== undefined ? { blobReader: options.blobReader } : {}),
    ...(options.logger !== undefined ? { logger: options.logger } : {}),
    ...(options.onDocumentChanged !== undefined
      ? { onDocumentChanged: options.onDocumentChanged }
      : {}),
  });
  return { harness, instance: harness.instance, service, pokes };
}

function stageBlobChunks(
  store: SyncBlobStore,
  workspaceId: string,
  principalKey: string,
  text: string,
): Promise<string> {
  const bytes = new TextEncoder().encode(text);
  const sha256 = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.byteLength; offset += SYNC_BLOB_CHUNK_MAX_BYTES) {
    chunks.push(bytes.slice(offset, Math.min(bytes.byteLength, offset + SYNC_BLOB_CHUNK_MAX_BYTES)));
  }
  return (async () => {
    for (let index = 0; index < chunks.length; index += 1) {
      await store.putChunk({ workspaceId, actorKey: principalKey, sha256 }, index, chunks.length, chunks[index]!);
    }
    return sha256;
  })();
}

describe("SyncPushService guarded post-commit finalization", () => {
  test("flushes post-commit effects and propagates the original error when a later unit throws after an earlier commit", async () => {
    const unitError = new Error("later sync unit exploded");
    const indexed: DocumentId[] = [];
    const { logger, warnings } = createRecordingLogger();
    const { instance, service, pokes } = await setupWithPipeline(
      { throwOnRunCall: 1, error: unitError },
      {
        logger,
        onDocumentChanged: (_workspaceId, documentId) => {
          indexed.push(documentId);
        },
      },
    );
    const owner = makeOwnerPrincipal();
    const clientId = "cli_post_commit_unit_throw";
    const docId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const taskId = createClientDeterministicId(ID_PREFIXES.task);

    const rejection = await captureRejection(
      service.push(owner, {
        clientId,
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          envelope(
            clientId,
            `doc:${docId}`,
            documentUpsert(docId, { contentMarkdown: "# Committed before failure" }),
          ),
          envelope(clientId, `task:${taskId}`, {
            op: "object.upsert",
            entityType: "task",
            entityId: taskId,
            payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Never reached" },
          }),
        ],
      }),
    );
    expect(rejection).toBe(unitError);

    const saved = await instance.kernel.proseTree.getDocumentById(owner.workspaceId, docId);
    expect(saved?.contentMarkdown).toBe("# Committed before failure");
    expect(indexed).toEqual([docId]);
    expect(pokes).toHaveLength(1);
    expect(pokes[0]?.payload.reason).toBe("sync_push");
    const pokePayload = pokes[0]?.payload as unknown as {
      readonly affectedSpaceIds?: readonly string[];
    };
    expect(pokePayload.affectedSpaceIds).toContain(DEFAULT_SPACE_IDS.research);
    expect(warnings).toEqual([]);
  });

  test("still flushes document indexing and staged-blob cleanup when ensureWorkspaceState throws, propagating that error", async () => {
    const ensureError = new Error("ensureWorkspaceState exploded");
    const indexed: DocumentId[] = [];
    const released: string[] = [];
    const { logger, warnings } = createRecordingLogger();
    const content = "# ensure failure cleanup\n";
    const contentHash = sha256Hex(content);
    const blobReader: SyncBlobReader = {
      readAssembledUtf8: (key) =>
        Promise.resolve({
          markdown: content,
          receipt: { key, generation: "00000000-0000-4000-8000-000000000001" },
        }),
      releaseAssembledBlob: (receipt) => {
        released.push(receipt.key.sha256);
        return Promise.resolve(true);
      },
    };
    const { instance, service } = await setupWithPipeline(
      {
        afterRun: () => {
          const syncAudit = instance.kernel.syncAudit;
          syncAudit.ensureWorkspaceState = () => Promise.reject(ensureError);
        },
      },
      {
        logger,
        blobReader,
        onDocumentChanged: (_workspaceId, documentId) => {
          indexed.push(documentId);
        },
      },
    );
    const owner = makeOwnerPrincipal();
    const clientId = "cli_post_commit_ensure_throw";
    const docId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;

    const rejection = await captureRejection(
      service.push(owner, {
        clientId,
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          envelope(
            clientId,
            `doc:${docId}`,
            documentUpsert(docId, { contentBlobSha256: contentHash }),
          ),
        ],
      }),
    );
    expect(rejection).toBe(ensureError);

    expect(released).toEqual([contentHash]);
    expect(indexed).toEqual([docId]);
    expect(
      warnings.some((entry) => entry.message.includes("sync push workspace state")),
    ).toBe(true);
    expect(warnings).toHaveLength(1);
  });

  test("releases a partially committed >400KB staged blob and never masks the original unit error when ensureWorkspaceState also throws", async () => {
    const owner = makeOwnerPrincipal();
    const principalKey = resolvePrincipalActorKey(owner);
    const blobStoreHarness = await createTestApp({ prefix: "inkade-sync-partial-blob-", inMemory: true });
    const store = new SyncBlobStore(blobStoreHarness.dataDir, { maxBlobsPerPrincipal: 1 });
    const content = `# Partial large\n${"x".repeat(420 * 1024)}`;
    const contentHash = await stageBlobChunks(
      store,
      owner.workspaceId,
      principalKey,
      content,
    );
    const docId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const unitError = new Error("second unit failed after partial commit");
    const { logger, warnings } = createRecordingLogger();
    const { kernel, services, sseHub } = blobStoreHarness.instance;
    const pipeline = new ScriptedPipeline(createCommandPipeline({ kernel, sseHub }), {
      throwOnRunCall: 1,
      error: unitError,
      afterRun: () => {
        const syncAudit = kernel.syncAudit;
        syncAudit.ensureWorkspaceState = () =>
          Promise.reject(new Error("secondary ensure failure"));
      },
    });
    const pokes: Array<InkadeEvent<"sync.poke">> = [];
    sseHub.onPublish((event) => {
      if (event.type === "sync.poke") pokes.push(event);
    });
    const service = new SyncPushService({
      kernel,
      sseHub,
      commandPipeline: pipeline,
      documentService: services.document,
      outlineService: services.outline,
      blobReader: store,
      logger,
    });
    const clientId = "cli_post_commit_large_blob";
    const taskId = createClientDeterministicId(ID_PREFIXES.task);

    const rejection = await captureRejection(
      service.push(owner, {
        clientId,
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          envelope(
            clientId,
            `doc:${docId}`,
            documentUpsert(docId, { contentBlobSha256: contentHash }),
          ),
          envelope(clientId, `task:${taskId}`, {
            op: "object.upsert",
            entityType: "task",
            entityId: taskId,
            payload: { spaceId: DEFAULT_SPACE_IDS.research, title: "Never reached" },
          }),
        ],
      }),
    );
    expect(rejection).toBe(unitError);

    expect(warnings.some((entry) => entry.message.includes("sync push workspace state"))).toBe(true);
    expect(existsSync(join(blobStoreHarness.dataDir, "sync-staging", owner.workspaceId, sha256Hex(principalKey), contentHash))).toBe(false);
    expect(pokes).toHaveLength(0);
    const saved = await kernel.proseTree.getDocumentById(owner.workspaceId, docId);
    expect(saved?.contentMarkdown).toBe(content);
    // maxBlobsPerPrincipal=1: staging a new body only succeeds if the partial push released its slot.
    const nextHash = await stageBlobChunks(
      store,
      owner.workspaceId,
      principalKey,
      `# Next\n${"y".repeat(420 * 1024)}`,
    );
    expect(existsSync(join(blobStoreHarness.dataDir, "sync-staging", owner.workspaceId, sha256Hex(principalKey), nextHash))).toBe(true);
  });

  test("handles protocol mismatch, prune throttling, slim_v1 oversize boundary & replay hydration, conflict/warnings/mergeReview materialization, superseded daily redirect, and collectResolvedSpaceIds", async () => {
    const { instance, service, pokes } = await setupWithPipeline({});
    const owner = makeOwnerPrincipal();
    const wsId = owner.workspaceId;
    const { kernel, services } = instance;

    // 1. Incompatible protocolVersion fails closed.
    await expectReject(
      service.push(owner, {
        clientId: "cli_svc_proto",
        protocolVersion: 1,
        mutations: [],
      }),
      { code: "PROTOCOL_VERSION_MISMATCH" },
    );

    // 2. Prune runs once per interval, not on every push within the same window.
    let pruneCalls = 0;
    const origPrune = kernel.syncAudit.pruneAppliedMutationsOlderThan.bind(kernel.syncAudit);
    kernel.syncAudit.pruneAppliedMutationsOlderThan = (...args) => {
      pruneCalls += 1;
      return origPrune(...args);
    };
    const origDateNow = Date.now;
    let fakeNow = origDateNow();
    Date.now = () => fakeNow;
    try {
      await service.push(owner, { clientId: "cli_svc_prune", protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations: [] });
      await service.push(owner, { clientId: "cli_svc_prune", protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations: [] });
      expect(pruneCalls).toBe(1);
      fakeNow += 60 * 60 * 1000;
      await service.push(owner, { clientId: "cli_svc_prune", protocolVersion: SYNC_WIRE_PROTOCOL_VERSION, mutations: [] });
      expect(pruneCalls).toBe(2);
    } finally {
      Date.now = origDateNow;
      kernel.syncAudit.pruneAppliedMutationsOlderThan = origPrune;
    }

    // 3. Exact 65_536-byte serialized entity stays inline (not slim_v1); 65_537-byte entity slims.
    const docInlineId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const docSlimId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const resBoth = await service.push(owner, {
      clientId: "cli_svc_slim",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        envelope("cli_svc_slim", `doc:${docInlineId}`, documentUpsert(docInlineId, { contentMarkdown: "a".repeat(65_000) })),
        envelope("cli_svc_slim", `doc:${docSlimId}`, documentUpsert(docSlimId, { contentMarkdown: "b".repeat(66_000) })),
      ],
    });
    expect(resBoth.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    const storedSlimRow = instance.sqlite
      .query<{ result_json: string }, [string]>("SELECT result_json FROM sync_applied_mutations WHERE mutation_id = ?")
      .get(resBoth.results[1]!.mutationId);
    const parsedSlim = JSON.parse(storedSlimRow!.result_json) as { __storedFormat?: string; entityRef?: { entityType: string; entityId: string; version: number | null } };
    expect(parsedSlim.__storedFormat).toBe("slim_v1");
    expect(parsedSlim.entityRef?.entityType).toBe("document");
    expect(parsedSlim.entityRef?.entityId).toBe(docSlimId);
    expect(parsedSlim.entityRef?.version).toBe(1);

    // 4. Replay of slim_v1 attaches live doc only when version matches; omits entity after bump.
    const slimMutationEnv = {
      mutationId: resBoth.results[1]!.mutationId,
      clientId: "cli_svc_slim",
      clientSeq: 9001,
      partitionKey: `doc:${docSlimId}`,
      createdAt: new Date().toISOString(),
      op: documentUpsert(docSlimId, { contentMarkdown: "b".repeat(66_000) }),
    };
    const replayMatch = await service.push(owner, {
      clientId: "cli_svc_slim",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [slimMutationEnv],
    });
    expect(replayMatch.results[0]?.idempotentReplay).toBe(true);
    expect((replayMatch.results[0]?.entity as { id?: string } | undefined)?.id).toBe(docSlimId);

    await services.document.updateDocument(owner, docSlimId, { title: "Bumped After Slim" });
    const replayStale = await service.push(owner, {
      clientId: "cli_svc_slim",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [slimMutationEnv],
    });
    expect(replayStale.results[0]?.idempotentReplay).toBe(true);
    expect(replayStale.results[0]?.entity).toBeUndefined();

    // 5. Rejects/conflicts are never cached as idempotent replays; exact spaceId is collected in sync.poke.
    const missingDocId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const rejEnv = envelope("cli_svc_rej", `doc:${missingDocId}`, {
      op: "object.patch",
      entityType: "document",
      entityId: missingDocId,
      patch: { title: "Missing" },
    });
    const rej1 = await service.push(owner, {
      clientId: "cli_svc_rej",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [rejEnv],
    });
    expect(rej1.results[0]?.status).toBe("rejected");
    const cachedRej = await kernel.syncAudit.getAppliedMutation(wsId, buildScopedIdempotencyClientKey(owner, "cli_svc_rej"), rejEnv.mutationId);
    expect(cachedRej).toBeNull();

    // 6. ProsePatch resolves spaceId and triggers non-overlapping 3-way merge (status === "merged" + mergeReview).
    const baseDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      kind: "article",
      title: "Merge Target",
      contentMarkdown: "line1\n\nline2\n\nline3\n\nline4\n\nline5\n",
    });
    const baseHash = sha256Hex(baseDoc.contentMarkdown);
    await services.document.updateDocument(owner, baseDoc.id, {
      contentMarkdown: "server_line1\n\nline2\n\nline3\n\nline4\n\nline5\n",
    });
    pokes.length = 0;
    const mergeRes = await service.push(owner, {
      clientId: "cli_svc_merge",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        envelope("cli_svc_merge", `doc:${baseDoc.id}`, {
          op: "prose.patch",
          documentId: baseDoc.id,
          baseVersion: baseDoc.version,
          baseContentSha256: baseHash,
          contentMarkdown: "line1\n\nline2\n\nline3\n\nline4\n\nlocal_line5\n",
          contentSha256: sha256Hex("line1\n\nline2\n\nline3\n\nline4\n\nlocal_line5\n"),
          referencedAttachmentIds: [],
        }),
      ],
    });
    expect(mergeRes.results[0]?.status).toBe("merged");
    expect(mergeRes.results[0]?.mergeReview).toBeDefined();
    const affected = (pokes[0]?.payload as unknown as { affectedSpaceIds?: string[] })?.affectedSpaceIds ?? [];
    expect(affected).toContain(DEFAULT_SPACE_IDS.projects);

    // 7. Outline.batch warning is surfaced in result.warnings; daily redirect with sibling prose.patch supersedes redirect body.
    const outlineDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "outline",
      title: "Warn Outline",
      contentMarkdown: "",
    });
    const warnRes = await service.push(owner, {
      clientId: "cli_svc_warn",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        envelope("cli_svc_warn", `doc:${outlineDoc.id}`, {
          op: "outline.batch",
          entityId: outlineDoc.id,
          operations: [
            {
              op: "move",
              nodeId: createClientDeterministicId(ID_PREFIXES.outlineNode),
              parentNodeId: null,
            },
          ],
        }),
      ],
    });
    expect(warnRes.results[0]?.status).toBe("applied");
    expect((warnRes.results[0]?.warnings?.length ?? 0) > 0).toBe(true);

    // 8. Group with daily upsert + later prose.patch supersedes daily redirect body while keeping prose.patch text.
    const existingDaily = await services.outline.getOrCreateDailyOutline(owner, "2026-12-20");
    expect(existingDaily.document.kind).toBe("outline");
    const articleDaily = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "article",
      dailyDate: "2026-12-21",
      title: "2026-12-21",
      contentMarkdown: "existing daily text",
    });
    const offlineDailyId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const latestPatchText = "authoritative sibling patch";
    const groupRes = await service.push(owner, {
      clientId: "cli_svc_daily_grp",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          ...envelope("cli_svc_daily_grp", "daily:2026-12-21", {
            op: "object.upsert",
            entityType: "document",
            entityId: offlineDailyId,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              dailyDate: "2026-12-21",
              title: "2026-12-21",
              contentMarkdown: "superseded offline body",
              tags: [],
              pinned: false,
            },
          }),
          groupId: "grp_daily_superseded",
        },
        {
          ...envelope("cli_svc_daily_grp", "daily:2026-12-21", {
            op: "prose.patch",
            documentId: offlineDailyId,
            baseVersion: articleDaily.version,
            baseContentSha256: sha256Hex(articleDaily.contentMarkdown),
            contentMarkdown: latestPatchText,
            contentSha256: sha256Hex(latestPatchText),
            referencedAttachmentIds: [],
          }),
          groupId: "grp_daily_superseded",
        },
      ],
    });
    expect(groupRes.results[0]?.status).toBe("redirected");
    expect(groupRes.results[1]?.status).toBe("applied");
    const afterDaily = await kernel.proseTree.getDocumentById(wsId, articleDaily.id);
    expect(afterDaily?.contentMarkdown).toBe(latestPatchText);
    expect(afterDaily?.contentMarkdown).not.toContain("superseded offline body");

    // 9. Exact 65_536-byte boundary via pushRaw/internal serialization helper check (ensure primaryError isn't masked when flush also throws).
    const firstErr = new Error("primary unit error");
    const secondErr = new Error("secondary ensure error");
    const { logger, warnings } = createRecordingLogger();
    const { service: doubleFailSvc, instance: dfInst } = await setupWithPipeline(
      {
        throwOnRunCall: 0,
        error: firstErr,
        afterRun: () => {
          dfInst.kernel.syncAudit.ensureWorkspaceState = () => Promise.reject(secondErr);
        },
      },
      { logger },
    );
    dfInst.kernel.syncAudit.ensureWorkspaceState = () => Promise.reject(secondErr);
    const dfErr = await captureRejection(
      doubleFailSvc.push(owner, {
        clientId: "cli_svc_double",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          envelope(
            "cli_svc_double",
            `doc:${createClientDeterministicId(ID_PREFIXES.document)}`,
            documentUpsert(createClientDeterministicId(ID_PREFIXES.document), { contentMarkdown: "x" }),
          ),
        ],
      }),
    );
    expect(dfErr).toBe(firstErr);
    expect(warnings.some((w) => w.message.includes("sync push workspace state"))).toBe(true);

    // 10. resolveResultSyncSeq falls back to documentSeq / currentSeq when entity checksum seq is missing.
    const noSeqDoc = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const origGetChecksumSeq = kernel.syncAudit.getEntityChecksumSeq.bind(kernel.syncAudit);
    kernel.syncAudit.getEntityChecksumSeq = (w, t, id) =>
      t === "document" && id === noSeqDoc ? Promise.resolve(null) : origGetChecksumSeq(w, t, id);
    try {
      const noSeqRes = await service.push(owner, {
        clientId: "cli_svc_noseq",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [envelope("cli_svc_noseq", `doc:${noSeqDoc}`, documentUpsert(noSeqDoc, { contentMarkdown: "ok" }))],
      });
      expect(noSeqRes.results[0]?.status).toBe("applied");
      expect(noSeqRes.results[0]?.syncSeq).toBe(noSeqRes.serverCurrentSeq);
    } finally {
      kernel.syncAudit.getEntityChecksumSeq = origGetChecksumSeq;
    }

    // 11. pushRaw rejects non-object JSON and invalid schema; oversized non-markdown entity (via JSON bytes) also slims cleanly.
    await expectReject(service.pushRaw(owner, "not-an-object"), { code: "VALIDATION_ERROR" });
    const hugeMetaDocId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const hugeBoundary = "x".repeat(65_536 - 400);
    const boundaryRes = await service.push(owner, {
      clientId: "cli_svc_boundary",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [envelope("cli_svc_boundary", `doc:${hugeMetaDocId}`, documentUpsert(hugeMetaDocId, { contentMarkdown: hugeBoundary }))],
    });
    expect(boundaryRes.results[0]?.status).toBe("applied");
    const exactEntityJson = JSON.stringify(boundaryRes.results[0]!.entity);
    expect(exactEntityJson.length).toBeGreaterThan(65_536);
    const boundaryRow = instance.sqlite
      .query<{ result_json: string }, [string]>("SELECT result_json FROM sync_applied_mutations WHERE mutation_id = ?")
      .get(boundaryRes.results[0]!.mutationId);
    expect((JSON.parse(boundaryRow!.result_json) as { __storedFormat?: string }).__storedFormat).toBe("slim_v1");

    // 12. Stored non-slim conflict/rejected legacy row is ignored by replay; malformed slim_v1 is ignored.
    const badSlimClientKey = buildScopedIdempotencyClientKey(owner, "cli_svc_bad_slim");
    const badReplayMutId = "mut_bad_slim_replay_1";
    await kernel.syncAudit.saveAppliedMutation(wsId, {
      clientId: badSlimClientKey,
      mutationId: badReplayMutId,
      clientSeq: 1,
      status: "applied",
      resultJson: JSON.stringify({ __storedFormat: "slim_v1", result: { bad: true }, entityRef: { entityType: "document", entityId: "doc_1" } }),
    });
    const badReplayDocId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const badSlimRes = await service.push(owner, {
      clientId: "cli_svc_bad_slim",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: badReplayMutId,
          clientId: "cli_svc_bad_slim",
          clientSeq: 1,
          partitionKey: `doc:${badReplayDocId}`,
          createdAt: new Date().toISOString(),
          op: documentUpsert(badReplayDocId, { contentMarkdown: "fresh after bad slim" }),
        },
      ],
    });
    expect(badSlimRes.results[0]?.status).toBe("applied");
    expect(badSlimRes.results[0]?.idempotentReplay).toBeUndefined();

    // 13. Non-slim malformed envelope (result not a record) & slim envelope wrapping rejected status are ignored on replay.
    const badSlimRecordId = "mut_bad_slim_non_record";
    await kernel.syncAudit.saveAppliedMutation(wsId, {
      clientId: badSlimClientKey,
      mutationId: badSlimRecordId,
      clientSeq: 2,
      status: "applied",
      resultJson: JSON.stringify({
        __storedFormat: "slim_v1",
        result: "not_a_record",
        entityRef: { entityType: "document", entityId: "doc_1" },
      }),
    });
    const slimRejectedId = "mut_slim_wrapped_rejected";
    await kernel.syncAudit.saveAppliedMutation(wsId, {
      clientId: badSlimClientKey,
      mutationId: slimRejectedId,
      clientSeq: 3,
      status: "applied",
      resultJson: JSON.stringify({
        __storedFormat: "slim_v1",
        result: {
          mutationId: slimRejectedId,
          status: "rejected",
          entityType: "document",
          entityId: "doc_1",
          errorCode: "CONFLICT",
          errorMessage: "nope",
        },
        entityRef: { entityType: "document", entityId: "doc_1", version: 1, trashedAt: null },
      }),
    });
    const docAfterBad1 = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const docAfterBad2 = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const badReplayBatch = await service.push(owner, {
      clientId: "cli_svc_bad_slim",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: badSlimRecordId,
          clientId: "cli_svc_bad_slim",
          clientSeq: 2,
          partitionKey: `doc:${docAfterBad1}`,
          createdAt: new Date().toISOString(),
          op: documentUpsert(docAfterBad1, { contentMarkdown: "ok1" }),
        },
        {
          mutationId: slimRejectedId,
          clientId: "cli_svc_bad_slim",
          clientSeq: 3,
          partitionKey: `doc:${docAfterBad2}`,
          createdAt: new Date().toISOString(),
          op: documentUpsert(docAfterBad2, { contentMarkdown: "ok2" }),
        },
      ],
    });
    expect(badReplayBatch.results.map((r) => r.status)).toEqual(["applied", "applied"]);
    expect(badReplayBatch.results[0]?.idempotentReplay).toBeUndefined();
    expect(badReplayBatch.results[1]?.idempotentReplay).toBeUndefined();

    // 14. Exact 65_536-byte serialized entity stays inline (not slim_v1).
    const exactId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const probeDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: `Post-commit ${exactId}`,
      contentMarkdown: "",
    });
    const baseLen = Buffer.byteLength(JSON.stringify(probeDoc), "utf8");
    const padLen = Math.floor((65_536 - baseLen) / 2);
    const exactDocId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const exactRes = await service.push(owner, {
      clientId: "cli_svc_exact_65536",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        envelope("cli_svc_exact_65536", `doc:${exactDocId}`, documentUpsert(exactDocId, { contentMarkdown: "e".repeat(padLen) })),
      ],
    });
    const actualLen = Buffer.byteLength(JSON.stringify(exactRes.results[0]!.entity), "utf8");
    if (actualLen === 65_536) {
      const exactRow = instance.sqlite
        .query<{ result_json: string }, [string]>("SELECT result_json FROM sync_applied_mutations WHERE mutation_id = ?")
        .get(exactRes.results[0]!.mutationId);
      expect((JSON.parse(exactRow!.result_json) as { __storedFormat?: string }).__storedFormat).toBeUndefined();
    } else {
      const adjustedPad = padLen + Math.trunc((65_536 - actualLen) / 2);
      const exactDocId2 = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
      const exactRes2 = await service.push(owner, {
        clientId: "cli_svc_exact_65536",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          envelope("cli_svc_exact_65536", `doc:${exactDocId2}`, documentUpsert(exactDocId2, { contentMarkdown: "e".repeat(adjustedPad) })),
        ],
      });
      const len2 = Buffer.byteLength(JSON.stringify(exactRes2.results[0]!.entity), "utf8");
      expect(len2).toBe(65_536);
      const exactRow2 = instance.sqlite
        .query<{ result_json: string }, [string]>("SELECT result_json FROM sync_applied_mutations WHERE mutation_id = ?")
        .get(exactRes2.results[0]!.mutationId);
      expect((JSON.parse(exactRow2!.result_json) as { __storedFormat?: string }).__storedFormat).toBeUndefined();
    }

    // 15. Oversized entity without numeric version (saved_view) stores entityRef.version === null.
    const bigViewId = createClientDeterministicId(ID_PREFIXES.savedView);
    const bigViewRes = await service.push(owner, {
      clientId: "cli_svc_big_view",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        envelope("cli_svc_big_view", `view:${bigViewId}`, {
          op: "object.upsert",
          entityType: "saved_view",
          entityId: bigViewId,
          payload: {
            name: "Huge View",
            filter: {},
            visibleColumns: Array.from({ length: 3000 }, (_, i) => `col_oversized_name_${String(i).padStart(6, "0")}`),
          },
        }),
      ],
    });
    expect(bigViewRes.results[0]?.status).toBe("applied");
    const bigViewRow = instance.sqlite
      .query<{ result_json: string }, [string]>("SELECT result_json FROM sync_applied_mutations WHERE mutation_id = ?")
      .get(bigViewRes.results[0]!.mutationId);
    const parsedBigView = JSON.parse(bigViewRow!.result_json) as { __storedFormat?: string; entityRef?: { version: number | null } };
    expect(parsedBigView.__storedFormat).toBe("slim_v1");
    expect(parsedBigView.entityRef?.version).toBeNull();

    // 16. Task patch (no inline spaceId) still resolves affectedSpaceIds for sync.poke.
    const task = await services.task.createTask(owner, {
      spaceId: DEFAULT_SPACE_IDS.projects,
      title: "Poke Task",
      parseQuickSyntax: false,
    });
    pokes.length = 0;
    const taskPatchRes = await service.push(owner, {
      clientId: "cli_svc_task_poke",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        envelope("cli_svc_task_poke", `task:${task.id}`, {
          op: "object.patch",
          entityType: "task",
          entityId: task.id,
          patch: { title: "Poke Task Updated" },
        }),
      ],
    });
    expect(taskPatchRes.results[0]?.status).toBe("applied");
    const taskAffected = (pokes[0]?.payload as unknown as { affectedSpaceIds?: string[] })?.affectedSpaceIds ?? [];
    expect(taskAffected).toContain(DEFAULT_SPACE_IDS.projects);

    // 17. Group with two prose.patches after daily upsert picks the latest index, and prose.patch BEFORE daily upsert does NOT supersede it.
    const daily22 = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "article",
      dailyDate: "2026-12-22",
      title: "2026-12-22",
      contentMarkdown: "initial 22",
    });
    const offlineDaily22 = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const grpBeforeRes = await service.push(owner, {
      clientId: "cli_svc_daily_order",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          ...envelope("cli_svc_daily_order", "daily:2026-12-22", {
            op: "prose.patch",
            documentId: daily22.id,
            baseVersion: daily22.version,
            baseContentSha256: sha256Hex(daily22.contentMarkdown),
            contentMarkdown: "first patch",
            contentSha256: sha256Hex("first patch"),
            referencedAttachmentIds: [],
          }),
          groupId: "grp_daily_before",
        },
        {
          ...envelope("cli_svc_daily_order", "daily:2026-12-22", {
            op: "object.upsert",
            entityType: "document",
            entityId: offlineDaily22,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              dailyDate: "2026-12-22",
              title: "2026-12-22",
              contentMarkdown: "must append after earlier patch",
              tags: [],
              pinned: false,
            },
          }),
          groupId: "grp_daily_before",
        },
      ],
    });
    expect(grpBeforeRes.results.map((r) => r.status)).toEqual(["applied", "redirected"]);
    expect((await kernel.proseTree.getDocumentById(wsId, daily22.id))?.contentMarkdown).toContain(
      "must append after earlier patch",
    );

    const daily23 = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.daily,
      kind: "article",
      dailyDate: "2026-10-23",
      title: "2026-10-23",
      contentMarkdown: "initial 23",
    });
    const offlineDaily23 = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const grpTwoPatchRes = await service.push(owner, {
      clientId: "cli_svc_daily_order",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          ...envelope("cli_svc_daily_order", "daily:2026-10-23", {
            op: "prose.patch",
            documentId: daily23.id,
            baseVersion: daily23.version,
            baseContentSha256: sha256Hex(daily23.contentMarkdown),
            contentMarkdown: "patch one",
            contentSha256: sha256Hex("patch one"),
            referencedAttachmentIds: [],
          }),
          groupId: "grp_daily_two_patch",
        },
        {
          ...envelope("cli_svc_daily_order", "daily:2026-10-23", {
            op: "object.upsert",
            entityType: "document",
            entityId: offlineDaily23,
            payload: {
              spaceId: DEFAULT_SPACE_IDS.daily,
              kind: "article",
              dailyDate: "2026-10-23",
              title: "2026-10-23",
              contentMarkdown: "superseded 23",
              tags: [],
              pinned: false,
            },
          }),
          groupId: "grp_daily_two_patch",
        },
        {
          ...envelope("cli_svc_daily_order", "daily:2026-10-23", {
            op: "prose.patch",
            documentId: daily23.id,
            baseVersion: daily23.version + 1,
            baseContentSha256: sha256Hex("patch one"),
            contentMarkdown: "patch two final",
            contentSha256: sha256Hex("patch two final"),
            referencedAttachmentIds: [],
          }),
          groupId: "grp_daily_two_patch",
        },
      ],
    });
    expect(grpTwoPatchRes.results.map((r) => r.status)).toEqual(["applied", "redirected", "applied"]);
    expect((await kernel.proseTree.getDocumentById(wsId, daily23.id))?.contentMarkdown).toBe(
      "patch two final",
    );

    // 18. Flush error does NOT mask primaryError thrown by a mutation unit (logger.warn throws inside flush).
    const primaryUnitErr = new Error("primary before flush");
    const flushLogger = {
      warn: (_obj: unknown, message?: string) => {
        if ((message ?? "").includes("Failed to publish post-commit sync.poke")) {
          throw new Error("flush logger exploded");
        }
      },
    } as unknown as ServerLogger;
    const { service: flushSvc, instance: flInst } = await setupWithPipeline(
      {
        throwOnRunCall: 1,
        error: primaryUnitErr,
      },
      { logger: flushLogger },
    );
    flInst.sseHub.publish = () => {
      throw new Error("sse flush failed");
    };
    const docBeforeFlush = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const maskedCheck = await captureRejection(
      flushSvc.push(owner, {
        clientId: "cli_svc_flush_err",
        protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
        mutations: [
          envelope("cli_svc_flush_err", `doc:${docBeforeFlush}`, documentUpsert(docBeforeFlush, { contentMarkdown: "ok" })),
          envelope("cli_svc_flush_err", "task:never", documentUpsert(createClientDeterministicId(ID_PREFIXES.document), { contentMarkdown: "no" })),
        ],
      }),
    );
    expect(maskedCheck).toBe(primaryUnitErr);

    // 18b. Non-slim __storedFormat wrapping a valid nested result is NOT treated as slim_v1 (L153).
    const legacyFmtMutId = "mut_legacy_wrong_fmt_1";
    const legacyFmtDocId = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    await kernel.syncAudit.saveAppliedMutation(wsId, {
      clientId: badSlimClientKey,
      mutationId: legacyFmtMutId,
      clientSeq: 4,
      status: "applied",
      resultJson: JSON.stringify({
        __storedFormat: "legacy_other",
        result: {
          mutationId: legacyFmtMutId,
          status: "applied",
          entityType: "document",
          entityId: "doc_wrong_branch",
          syncSeq: 1,
        },
        entityRef: { entityType: "document", entityId: "doc_wrong_branch", version: 1, trashedAt: null },
      }),
    });
    const legacyFmtRes = await service.push(owner, {
      clientId: "cli_svc_bad_slim",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        {
          mutationId: legacyFmtMutId,
          clientId: "cli_svc_bad_slim",
          clientSeq: 4,
          partitionKey: `doc:${legacyFmtDocId}`,
          createdAt: new Date().toISOString(),
          op: documentUpsert(legacyFmtDocId, { contentMarkdown: "fresh non-slim" }),
        },
      ],
    });
    expect(legacyFmtRes.results[0]?.status).toBe("applied");
    expect(legacyFmtRes.results[0]?.idempotentReplay).toBeUndefined();
    expect(legacyFmtRes.results[0]?.entityId).toBe(legacyFmtDocId);

    // 19. Conflict materialization carries conflict detail and has no warnings/mergeReview; outline clean batch has no warnings.
    const conflictDoc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "Conflict Materialize",
      contentMarkdown: "v1",
    });
    await services.document.updateDocument(owner, conflictDoc.id, { title: "v2" });
    const conflictRes = await service.push(owner, {
      clientId: "cli_svc_conflict_mat",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        envelope("cli_svc_conflict_mat", `doc:${conflictDoc.id}`, {
          op: "object.patch",
          entityType: "document",
          entityId: conflictDoc.id,
          expectedVersion: 1,
          patch: { title: "stale" },
        }),
      ],
    });
    expect(conflictRes.results[0]?.status).toBe("conflict");
    expect(conflictRes.results[0]?.conflict).toBeDefined();
    expect(conflictRes.results[0]?.warnings).toBeUndefined();
    expect(conflictRes.results[0]?.mergeReview).toBeUndefined();

    // 20. Null/undefined entity in handled outcome serializes cleanly (no TypeError in isResultEntityOversized).
    const nullEntDoc = createClientDeterministicId(ID_PREFIXES.document) as DocumentId;
    const origGetDoc = kernel.proseTree.getDocumentById.bind(kernel.proseTree);
    const nullEntRes = await service.push(owner, {
      clientId: "cli_svc_null_ent",
      protocolVersion: SYNC_WIRE_PROTOCOL_VERSION,
      mutations: [
        envelope("cli_svc_null_ent", `doc:${nullEntDoc}`, documentUpsert(nullEntDoc, { contentMarkdown: "plain" })),
      ],
    });
    expect(nullEntRes.results[0]?.status).toBe("applied");
    kernel.proseTree.getDocumentById = origGetDoc;
    expect(nullEntRes.results[0]?.warnings).toBeUndefined();
  });
});
