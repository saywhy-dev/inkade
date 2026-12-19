import { describe, expect, test } from "bun:test";
import {
  INKADE_MCP_TOOL_NAMES,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  type InkadeEvent,
  type InkadeMcpToolName,
} from "@inkade/core";
import { DEFAULT_SPACE_IDS } from "@inkade/db";
import { createExecutionContext, type AuditSink, type ExecutionContext } from "../application/execution-context.ts";
import { createPostCommitQueue } from "../application/post-commit.ts";
import { fixtureRegistry } from "../test/command-pipeline-fixture.ts";
import {
  createTestApp,
  makeOwnerPrincipal,
  registerAutoCleanup,
} from "../test/harness.ts";
import { createAdeWakeHandlers } from "./handlers/ade-wake.ts";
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

/** Handlers that await network I/O (SSRF fetch, long poll) and must stay out of `kernel.withTx`. */
const LOCK_FREE_TOOLS: readonly InkadeMcpToolName[] = ["clip_url", "poll_wake_events"];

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
      resolveMcpToolWritePlan("get_thread_binding", { consumeSteering: true }, false),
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

describe("MCP lock-free prepare hands the pipeline context to the handler", () => {
  const fixtures = fixtureRegistry();

  test("LOCK_FREE_HANDLER_TOOLS keep the boundary post-commit queue, the ingress and the shared sink", async () => {
    for (const tool of LOCK_FREE_TOOLS) {
      const f = await fixtures.next();
      const sink: AuditSink = {};
      const execCtx = createExecutionContext({ transport: "mcp", auditSink: sink });
      const handlerCtxs: ExecutionContext[] = [];
      const cleaned: string[] = [];
      const command = createMcpToolCommand<{ readonly url: string }>({
        toolName: tool,
        plan: resolveMcpToolWritePlan(tool, {}, baseMutating(tool)),
        auditTarget: { spaceId: null, documentId: null, artifactId: null },
        invoke: (_input, handlerCtx) => {
          handlerCtxs.push(handlerCtx);
          handlerCtx.postCommit?.enqueueCleanup("handler-effect", () => {
            cleaned.push(tool);
          });
          return Promise.resolve({ tool });
        },
        // Mirrors `mcp/server.ts`: `runAudited` closes over the pre-pipeline execution context.
        runAudited: async (execute) => await execute(execCtx),
      });

      const result = await f.pipeline.run(command, f.principal, { url: "https://example.com/a" }, execCtx);

      expect(result).toEqual({ tool });
      expect(handlerCtxs).toHaveLength(1);
      const handlerCtx = handlerCtxs[0];
      // The handler writes into the pipeline's own boundary queue (the caller's ctx has none), and
      // that queue is live: its cleanup flushes exactly once the command commits.
      expect(execCtx.postCommit).toBeUndefined();
      expect(handlerCtx?.postCommit).toBeDefined();
      expect(handlerCtx?.commandTransport).toBe("mcp");
      // Same sink object as `runAudited`: `sink.recorded` propagates, so no double audit row.
      expect(handlerCtx?.auditSink).toBe(sink);
      expect(cleaned).toEqual([tool]);
    }
  });

  test("a nested lock-free handler hands effects to its caller without draining the batch", async () => {
    const f = await fixtures.next();
    const queue = createPostCommitQueue();
    const execCtx = createExecutionContext({
      transport: "mcp",
      commandTransport: "mcp",
      postCommit: queue,
    });
    const handlerCtxs: ExecutionContext[] = [];
    const command = createMcpToolCommand<{ readonly url: string }>({
      toolName: "clip_url",
      plan: resolveMcpToolWritePlan("clip_url", {}, baseMutating("clip_url")),
      auditTarget: { spaceId: null, documentId: null, artifactId: null },
      invoke: (_input, handlerCtx) => {
        handlerCtxs.push(handlerCtx);
        handlerCtx.postCommit?.enqueueCleanup("test.mcp", () => undefined);
        return Promise.resolve({ ok: true });
      },
      runAudited: async (execute) => await execute(execCtx),
    });

    await f.pipeline.run(command, f.principal, { url: "https://example.com/b" }, execCtx);

    expect(handlerCtxs[0]?.postCommit).not.toBe(queue);
    expect(queue.pendingCounts().cleanups).toBe(1);
    expect(handlerCtxs[0]?.commandTransport).toBe("mcp");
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
      runAudited: async (execute) => await execute(execCtx),
    });

    await f.pipeline.run(command, f.principal, { title: "commit path" }, execCtx);

    expect(handlerCtxs).toHaveLength(1);
    expect(handlerCtxs[0]?.postCommit).toBeDefined();
    expect(handlerCtxs[0]?.commandTransport).toBe("mcp");
  });

  test("withMcpSyncMutationFlag suppresses sync.poke when a dynamic write made zero changelog rows", async () => {
    const f = await fixtures.next();
    const execCtx = createExecutionContext({ transport: "mcp" });
    const command = createMcpToolCommand<{ readonly bindingId: string; readonly consumeSteering: boolean }>({
      toolName: "get_thread_binding",
      plan: resolveMcpToolWritePlan("get_thread_binding", { consumeSteering: true }, false),
      auditTarget: { spaceId: null, documentId: null, artifactId: null },
      invoke: () => Promise.resolve(withMcpSyncMutationFlag({ binding: { id: "tb_empty" } }, false)),
      runAudited: async (execute) => await execute(execCtx),
    });

    const result = await f.pipeline.run(
      command,
      f.principal,
      { bindingId: "tb_empty", consumeSteering: true },
      execCtx,
    );

    expect(result).toEqual({ binding: { id: "tb_empty" } });
    expect(Object.keys(result)).toEqual(["binding"]);
    expect(f.published.filter((e) => e.type === "sync.poke")).toHaveLength(0);
  });

  test("MCP get_thread_binding suppresses sync.poke on empty consumeSteering and emits entity.changed outside tx", async () => {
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

    const runMcpGet = async (consumeSteering: boolean) => {
      const execCtx = createExecutionContext({ transport: "mcp", commandTransport: "mcp" });
      const args = { bindingId: binding.id, consumeSteering };
      const command = createMcpToolCommand<typeof args>({
        toolName: "get_thread_binding",
        plan: resolveMcpToolWritePlan("get_thread_binding", args, false),
        auditTarget: { spaceId: doc.spaceId, documentId: doc.id, artifactId: null },
        invoke: (input, ctx) => handlers.get_thread_binding(owner, input, ctx),
        runAudited: async (execute) => await execute(execCtx),
      });
      return services.commandPipeline.run(command, owner, args, execCtx);
    };

    // Empty consumeSteering=true -> 0 sync.poke, 0 entity.changed, no internal keys leaked
    const emptyResult = await runMcpGet(true);
    expect(Object.keys(emptyResult)).toEqual(["binding"]);
    await flushPokes();
    expect(events.filter((e) => e.event.type === "sync.poke")).toHaveLength(0);
    expect(events.filter((e) => e.event.type === "entity.changed")).toHaveLength(0);

    // Steering queued -> consumeSteering=true emits 1 sync.poke and entity.changed strictly outside tx
    await services.threadBinding.steerBinding(owner, binding.id, {
      text: "Check post-commit SSE",
      mode: "queued",
    });
    events.length = 0;

    const consumedResult = await runMcpGet(true);
    expect(Object.keys(consumedResult)).toEqual(["binding"]);
    await flushPokes();
    const pokes = events.filter((e) => e.event.type === "sync.poke");
    const entityChanged = events.filter((e) => e.event.type === "entity.changed");
    expect(pokes).toHaveLength(1);
    expect(entityChanged).toHaveLength(1);
    expect(entityChanged[0]?.inTx).toBe(false);
    expect(pokes[0]?.inTx).toBe(false);
  });
});
