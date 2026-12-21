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
});
