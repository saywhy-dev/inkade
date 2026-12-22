import { describe, expect, test } from "bun:test";
import { asAuditBatchId, asDocumentId, asSpaceId, type PublishableInkadeEvent } from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
  TINY_PNG_BYTES,
} from "../test/harness.ts";
import { rejectionOf } from "../test/command-pipeline-fixture.ts";
import { defineCommand } from "./command-contract.ts";
import { createExecutionContext, toCommandTransport, withSuppressedAudit } from "./execution-context.ts";
import { createPostCommitQueue, type PostCommitFlushDeps } from "./post-commit.ts";

registerAutoCleanup();

const article = {
  spaceId: DEFAULT_SPACE_IDS.research,
  kind: "article",
  title: "Commit boundary",
  contentMarkdown: "# Start\n\nBefore",
} as const;

/** Lets any spurious notify → re-poll cycle run to completion before a negative assertion. */
async function settleEventLoop(turns = 3): Promise<void> {
  for (let turn = 0; turn < turns; turn += 1) {
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
}

function flushDeps(
  syncAudit: PostCommitFlushDeps["syncAudit"],
  publish: PostCommitFlushDeps["publish"] = () => undefined,
): PostCommitFlushDeps {
  return { syncAudit, publish };
}

describe("Command effect isolation", () => {
  test("a failed nested sweep cannot unlink an attachment rebound by its parent", async () => {
    let now = Date.now();
    const { instance } = await createTestApp({ inMemory: true, now: () => now });
    const { services, kernel } = instance;
    const owner = makeOwnerPrincipal();
    const { attachment } = await services.attachment.uploadAttachment(owner, {
      filename: "survivor.png",
      mimeType: "image/png",
      bytes: TINY_PNG_BYTES,
    });
    const document = await services.document.createDocument(owner, article);
    now += 3_600_000;
    const sweep = defineCommand({
      kind: "test.rollback_sweep",
      commit: async ({ execCtx }) => {
        const result = await services.attachment.cleanupOrphans(owner, [attachment.id], execCtx);
        expect(result.deletedIds).toEqual([attachment.id]);
        throw new Error("abort sweep");
      },
    });
    const target = { entityType: "document", entityId: document.id } as const;
    await services.commandPipeline.run({
      kind: "test.rebind",
      commit: async ({ execCtx }) => {
        const error = await rejectionOf(services.commandPipeline.run(sweep, owner, {}, execCtx));
        expect(error.message).toBe("abort sweep");
        await services.attachment.bindToEntity(owner, attachment.id, { ...target, role: "inline" }, execCtx);
      },
    }, owner, {}, createExecutionContext({ transport: "rest" }));
    expect(await kernel.blob.listBindingsForEntity(owner.workspaceId, target)).toHaveLength(1);
    const download = await services.attachment.downloadAttachment(owner, attachment.id);
    expect(Array.from(download.bytes)).toEqual(Array.from(TINY_PNG_BYTES));
  });

  test("raw savepoints, groups and nested commands settle in order without leaking failed effects", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const { kernel, services: { commandPipeline } } = instance;
    const owner = makeOwnerPrincipal();
    const trace: string[] = [];
    const record = (label: string) => {
      trace.push(`${label}:${kernel.tx.isInTransaction()}`);
    };
    const nested = defineCommand<string>({
      kind: "test.child",
      commit: ({ input, postCommit }) => {
        postCommit.enqueueCleanup(input, () => record(input));
      },
    });
    const fail = defineCommand<string>({
      kind: "test.fail_group",
      commit: () => { throw new Error("group failed"); },
    });
    await commandPipeline.run({
      kind: "test.parent",
      commit: async ({ postCommit, execCtx }) => {
        postCommit.enqueueCleanup("before", () => record("before"));
        const middle = await rejectionOf(kernel.withTx(async () => {
          postCommit.enqueueSse(() => record("rolled-back SSE"));
          postCommit.enqueueWake(() => record("rolled-back wake"));
          await commandPipeline.run(nested, owner, "released child", execCtx);
          throw new Error("middle failed");
        }));
        expect(middle.message).toBe("middle failed");
        const grouped = await rejectionOf(commandPipeline.runGroup([
          commandPipeline.groupEntry(nested, "failed group"),
          commandPipeline.groupEntry(fail, "fail"),
        ], owner, execCtx));
        expect(grouped.message).toBe("group failed");
        await commandPipeline.run(nested, owner, "success", execCtx);
        postCommit.enqueueCleanup("after", () => record("after"));
        expect(trace).toEqual([]);
      },
    }, owner, {}, createExecutionContext({ transport: "rest" }));
    expect(trace).toEqual(["before:false", "success:false", "after:false"]);
  });

  test("a released savepoint's effects die with an ancestor rollback", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const { kernel, services: { commandPipeline } } = instance;
    const owner = makeOwnerPrincipal();
    const fired: string[] = [];
    const nested = defineCommand<string>({
      kind: "test.released_child",
      commit: ({ input, postCommit }) => {
        postCommit.enqueueSse(() => {
          fired.push(`sse:${input}`);
        });
        postCommit.enqueueWake(() => {
          fired.push(`wake:${input}`);
        });
        postCommit.enqueueSyncPoke({ workspaceId: owner.workspaceId, reason: "sync_push" });
        postCommit.enqueueCleanup(`cleanup:${input}`, () => {
          fired.push(`cleanup:${input}`);
        });
      },
    });
    await commandPipeline.run({
      kind: "test.ancestor_rollback",
      commit: async ({ execCtx }) => {
        const error = await rejectionOf(kernel.withTx(async () => {
          await commandPipeline.run(nested, owner, "child", execCtx);
          throw new Error("ancestor rollback");
        }));
        expect(error.message).toBe("ancestor rollback");
      },
    }, owner, {}, createExecutionContext({ transport: "rest" }));
    expect(fired).toEqual([]);
  });

  test("a queue discarded inside a transaction never resurrects its effects on commit", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const { kernel } = instance;
    const owner = makeOwnerPrincipal();
    const fired: string[] = [];
    const queue = createPostCommitQueue(kernel.tx);
    const empty = { syncPokes: 0, sseEvents: 0, documentIndexes: 0, wakeDispatches: 0, cleanups: 0 };

    await kernel.withTx(() => {
      queue.enqueueSyncPoke({ workspaceId: owner.workspaceId, reason: "sync_push" });
      queue.enqueueSse(() => {
        fired.push("sse");
      });
      queue.enqueueWake(() => {
        fired.push("wake");
      });
      queue.enqueueCleanup("cleanup", () => {
        fired.push("cleanup");
      });
      expect(queue.pendingCounts()).toEqual(empty);
      queue.discard();
      expect(queue.pendingCounts()).toEqual(empty);
      return Promise.resolve();
    });

    // The frame committed: every staged `onAfterCommit` closure must be a no-op now.
    expect(queue.pendingCounts()).toEqual(empty);
    await queue.flush(flushDeps(kernel.syncAudit));
    expect(fired).toEqual([]);
    expect(queue.isEmpty()).toBe(true);
  });

  test("mergeFrom binds every bucket to the active frame instead of writing straight through", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const { kernel } = instance;
    const owner = makeOwnerPrincipal();
    const fired: string[] = [];
    const target = createPostCommitQueue(kernel.tx);
    const source = createPostCommitQueue();
    source.enqueueSyncPoke({ workspaceId: owner.workspaceId, reason: "sync_push" });
    source.enqueueSse(() => {
      fired.push("sse");
    });
    source.enqueueWake(() => {
      fired.push("wake");
    });
    source.enqueueCleanup("cleanup", () => {
      fired.push("cleanup");
    });

    const error = await rejectionOf(kernel.withTx(() => {
      target.mergeFrom(source);
      expect(source.isEmpty()).toBe(true);
      return Promise.reject(new Error("ancestor rollback"));
    }));

    expect(error.message).toBe("ancestor rollback");
    expect(target.isEmpty()).toBe(true);
    expect(fired).toEqual([]);
  });

  test("sibling effects settle in registration order inside their bucket", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const order: string[] = [];
    const queue = createPostCommitQueue();
    for (const label of ["first", "second", "third"]) {
      queue.enqueueCleanup(label, () => {
        order.push(label);
      });
    }
    await queue.flush(flushDeps(instance.kernel.syncAudit));
    expect(order).toEqual(["first", "second", "third"]);
  });

  test("failed prepare cannot contaminate a caller-owned batch queue", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const queue = createPostCommitQueue();
    const owner = makeOwnerPrincipal();
    queue.enqueueSyncPoke({ workspaceId: owner.workspaceId, reason: "sync_push" });
    const error = await rejectionOf(instance.services.commandPipeline.run({
      kind: "test.prepare_failure",
      prepare: ({ postCommit }) => {
        postCommit.enqueueSyncPoke({ workspaceId: owner.workspaceId, reason: "rest_write" });
        throw new Error("prepare failed");
      },
      commit: () => undefined,
    }, owner, {}, createExecutionContext({ transport: "system", postCommit: queue })));
    expect(error.message).toBe("prepare failed");
    expect(queue.pendingCounts().syncPokes).toBe(1);
  });

  test("runBulkChunked keeps only the committed chunk's effects", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const { kernel, services: { commandPipeline } } = instance;
    const owner = makeOwnerPrincipal();
    const fired: string[] = [];
    const caller = createPostCommitQueue();
    const command = defineCommand<string>({
      kind: "test.bulk_item",
      commit: ({ input, postCommit }) => {
        postCommit.enqueueCleanup(`cleanup:${input}`, () => {
          fired.push(`${input}:${kernel.tx.isInTransaction()}`);
        });
        if (input === "b") throw new Error("chunk 2 failed");
      },
    });

    const callerError = await rejectionOf(commandPipeline.runBulkChunked(
      command,
      owner,
      ["a", "b"],
      createExecutionContext({ transport: "system", postCommit: caller }),
      { chunkSize: 1 },
    ));
    expect(callerError.message).toBe("chunk 2 failed");
    // Chunk 1 committed, so its effect survives — but only inside the caller's queue.
    expect(caller.pendingCounts().cleanups).toBe(1);
    expect(fired).toEqual([]);
    await caller.flush(flushDeps(kernel.syncAudit));
    expect(fired).toEqual(["a:false"]);

    // Same run without a caller-owned queue flushes the committed chunk itself.
    const isolatedFired: string[] = [];
    const isolated = defineCommand<string>({
      kind: "test.bulk_item_isolated",
      commit: ({ input, postCommit }) => {
        postCommit.enqueueCleanup(`cleanup:${input}`, () => {
          isolatedFired.push(`${input}:${kernel.tx.isInTransaction()}`);
        });
        if (input === "b") throw new Error("chunk 2 failed");
      },
    });
    const isolatedError = await rejectionOf(commandPipeline.runBulkChunked(
      isolated,
      owner,
      ["a", "b"],
      createExecutionContext({ transport: "system" }),
      { chunkSize: 1 },
    ));
    expect(isolatedError.message).toBe("chunk 2 failed");
    expect(isolatedFired).toEqual(["a:false"]);
  });

  test("runGroup merges into a caller-owned queue only when the whole group commits", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const { kernel, services: { commandPipeline } } = instance;
    const owner = makeOwnerPrincipal();
    const fired: string[] = [];
    const caller = createPostCommitQueue();
    const ok = defineCommand<string>({
      kind: "test.group_member",
      commit: ({ input, postCommit }) => {
        postCommit.enqueueCleanup(`cleanup:${input}`, () => {
          fired.push(input);
        });
      },
    });
    const fail = defineCommand<string>({
      kind: "test.group_failure",
      commit: () => {
        throw new Error("member failed");
      },
    });

    const failure = await rejectionOf(commandPipeline.runGroup([
      commandPipeline.groupEntry(ok, "a"),
      commandPipeline.groupEntry(fail, "boom"),
    ], owner, createExecutionContext({ transport: "system", postCommit: caller })));
    expect(failure.message).toBe("member failed");
    expect(caller.isEmpty()).toBe(true);
    expect(fired).toEqual([]);

    await commandPipeline.runGroup([
      commandPipeline.groupEntry(ok, "b"),
    ], owner, createExecutionContext({ transport: "system", postCommit: caller }));
    expect(caller.pendingCounts().cleanups).toBe(1);
    expect(fired).toEqual([]);
    await caller.flush(flushDeps(kernel.syncAudit));
    expect(fired).toEqual(["b"]);
  });

  for (const path of ["body", "section", "outline"] as const) {
    test(`${path}: the wake claim is transactional — rollback emits nothing, the retry delivers`, async () => {
      const { instance } = await createTestApp({ inMemory: true });
      const { kernel, services, sseHub } = instance;
      const owner = makeOwnerPrincipal();
      const document = await services.document.createDocument(owner, {
        spaceId: DEFAULT_SPACE_IDS.research,
        kind: path === "outline" ? "outline" : "article",
        title: `Wake ${path}`,
        contentMarkdown: path === "outline" ? "" : article.contentMarkdown,
      });
      const target = { entityType: "document", entityId: document.id } as const;
      await services.wake.enqueueWake(owner, {
        target, reason: "unowned_request", senderKind: "owner", senderName: "Test",
        summary: "Review", messageText: "Check the document",
      });

      const published: string[] = [];
      const unsubscribe = sseHub.onPublish((event) => {
        if (event.type === "wake.enqueued" || event.type === "entity.changed") {
          published.push(`${event.type}:${kernel.tx.isInTransaction()}`);
        }
      });
      const indexed: string[] = [];
      const semanticSearch = services.semanticSearch;
      const realSchedule = semanticSearch.scheduleIndexDocument.bind(semanticSearch);
      semanticSearch.scheduleIndexDocument = (_workspaceId, documentId) => {
        indexed.push(`${documentId}:${kernel.tx.isInTransaction()}`);
      };

      let nodeSequence = 0;
      const write = defineCommand<boolean>({
        kind: `test.write_${path}`,
        commit: async ({ execCtx, input: rollback }) => {
          if (path === "body") {
            await services.document.updateDocument(
              owner,
              document.id,
              { contentMarkdown: "# Start\n\nAfter" },
              execCtx,
            );
          } else if (path === "section") {
            await services.document.patchDocumentSection(
              owner,
              document.id,
              { headingPath: "Start", markdown: "After" },
              execCtx,
            );
          } else {
            nodeSequence += 1;
            await services.outline.createNode(
              owner,
              {
                documentId: document.id,
                parentNodeId: null,
                contentMarkdown: `Outline node ${nodeSequence}`,
              },
              execCtx,
            );
          }
          if (rollback) throw new Error("abort write");
        },
      });

      const bridgeContext = { sessionId: `writer-${path}` };
      let waiterSettled = false;
      const waiter = services.wake.waitWakeEvents(
        owner,
        { externalThreadId: bridgeContext.sessionId, timeoutMs: 5_000 },
        undefined,
        bridgeContext,
      ).then((events) => {
        waiterSettled = true;
        return events;
      });
      await settleEventLoop();
      expect(waiterSettled).toBe(false);

      const context = createExecutionContext({ transport: "rest", bridgeContext });
      try {
        const failure = await rejectionOf(services.commandPipeline.run(write, owner, true, context));
        expect(failure.message).toBe("abort write");
        await settleEventLoop();
        // Real waiter dispatch: the long poll is still parked, so nothing notified it.
        expect(waiterSettled).toBe(false);
        expect(await kernel.object.hasPendingUnownedWakeEvents(owner.workspaceId, target)).toBe(true);
        expect(published).toEqual([]);
        expect(indexed).toEqual([]);

        await services.commandPipeline.run(write, owner, false, context);
        const wakes = await waiter;
        expect(wakes.length).toBeGreaterThan(0);
        expect(await kernel.object.hasPendingUnownedWakeEvents(owner.workspaceId, target)).toBe(false);
        expect(published.sort()).toEqual(["entity.changed:false", "wake.enqueued:false"]);
        expect(indexed).toEqual([`${document.id}:false`]);
      } finally {
        unsubscribe();
        semanticSearch.scheduleIndexDocument = realSchedule;
      }
    });
  }

  test("execution-context helpers preserve optional fields and map transports accurately", () => {
    expect(toCommandTransport("rest")).toBe("rest");
    expect(toCommandTransport("mcp")).toBe("mcp");
    expect(toCommandTransport("system")).toBe("system");

    const queue = createPostCommitQueue();
    const sink: { recorded?: boolean } = {};
    const batchId = asAuditBatchId("bat_exec_ctx_1");
    const bridgeContext = { host: "codex" as const, sessionId: "sess_1", workspacePath: "/repo" };
    const full = createExecutionContext({
      transport: "rest",
      batchId,
      executionMode: "autonomous",
      suppressAudit: false,
      suppressSse: true,
      auditSink: sink,
      bridgeContext,
      commandTransport: "sync",
      postCommit: queue,
    });
    expect(full).toEqual({
      transport: "rest",
      batchId,
      executionMode: "autonomous",
      suppressAudit: false,
      suppressSse: true,
      auditSink: sink,
      bridgeContext,
      commandTransport: "sync",
      postCommit: queue,
    });

    const minimal = createExecutionContext({ transport: "system" });
    expect("batchId" in minimal).toBe(false);
    expect("executionMode" in minimal).toBe(false);
    expect("commandTransport" in minimal).toBe(false);
    expect("postCommit" in minimal).toBe(false);

    expect(withSuppressedAudit()).toEqual({ transport: "system", suppressAudit: true });
    expect(withSuppressedAudit(full)).toEqual({
      transport: "rest",
      batchId,
      executionMode: "autonomous",
      bridgeContext,
      commandTransport: "sync",
      postCommit: queue,
      suppressAudit: true,
      suppressSse: true,
    });
    expect(withSuppressedAudit(full, { suppressSse: false }).suppressSse).toBe(false);
    expect("suppressSse" in withSuppressedAudit(minimal)).toBe(false);
  });

  test("PostCommitQueue tracks emptiness per bucket and merges sync poke metadata without losing space IDs", async () => {
    const { instance } = await createTestApp({ inMemory: true });
    const owner = makeOwnerPrincipal();
    const docId = asDocumentId("doc_post_commit_1");
    const spcA = asSpaceId(DEFAULT_SPACE_IDS.research);
    const spcB = asSpaceId(DEFAULT_SPACE_IDS.inbox);

    const pokeOnly = createPostCommitQueue();
    pokeOnly.enqueueSyncPoke({
      workspaceId: owner.workspaceId,
      reason: "sync_push",
      actorType: "human",
      spaceId: spcA,
    });
    // Coalescing a poke with affectedSpaceIds onto one without must adopt the new array.
    pokeOnly.enqueueSyncPoke({
      workspaceId: owner.workspaceId,
      reason: "sync_push",
      affectedSpaceIds: [spcA],
    });
    // Coalescing a poke without affectedSpaceIds must retain existing affectedSpaceIds.
    pokeOnly.enqueueSyncPoke({
      workspaceId: owner.workspaceId,
      reason: "sync_push",
    });
    // Coalescing a third poke unions space IDs without duplicates.
    pokeOnly.enqueueSyncPoke({
      workspaceId: owner.workspaceId,
      reason: "sync_push",
      affectedSpaceIds: [spcA, spcB],
    });
    expect(pokeOnly.isEmpty()).toBe(false);

    const published: PublishableInkadeEvent[] = [];
    await pokeOnly.flush(flushDeps(instance.kernel.syncAudit, (evt) => published.push(evt)));
    expect(pokeOnly.isEmpty()).toBe(true);
    expect(published).toHaveLength(1);
    expect(published[0]).toMatchObject({
      type: "sync.poke",
      spaceId: spcA,
      actorType: "human",
      payload: { reason: "sync_push", affectedSpaceIds: [spcA, spcB] },
    });

    const sseOnly = createPostCommitQueue();
    sseOnly.enqueueSse(() => undefined);
    expect(sseOnly.isEmpty()).toBe(false);
    const docOnly = createPostCommitQueue();
    docOnly.enqueueDocumentIndex(owner.workspaceId, docId);
    expect(docOnly.isEmpty()).toBe(false);
    const wakeOnly = createPostCommitQueue();
    wakeOnly.enqueueWake(() => undefined);
    expect(wakeOnly.isEmpty()).toBe(false);
    const cleanupOnly = createPostCommitQueue();
    cleanupOnly.enqueueCleanup("c", () => undefined);
    expect(cleanupOnly.isEmpty()).toBe(false);
  });
});
