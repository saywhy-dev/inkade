import { describe, expect, spyOn, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  INKADE_MCP_TOOL_NAMES,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  InkadeError,
  type InkadeEvent,
  type InkadeMcpToolName,
  type InkadeToolArgsMap,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createCommandPipeline } from "../application/command-pipeline.ts";
import { createExecutionContext, type AuditSink, type ExecutionContext } from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import { AuditService } from "../services/audit-service.ts";
import { fixtureRegistry } from "../test/command-pipeline-fixture.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import { createAdeWakeHandlers, createPollWakeEventsSplitHandler, type PreparedMcpPollWakeEvents } from "./handlers/ade-wake.ts";
import {
  createClipUrlSplitHandler,
  createUpsertDocumentSplitHandler,
  type PreparedMcpClipUrl,
  type PreparedMcpUpsertDocument,
} from "./handlers/docs-packs.ts";
import {
  createMcpToolCommand,
  resolveMcpToolWritePlan,
  withMcpSyncMutationFlag,
} from "./handlers/tool-command.ts";

registerAutoCleanup();

/** Writes whose bookkeeping never appends sync-tracked rows, so no `sync.poke` is emitted. */
const NON_SYNC_WRITING_TOOLS: readonly InkadeMcpToolName[] = [
  "poll_wake_events",
];

/** Handlers that await network I/O or off-thread large-doc parsing and must stay out of `kernel.withTx`. */
const LOCK_FREE_TOOLS: readonly InkadeMcpToolName[] = [
  "clip_url",
  "patch_document_section",
  "poll_wake_events",
  "upsert_document",
];

/** Read-only subactions of multi-action tools: audited as writes, executed as reads. */
const READ_ONLY_SUBACTIONS: readonly {
  readonly tool: InkadeMcpToolName;
  readonly action: string;
}[] = [
  { tool: "manage_task", action: "get" },
  { tool: "manage_project", action: "get" },
  { tool: "manage_comment", action: "list" },
  { tool: "manage_entity_link", action: "list" },
];

function baseMutating(tool: InkadeMcpToolName): boolean {
  return INKADE_TOOL_DEFINITIONS_BY_NAME[tool].mutating;
}

describe("MCP write-plan classification", () => {
  test("routes every mutating invocation through CommandPipeline and pokes only for sync-tracked writes", () => {
    for (const tool of INKADE_MCP_TOOL_NAMES) {
      const plan = resolveMcpToolWritePlan(tool, {}, baseMutating(tool));
      // With no `action` argument there is no read-only subaction to exclude.
      expect({ tool, throughPipeline: plan.throughPipeline, throughPipelineInvariant: plan.mutating })
        .toEqual({ tool, throughPipeline: plan.mutating, throughPipelineInvariant: plan.mutating });
      expect({ tool, mutatesSync: plan.mutatesSync }).toEqual({
        tool,
        // `mutatesSync` is what turns a committed write into a `sync.poke`.
        mutatesSync: plan.mutating && !NON_SYNC_WRITING_TOOLS.includes(tool),
      });
    }
  });

  test("keeps the two lock-free handlers out of the write transaction", () => {
    for (const tool of INKADE_MCP_TOOL_NAMES) {
      const plan = resolveMcpToolWritePlan(tool, {}, baseMutating(tool));
      expect({ tool, lockFreeHandler: plan.lockFreeHandler }).toEqual({
        tool,
        lockFreeHandler: LOCK_FREE_TOOLS.includes(tool),
      });
    }
  });

  test("keeps read-only subactions on the audited read path without a poke", () => {
    for (const { tool, action } of READ_ONLY_SUBACTIONS) {
      const plan = resolveMcpToolWritePlan(tool, { action }, baseMutating(tool));
      expect({ tool, action, throughPipeline: plan.throughPipeline }).toEqual({
        tool,
        action,
        throughPipeline: false,
      });
      // Audit/telemetry still report the tool as mutating: that contract predates the cutover.
      expect({ tool, action, mutating: plan.mutating }).toEqual({
        tool,
        action,
        mutating: true,
      });
      expect({ tool, action, mutatesSync: plan.mutatesSync }).toEqual({
        tool,
        action,
        mutatesSync: false,
      });
    }
  });

  test("dynamic mutating tools flip the write path with their control flags", () => {
    expect(resolveMcpToolWritePlan("get_thread_binding", {}, false)).toMatchObject({
      throughPipeline: false,
      mutating: false,
      mutatesSync: false,
    });
    expect(
      resolveMcpToolWritePlan("manage_thread_binding", { action: "consume_steering" }, true),
    ).toMatchObject({ throughPipeline: true, mutating: true, mutatesSync: true });

    expect(
      resolveMcpToolWritePlan("poll_wake_events", { markDelivered: false }, false),
    ).toMatchObject({ throughPipeline: false, mutating: false, mutatesSync: false });
    expect(resolveMcpToolWritePlan("poll_wake_events", {}, false)).toMatchObject({
      throughPipeline: true,
      mutating: true,
      mutatesSync: false,
      lockFreeHandler: true,
    });
  });

  test("write-path write subactions of multi-action tools still poke", () => {
    for (const { tool } of READ_ONLY_SUBACTIONS) {
      const plan = resolveMcpToolWritePlan(tool, { action: "create" }, baseMutating(tool));
      expect({ tool, throughPipeline: plan.throughPipeline, mutatesSync: plan.mutatesSync }).toEqual({
        tool,
        throughPipeline: true,
        mutatesSync: true,
      });
    }
  });
});

describe("MCP lock-free prepare/commit split hands pipeline context and commits audit atomically", () => {
  const fixtures = fixtureRegistry();

  test("split commands run prepare outside tx and commit inside tx with shared sink and queue", async () => {
    for (const tool of LOCK_FREE_TOOLS) {
      const f = await fixtures.next();
      const sink: AuditSink = {};
      const execCtx = createExecutionContext({ transport: "mcp", auditSink: sink });
      const phases: Array<{ readonly phase: "prepare" | "commit"; readonly inTx: boolean; readonly ctx: ExecutionContext }> = [];
      const cleaned: string[] = [];
      const command = createMcpToolCommand<{ readonly url: string }, { readonly token: string }>({
        toolName: tool,
        plan: resolveMcpToolWritePlan(tool, {}, baseMutating(tool)),
        auditTarget: { spaceId: null, documentId: null, artifactId: null },
        invoke: () => Promise.reject(new Error("invoke must not run when split is provided")),
        split: {
          prepare: (_input, prepareCtx) => {
            phases.push({ phase: "prepare", inTx: f.sqlite.inTransaction, ctx: prepareCtx });
            return { token: `prepared:${tool}` };
          },
          commit: (_input, prepared, commitCtx) => {
            phases.push({ phase: "commit", inTx: f.sqlite.inTransaction, ctx: commitCtx });
            commitCtx.postCommit?.enqueueCleanup("handler-effect", () => {
              cleaned.push(prepared.token);
            });
            return Promise.resolve({ tool, token: prepared.token });
          },
        },
      });

      const result = await f.pipeline.run(command, f.principal, { url: "https://example.com/a" }, execCtx);

      expect(result).toEqual({ tool, token: `prepared:${tool}` });
      expect(phases.map((p) => ({ phase: p.phase, inTx: p.inTx }))).toEqual([
        { phase: "prepare", inTx: false },
        { phase: "commit", inTx: true },
      ]);
      expect(execCtx.postCommit).toBeUndefined();
      expect(phases[0]?.ctx.postCommit).toBeDefined();
      expect(phases[1]?.ctx.postCommit).toBe(phases[0]?.ctx.postCommit);
      expect(phases[1]?.ctx.commandTransport).toBe("mcp");
      expect(phases[0]?.ctx.auditSink).toBe(sink);
      expect(phases[1]?.ctx.auditSink).toBe(sink);
      expect(cleaned).toEqual([`prepared:${tool}`]);
    }
  });

  test("a nested lock-free split handler hands effects to its caller without draining the batch", async () => {
    const f = await fixtures.next();
    const queue = createPostCommitQueue();
    const execCtx = createExecutionContext({
      transport: "mcp",
      commandTransport: "mcp",
      postCommit: queue,
    });
    const commitCtxs: ExecutionContext[] = [];
    const command = createMcpToolCommand<{ readonly url: string }, { readonly ok: boolean }>({
      toolName: "clip_url",
      plan: resolveMcpToolWritePlan("clip_url", {}, baseMutating("clip_url")),
      auditTarget: { spaceId: null, documentId: null, artifactId: null },
      invoke: () => Promise.reject(new Error("invoke must not run when split is provided")),
      split: {
        prepare: () => ({ ok: true }),
        commit: (_input, prepared, commitCtx) => {
          commitCtxs.push(commitCtx);
          commitCtx.postCommit?.enqueueCleanup("test.mcp", () => undefined);
          return Promise.resolve({ ok: prepared.ok });
        },
      },
    });

    await f.pipeline.run(command, f.principal, { url: "https://example.com/b" }, execCtx);

    expect(commitCtxs[0]?.postCommit).not.toBe(queue);
    expect(queue.pendingCounts().cleanups).toBe(1);
    expect(commitCtxs[0]?.commandTransport).toBe("mcp");
  });

  test("a non-lock-free handler stays on the commit path with the pipeline context", async () => {
    const f = await fixtures.next();
    const execCtx = createExecutionContext({ transport: "mcp" });
    const handlerCtxs: ExecutionContext[] = [];
    const command = createMcpToolCommand<{ readonly title: string }>({
      toolName: "manage_task",
      plan: resolveMcpToolWritePlan("manage_task", { action: "create" }, baseMutating("manage_task")),
      auditTarget: { spaceId: null, documentId: null, artifactId: null },
      invoke: (_input, handlerCtx) => {
        handlerCtxs.push(handlerCtx);
        return Promise.resolve({ ok: true });
      },
    });

    await f.pipeline.run(command, f.principal, { title: "commit path" }, execCtx);

    expect(handlerCtxs).toHaveLength(1);
    expect(handlerCtxs[0]?.postCommit).toBeDefined();
    expect(handlerCtxs[0]?.commandTransport).toBe("mcp");
  });

  test("withMcpSyncMutationFlag suppresses sync.poke when a dynamic write made zero changelog rows", async () => {
    const f = await fixtures.next();
    const execCtx = createExecutionContext({ transport: "mcp" });
    const command = createMcpToolCommand<{ readonly action: "consume_steering"; readonly bindingId: string }>({
      toolName: "manage_thread_binding",
      plan: resolveMcpToolWritePlan("manage_thread_binding", { action: "consume_steering" }, true),
      auditTarget: { spaceId: null, documentId: null, artifactId: null },
      invoke: () => Promise.resolve(withMcpSyncMutationFlag({ binding: { id: "tb_empty" } }, false)),
    });

    const result = await f.pipeline.run(
      command,
      f.principal,
      { action: "consume_steering", bindingId: "tb_empty" },
      execCtx,
    );

    expect(result).toEqual({ binding: { id: "tb_empty" } });
    expect(Object.keys(result)).toEqual(["binding"]);
    expect(f.published.filter((e) => e.type === "sync.poke")).toHaveLength(0);
  });

  test("MCP clip_url prepares lock-free with zero DB writes and commits outside the write tx with audit", async () => {
    const harness = await createTestApp({ prefix: "inkade-mcp-clip-split-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const initialDocsTotal = (await services.document.listDocumentsPage(owner, { limit: 10 })).total;
    const prepareSpy = spyOn(services.clipper, "prepareClipIngest").mockImplementation(() => {
      expect(kernel.tx.isInTransaction()).toBe(false);
      return Promise.resolve({
        targetSpaceId: DEFAULT_SPACE_IDS.research,
        tags: ["clipped"],
        trustTier: "external_clip",
        title: "Prepared Clip Title",
        markdown: "# Prepared Clip",
        finalUrl: "https://example.com/prepared-clip",
        sourceMeta: { extractor: "test" },
        snapshotBytes: undefined,
        images: [],
        coverImageUrl: undefined,
      });
    });
    const commitSpy = spyOn(services.clipper, "commitClipIngest");
    const split = createClipUrlSplitHandler({ services, kernel, activeToolsets: [] });
    const args: InkadeToolArgsMap["clip_url"] = {
      url: "https://example.com/prepared-clip",
      spaceId: DEFAULT_SPACE_IDS.research,
      tags: ["clipped"],
      mirrorImages: false,
      saveHtmlSnapshot: false,
    };

    try {
      const okSink: AuditSink = {};
      await services.commandPipeline.run(
        createMcpToolCommand<InkadeToolArgsMap["clip_url"], PreparedMcpClipUrl>({
          toolName: "clip_url",
          plan: resolveMcpToolWritePlan("clip_url", args, baseMutating("clip_url")),
          auditTarget: { spaceId: DEFAULT_SPACE_IDS.research, documentId: null, artifactId: null },
          invoke: () => Promise.reject(new Error("invoke must not run")),
          openTx: false,
          split: {
            prepare: (input, ctx) => split.prepare(owner, input, ctx),
            commit: (input, prepared, ctx) => {
              expect(kernel.tx.isInTransaction()).toBe(false);
              return split.commit(owner, input, prepared, ctx);
            },
          },
        }),
        owner,
        args,
        createExecutionContext({ transport: "mcp", commandTransport: "mcp", auditSink: okSink }),
        { action: "clip_url" },
      );
      expect(prepareSpy).toHaveBeenCalledTimes(1);
      expect(commitSpy).toHaveBeenCalledTimes(1);
      const docs = await services.document.listDocumentsPage(owner, { limit: 10 });
      expect(docs.total).toBe(initialDocsTotal + 1);
      const clippedDoc = docs.documents.find((d) => d.title === "Prepared Clip Title");
      expect(clippedDoc).toBeDefined();
      const logs = (await kernel.syncAudit.listAuditLogs(owner.workspaceId, { limit: 20 })).filter(
        (row) => row.action === "clip_url",
      );
      expect(logs).toHaveLength(1);
      expect(logs[0]?.decision).toBe("allowed");
      expect(logs[0]?.documentId).toBe(clippedDoc?.id ?? null);
      expect(okSink.recorded).toBe(true);
    } finally {
      prepareSpy.mockRestore();
      commitSpy.mockRestore();
    }
  });

  test("MCP clip_url prepare does zero DB/disk writes and failed commit synchronously cleans staged snapshot and image", async () => {
    const pageUrl = "https://mcp-real-clip.example/post";
    const imageUrl = "https://mcp-real-clip.example/hero.png";
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00]);
    const harness = await createTestApp({
      prefix: "inkade-mcp-clip-real-",
      inMemory: true,
      clipperResolveDns: () => Promise.resolve(["93.184.216.34"]),
      clipperFetch: (input: string | URL | Request) => {
        const url =
          typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url === pageUrl) {
          return Promise.resolve(
            new Response(
              `<!doctype html><html><head><title>Real MCP Clip</title></head><body><p>Body paragraph long enough to skip the Tier-2 fallback entirely.</p><img src="${imageUrl}" alt="hero" /></body></html>`,
              { status: 200, headers: { "content-type": "text/html; charset=utf-8" } },
            ),
          );
        }
        if (url === imageUrl) {
          return Promise.resolve(
            new Response(pngBytes, { status: 200, headers: { "content-type": "image/png" } }),
          );
        }
        return Promise.resolve(new Response("Not Found", { status: 404 }));
      },
    });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const attachmentsRoot = join(harness.dataDir, "attachments");
    const countFiles = (): number =>
      existsSync(attachmentsRoot)
        ? readdirSync(attachmentsRoot, { withFileTypes: true, recursive: true }).filter((entry) =>
            entry.isFile(),
          ).length
        : 0;
    const split = createClipUrlSplitHandler({ services, kernel, activeToolsets: [] });
    const args: InkadeToolArgsMap["clip_url"] = {
      url: pageUrl,
      spaceId: DEFAULT_SPACE_IDS.research,
      tags: [],
      mirrorImages: true,
      saveHtmlSnapshot: true,
    };
    const documentsBefore = (await services.document.listDocuments(owner)).length;

    const prepared = await split.prepare(
      owner,
      args,
      createExecutionContext({ transport: "mcp" }),
    );
    expect(prepared.prepared.snapshotBytes).toBeInstanceOf(Uint8Array);
    expect(prepared.prepared.images).toHaveLength(1);
    expect(await kernel.blob.listAttachments(owner.workspaceId)).toHaveLength(0);
    expect(countFiles()).toBe(0);
    expect((await services.document.listDocuments(owner)).length).toBe(documentsBefore);

    const origUpdate = services.document.updateDocument.bind(services.document);
    services.document.updateDocument = () =>
      Promise.reject(new InkadeError("CONFLICT", "mcp clip commit boom"));
    let thrown: unknown;
    try {
      await services.commandPipeline.run(
        createMcpToolCommand<InkadeToolArgsMap["clip_url"], PreparedMcpClipUrl>({
          toolName: "clip_url",
          plan: resolveMcpToolWritePlan("clip_url", args, baseMutating("clip_url")),
          auditTarget: { spaceId: DEFAULT_SPACE_IDS.research, documentId: null, artifactId: null },
          invoke: () => Promise.reject(new Error("invoke must not run")),
          openTx: false,
          split: {
            prepare: (input, ctx) => split.prepare(owner, input, ctx),
            commit: (input, preparedClip, ctx) => {
              expect(kernel.tx.isInTransaction()).toBe(false);
              return split.commit(owner, input, preparedClip, ctx);
            },
          },
        }),
        owner,
        args,
        createExecutionContext({ transport: "mcp", commandTransport: "mcp", auditSink: {} }),
        { action: "clip_url" },
      );
    } catch (err) {
      thrown = err;
    } finally {
      services.document.updateDocument = origUpdate;
    }
    expect(thrown).toBeInstanceOf(InkadeError);
    expect(thrown instanceof Error ? thrown.message : "").toContain("mcp clip commit boom");

    // Synchronous cleanup: no drafts, no files, no pending intents, and no document.
    expect(await kernel.blob.listAttachments(owner.workspaceId)).toHaveLength(0);
    expect(countFiles()).toBe(0);
    expect(await kernel.blob.listPendingBlobUnlinks(owner.workspaceId)).toEqual([]);
    expect((await services.document.listDocuments(owner)).length).toBe(documentsBefore);
  });

  test("MCP poll_wake_events waits with zero DB writes in prepare and commits claim + audit atomically", async () => {
    const harness = await createTestApp({ prefix: "inkade-mcp-wake-split-", inMemory: true });
    const { kernel, services, sseHub, sqlite } = harness.instance;
    const owner = makeOwnerPrincipal();
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "MCP wake split doc",
      contentMarkdown: "body",
    });
    const staleWake = await services.wake.enqueueWake(owner, {
      target: { entityType: "document", entityId: doc.id },
      reason: "task_delegated",
      summary: "stale wake",
      messageText: "stale",
    });
    expect(staleWake).not.toBeNull();
    sqlite
      .query("UPDATE thread_wake_events SET created_at = ? WHERE id = ?")
      .run(new Date(Date.now() - 8 * 24 * 60 * 60 * 1_000).toISOString(), staleWake!.id);
    const freshWake = await services.wake.enqueueWake(owner, {
      target: { entityType: "document", entityId: doc.id },
      reason: "task_delegated",
      summary: "fresh wake",
      messageText: "fresh",
    });
    expect(freshWake).not.toBeNull();

    const expireSpy = spyOn(kernel.object, "expireStalePendingWakeEvents");
    const claimSpy = spyOn(kernel.object, "claimPendingWakeEvents");
    const split = createPollWakeEventsSplitHandler({ services, kernel, activeToolsets: [] });
    const args: InkadeToolArgsMap["poll_wake_events"] = {
      timeoutMs: 200,
      limit: 10,
      markDelivered: true,
    };

    try {
      // 1) In-tx audit failure rolls back stale expiration, wake claim, and audit row
      const failingAudit = new AuditService(kernel);
      failingAudit.recordPrincipalEvent = () => Promise.reject(new Error("wake audit boom"));
      const failingPipeline = createCommandPipeline({ kernel, sseHub, auditService: failingAudit });
      const failingSink: AuditSink = {};
      const wakeErr = await failingPipeline
        .run(
          createMcpToolCommand<InkadeToolArgsMap["poll_wake_events"], PreparedMcpPollWakeEvents>({
            toolName: "poll_wake_events",
            plan: resolveMcpToolWritePlan("poll_wake_events", args, baseMutating("poll_wake_events")),
            auditTarget: { spaceId: null, documentId: null, artifactId: null },
            invoke: () => Promise.reject(new Error("invoke must not run")),
            split: {
              prepare: async (input, ctx) => {
                expect(kernel.tx.isInTransaction()).toBe(false);
                const prepared = await split.prepare(owner, input, ctx);
                expect(expireSpy).toHaveBeenCalledTimes(0);
                expect(claimSpy).toHaveBeenCalledTimes(0);
                return prepared;
              },
              commit: (input, prepared, ctx) => {
                expect(kernel.tx.isInTransaction()).toBe(true);
                return split.commit(owner, input, prepared, ctx);
              },
            },
          }),
          owner,
          args,
          createExecutionContext({ transport: "mcp", commandTransport: "mcp", auditSink: failingSink }),
          { action: "poll_wake_events" },
        )
        .then(
          () => {
            throw new Error("Expected poll_wake_events audit failure to reject");
          },
          (err: unknown) => err,
        );
      expect(wakeErr instanceof Error ? wakeErr.message : String(wakeErr)).toContain("wake audit boom");
      expect(expireSpy).toHaveBeenCalledTimes(1);
      expect(claimSpy).toHaveBeenCalledTimes(1);
      expect(failingSink.recorded).toBe(true);
      expect((await kernel.object.getWakeEventById(owner.workspaceId, staleWake!.id))?.deliveryStatus).toBe("pending");
      expect((await kernel.object.getWakeEventById(owner.workspaceId, freshWake!.id))?.deliveryStatus).toBe("pending");
      expect(
        (await kernel.syncAudit.listAuditLogs(owner.workspaceId, { limit: 20 })).filter(
          (row) => row.action === "poll_wake_events",
        ),
      ).toHaveLength(0);

      // 2) Normal commit expires stale, claims fresh wake, and records allowed audit row atomically
      expireSpy.mockClear();
      claimSpy.mockClear();
      const okSink: AuditSink = {};
      const result = await services.commandPipeline.run(
        createMcpToolCommand<InkadeToolArgsMap["poll_wake_events"], PreparedMcpPollWakeEvents>({
          toolName: "poll_wake_events",
          plan: resolveMcpToolWritePlan("poll_wake_events", args, baseMutating("poll_wake_events")),
          auditTarget: { spaceId: null, documentId: null, artifactId: null },
          invoke: () => Promise.reject(new Error("invoke must not run")),
          split: {
            prepare: async (input, ctx) => {
              expect(kernel.tx.isInTransaction()).toBe(false);
              const prepared = await split.prepare(owner, input, ctx);
              expect(expireSpy).toHaveBeenCalledTimes(0);
              expect(claimSpy).toHaveBeenCalledTimes(0);
              return prepared;
            },
            commit: (input, prepared, ctx) => {
              expect(kernel.tx.isInTransaction()).toBe(true);
              return split.commit(owner, input, prepared, ctx);
            },
          },
        }),
        owner,
        args,
        createExecutionContext({ transport: "mcp", commandTransport: "mcp", auditSink: okSink }),
        { action: "poll_wake_events" },
      );
      expect((result.wakes as Array<{ id: string }>).map((w) => w.id)).toEqual([freshWake!.id]);
      expect((await kernel.object.getWakeEventById(owner.workspaceId, staleWake!.id))?.deliveryStatus).not.toBe("pending");
      expect((await kernel.object.getWakeEventById(owner.workspaceId, freshWake!.id))?.deliveryStatus).toBe("delivered");
      const wakeLogs = (await kernel.syncAudit.listAuditLogs(owner.workspaceId, { limit: 20 })).filter(
        (row) => row.action === "poll_wake_events",
      );
      expect(wakeLogs).toHaveLength(1);
      expect(wakeLogs[0]?.decision).toBe("allowed");
      expect(okSink.recorded).toBe(true);
    } finally {
      expireSpy.mockRestore();
      claimSpy.mockRestore();
    }
  });

  test("MCP manage_thread_binding(consume_steering) suppresses sync.poke on empty queue and emits entity.changed outside tx", async () => {
    const harness = await createTestApp({ prefix: "inkade-mcp-binding-poke-", inMemory: true });
    const { kernel, services, sseHub } = harness.instance;
    const owner = makeOwnerPrincipal();
    const doc = await services.document.createDocument(owner, {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "MCP steering poke doc",
      contentMarkdown: "body",
    });
    const binding = await services.threadBinding.upsertBinding(owner, {
      target: { entityType: "document", entityId: doc.id },
      adeKind: "codex",
      externalThreadId: "thr_mcp_poke_1",
      title: "MCP poke test thread",
      status: "running",
      unreadResult: false,
    });

    const handlers = createAdeWakeHandlers({ services, kernel, activeToolsets: [] });
    const events: Array<{ readonly event: InkadeEvent; readonly inTx: boolean }> = [];
    sseHub.onPublish((event) => {
      events.push({ event, inTx: kernel.tx.isInTransaction() });
    });

    const flushPokes = async (): Promise<void> => {
      for (let i = 0; i < 20; i += 1) {
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
    };

    const runMcpConsume = async () => {
      const execCtx = createExecutionContext({ transport: "mcp", commandTransport: "mcp" });
      const args = { action: "consume_steering" as const, bindingId: binding.id };
      const command = createMcpToolCommand<typeof args>({
        toolName: "manage_thread_binding",
        plan: resolveMcpToolWritePlan("manage_thread_binding", args, true),
        auditTarget: { spaceId: doc.spaceId, documentId: doc.id, artifactId: null },
        invoke: (input, ctx) => handlers.manage_thread_binding(owner, input, ctx),
      });
      return services.commandPipeline.run(command, owner, args, execCtx);
    };

    // Empty consume_steering -> 0 sync.poke, 0 entity.changed, no internal keys leaked
    const emptyResult = await runMcpConsume();
    expect(Object.keys(emptyResult)).toEqual(["binding"]);
    await flushPokes();
    expect(events.filter((e) => e.event.type === "sync.poke")).toHaveLength(0);
    expect(events.filter((e) => e.event.type === "entity.changed")).toHaveLength(0);

    // Steering queued -> consume_steering emits 1 sync.poke and entity.changed strictly outside tx
    await services.threadBinding.steerBinding(owner, binding.id, {
      text: "Check post-commit SSE",
      mode: "queued",
    });
    events.length = 0;

    const consumedResult = await runMcpConsume();
    expect(Object.keys(consumedResult)).toEqual(["binding"]);
    await flushPokes();
    const pokes = events.filter((e) => e.event.type === "sync.poke");
    const entityChanged = events.filter((e) => e.event.type === "entity.changed");
    expect(pokes).toHaveLength(1);
    expect(entityChanged).toHaveLength(1);
    expect(entityChanged[0]?.inTx).toBe(false);
    expect(pokes[0]?.inTx).toBe(false);
  });

  test("MCP upsert_document prepares large Markdown outside tx and commits doc + audit atomically", async () => {
    const harness = await createTestApp({ prefix: "inkade-mcp-upsert-split-", inMemory: true });
    const { kernel, services } = harness.instance;
    const owner = makeOwnerPrincipal();
    const parseSpy = spyOn(services.computeJobRunner, "parseDocument");
    const split = createUpsertDocumentSplitHandler({ services, kernel, activeToolsets: [] });
    const args: InkadeToolArgsMap["upsert_document"] = {
      spaceId: DEFAULT_SPACE_IDS.research,
      kind: "article",
      title: "MCP Lock-Free Upsert",
      contentMarkdown: "# Heading\n\nBody text #alpha",
      tags: ["alpha"],
      returnContent: false,
      pinned: false,
      syncBacklinks: false,
    };
    try {
      const okSink: AuditSink = {};
      const result = await services.commandPipeline.run(
        createMcpToolCommand<InkadeToolArgsMap["upsert_document"], PreparedMcpUpsertDocument>({
          toolName: "upsert_document",
          plan: resolveMcpToolWritePlan("upsert_document", args, baseMutating("upsert_document")),
          auditTarget: { spaceId: DEFAULT_SPACE_IDS.research, documentId: null, artifactId: null },
          invoke: () => Promise.reject(new Error("invoke must not run")),
          split: {
            prepare: (input, ctx) => {
              expect(kernel.tx.isInTransaction()).toBe(false);
              return split.prepare(owner, input, ctx);
            },
            commit: (input, prepared, ctx) => {
              expect(kernel.tx.isInTransaction()).toBe(true);
              return split.commit(owner, input, prepared, ctx);
            },
          },
        }),
        owner,
        args,
        createExecutionContext({ transport: "mcp", commandTransport: "mcp", auditSink: okSink }),
        { action: "upsert_document" },
      );
      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(result.action).toBe("created");
      expect(okSink.recorded).toBe(true);
    } finally {
      parseSpy.mockRestore();
    }
  });
});
