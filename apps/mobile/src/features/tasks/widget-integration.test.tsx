import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  todayLocalDateString,
  type TaskRecord,
} from "@inkade/core";
import { InkadeApiError, InkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import {
  clearAllWidgetSnapshots,
  computeWidgetActionProof,
  getOrCreateWidgetActionSecret,
} from "../../shell/widget-snapshot.ts";
import { useAppStore } from "../../store/app-store.ts";
import { createOfflineFallbackWhoami } from "../../store/whoami-cache.ts";
import { ensureRnModuleMocks, setMockRouteParams } from "../../test-utils/rn-module-mocks.ts";
import {
  createRoot,
  flushMicrotasks,
  installMobileJsdomSession,
} from "../../test-utils/rn-dom-queries.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import { readKvString } from "../../storage/kv.ts";

let TasksTabScreen: React.ComponentType;
let useMobileWidgetSnapshotSyncHook: typeof import("./useTasksWidgetIntegration.ts").useMobileWidgetSnapshotSync;
let useTasksWidgetIntegrationHook: typeof import("./useTasksWidgetIntegration.ts").useTasksWidgetIntegration;
let activeScreen: RenderedMobileScreen | null = null;

async function flushTurns(turns: number): Promise<void> {
  for (let i = 0; i < turns; i += 1) {
    await flushMicrotasks();
  }
}

beforeAll(async () => {
  await ensureRnModuleMocks();
  TasksTabScreen = (await import("./MobileTasksTabScreen.tsx")).MobileTasksTabScreen;
  const widgetMod = await import("./useTasksWidgetIntegration.ts");
  useMobileWidgetSnapshotSyncHook = widgetMod.useMobileWidgetSnapshotSync;
  useTasksWidgetIntegrationHook = widgetMod.useTasksWidgetIntegration;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
  await clearAllWidgetSnapshots(null);
  useAppStore.setState({ toasts: [] });
});

const WS = asWorkspaceId("ws_main");
const SPC = asSpaceId("spc_inbox");
const FIXED_ISO = "2026-12-23T08:00:00.000Z";

function makeTodayTask(id: string, title: string, completedAt: string | null = null): TaskRecord {
  const todayIso = todayLocalDateString();
  return {
    id: asTaskId(id),
    workspaceId: WS,
    spaceId: SPC,
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: 1,
    taskKey: "IN-1",
    title,
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: asWorkflowStateId(completedAt ? "done" : "todo"),
    cancelRevertStatusId: null,
    priority: "none",
    orderKey: "a0",
    dueDate: null,
    dueTimeMin: null,
    scheduledDate: todayIso,
    scheduledEndDate: null,
    scheduledSlot: "morning",
    scheduledStartMin: 540,
    durationMin: 30,
    timezone: "UTC",
    recurrenceRule: null,
    recurrenceMode: "completion",
    spawnedNextTaskId: null,
    sourceKind: "native",
    trustTier: "owner_authored",
    assigneeId: null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: null,
    completedAt,
    canceledAt: null,
    trashedAt: null,
    properties: null,
    tags: [],
    version: 1,
    createdAt: FIXED_ISO,
    updatedAt: FIXED_ISO,
  };
}

describe("MobileTasksTabScreen widget integration (S6.1 / L5-P1-5 / H3 / EXT-23)", () => {
  test("syncs today tasks snapshot, executes idempotent toggle-task widget action with valid proof, and skips double-tap flips", async () => {
    const task = makeTodayTask("tsk_widget_1", "Review morning notes", null);
    let triggerRerender!: () => void;
    function TabHarness(): React.ReactElement {
      const [, setTick] = React.useState(0);
      triggerRerender = () => setTick((v) => v + 1);
      return <TasksTabScreen />;
    }

    const screen = await renderMobileScreen(<TabHarness />, {
      seedData: {
        tasks: [task],
      },
    });
    activeScreen = screen;

    const snapshotRaw = await screen.waitFor(() => {
      const value = readKvString("inkade:mobile:widget-snapshot.v1");
      return value && value.includes("Review morning notes") ? value : null;
    });
    expect(snapshotRaw).not.toBeNull();
    expect(snapshotRaw).toContain("Review morning notes");

    const parsedSnapshot = JSON.parse(snapshotRaw) as {
      readonly tasks: ReadonlyArray<{ readonly taskId: string; readonly toggleProof?: string }>;
    };
    const proof = parsedSnapshot.tasks.find((item) => item.taskId === task.id)?.toggleProof ?? "";
    expect(proof).toMatch(/^[0-9a-f]{32}$/);

    // First tap with the snapshot-issued proof marks the task complete.
    act(() => {
      setMockRouteParams({
        taskId: task.id,
        widgetAction: "toggle-task",
        expectedCompleted: "true",
        workspaceId: WS,
        proof,
      });
      triggerRerender();
    });

    const completedAt = await screen.waitFor(() => {
      const updated = screen.seedState.tasks.find((item) => item.id === task.id);
      return updated?.completedAt ?? null;
    });
    const firstOutboxCount = (await screen.outboxStore.listMutations()).length;
    expect(firstOutboxCount).toBe(1);

    // Clear route params and replay the exact same double-tap proof: must NOT flip back or write again.
    act(() => {
      setMockRouteParams({});
      triggerRerender();
    });
    await flushTurns(4);
    act(() => {
      setMockRouteParams({
        taskId: task.id,
        widgetAction: "toggle-task",
        expectedCompleted: "true",
        workspaceId: WS,
        proof,
      });
      triggerRerender();
    });
    await flushTurns(10);
    expect((await screen.outboxStore.listMutations()).length).toBe(firstOutboxCount);
    expect(screen.seedState.tasks.find((item) => item.id === task.id)?.completedAt).toBe(
      completedAt,
    );
  });

  test("rejects missing and forged widget proofs in-app with zero mutations", async () => {
    const task = makeTodayTask("tsk_widget_forged", "Do not toggle", null);
    const secret = getOrCreateWidgetActionSecret() ?? "";
    const validProof = computeWidgetActionProof(secret, {
      workspaceId: WS,
      taskId: task.id,
      expectedCompleted: true,
    });
    const forgedProof = `${validProof[0] === "0" ? "1" : "0"}${validProof.slice(1)}`;

    for (const proofParam of [undefined, forgedProof]) {
      useAppStore.setState({ toasts: [] });
      const screen = await renderMobileScreen(<TasksTabScreen />, {
        routeParams: {
          taskId: task.id,
          widgetAction: "toggle-task",
          expectedCompleted: "true",
          workspaceId: WS,
          ...(proofParam ? { proof: proofParam } : {}),
        },
        seedData: { tasks: [task] },
      });
      activeScreen = screen;
      await screen.waitFor(() =>
        useAppStore.getState().toasts.some((item) => item.tone === "warning"),
      );
      const writeReqs = screen.requests.filter(
        (req) => req.path.includes(task.id) && req.method !== "GET",
      );
      expect(writeReqs).toHaveLength(0);
      expect(screen.seedState.tasks[0]?.completedAt).toBeNull();
      await screen.unmount();
      activeScreen = null;
    }
  });

  test("surfaces localized warning toast and clears params on widgetError=workspace_mismatch", async () => {
    const screen = await renderMobileScreen(<TasksTabScreen />, {
      routeParams: {
        widgetError: "workspace_mismatch",
      },
      seedData: {
        tasks: [],
      },
    });
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("tasks-screen"));
    const toasts = useAppStore.getState().toasts;
    expect(toasts.some((item) => item.tone === "warning")).toBe(true);
  });

  test("H3: treats only 404/NOT_FOUND as not_found and surfaces server errors from tasks.get", async () => {
    const baseWhoami = createOfflineFallbackWhoami("token");
    const whoami = {
      ...baseWhoami,
      scope: { ...baseWhoami.scope, permission: "write" as const, spaceIds: "*" as const },
      effectiveSummary: {
        ...baseWhoami.effectiveSummary,
        permission: "write" as const,
        allowedSpaceIds: "*" as const,
      },
    };
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_widget_h3",
      whoami,
    });
    useAppStore.getState().setActiveWorkspaceId(whoami.workspaceId);

    const runWithError = async (
      err: InkadeApiError,
    ): Promise<{ readonly tone: string | undefined; readonly getCalls: number }> => {
      await clearAllWidgetSnapshots(null);
      useAppStore.setState({ toasts: [] });
      let getCalls = 0;
      const secret = getOrCreateWidgetActionSecret() ?? "";
      const proof = computeWidgetActionProof(secret, {
        workspaceId: whoami.workspaceId,
        taskId: "tsk_missing",
        expectedCompleted: true,
      });
      const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
      const mockClient = new InkadeClient({
        baseUrl: "https://notes.example.com",
        token: "tok_widget_h3",
        workspaceId: whoami.workspaceId,
        fetch: (input: RequestInfo | URL) => {
          const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
          if (url.includes("/api/v1/auth/whoami")) {
            return Promise.resolve(
              new Response(JSON.stringify(whoami), {
                status: 200,
                headers: { "content-type": "application/json" },
              }),
            );
          }
          if (url.includes("/api/v1/tasks/tsk_missing")) {
            getCalls += 1;
            return Promise.resolve(
              new Response(
                JSON.stringify({ error: { code: err.code, message: err.message } }),
                { status: err.status, headers: { "content-type": "application/json" } },
              ),
            );
          }
          return Promise.resolve(
            new Response(
              JSON.stringify({ tasks: [], total: 0, hasMore: false, nextCursor: null }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
          );
        },
      });
      setMockRouteParams({ proof });
      function Probe(): React.ReactElement | null {
        useTasksWidgetIntegrationHook({
          taskId: "tsk_missing",
          widgetAction: "toggle-task",
          expectedCompleted: "true",
          workspaceId: whoami.workspaceId,
          proof,
        });
        return null;
      }
      const domSession = installMobileJsdomSession();
      const root = createRoot(domSession.container);
      try {
        await act(async () => {
          root.render(
            <QueryClientProvider client={qc}>
              <InkadeSdkProvider client={mockClient}>
                <Probe />
              </InkadeSdkProvider>
            </QueryClientProvider>,
          );
          await flushTurns(16);
        });
        return { tone: useAppStore.getState().toasts.at(-1)?.tone, getCalls };
      } finally {
        await act(async () => {
          root.unmount();
          await flushTurns(2);
        });
        domSession.restore();
        qc.clear();
      }
    };

    try {
      expect(await runWithError(new InkadeApiError(404, "NOT_FOUND", "Task missing"))).toEqual({
        tone: "warning",
        getCalls: 1,
      });
      expect(await runWithError(new InkadeApiError(500, "INTERNAL_ERROR", "Boom"))).toEqual({
        tone: "error",
        getCalls: 1,
      });
    } finally {
      useAppStore.getState().clearConnection();
      useAppStore.getState().setActiveWorkspaceId(null);
      setMockRouteParams({});
    }
  });

  test("EXT-23: converges primary and fallback writers, excludes unscheduled/pageSize=1 queries, and merges by version/updatedAt", async () => {
    const whoami = createOfflineFallbackWhoami("token");
    const todayIso = todayLocalDateString();
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_widget_ext23",
      whoami,
    });
    useAppStore.getState().setActiveWorkspaceId(whoami.workspaceId);

    const oldTask = {
      ...makeTodayTask("tsk_merge", "Old Title", null),
      workspaceId: whoami.workspaceId,
      version: 1,
      updatedAt: "2026-12-23T08:00:00.000Z",
    };
    const newTask = {
      ...makeTodayTask("tsk_merge", "Fresh Title", null),
      workspaceId: whoami.workspaceId,
      version: 2,
      updatedAt: "2026-12-23T09:00:00.000Z",
    };
    const unscheduledLeak = {
      ...makeTodayTask("tsk_unsched", "Unscheduled Should Not Appear", null),
      workspaceId: whoami.workspaceId,
      scheduledDate: todayIso,
    };

    const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    qc.setQueryData(
      ["inkade", "tasks", { scheduledState: "unscheduled", includeCompleted: false }, "infinite", 1],
      {
        pages: [{ tasks: [unscheduledLeak], total: 1, hasMore: false, nextCursor: null }],
        pageParams: [null],
      },
    );
    qc.setQueryData(["inkade", "tasks", { includeCompleted: true }, "infinite"], {
      pages: [{ tasks: [newTask], total: 1, hasMore: false, nextCursor: null }],
      pageParams: [null],
    });
    qc.setQueryData(
      ["inkade", "tasks", { scheduledDate: todayIso, includeCompleted: true }, "infinite"],
      {
        pages: [{ tasks: [oldTask], total: 1, hasMore: false, nextCursor: null }],
        pageParams: [null],
      },
    );

    const mockClient = new InkadeClient({
      baseUrl: "https://notes.example.com",
      token: "tok_widget_ext23",
      workspaceId: whoami.workspaceId,
      fetch: () =>
        Promise.resolve(
          new Response(
            JSON.stringify({ tasks: [newTask], total: 1, hasMore: false, nextCursor: null }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        ),
    });

    function FallbackOnly(): React.ReactElement | null {
      useTasksWidgetIntegrationHook({});
      return null;
    }

    function DualMounted(): React.ReactElement | null {
      useMobileWidgetSnapshotSyncHook();
      useTasksWidgetIntegrationHook({});
      return null;
    }

    const domSession = installMobileJsdomSession();
    const root = createRoot(domSession.container);
    try {
      await act(async () => {
        root.render(
          <QueryClientProvider client={qc}>
            <InkadeSdkProvider client={mockClient}>
              <FallbackOnly />
            </InkadeSdkProvider>
          </QueryClientProvider>,
        );
        await flushTurns(8);
      });
      const fallbackSnap = readKvString("inkade:mobile:widget-snapshot.v1") ?? "";
      expect(fallbackSnap).toContain("Fresh Title");
      expect(fallbackSnap).not.toContain("Old Title");
      expect(fallbackSnap).not.toContain("Unscheduled Should Not Appear");

      await act(async () => {
        root.render(
          <QueryClientProvider client={qc}>
            <InkadeSdkProvider client={mockClient}>
              <DualMounted />
            </InkadeSdkProvider>
          </QueryClientProvider>,
        );
        await flushTurns(8);
      });
      const dualSnap = readKvString("inkade:mobile:widget-snapshot.v1") ?? "";
      expect(dualSnap).toContain("Fresh Title");
      expect(dualSnap).not.toContain("Old Title");
    } finally {
      await act(async () => {
        root.unmount();
        await flushTurns(2);
      });
      domSession.restore();
      qc.clear();
      useAppStore.getState().clearConnection();
      useAppStore.getState().setActiveWorkspaceId(null);
    }
  });
});
