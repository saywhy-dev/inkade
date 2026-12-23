import { describe, expect, test } from "bun:test";
import { asAgentStepId, asSpaceId, asThreadBindingId } from "@inkade/core";
import { createExecutionContext } from "../../application/execution-context.ts";
import { makeOwnerPrincipal } from "../../test/harness.ts";
import { createAdeWakeHandlers, createPollWakeEventsSplitHandler } from "./ade-wake.ts";
import type { McpToolExecutionDeps } from "./types.ts";

describe("mcp/handlers/ade-wake unit boundaries", () => {
  test("createPollWakeEventsSplitHandler waits only when timeoutMs > 0", async () => {
    let waits = 0;
    const deps = {
      services: {
        wake: {
          waitForWakeCandidates: () => {
            waits += 1;
            return Promise.resolve();
          },
          pollWakeEvents: () => Promise.resolve([]),
        },
      },
    } as unknown as McpToolExecutionDeps;
    const split = createPollWakeEventsSplitHandler(deps);
    const principal = makeOwnerPrincipal();
    const ctx = createExecutionContext({ transport: "mcp" });

    await split.prepare(principal, {}, ctx);
    expect(waits).toBe(0);
    await split.prepare(principal, { timeoutMs: 0 }, ctx);
    expect(waits).toBe(0);
    await split.prepare(principal, { timeoutMs: 50 }, ctx);
    expect(waits).toBe(1);
  });

  test("get_thread_binding stays pure read-only while manage_thread_binding(consume_steering) consumes steering", async () => {
    const getOptions: Array<Record<string, unknown> | undefined> = [];
    const fakeBinding = {
      id: asThreadBindingId("bnd_1"),
      workspaceId: "ws_default",
      target: { entityType: "document", entityId: "doc_1" },
      spaceId: asSpaceId("spc_research"),
      adeKind: "codex",
      externalThreadId: "ext_1",
      status: "running",
      unreadResult: false,
      steeringQueue: [],
      createdAt: "2026-12-22T00:00:00.000Z",
      lastSyncedAt: "2026-12-22T00:00:00.000Z",
    };
    const deps = {
      services: {
        threadBinding: {
          getBinding: (
            _p: unknown,
            _id: string,
            options?: Record<string, unknown>,
          ) => {
            getOptions.push(options);
            return Promise.resolve({ binding: fakeBinding, mutatedSync: false });
          },
        },
      },
    } as unknown as McpToolExecutionDeps;
    const handlers = createAdeWakeHandlers(deps);
    const principal = makeOwnerPrincipal();
    const ctx = createExecutionContext({ transport: "mcp" });

    await handlers.get_thread_binding(principal, { bindingId: asThreadBindingId("bnd_1") }, ctx);
    await handlers.manage_thread_binding(
      principal,
      { action: "consume_steering", bindingId: asThreadBindingId("bnd_1") },
      ctx,
    );
    expect(getOptions[0]).toBeUndefined();
    expect(getOptions[1]).toEqual({ consumeSteering: true });
  });

  test("list_bound_threads, manage_thread_binding update, and request_human_decision forward only defined optional keys", async () => {
    const capturedListFilters: Array<Record<string, unknown>> = [];
    const capturedUpdates: Array<Record<string, unknown>> = [];
    const capturedDecisions: Array<Record<string, unknown>> = [];
    const fakeBinding = {
      id: asThreadBindingId("tbd_1"),
      workspaceId: "ws_default",
      target: { entityType: "document", entityId: "doc_1" },
      targetType: "document",
      targetId: "doc_1",
      spaceId: asSpaceId("spc_research"),
      adeKind: "cursor",
      externalThreadId: "ext_1",
      status: "queued",
      unreadResult: false,
      createdAt: "2026-12-22T00:00:00.000Z",
      updatedAt: "2026-12-22T00:00:00.000Z",
    };

    const deps = {
      services: {
        space: {
          listSpaces: () => Promise.resolve([{ id: asSpaceId("spc_research"), slug: "research", parentId: null }]),
        },
        threadBinding: {
          listBindings: (_p: unknown, filter: Record<string, unknown>) => {
            capturedListFilters.push(filter);
            return Promise.resolve([]);
          },
          updateBinding: (_p: unknown, _id: string, patch: Record<string, unknown>) => {
            capturedUpdates.push(patch);
            return Promise.resolve(fakeBinding);
          },
          requestHumanDecision: (_p: unknown, input: Record<string, unknown>) => {
            capturedDecisions.push(input);
            return Promise.resolve({
              binding: fakeBinding,
              comment: {
                id: "cmt_1",
                targetType: "document",
                targetId: "doc_1",
                spaceId: asSpaceId("spc_research"),
                anchorKind: "entity",
                authorType: "agent",
                bodyMarkdown: "Need approval",
                status: "open",
                createdAt: "2026-12-22T00:00:00.000Z",
                updatedAt: "2026-12-22T00:00:00.000Z",
              },
            });
          },
        },
      },
    } as unknown as McpToolExecutionDeps;

    const handlers = createAdeWakeHandlers(deps);
    const principal = makeOwnerPrincipal();
    const ctx = createExecutionContext({ transport: "mcp" });

    await handlers.list_bound_threads(principal, { responseFormat: "concise" }, ctx);
    await handlers.list_bound_threads(
      principal,
      {
        targetType: "document",
        targetId: "doc_1",
        status: "running",
        responseFormat: "concise",
      },
      ctx,
    );
    expect("targetId" in capturedListFilters[0]!).toBe(false);
    expect("status" in capturedListFilters[0]!).toBe(false);
    expect(capturedListFilters[1]).toEqual({
      targetType: "document",
      targetId: "doc_1",
      status: "running",
    });

    await handlers.manage_thread_binding(
      principal,
      { action: "update", bindingId: asThreadBindingId("tbd_1") },
      ctx,
    );
    await handlers.manage_thread_binding(
      principal,
      {
        action: "update",
        bindingId: asThreadBindingId("tbd_1"),
        title: "New Title",
        lastSummary: "Done",
        progressSteps: [{ id: asAgentStepId("stp_1"), label: "Step 1", status: "completed" }],
      },
      ctx,
    );
    expect(capturedUpdates[0]).toEqual({});
    expect(capturedUpdates[1]).toEqual({
      title: "New Title",
      lastSummary: "Done",
      progressSteps: [{ id: asAgentStepId("stp_1"), label: "Step 1", status: "completed" }],
    });

    await handlers.request_human_decision(
      principal,
      { question: "Proceed?", urgency: "normal" },
      ctx,
    );
    await handlers.request_human_decision(
      principal,
      {
        targetType: "document",
        targetId: "doc_1",
        question: "Proceed?",
        context: "Details",
        options: ["Yes", "No"],
        urgency: "high",
      },
      ctx,
    );
    expect("targetType" in capturedDecisions[0]!).toBe(false);
    expect(capturedDecisions[1]?.targetType).toBe("document");
    expect(capturedDecisions[1]?.context).toBe("Details");
    expect(capturedDecisions[1]?.options).toEqual(["Yes", "No"]);
  });
});
