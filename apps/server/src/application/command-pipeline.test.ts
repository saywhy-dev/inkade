import { afterEach, describe, expect, test } from "bun:test";
import {
  ADMIN_USER_SCOPE,
  createEntityChangedPayload,
  InkadeError,
  type AuditLogRecord,
  type DocumentId,
  type DocumentRecord,
  type ParsedMarkdownDocument,
  type SpaceId,
  type TokenScope,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  countDocuments,
  documentInput,
  entityChangedEvents,
  fixtureRegistry,
  importCtx,
  pokeReasons,
  restCtx,
  rejectionOf,
  SENTINEL_CREATE,
  SENTINEL_UPDATE,
  tokenPrincipal,
  yieldToEventLoop,
  type CreateDocumentCommandInput,
  type PipelineFixture,
  type PreparedCreateDocument,
} from "../test/command-pipeline-fixture.ts";
import { createCommandPipeline, DEFAULT_BULK_CHUNK_SIZE, type CommandPipeline } from "./command-pipeline.ts";
import { createExecutionContext, type AuditSink } from "./execution-context.ts";
import { defineCommand, type DomainCommand } from "./command-contract.ts";
import { createPostCommitQueue } from "./post-commit.ts";
import { isEventVisibleToScope } from "../realtime/sse-hub.ts";
import { AuditService } from "../services/audit-service.ts";
import { createServerLogger } from "../logger.ts";
import { prepareDocumentCreateWrite } from "./pre-write-guards.ts";

const fixtures = fixtureRegistry();

afterEach(() => {
  fixtures.closeAll();
});

async function fixture(): Promise<PipelineFixture> {
  return fixtures.next();
}

/**
 * Bounded settle helper for effects the transaction hooks flush: the hook itself is synchronous, so
 * the deferred drain starts but is deliberately not awaited by the caller that committed.
 */
async function waitForPublish(published: readonly unknown[], expected: number): Promise<void> {
  for (let attempt = 0; attempt < 200 && published.length < expected; attempt += 1) {
    await yieldToEventLoop();
  }
}

/** A document create whose `prepare` denies the listed titles before any write happens. */
function perItemAuditCommand(
  forbiddenTitles: ReadonlySet<string>,
): DomainCommand<CreateDocumentCommandInput, PreparedCreateDocument, DocumentRecord> {
  return defineCommand<CreateDocumentCommandInput, PreparedCreateDocument, DocumentRecord>({
    kind: "test.bulk_item_audit",
    mutatesSync: true,
    auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
    prepare: async ({ kernel, principal, input }) => {
      if (forbiddenTitles.has(input.title ?? "")) {
        throw new InkadeError("FORBIDDEN", `tag allowlist rejects "${input.title ?? ""}"`);
      }
      const guarded = await prepareDocumentCreateWrite(kernel, principal, {
        spaceId: input.spaceId,
        kind: input.kind,
        tags: input.tags,
        contentMarkdown: input.contentMarkdown,
        properties: input.properties,
      });
      return {
        properties: guarded.properties,
        trustTier: guarded.trustTier,
        parsedDocument: guarded.parsedDocument,
      };
    },
    commit: async ({ kernel, principal, input, prepared }) =>
      kernel.proseTree.createDocument(
        principal.workspaceId,
        {
          spaceId: input.spaceId,
          kind: input.kind,
          title: input.title ?? "",
          contentMarkdown: input.contentMarkdown ?? "",
        },
        {
          actorType: principal.actorType,
          actorId: principal.actorId,
          trustTier: prepared.trustTier,
          parsedDocument: prepared.parsedDocument,
        },
      ),
  });
}

describe("CommandPipeline (a) lock-free prepare", () => {
  test("a held prepare does not block a concurrent fast document write", async () => {
    const f = await fixture();
    const timeline: string[] = [];
    let slowSettled = false;
    let slowError: unknown = null;
    let hasSlowError = false;
    let slowDocumentId: string | undefined;
    let prepareSawTransaction = true;
    let releaseSlowPrepare = (): void => {};
    let markPrepareStarted = (): void => {};
    const prepareStarted = new Promise<void>((resolve) => {
      markPrepareStarted = resolve;
    });
    const slowPrepareGate = new Promise<void>((resolve) => {
      releaseSlowPrepare = resolve;
    });
    let safetyTimer: ReturnType<typeof setTimeout> | undefined;
    let startTimer: ReturnType<typeof setTimeout> | undefined;

    const slowCommand = defineCommand<
      CreateDocumentCommandInput,
      { readonly input: CreateDocumentCommandInput },
      string
    >({
      kind: "test.slow_create",
      mutatesSync: true,
      prepare: async ({ input }) => {
        prepareSawTransaction = f.sqlite.inTransaction;
        timeline.push("slow:prepare:start");
        markPrepareStarted();
        await slowPrepareGate;
        timeline.push("slow:prepare:end");
        return { input };
      },
      commit: async ({ kernel, principal, prepared }) => {
        timeline.push("slow:commit");
        const doc = await kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: prepared.input.spaceId,
            kind: "article",
            title: "slow",
            contentMarkdown: "slow body",
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        return doc.id;
      },
    });

    const slowRun = f.pipeline
      .run(slowCommand, f.principal, documentInput(DEFAULT_SPACE_IDS.research), restCtx())
      .then(
        (docId) => {
          slowDocumentId = docId;
        },
        (error: unknown) => {
          slowError = error;
          hasSlowError = true;
        },
      )
      .finally(() => {
        slowSettled = true;
      });

    try {
      safetyTimer = setTimeout(() => {
        releaseSlowPrepare();
      }, 5_000);
      await Promise.race([
        prepareStarted,
        new Promise<never>((_resolve, reject) => {
          startTimer = setTimeout(() => {
            reject(new Error("slow.prepare did not start within 5000ms"));
          }, 5_000);
        }),
      ]);
      const fastDoc = await f.pipeline.run(
        f.commands.createDocument,
        f.principal,
        documentInput(DEFAULT_SPACE_IDS.research, { title: "fast", contentMarkdown: "fast body" }),
        restCtx(),
      );
      const slowSettledAtFastDone = slowSettled;
      const timelineAtFastDone = [...timeline];

      // The fast write commits while the slow command is still blocked in its lock-free prepare latch.
      expect(prepareSawTransaction).toBe(false);
      expect(slowSettledAtFastDone).toBe(false);
      expect(timelineAtFastDone).toEqual(["slow:prepare:start"]);

      releaseSlowPrepare();
      await slowRun;
      if (hasSlowError) throw slowError;

      expect(fastDoc.id).not.toBe(slowDocumentId);
      expect(countDocuments(f.kernel, f.workspaceId)).toBe(2);
      expect(timeline).toEqual(["slow:prepare:start", "slow:prepare:end", "slow:commit"]);
    } finally {
      if (startTimer !== undefined) clearTimeout(startTimer);
      if (safetyTimer !== undefined) clearTimeout(safetyTimer);
      releaseSlowPrepare();
      await slowRun;
    }
  });
});

describe("CommandPipeline (b) single-parse Markdown passthrough", () => {
  test("createDocument reuses prepared.parsedDocument instead of re-parsing", async () => {
    const f = await fixture();
    const command = defineCommand<CreateDocumentCommandInput, PreparedCreateDocument, DocumentRecord>({
      kind: "test.sentinel_create",
      prepare: async ({ kernel, principal, input }) => {
        const guarded = await prepareDocumentCreateWrite(kernel, principal, {
          spaceId: input.spaceId,
          kind: input.kind,
          tags: input.tags,
          contentMarkdown: input.contentMarkdown,
          properties: input.properties,
        });
        // The caller already holds the parse: the store must consume it verbatim.
        return { ...guarded, parsedDocument: SENTINEL_CREATE };
      },
      commit: async ({ kernel, principal, input, prepared }) =>
        kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: input.spaceId,
            kind: input.kind,
            title: input.title ?? "",
            contentMarkdown: input.contentMarkdown ?? "",
          },
          {
            actorType: principal.actorType,
            actorId: principal.actorId,
            parsedDocument: prepared.parsedDocument,
          },
        ),
    });

    const created = await f.pipeline.run(
      command,
      f.principal,
      documentInput(DEFAULT_SPACE_IDS.research),
      restCtx(),
    );

    expect(created.contentText).toBe(SENTINEL_CREATE.plainText);
    expect(created.excerpt).toBe(SENTINEL_CREATE.excerpt);
    expect(created.tags).toContain("sentinel-inline");
    // A re-parse would have produced the real heading/body text instead of the sentinel.
    expect(created.contentText).not.toContain("Body text");
  });

  test("updateDocument reuses prepared.parsedDocument instead of re-parsing", async () => {
    const f = await fixture();
    const created = await f.pipeline.run(
      f.commands.createDocument,
      f.principal,
      documentInput(DEFAULT_SPACE_IDS.research, { contentMarkdown: "original body" }),
      restCtx(),
    );

    const command = defineCommand<
      { readonly documentId: DocumentId; readonly markdown: string },
      ParsedMarkdownDocument,
      DocumentRecord
    >({
      kind: "test.sentinel_update",
      prepare: () => SENTINEL_UPDATE,
      commit: async ({ kernel, principal, input, prepared }) =>
        kernel.proseTree.updateDocument(
          principal.workspaceId,
          input.documentId,
          { contentMarkdown: input.markdown },
          {
            actorType: principal.actorType,
            actorId: principal.actorId,
            parsedDocument: prepared,
          },
        ),
    });

    const updated = await f.pipeline.run(
      command,
      f.principal,
      { documentId: created.id, markdown: "rewritten body" },
      restCtx(),
    );

    expect(updated.version).toBe(created.version + 1);
    expect(updated.contentText).toBe(SENTINEL_UPDATE.plainText);
    expect(updated.excerpt).toBe(SENTINEL_UPDATE.excerpt);
  });
});

describe("CommandPipeline (c) chunked bulk execution", () => {
  test("125 creates yield between 50-item chunks, do not starve a concurrent write, and poke once", async () => {
    const f = await fixture();
    expect(DEFAULT_BULK_CHUNK_SIZE).toBe(50);
    const inputs: CreateDocumentCommandInput[] = Array.from({ length: 125 }, (_unused, index) =>
      documentInput(DEFAULT_SPACE_IDS.research, {
        title: `bulk-${index}`,
        contentMarkdown: `bulk body ${index}`,
      }),
    );

    let yields = 0;
    let concurrentDocumentId: DocumentId | null = null;
    let documentCountAtYield = 0;

    const created = await f.pipeline.runBulkChunked(
      f.commands.createDocument,
      f.principal,
      inputs,
      importCtx(),
      {
        chunkSize: 50,
        pokeReason: "import.committed",
        yieldBetweenChunks: async () => {
          yields += 1;
          if (concurrentDocumentId === null) {
            // A plain `kernel.withTx` writer must slip into the gap between chunks.
            const concurrent = await f.kernel.withTx(() =>
              f.kernel.proseTree.createDocument(
                f.workspaceId,
                {
                  spaceId: DEFAULT_SPACE_IDS.inbox,
                  kind: "article",
                  title: "concurrent",
                  contentMarkdown: "mid bulk",
                },
                { actorType: "human" },
              ),
            );
            concurrentDocumentId = concurrent.id;
            documentCountAtYield = countDocuments(f.kernel, f.workspaceId);
          }
          await yieldToEventLoop();
        },
      },
    );

    expect(created).toHaveLength(125);
    // 125 items / 50 per chunk = 3 chunks → exactly 2 event-loop hand-offs.
    expect(yields).toBe(2);
    expect(concurrentDocumentId).not.toBeNull();
    // The concurrent write landed after the first committed chunk and before the bulk finished.
    expect(documentCountAtYield).toBe(51);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(126);
    expect(pokeReasons(f.published)).toEqual(["import.committed"]);
  });

  test("a failing chunk rolls back only itself and still pokes for committed chunks", async () => {
    const f = await fixture();
    const flaky = defineCommand<CreateDocumentCommandInput, PreparedCreateDocument, DocumentRecord>({
      kind: "test.flaky_bulk",
      mutatesSync: true,
      prepare: async ({ kernel, principal, input }) => {
        const guarded = await prepareDocumentCreateWrite(kernel, principal, {
          spaceId: input.spaceId,
          kind: input.kind,
          contentMarkdown: input.contentMarkdown,
        });
        return {
          properties: guarded.properties,
          trustTier: guarded.trustTier,
          parsedDocument: guarded.parsedDocument,
        };
      },
      commit: async ({ kernel, principal, input, prepared }) => {
        const doc = await kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: input.spaceId,
            kind: input.kind,
            title: input.title ?? "",
            contentMarkdown: input.contentMarkdown ?? "",
          },
          {
            actorType: principal.actorType,
            actorId: principal.actorId,
            trustTier: prepared.trustTier,
            parsedDocument: prepared.parsedDocument,
          },
        );
        if (input.title === "boom") {
          throw new InkadeError("CONFLICT", "chunk boom");
        }
        return doc;
      },
    });

    const inputs: CreateDocumentCommandInput[] = ["bulk-ok-1", "bulk-ok-2", "boom"].map((title) =>
      documentInput(DEFAULT_SPACE_IDS.research, { title }),
    );
    const error = await rejectionOf(
      f.pipeline.runBulkChunked(flaky, f.principal, inputs, importCtx(), {
        chunkSize: 2,
        pokeReason: "import.committed",
      }),
    );

    expect(error.message).toContain("chunk boom");
    // Chunk 1 committed; chunk 2 was rolled back as a unit.
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(2);
    expect(pokeReasons(f.published)).toEqual(["import.committed"]);
  });
});

describe("CommandPipeline (d) reason-preserving post-commit dispatch", () => {
  test("coalesces pokes by (workspaceId, reason) and keeps rest_write suppression intact", async () => {
    const f = await fixture();
    const allSpaces = await f.kernel.getCachedWorkspaceSpaces(f.workspaceId);
    const queue = createPostCommitQueue();
    queue.enqueueSyncPoke({ workspaceId: f.workspaceId, reason: "rest_write" });
    queue.enqueueSyncPoke({
      workspaceId: f.workspaceId,
      reason: "rest_write",
      affectedSpaceIds: [DEFAULT_SPACE_IDS.daily],
    });
    queue.enqueueSyncPoke({
      workspaceId: f.workspaceId,
      reason: "sync_push",
      affectedSpaceIds: [DEFAULT_SPACE_IDS.research],
    });

    expect(queue.pendingCounts()).toEqual({
      syncPokes: 2,
      sseEvents: 0,
      documentIndexes: 0,
      wakeDispatches: 0,
      cleanups: 0,
    });

    await queue.flush({
      syncAudit: f.kernel.syncAudit,
      publish: (event) => {
        f.sseHub.publish(event);
      },
    });

    expect(queue.isEmpty()).toBe(true);
    expect(pokeReasons(f.published)).toEqual(["rest_write", "sync_push"]);

    const restPoke = f.published.find(
      (event) => event.type === "sync.poke" && event.payload.reason === "rest_write",
    );
    const syncPoke = f.published.find(
      (event) => event.type === "sync.poke" && event.payload.reason === "sync_push",
    );
    expect(restPoke).toBeDefined();
    expect(syncPoke).toBeDefined();

    const restrictedScope: TokenScope = {
      permission: "write",
      spaceIds: [DEFAULT_SPACE_IDS.research],
      includeDescendants: true,
      tagAllowlist: ["visible"],
      denyHardDelete: true,
    };
    if (restPoke !== undefined) {
      // Exactly the `scope-filter.ts` side-channel rule: restricted tokens never see rest_write.
      expect(isEventVisibleToScope(restPoke, restrictedScope, allSpaces)).toBe(false);
      expect(isEventVisibleToScope(restPoke, ADMIN_USER_SCOPE, allSpaces)).toBe(true);
    }
    if (syncPoke !== undefined) {
      expect(isEventVisibleToScope(syncPoke, restrictedScope, allSpaces)).toBe(true);
    }
  });

  test("queued SSE frames and reindex triggers dedupe and publish once", async () => {
    const f = await fixture();
    const queue = createPostCommitQueue();
    queue.enqueueEntityEvent({
      type: "entity.changed",
      workspaceId: f.workspaceId,
      spaceId: DEFAULT_SPACE_IDS.research,
      actorType: "human",
      payload: createEntityChangedPayload({ entity: "document", action: "created", entityId: "doc_queued" }),
    });
    queue.enqueueDocumentIndex(f.workspaceId, "doc_queued" as DocumentId);
    queue.enqueueDocumentIndex(f.workspaceId, "doc_queued" as DocumentId);
    const wakes: string[] = [];
    queue.enqueueWake(() => {
      wakes.push("wake-1");
    });
    queue.enqueueWake(() => Promise.resolve().then(() => {
      wakes.push("wake-2");
    }));

    expect(queue.pendingCounts()).toEqual({
      syncPokes: 0,
      sseEvents: 1,
      documentIndexes: 1,
      wakeDispatches: 2,
      cleanups: 0,
    });

    await queue.flush({
      syncAudit: f.kernel.syncAudit,
      publish: (event) => {
        f.sseHub.publish(event);
      },
      onDocumentChanged: (_workspaceId, documentId) => {
        f.indexed.push(documentId);
      },
    });

    expect(entityChangedEvents(f.published)).toHaveLength(1);
    expect(f.indexed).toEqual(["doc_queued" as DocumentId]);
    expect(wakes).toEqual(["wake-1", "wake-2"]);
  });

  test("discard drops every queued effect with zero emission", async () => {
    const f = await fixture();
    const queue = createPostCommitQueue();
    queue.enqueueSyncPoke({ workspaceId: f.workspaceId, reason: "rest_write" });
    queue.enqueueSse(() => {
      throw new Error("must never run");
    });
    queue.enqueueWake(() => {
      throw new Error("must never run");
    });
    queue.discard();
    expect(queue.isEmpty()).toBe(true);
    await queue.flush({
      syncAudit: f.kernel.syncAudit,
      publish: (event) => {
        f.sseHub.publish(event);
      },
    });
    expect(f.published).toHaveLength(0);
  });

  test("enqueueCleanup runs after every other effect, in registration order, and isolates failures", async () => {
    const f = await fixture();
    const chunks: string[] = [];
    const logger = createServerLogger({
      level: "warn",
      destination: {
        write(chunk: string) {
          chunks.push(chunk);
          return true;
        },
      },
    });
    const queue = createPostCommitQueue();
    const ran: string[] = [];
    queue.enqueueSyncPoke({ workspaceId: f.workspaceId, reason: "rest_write" });
    queue.enqueueWake(() => {
      ran.push("wake");
    });
    queue.enqueueCleanup("first", () => {
      ran.push("cleanup:first");
    });
    queue.enqueueCleanup("explodes", () => {
      throw new Error("cleanup boom");
    });
    queue.enqueueCleanup("third", async () => {
      await Promise.resolve();
      ran.push("cleanup:third");
    });

    expect(queue.pendingCounts().cleanups).toBe(3);
    expect(queue.isEmpty()).toBe(false);

    await queue.flush({
      syncAudit: f.kernel.syncAudit,
      publish: (event) => {
        f.sseHub.publish(event);
      },
      logger,
    });

    // Cleanups are last and keep their registration order; the throwing one never blocks the rest.
    expect(ran).toEqual(["wake", "cleanup:first", "cleanup:third"]);
    expect(pokeReasons(f.published)).toEqual(["rest_write"]);
    expect(chunks.join("")).toContain("Failed to run post-commit cleanup");
    expect(queue.isEmpty()).toBe(true);
  });

  test("a rolled-back command runs zero cleanups", async () => {
    const f = await fixture();
    const cleaned: string[] = [];
    const command = defineCommand<{ readonly spaceId: SpaceId }, undefined, string>({
      kind: "test.cleanup_rollback",
      mutatesSync: true,
      commit: async ({ kernel, principal, input, execCtx }) => {
        await kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: input.spaceId,
            kind: "article",
            title: "doomed cleanup",
            contentMarkdown: "doomed",
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        execCtx.postCommit?.enqueueCleanup("unlink-doomed-blob", () => {
          cleaned.push("unlink-doomed-blob");
        });
        throw new InkadeError("CONFLICT", "cleanup rollback boom");
      },
    });

    const error = await rejectionOf(
      f.pipeline.run(command, f.principal, { spaceId: DEFAULT_SPACE_IDS.research }, restCtx()),
    );
    expect(error.message).toContain("cleanup rollback boom");
    expect(cleaned).toEqual([]);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
  });

  test("a committed command runs its cleanup exactly once, after the poke", async () => {
    const f = await fixture();
    const order: string[] = [];
    const command = defineCommand<{ readonly spaceId: SpaceId }, undefined, string>({
      kind: "test.cleanup_commit",
      mutatesSync: true,
      commit: async ({ kernel, principal, input, execCtx }) => {
        const doc = await kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: input.spaceId,
            kind: "article",
            title: "purged blob owner",
            contentMarkdown: "body",
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        execCtx.postCommit?.enqueueCleanup("purge-resources", () => {
          order.push("cleanup");
        });
        return doc.id;
      },
    });

    f.sseHub.onPublish((event) => {
      if (event.type === "sync.poke") order.push("poke");
    });

    await f.pipeline.run(command, f.principal, { spaceId: DEFAULT_SPACE_IDS.research }, restCtx());
    expect(order).toEqual(["poke", "cleanup"]);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(1);
  });

  test("REST transport emits exactly one rest_write poke and rollback emits none", async () => {
    const f = await fixture();
    await f.pipeline.run(
      f.commands.createDocument,
      f.principal,
      documentInput(DEFAULT_SPACE_IDS.research),
      restCtx(),
    );
    expect(pokeReasons(f.published)).toEqual(["rest_write"]);

    const failing = defineCommand<CreateDocumentCommandInput, undefined, DocumentRecord>({
      kind: "test.failing_create",
      mutatesSync: true,
      commit: () => {
        throw new InkadeError("CONFLICT", "boom");
      },
    });
    const error = await rejectionOf(
      f.pipeline.run(failing, f.principal, documentInput(DEFAULT_SPACE_IDS.research), restCtx()),
    );
    expect(error.message).toContain("boom");
    expect(pokeReasons(f.published)).toEqual(["rest_write"]);
  });
});

describe("CommandPipeline (e) declarative idempotency", () => {
  test("retry replays the recorded document without duplicate writes or side effects", async () => {
    const f = await fixture();
    const input = documentInput(DEFAULT_SPACE_IDS.research, {
      title: "idempotent",
      idempotencyKey: "idem-key-pipeline-0001",
      requestHash: "hash-1",
    });

    const first = await f.pipeline.run(f.commands.createDocument, f.principal, input, restCtx());
    const documentsAfterFirst = countDocuments(f.kernel, f.workspaceId);
    const pokesAfterFirst = pokeReasons(f.published).length;
    const eventsAfterFirst = entityChangedEvents(f.published).length;

    const replay = await f.pipeline.run(f.commands.createDocument, f.principal, input, restCtx());

    expect(replay.id).toBe(first.id);
    expect(replay.version).toBe(first.version);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(documentsAfterFirst);
    expect(pokeReasons(f.published)).toHaveLength(pokesAfterFirst);
    expect(entityChangedEvents(f.published)).toHaveLength(eventsAfterFirst);

    const conflicting = { ...input, requestHash: "hash-2" };
    const conflict = await rejectionOf(
      f.pipeline.run(f.commands.createDocument, f.principal, conflicting, restCtx()),
    );
    expect(conflict.message).toContain("Idempotency-Key reused with different request payload");
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(documentsAfterFirst);
  });
});

describe("CommandPipeline (f) rollback silence", () => {
  test("caught nested savepoint failure preserves the outer transaction", async () => {
    const f = await fixture();
    const failing = defineCommand<{ readonly spaceId: SpaceId }, undefined, string>({
      kind: "test.nested_failure",
      mutatesSync: true,
      commit: async ({ kernel, principal, input }) => {
        await kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: input.spaceId,
            kind: "article",
            title: "nested doomed",
            contentMarkdown: "doomed",
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        throw new InkadeError("CONFLICT", "nested boom");
      },
    });

    const outer = defineCommand<{ readonly spaceId: SpaceId }, undefined, readonly DocumentId[]>({
      kind: "test.outer_transaction",
      mutatesSync: true,
      prepare: () => undefined,
      commit: async ({ kernel, principal, input, execCtx }) => {
        const before = await kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: input.spaceId,
            kind: "article",
            title: "before nested",
            contentMarkdown: "before",
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        let nestedRejected = false;
        try {
          await f.pipeline.run(failing, principal, { spaceId: input.spaceId }, execCtx);
        } catch {
          nestedRejected = true;
        }
        expect(nestedRejected).toBe(true);
        const after = await kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: input.spaceId,
            kind: "article",
            title: "after nested",
            contentMarkdown: "after",
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        return [before.id, after.id];
      },
    });

    const ids = await f.pipeline.run(
      outer,
      f.principal,
      { spaceId: DEFAULT_SPACE_IDS.research },
      restCtx(),
    );

    expect(ids).toHaveLength(2);
    const rows = f.kernel.sqlite
      .query<{ title: string }, [string]>(
        "SELECT title FROM documents WHERE workspace_id = ? ORDER BY title",
      )
      .all(f.workspaceId);
    expect(rows.map((row) => row.title)).toEqual(["after nested", "before nested"]);
    // The nested command shared the outer queue and never flushed early.
    expect(pokeReasons(f.published)).toEqual(["rest_write"]);
  });

  test("runGroup mid-batch failure rolls back every write and emits zero side effects", async () => {
    const f = await fixture();
    const wakeDispatches: string[] = [];
    const failing = defineCommand<CreateDocumentCommandInput, undefined, DocumentRecord>({
      kind: "test.group_failure",
      mutatesSync: true,
      commit: async ({ kernel, principal, input, execCtx }) => {
        await kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: input.spaceId,
            kind: "article",
            title: input.title ?? "group failure",
            contentMarkdown: input.contentMarkdown ?? "",
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        execCtx.postCommit?.enqueueWake(() => {
          wakeDispatches.push("wake");
        });
        throw new InkadeError("CONFLICT", "group boom");
      },
    });

    const groupError = await rejectionOf(
      f.pipeline.runGroup(
        [
          f.pipeline.groupEntry(
            f.commands.createDocument,
            documentInput(DEFAULT_SPACE_IDS.research, { title: "group-1" }),
          ),
          f.pipeline.groupEntry(
            f.commands.createDocument,
            documentInput(DEFAULT_SPACE_IDS.research, { title: "group-2" }),
          ),
          f.pipeline.groupEntry(
            failing,
            documentInput(DEFAULT_SPACE_IDS.research, { title: "group-3" }),
          ),
        ],
        f.principal,
        restCtx(),
      ),
    );
    expect(groupError.message).toContain("group boom");

    expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
    expect(f.published).toHaveLength(0);
    expect(f.indexed).toHaveLength(0);
    expect(wakeDispatches).toHaveLength(0);
  });

  test("runGroup commits every member atomically on success", async () => {
    const f = await fixture();
    const outputs = await f.pipeline.runGroup(
      [
        f.pipeline.groupEntry(
          f.commands.createDocument,
          documentInput(DEFAULT_SPACE_IDS.research, { title: "group-ok-1" }),
        ),
        f.pipeline.groupEntry(
          f.commands.createDocument,
          documentInput(DEFAULT_SPACE_IDS.research, { title: "group-ok-2" }),
        ),
      ],
      f.principal,
      restCtx(),
    );

    expect(outputs).toHaveLength(2);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(2);
    expect(f.indexed).toHaveLength(2);
    expect(pokeReasons(f.published)).toEqual(["rest_write"]);
  });

  test("runGroup prepares every member before the write lock is requested", async () => {
    const f = await fixture();
    const prepareLockStates: boolean[] = [];
    const commitLockStates: boolean[] = [];
    const command = defineCommand<CreateDocumentCommandInput, undefined, DocumentId>({
      kind: "test.group_lock_free_prepare",
      prepare: () => {
        prepareLockStates.push(f.sqlite.inTransaction);
        return undefined;
      },
      commit: async ({ kernel, principal, input }) => {
        commitLockStates.push(f.sqlite.inTransaction);
        const doc = await kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: input.spaceId,
            kind: input.kind,
            title: input.title ?? "group lock-free",
            contentMarkdown: input.contentMarkdown ?? "",
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        return doc.id;
      },
    });

    await f.pipeline.runGroup(
      [
        f.pipeline.groupEntry(command, documentInput(DEFAULT_SPACE_IDS.research, { title: "g-1" })),
        f.pipeline.groupEntry(command, documentInput(DEFAULT_SPACE_IDS.research, { title: "g-2" })),
      ],
      f.principal,
      restCtx(),
    );

    // Both prepares ran before `BEGIN IMMEDIATE`; every commit ran inside it.
    expect(prepareLockStates).toEqual([false, false]);
    expect(commitLockStates).toEqual([true, true]);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(2);
  });

  test("a queue created inside an outer transaction never flushes before that transaction commits", async () => {
    const f = await fixture();

    await f.kernel.withTx(async () => {
      const created = await f.pipeline.run(
        f.commands.createDocument,
        f.principal,
        documentInput(DEFAULT_SPACE_IDS.research, { title: "deferred flush" }),
        restCtx(),
      );
      expect(created.id).toBeDefined();
      // The enclosing transaction can still roll back: nothing may escape yet.
      expect(f.published).toHaveLength(0);
      expect(f.indexed).toHaveLength(0);
    });

    await waitForPublish(f.published, 1);
    expect(pokeReasons(f.published)).toEqual(["rest_write"]);
  });

  test("an outer transaction rollback drops the deferred queue with zero effects", async () => {
    const f = await fixture();

    const error = await rejectionOf(
      f.kernel.withTx(async () => {
        await f.pipeline.run(
          f.commands.createDocument,
          f.principal,
          documentInput(DEFAULT_SPACE_IDS.research, { title: "rolled back flush" }),
          restCtx(),
        );
        throw new InkadeError("CONFLICT", "outer rollback");
      }),
    );

    expect(error.message).toContain("outer rollback");
    // `onAfterRollback` discards synchronously: no wait is needed to observe silence.
    expect(f.published).toHaveLength(0);
    expect(f.indexed).toHaveLength(0);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
  });
});

describe("CommandPipeline (g) unified pre-write guards", () => {
  test("rejects a document whose body introduces a disallowed inline #tag before persisting", async () => {
    const f = await fixture();
    const restricted = tokenPrincipal(
      f.workspaceId,
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        tagAllowlist: ["allowed"],
        denyHardDelete: true,
      },
      "tag_allowlist",
    );

    const tagError = await rejectionOf(
      f.pipeline.run(
        f.commands.createDocument,
        restricted,
        documentInput(DEFAULT_SPACE_IDS.research, {
          tags: ["allowed"],
          contentMarkdown: "Body with a #secret inline tag.",
        }),
        restCtx(),
      ),
    );
    expect(tagError).toBeInstanceOf(InkadeError);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);

    const allowed = await f.pipeline.run(
      f.commands.createDocument,
      restricted,
      documentInput(DEFAULT_SPACE_IDS.research, {
        tags: ["allowed"],
        contentMarkdown: "Body with an #allowed inline tag.",
      }),
      restCtx(),
    );
    expect(allowed.tags).toContain("allowed");
  });

  test("rejects a write whose derived trust tier is outside allowedTrustTiers", async () => {
    const f = await fixture();
    const restricted = tokenPrincipal(
      f.workspaceId,
      {
        permission: "write",
        spaceIds: [DEFAULT_SPACE_IDS.research],
        includeDescendants: true,
        allowedTrustTiers: ["owner_authored"],
        denyHardDelete: true,
      },
      "trust_tier",
    );

    const trustError = await rejectionOf(
      f.pipeline.run(
        f.commands.createDocument,
        restricted,
        documentInput(DEFAULT_SPACE_IDS.research, { contentMarkdown: "agent authored" }),
        restCtx(),
      ),
    );
    expect(trustError.message).toContain("trust tier");
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
  });
});

describe("CommandPipeline (h) transport-vs-kernel audit and poke fidelity", () => {
  function auditedPipeline(f: PipelineFixture): CommandPipeline {
    return createCommandPipeline({
      kernel: f.kernel,
      sseHub: f.sseHub,
      auditService: new AuditService(f.kernel),
    });
  }

  async function auditLogsFor(
    f: PipelineFixture,
    action: string,
  ): Promise<readonly AuditLogRecord[]> {
    const logs = await f.kernel.syncAudit.listAuditLogs(f.workspaceId, { limit: 200 });
    return logs.filter((log) => log.action === action);
  }

  function echoCommand(
    kind: string,
    extra: Partial<DomainCommand<{ readonly tag: string }, undefined, string>> = {},
  ): DomainCommand<{ readonly tag: string }, undefined, string> {
    return defineCommand<{ readonly tag: string }, undefined, string>({
      kind,
      commit: ({ input }) => input.tag,
      ...extra,
    });
  }

  test("only mutating commands record a principal audit outcome", async () => {
    const f = await fixture();
    const pipeline = auditedPipeline(f);

    // Declared non-mutating: a successful run must stay out of the principal audit ledger.
    await pipeline.run(
      echoCommand("test.read_only_command", { mutating: false }),
      f.principal,
      { tag: "no-audit" },
      restCtx(),
    );
    expect(await auditLogsFor(f, "test.read_only_command")).toHaveLength(0);

    // A predicate that answers "not mutating" is honoured by calling it, not by truthiness.
    await pipeline.run(
      echoCommand("test.predicate_read_only", { mutating: () => false }),
      f.principal,
      { tag: "no-audit" },
      restCtx(),
    );
    expect(await auditLogsFor(f, "test.predicate_read_only")).toHaveLength(0);

    // Undeclared `mutating` defaults to true: the outcome is recorded as allowed.
    await pipeline.run(echoCommand("test.implicit_mutating"), f.principal, { tag: "audited" }, restCtx());
    const implicit = await auditLogsFor(f, "test.implicit_mutating");
    expect(implicit).toHaveLength(1);
    expect(implicit[0]?.decision).toBe("allowed");
  });

  test("auditTarget resource and summary reach the ledger fields they name", async () => {
    const f = await fixture();
    const pipeline = auditedPipeline(f);

    await pipeline.run(
      echoCommand("test.audit_resource_only", {
        auditTarget: () => ({ resource: "custom-resource-marker" }),
      }),
      f.principal,
      { tag: "resource" },
      restCtx(),
    );
    const [resourceOnly] = await auditLogsFor(f, "test.audit_resource_only");
    expect(resourceOnly?.resource).toBe("custom-resource-marker");
    // No summary was declared: the runner's own successful-outcome summary stands.
    expect(resourceOnly?.summary).toBe("test.audit_resource_only succeeded");

    await pipeline.run(
      echoCommand("test.audit_summary_only", {
        auditTarget: () => ({ summary: "custom summary marker" }),
      }),
      f.principal,
      { tag: "summary" },
      restCtx(),
    );
    const [summaryOnly] = await auditLogsFor(f, "test.audit_summary_only");
    expect(summaryOnly?.summary).toBe("custom summary marker");
    expect(summaryOnly?.resource).toBe("op:test.audit_summary_only");

    await pipeline.run(
      echoCommand("test.audit_both", {
        auditTarget: () => ({ resource: "both-resource-marker", summary: "both summary marker" }),
      }),
      f.principal,
      { tag: "both" },
      restCtx(),
    );
    const [both] = await auditLogsFor(f, "test.audit_both");
    expect(both?.resource).toBe("both-resource-marker");
    expect(both?.summary).toBe("both summary marker");
  });

  test("a command without mutatesSync never pokes for a purely local write", async () => {
    const f = await fixture();
    await f.pipeline.run(
      echoCommand("test.local_only_write", { mutating: true }),
      f.principal,
      { tag: "local" },
      restCtx(),
    );
    expect(pokeReasons(f.published)).toEqual([]);
  });

  test("suppressSse mutes the sync poke even though the boundary owns a queue", async () => {
    const f = await fixture();
    await f.pipeline.run(
      f.commands.createDocument,
      f.principal,
      documentInput(DEFAULT_SPACE_IDS.research, { title: "hidden write" }),
      createExecutionContext({ transport: "rest", commandTransport: "rest", suppressSse: true }),
    );
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(1);
    expect(pokeReasons(f.published)).toEqual([]);
  });

  test("a concurrent in-flight claim fails the retry closed instead of replaying null", async () => {
    const f = await fixture();
    const scope = "test.idem_race";
    const key = "idem-race-0001";
    const claimedAt = new Date();
    const held = await f.kernel.syncAudit.claim({
      id: "idem_race_holder",
      workspaceId: f.workspaceId,
      principalId: f.principal.actorId,
      scope,
      key,
      requestHash: "hash-race",
      createdAt: claimedAt.toISOString(),
      expiresAt: new Date(claimedAt.getTime() + 86_400_000).toISOString(),
      pendingExpiresAt: new Date(claimedAt.getTime() + 45_000).toISOString(),
      claimToken: "claim-token-holder",
      staleBeforeIso: new Date(claimedAt.getTime() - 45_000).toISOString(),
    });
    expect(held.claimed).toBe(true);

    const command = defineCommand<{ readonly key: string }, undefined, string>({
      kind: "test.idem_race",
      idempotency: ({ input }) => ({
        key: input.key,
        scope,
        requestHash: "hash-race",
        resourceId: (output) => output,
        replay: () => null,
      }),
      commit: () => "never committed",
    });

    const error = await rejectionOf(
      f.pipeline.run(command, f.principal, { key }, restCtx()),
    );
    expect(error.message).toContain("already in progress");
  });

  test("a completed idempotency row without a serializer stores the resourceId fallback body", async () => {
    const f = await fixture();
    const scope = "test.idem_no_serializer";
    const key = "idem-no-serializer-0001";
    const command = defineCommand<{ readonly key: string }, undefined, string>({
      kind: "test.idem_no_serializer",
      idempotency: ({ input }) => ({
        key: input.key,
        scope,
        requestHash: "hash-no-serializer",
        resourceId: (output) => `res:${output}`,
        replay: () => null,
      }),
      commit: () => "value",
    });

    await f.pipeline.run(command, f.principal, { key }, restCtx());
    const record = await f.kernel.syncAudit.find({
      workspaceId: f.workspaceId,
      principalId: f.principal.actorId,
      scope,
      key,
    });
    expect(record?.status).toBe("completed");
    expect(record?.resourceId).toBe("res:value");
    expect(record?.responseJson).toBe(JSON.stringify({ resourceId: "res:value" }));
  });

  test("bulk runs honour the action override instead of falling back to the command kind", async () => {
    const f = await fixture();
    const pipeline = auditedPipeline(f);
    const inputs = [documentInput(DEFAULT_SPACE_IDS.research, { title: "bulk-a" }),
      documentInput(DEFAULT_SPACE_IDS.research, { title: "bulk-b" })];

    await pipeline.runBulkChunked(f.commands.createDocument, f.principal, inputs, restCtx(), {
      chunkSize: 2,
      action: "bulk.custom_action",
    });

    expect(await auditLogsFor(f, "bulk.custom_action")).toHaveLength(2);
    expect(await auditLogsFor(f, "document.create")).toHaveLength(0);
  });

  test("bulk runs force the declared poke reason over the transport default", async () => {
    const f = await fixture();
    const inputs = [documentInput(DEFAULT_SPACE_IDS.research, { title: "poke-a" }),
      documentInput(DEFAULT_SPACE_IDS.research, { title: "poke-b" })];

    // `restCtx()` would derive `rest_write`; the bulk override must win.
    await f.pipeline.runBulkChunked(f.commands.createDocument, f.principal, inputs, restCtx(), {
      chunkSize: 2,
      pokeReason: "import.committed",
    });
    expect(pokeReasons(f.published)).toEqual(["import.committed"]);
  });

  test("a failing post-commit SSE publish is logged, never swallowed", async () => {
    const f = await fixture();
    const chunks: string[] = [];
    const logger = createServerLogger({
      level: "warn",
      destination: {
        write(chunk: string) {
          chunks.push(chunk);
          return true;
        },
      },
    });
    const pipeline = createCommandPipeline({
      kernel: f.kernel,
      sseHub: {
        publish: () => {
          throw new Error("hub down");
        },
      },
      logger,
    });

    // The write itself must still commit: a dead SSE hub degrades the signal, not the data.
    const created = await pipeline.run(
      f.commands.createDocument,
      f.principal,
      documentInput(DEFAULT_SPACE_IDS.research, { title: "deaf hub" }),
      restCtx(),
    );
    expect(created.id).toBeDefined();
    expect(chunks.join("")).toContain("Failed to publish post-commit sync.poke");
  });

  test("a bulk whose item count is an exact chunk multiple yields only between chunks", async () => {
    const f = await fixture();
    const inputs = [0, 1, 2, 3].map((index) =>
      documentInput(DEFAULT_SPACE_IDS.research, { title: `exact-${index}` }),
    );
    let yields = 0;
    await f.pipeline.runBulkChunked(f.commands.createDocument, f.principal, inputs, restCtx(), {
      chunkSize: 2,
      yieldBetweenChunks: async () => {
        yields += 1;
        await yieldToEventLoop();
      },
    });
    // 4 items / 2 per chunk = 2 commits → the last chunk never hands the event loop off.
    expect(yields).toBe(1);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(4);
  });

  test("openTx: false keeps the audited outcome but never holds the write lock", async () => {
    const f = await fixture();
    const pipeline = auditedPipeline(f);
    const commitLockStates: boolean[] = [];
    const command = defineCommand<{ readonly tag: string }, undefined, string>({
      kind: "test.lock_free_command",
      openTx: false,
      mutatesSync: true,
      commit: async ({ kernel, principal, input }) => {
        commitLockStates.push(f.sqlite.inTransaction);
        await kernel.proseTree.createDocument(
          principal.workspaceId,
          {
            spaceId: DEFAULT_SPACE_IDS.research,
            kind: "article",
            title: "lock-free write",
            contentMarkdown: "no outer BEGIN IMMEDIATE",
          },
          { actorType: principal.actorType, actorId: principal.actorId },
        );
        return input.tag;
      },
    });

    await pipeline.run(command, f.principal, { tag: "lock-free" }, restCtx());

    expect(commitLockStates).toEqual([false]);
    expect(f.sqlite.inTransaction).toBe(false);
    // Auditing, telemetry and the poke contract are unchanged by the missing outer transaction.
    const [row] = await auditLogsFor(f, "test.lock_free_command");
    expect(row?.decision).toBe("allowed");
    expect(pokeReasons(f.published)).toEqual(["rest_write"]);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(1);
  });

  test("non-denial failures in prepare and commit are recorded with decision failed", async () => {
    const f = await fixture();
    const pipeline = auditedPipeline(f);
    const prepareFailing = defineCommand<CreateDocumentCommandInput, undefined, DocumentRecord>({
      kind: "test.prepare_failed",
      auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
      prepare: () => {
        throw new InkadeError("VALIDATION_ERROR", "invalid draft payload");
      },
      commit: () => {
        throw new Error("commit must never run");
      },
    });
    const commitFailing = defineCommand<CreateDocumentCommandInput, undefined, DocumentRecord>({
      kind: "test.commit_failed",
      auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
      commit: () => {
        throw new InkadeError("CONFLICT", "storage write conflict");
      },
    });

    await rejectionOf(
      pipeline.run(prepareFailing, f.principal, documentInput(DEFAULT_SPACE_IDS.research), restCtx()),
    );
    await rejectionOf(
      pipeline.run(commitFailing, f.principal, documentInput(DEFAULT_SPACE_IDS.research), restCtx()),
    );

    const [prepareRow] = await auditLogsFor(f, "test.prepare_failed");
    const [commitRow] = await auditLogsFor(f, "test.commit_failed");
    expect(prepareRow?.decision).toBe("failed");
    expect(prepareRow?.irreversibleReason).toBe("Operation failed");
    expect(commitRow?.decision).toBe("failed");
    expect(commitRow?.irreversibleReason).toBe("Operation failed");
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
  });

  test("a FORBIDDEN thrown by prepare is recorded as denied exactly once", async () => {
    const f = await fixture();
    const pipeline = auditedPipeline(f);
    const guarded = defineCommand<CreateDocumentCommandInput, PreparedCreateDocument, DocumentRecord>({
      kind: "test.prepare_denied",
      auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
      prepare: () => {
        throw new InkadeError("FORBIDDEN", "tag allowlist rejects the body");
      },
      commit: () => {
        throw new Error("commit must never run after a rejected prepare");
      },
    });

    const error = await rejectionOf(
      pipeline.run(
        guarded,
        f.principal,
        documentInput(DEFAULT_SPACE_IDS.research),
        restCtx(),
      ),
    );
    expect(error.message).toContain("tag allowlist rejects the body");

    const rows = await auditLogsFor(f, "test.prepare_denied");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.decision).toBe("denied");
    expect(rows[0]?.reason).toContain("tag allowlist rejects the body");
    expect(rows[0]?.resource).toBe(`space:${DEFAULT_SPACE_IDS.research}`);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
  });

  test("bulk items keep independent audit sinks, so concurrent prepare denials are all recorded", async () => {
    const f = await fixture();
    const pipeline = auditedPipeline(f);
    const forbidden = new Set(["deny-a", "deny-c"]);

    const error = await rejectionOf(
      pipeline.runBulkChunked(
        perItemAuditCommand(forbidden),
        f.principal,
        ["deny-a", "keep-b", "deny-c"].map((title) =>
          documentInput(DEFAULT_SPACE_IDS.research, { title }),
        ),
        restCtx(),
        { chunkSize: 3 },
      ),
    );
    expect(error.message).toContain("tag allowlist rejects");

    const rows = await auditLogsFor(f, "test.bulk_item_audit");
    // One shared `{}` sink would have recorded only the first denial.
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.decision === "denied")).toBe(true);
    expect(rows.map((row) => row.reason ?? "").sort()).toEqual([
      'tag allowlist rejects "deny-a"',
      'tag allowlist rejects "deny-c"',
    ]);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
  });

  test("a mixed bulk audits each committed and denied item on its own sink", async () => {
    const f = await fixture();
    const pipeline = auditedPipeline(f);
    const sink: AuditSink = {};
    const execCtx = createExecutionContext({
      transport: "rest",
      commandTransport: "rest",
      auditSink: sink,
    });

    const error = await rejectionOf(
      pipeline.runBulkChunked(
        perItemAuditCommand(new Set(["deny-b"])),
        f.principal,
        ["ok-a", "deny-b", "never-c"].map((title) =>
          documentInput(DEFAULT_SPACE_IDS.research, { title }),
        ),
        execCtx,
        { chunkSize: 1 },
      ),
    );
    expect(error.message).toContain("tag allowlist rejects");

    // Chunk 1 committed and audited itself; chunk 2 was denied; chunk 3 never ran.
    const rows = await auditLogsFor(f, "test.bulk_item_audit");
    expect(rows.map((row) => row.decision).sort()).toEqual(["allowed", "denied"]);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(1);
    // The per-item sinks are private, but the caller's sink still learns a row was written.
    expect(sink.recorded).toBe(true);
  });

  test("auditTarget resource and summary are written onto the caller's sink object, never a copy", async () => {
    const f = await fixture();
    const pipeline = auditedPipeline(f);
    const sink: AuditSink = {};
    const execCtx = createExecutionContext({
      transport: "rest",
      commandTransport: "rest",
      auditSink: sink,
    });
    let commitSink: AuditSink | undefined;

    await pipeline.run(
      defineCommand<{ readonly tag: string }, undefined, string>({
        kind: "test.sink_reference",
        auditTarget: () => ({ resource: "sink-ref-resource", summary: "sink-ref-summary" }),
        commit: ({ execCtx: commitCtx, input }) => {
          commitSink = commitCtx.auditSink;
          return input.tag;
        },
      }),
      f.principal,
      { tag: "reference" },
      execCtx,
    );

    // A `{ ...sink }` copy would break both identity checks below and re-open double auditing.
    expect(commitSink).toBe(sink);
    expect(sink.resource).toBe("sink-ref-resource");
    expect(sink.summary).toBe("sink-ref-summary");
    expect(sink.recorded).toBe(true);

    const [row] = await auditLogsFor(f, "test.sink_reference");
    expect(row?.resource).toBe("sink-ref-resource");
    expect(row?.summary).toBe("sink-ref-summary");
  });

  test("runGroup persists exactly one failed/denied audit row after outer tx rollback", async () => {
    for (const scenario of [
      {
        name: "VALIDATION_ERROR",
        error: () => new InkadeError("VALIDATION_ERROR", "invalid group member payload"),
        expectedDecision: "failed",
      },
      {
        name: "FORBIDDEN",
        error: () => new InkadeError("FORBIDDEN", "forbidden group member commit"),
        expectedDecision: "denied",
      },
    ] as const) {
      const f = await fixture();
      const pipeline = auditedPipeline(f);
      const sink: AuditSink = {};
      const execCtx = createExecutionContext({
        transport: "rest",
        commandTransport: "rest",
        auditSink: sink,
      });

      const okMember = defineCommand<CreateDocumentCommandInput, undefined, DocumentRecord>({
        kind: "test.group_commit_ok",
        mutatesSync: true,
        commit: async ({ kernel, principal, input }) =>
          kernel.proseTree.createDocument(
            principal.workspaceId,
            {
              spaceId: input.spaceId,
              kind: "article",
              title: input.title ?? "ok",
              contentMarkdown: "ok",
            },
            { actorType: principal.actorType, actorId: principal.actorId },
          ),
      });
      const failingMember = defineCommand<CreateDocumentCommandInput, undefined, DocumentRecord>({
        kind: `test.group_commit_${scenario.name.toLowerCase()}`,
        mutatesSync: true,
        commit: () => {
          throw scenario.error();
        },
      });

      await rejectionOf(
        pipeline.runGroup(
          [
            pipeline.groupEntry(okMember, documentInput(DEFAULT_SPACE_IDS.research, { title: "rolled-back" })),
            pipeline.groupEntry(failingMember, documentInput(DEFAULT_SPACE_IDS.research, { title: "boom" })),
          ],
          f.principal,
          execCtx,
        ),
      );

      expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
      expect(await auditLogsFor(f, "test.group_commit_ok")).toHaveLength(0);
      const rows = await auditLogsFor(f, `test.group_commit_${scenario.name.toLowerCase()}`);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.decision).toBe(scenario.expectedDecision);
      expect(sink.recorded).toBe(true);
    }
  });

  test("runBulkChunked persists exactly one failed/denied audit row after chunk tx rollback", async () => {
    for (const scenario of [
      {
        name: "FORBIDDEN",
        error: () => new InkadeError("FORBIDDEN", "forbidden bulk member commit"),
        expectedDecision: "denied",
      },
      {
        name: "GENERIC",
        error: () => new Error("unexpected bulk commit boom"),
        expectedDecision: "failed",
      },
    ] as const) {
      const f = await fixture();
      const pipeline = auditedPipeline(f);
      const sink: AuditSink = {};
      const execCtx = createExecutionContext({
        transport: "rest",
        commandTransport: "rest",
        auditSink: sink,
      });

      const bulkCmd = defineCommand<CreateDocumentCommandInput, undefined, DocumentRecord>({
        kind: `test.bulk_commit_${scenario.name.toLowerCase()}`,
        mutatesSync: true,
        commit: async ({ kernel, principal, input }) => {
          if (input.title === "fail-me") throw scenario.error();
          return kernel.proseTree.createDocument(
            principal.workspaceId,
            {
              spaceId: input.spaceId,
              kind: "article",
              title: input.title ?? "ok",
              contentMarkdown: "ok",
            },
            { actorType: principal.actorType, actorId: principal.actorId },
          );
        },
      });

      await rejectionOf(
        pipeline.runBulkChunked(
          bulkCmd,
          f.principal,
          ["first-ok", "fail-me"].map((title) =>
            documentInput(DEFAULT_SPACE_IDS.research, { title }),
          ),
          execCtx,
          { chunkSize: 2 },
        ),
      );

      expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
      const rows = await auditLogsFor(f, `test.bulk_commit_${scenario.name.toLowerCase()}`);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.decision).toBe(scenario.expectedDecision);
      expect(sink.recorded).toBe(true);
    }
  });

  test("in-tx audit write failure rolls back business write and audit row without fallback duplicate", async () => {
    const f = await fixture();
    const auditService = new AuditService(f.kernel);
    const originalRecord = auditService.recordPrincipalEvent.bind(auditService);
    let callCount = 0;
    auditService.recordPrincipalEvent = (principal, event, ctx) => {
      callCount += 1;
      expect(f.sqlite.inTransaction).toBe(true);
      return originalRecord(principal, event, ctx).then(() => {
        throw new Error("audit insert boom");
      });
    };
    const pipeline = createCommandPipeline({
      kernel: f.kernel,
      sseHub: f.sseHub,
      auditService,
    });
    const sink: AuditSink = {};
    const execCtx = createExecutionContext({
      transport: "rest",
      commandTransport: "rest",
      auditSink: sink,
    });

    const err = await rejectionOf(
      pipeline.run(
        f.commands.createDocument,
        f.principal,
        documentInput(DEFAULT_SPACE_IDS.research, { title: "audit-rollback-single" }),
        execCtx,
      ),
    );
    expect(err.message).toContain("audit insert boom");
    expect(callCount).toBe(1);
    expect(sink.recorded).toBe(true);
    expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
    expect(await auditLogsFor(f, "document.create")).toHaveLength(0);
    expect(pokeReasons(f.published)).toEqual([]);
  });

  test("runGroup and runBulkChunked roll back all writes and allowed audits when an in-tx audit throws", async () => {
    // runGroup: member 1 writes doc+audit, member 2 throws in audit -> all rolled back, 0 rows
    {
      const f = await fixture();
      const auditService = new AuditService(f.kernel);
      const originalRecord = auditService.recordPrincipalEvent.bind(auditService);
      let callCount = 0;
      auditService.recordPrincipalEvent = (principal, event, ctx) => {
        callCount += 1;
        expect(f.sqlite.inTransaction).toBe(true);
        if (callCount === 2) {
          return Promise.reject(new Error("group audit boom"));
        }
        return originalRecord(principal, event, ctx);
      };
      const pipeline = createCommandPipeline({
        kernel: f.kernel,
        sseHub: f.sseHub,
        auditService,
      });
      const sink: AuditSink = {};
      const execCtx = createExecutionContext({
        transport: "rest",
        commandTransport: "rest",
        auditSink: sink,
      });

      const err = await rejectionOf(
        pipeline.runGroup(
          [
            pipeline.groupEntry(
              f.commands.createDocument,
              documentInput(DEFAULT_SPACE_IDS.research, { title: "grp-1" }),
            ),
            pipeline.groupEntry(
              f.commands.createDocument,
              documentInput(DEFAULT_SPACE_IDS.research, { title: "grp-2" }),
            ),
          ],
          f.principal,
          execCtx,
        ),
      );
      expect(err.message).toContain("group audit boom");
      expect(callCount).toBe(2);
      expect(sink.recorded).toBe(true);
      expect(countDocuments(f.kernel, f.workspaceId)).toBe(0);
      expect(await auditLogsFor(f, "document.create")).toHaveLength(0);
      expect(pokeReasons(f.published)).toEqual([]);
    }

    // runBulkChunked: chunk 1 commits (doc+audit), chunk 2 fails on 2nd item audit -> chunk 2 rolls back
    {
      const f = await fixture();
      const auditService = new AuditService(f.kernel);
      const originalRecord = auditService.recordPrincipalEvent.bind(auditService);
      let callCount = 0;
      auditService.recordPrincipalEvent = (principal, event, ctx) => {
        callCount += 1;
        expect(f.sqlite.inTransaction).toBe(true);
        if (callCount === 4) {
          return Promise.reject(new Error("bulk audit boom"));
        }
        return originalRecord(principal, event, ctx);
      };
      const pipeline = createCommandPipeline({
        kernel: f.kernel,
        sseHub: f.sseHub,
        auditService,
      });
      const sink: AuditSink = {};
      const execCtx = createExecutionContext({
        transport: "rest",
        commandTransport: "rest",
        auditSink: sink,
      });

      const err = await rejectionOf(
        pipeline.runBulkChunked(
          f.commands.createDocument,
          f.principal,
          ["c1-a", "c1-b", "c2-a", "c2-b"].map((title) =>
            documentInput(DEFAULT_SPACE_IDS.research, { title }),
          ),
          execCtx,
          { chunkSize: 2 },
        ),
      );
      expect(err.message).toContain("bulk audit boom");
      expect(callCount).toBe(4);
      expect(sink.recorded).toBe(true);
      expect(countDocuments(f.kernel, f.workspaceId)).toBe(2);
      const logs = await auditLogsFor(f, "document.create");
      expect(logs).toHaveLength(2);
      expect(logs.every((row) => row.decision === "allowed")).toBe(true);
    }
  });

  test("idempotent replay does not duplicate principal audit rows and marks sink.recorded", async () => {
    const f = await fixture();
    const pipeline = auditedPipeline(f);
    const input = documentInput(DEFAULT_SPACE_IDS.research, {
      title: "idempotent-audit",
      idempotencyKey: "idem-audit-key-0001",
      requestHash: "hash-audit-1",
    });

    const firstSink: AuditSink = {};
    const first = await pipeline.run(
      f.commands.createDocument,
      f.principal,
      input,
      createExecutionContext({ transport: "rest", commandTransport: "rest", auditSink: firstSink }),
    );
    expect(firstSink.recorded).toBe(true);
    expect(await auditLogsFor(f, "document.create")).toHaveLength(1);

    const replaySink: AuditSink = {};
    const replay = await pipeline.run(
      f.commands.createDocument,
      f.principal,
      input,
      createExecutionContext({ transport: "rest", commandTransport: "rest", auditSink: replaySink }),
    );
    expect(replay.id).toBe(first.id);
    expect(replaySink.recorded).toBe(true);
    expect(await auditLogsFor(f, "document.create")).toHaveLength(1);
  });

  test("non-tx denied audit write failure emits structured alert log without masking primary error", async () => {
    const f = await fixture();
    const chunks: string[] = [];
    const logger = createServerLogger({
      level: "error",
      destination: {
        write(chunk: string) {
          chunks.push(chunk);
          return true;
        },
      },
    });
    const auditService = new AuditService(f.kernel);
    auditService.recordPrincipalEvent = () => Promise.reject(new Error("audit ledger unavailable"));
    const pipeline = createCommandPipeline({
      kernel: f.kernel,
      sseHub: f.sseHub,
      auditService,
      logger,
    });
    const deniedPrepare = defineCommand<CreateDocumentCommandInput, undefined, DocumentRecord>({
      kind: "test.denied_audit_alert",
      auditTarget: ({ input }) => ({ spaceId: input.spaceId }),
      prepare: () => {
        throw new InkadeError("FORBIDDEN", "primary access denied error");
      },
      commit: () => {
        throw new Error("unreachable");
      },
    });

    const err = await rejectionOf(
      pipeline.run(deniedPrepare, f.principal, documentInput(DEFAULT_SPACE_IDS.research), restCtx()),
    );
    expect(err).toBeInstanceOf(InkadeError);
    expect(err.message).toBe("primary access denied error");

    const parsed = chunks
      .join("")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(
      parsed.some(
        (entry) =>
          entry.level === 50 &&
          entry.alert === "audit_persistence_failed" &&
          entry.action === "test.denied_audit_alert" &&
          entry.decision === "denied" &&
          entry.msg === "Failed to persist audit event",
      ),
    ).toBe(true);
  });

  test("purgeExpiredIdempotencyKeys executes strictly outside kernel.withTx and skips inside an active outer tx", async () => {
    const f = await fixture();
    const origPurge = f.kernel.syncAudit.purgeExpired.bind(f.kernel.syncAudit);
    const txStates: boolean[] = [];
    const wrappedKernel = {
      ...f.kernel,
      syncAudit: {
        ...f.kernel.syncAudit,
        purgeExpired: (cutoffIso: string) => {
          txStates.push(f.kernel.tx.isInTransaction());
          return origPurge(cutoffIso);
        },
      },
    };
    const pipeline = createCommandPipeline({
      kernel: wrappedKernel,
      sseHub: f.sseHub,
    });

    // When invoked inside an already-open outer transaction, opportunistic purge must skip.
    await wrappedKernel.tx.runInTx(async () => {
      await pipeline.run(
        f.commands.createDocument,
        f.principal,
        documentInput(DEFAULT_SPACE_IDS.research, {
          title: "idem-outer-tx",
          idempotencyKey: "idem-outer-tx-0001",
          requestHash: "hash-outer-1",
        }),
        restCtx(),
      );
    });
    expect(txStates).toEqual([]);

    // Next normal run executes purgeExpired strictly before acquiring the write lock.
    await pipeline.run(
      f.commands.createDocument,
      f.principal,
      documentInput(DEFAULT_SPACE_IDS.research, {
        title: "idem-outside-tx",
        idempotencyKey: "idem-outside-tx-0001",
        requestHash: "hash-outside-1",
      }),
      restCtx(),
    );
    expect(txStates).toEqual([false]);
  });

  test("idempotent replay decodes stored responseJson, and group member lacking commit falls back to run()", async () => {
    const f = await fixture();
    const scope = "test.idem_parse_response";
    const key = "idem-parse-response-0001";
    let replayedResponse: unknown;
    const command = defineCommand<{ readonly key: string }, undefined, { readonly resourceId: string; readonly ok: boolean }>({
      kind: "test.idem_parse_response",
      idempotency: ({ input }) => ({
        key: input.key,
        scope,
        requestHash: "hash-parse-1",
        resourceId: (output) => output.resourceId,
        serializeResponse: (output) => output,
        replay: (record) => {
          replayedResponse = record.response;
          return { resourceId: record.resourceId ?? "missing", ok: true };
        },
      }),
      commit: () => ({ resourceId: "res-1", ok: true }),
    });
    await f.pipeline.run(command, f.principal, { key }, restCtx());
    await f.pipeline.run(command, f.principal, { key }, restCtx());
    expect(replayedResponse).toEqual({ resourceId: "res-1", ok: true });

    let runCalled = false;
    const partialMember = {
      kind: "test.partial_group_member",
      prepare: () => Promise.resolve(undefined),
      run: () => {
        runCalled = true;
        return Promise.resolve("ran-fallback");
      },
    };
    const results = await f.pipeline.runGroup([partialMember], f.principal, restCtx());
    expect(runCalled).toBe(true);
    expect(results).toEqual(["ran-fallback"]);
  });
});
