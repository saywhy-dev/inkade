import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asCalendarEventId,
  asCalendarSubId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  type CalendarEventInstance,
  type CalendarScheduleOverview,
  type PaginatedTaskListResponse,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { createInkadeClient, type FetchLike } from "@inkade/sdk";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  apiErrorResponse,
  FIXED_TEST_ISO,
  jsonResponse,
  makeTestTask,
} from "../test-helpers/index.ts";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import {
  useBatchUpdateTasksMutation,
  useCompleteTaskMutation,
  useCreateTaskMutation,
  useDeleteTaskMutation,
  useReorderTaskMutation,
  useRescheduleTaskMutation,
  useUpdateTaskMutation,
} from "./tasks.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): unknown;
  };
  close(): void;
}
interface JsdomInstance {
  readonly window: JsdomWindowLike;
}
type JsdomConstructor = new (html: string, options: { readonly url: string }) => JsdomInstance;

const uiRequire = createRequire(resolve(import.meta.dirname, "../../../ui/package.json"));
const { JSDOM } = uiRequire(["jsdom"].join("")) as { readonly JSDOM: JsdomConstructor };
const { createRoot } = uiRequire(["react-dom", "client"].join("/")) as {
  readonly createRoot: CreateRootFn;
};

const DOM_KEYS = [
  "window",
  "document",
  "navigator",
  "Element",
  "HTMLElement",
  "Node",
  "MutationObserver",
  "Event",
  "CustomEvent",
  "IS_REACT_ACT_ENVIRONMENT",
] as const;

const savedDescriptors = new Map<string, PropertyDescriptor | undefined>();
const cleanups: Array<() => Promise<void>> = [];
const activeClients: QueryClient[] = [];
let activeDom: JsdomInstance | null = null;

function installDom(): JsdomInstance {
  if (activeDom) return activeDom;
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://127.0.0.1/" });
  for (const key of DOM_KEYS) {
    savedDescriptors.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" ? dom.window : key === "IS_REACT_ACT_ENVIRONMENT" ? true : dom.window[key];
    Object.defineProperty(globalThis, key, { value, configurable: true, writable: true });
  }
  activeDom = dom;
  return dom;
}

function makeQueryClient(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  activeClients.push(qc);
  return qc;
}

async function flushTick(): Promise<void> {
  await act(async () => {
    await new Promise((r) => setTimeout(r, 10));
  });
}

async function mountHook<T>(
  elementFactory: (onReady: (val: T) => void) => React.ReactNode,
): Promise<T> {
  const dom = installDom();
  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  let captured: T | undefined;
  act(() => {
    root.render(elementFactory((val) => {
      captured = val;
    }));
  });
  await flushTick();
  cleanups.push(async () => {
    act(() => {
      root.unmount();
    });
    await flushTick();
  });
  return captured!;
}

beforeEach(() => {
  installDom();
});

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
  while (activeClients.length > 0) activeClients.pop()?.clear();
  if (activeDom) {
    activeDom.window.close();
    activeDom = null;
    for (const key of DOM_KEYS) {
      const prev = savedDescriptors.get(key);
      if (prev) Object.defineProperty(globalThis, key, prev);
      else Reflect.deleteProperty(globalThis, key);
    }
    savedDescriptors.clear();
  }
});

describe("standard REST task mutations synchronous optimism & onError rollback", () => {
  const wsId = asWorkspaceId("ws_mut_tasks");
  const spcId = asSpaceId("spc_mut_tasks");
  const wstOpen = asWorkflowStateId("wst_mut_open");
  const wstDone = asWorkflowStateId("wst_mut_done");
  const task1Id = asTaskId("tsk_mut_1");
  const task2Id = asTaskId("tsk_mut_2");

  const openState: WorkflowStateRecord = {
    id: wstOpen,
    workspaceId: wsId,
    scopeType: "workspace",
    scopeId: null,
    name: "Open",
    category: "unstarted",
    color: "slate",
    position: 0,
    isDefault: true,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
  };
  const doneState: WorkflowStateRecord = {
    ...openState,
    id: wstDone,
    name: "Done",
    category: "completed",
    position: 1,
    isDefault: true,
  };
  const extEvent: CalendarEventInstance = {
    id: "ext_mut_1",
    eventId: asCalendarEventId("cev_mut_1"),
    subscriptionId: asCalendarSubId("csub_mut_1"),
    subscriptionName: "Calendar",
    color: "#3b82f6",
    uid: "uid_mut_1",
    title: "Standup",
    description: null,
    location: null,
    startAt: "2026-12-10T09:00:00.000Z",
    endAt: "2026-12-10T09:30:00.000Z",
    allDay: false,
    timezone: "UTC",
    recurring: false,
    readOnly: true,
  };

  function seedCaches(qc: QueryClient, tasks: readonly TaskRecord[]): void {
    qc.setQueryData(inkadeQueryKeys.workflowStates({}), [openState, doneState]);
    for (const task of tasks) {
      qc.setQueryData(inkadeQueryKeys.task(task.id), task);
    }
    qc.setQueryData(inkadeQueryKeys.tasks({ includeCompleted: true }), [...tasks]);
    qc.setQueryData(inkadeQueryKeys.tasks({}), tasks.filter((t) => !t.completedAt));
    qc.setQueryData(inkadeQueryKeys.infiniteTasks({ includeCompleted: true }), {
      pages: [{ tasks: [...tasks], total: tasks.length, hasMore: false }],
      pageParams: [0],
    });
    qc.setQueryData<CalendarScheduleOverview>(
      inkadeQueryKeys.calendarEvents({ start: "2026-12-01", end: "2026-12-31" }),
      {
        events: [extEvent],
        tasks: tasks
          .filter((t) => t.scheduledDate && !t.completedAt)
          .map((t) => ({
            taskId: t.id,
            taskKey: t.taskKey,
            spaceId: t.spaceId,
            projectId: t.projectId,
            statusId: t.statusId,
            priority: t.priority,
            title: t.title,
            scheduledDate: t.scheduledDate,
            scheduledEndDate: t.scheduledEndDate ?? null,
            scheduledSlot: t.scheduledSlot,
            scheduledStartMin: t.scheduledStartMin,
            durationMin: t.durationMin,
            dueDate: t.dueDate,
            dueTimeMin: t.dueTimeMin,
            recurrenceRule: t.recurrenceRule,
            completedAt: t.completedAt,
            canceledAt: t.canceledAt,
          })),
      },
    );
  }

  test("optimistically updates tasks & calendarEvents before slow RTT and rolls back atomically on 409/network errors while forwarding caller hooks", async () => {
    const task1 = makeTestTask({
      id: task1Id,
      spaceId: spcId,
      statusId: wstOpen,
      title: "Initial One",
      priority: "p3",
      scheduledDate: "2026-12-10",
      scheduledStartMin: 600,
      durationMin: 30,
      orderKey: "a0",
    });
    const task2 = makeTestTask({
      id: task2Id,
      spaceId: spcId,
      statusId: wstOpen,
      title: "Initial Two",
      priority: "p3",
      scheduledDate: "2026-12-11",
      orderKey: "a1",
    });

    let resolvePending!: (resp: Response) => void;
    let rejectPending!: (err: Error) => void;
    let mode: "defer" | "ok" = "defer";

    const fetchMock: FetchLike = (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      const method = (init?.method ?? "GET").toUpperCase();
      if (mode === "ok" && method === "POST" && url.pathname === "/api/v1/tasks") {
        return Promise.resolve(
          jsonResponse({
            task: makeTestTask({
              id: asTaskId("tsk_server_created"),
              spaceId: spcId,
              statusId: wstOpen,
              title: "Server Created",
              scheduledDate: "2026-12-12",
            }),
          }),
        );
      }
      if (mode === "defer") {
        return new Promise<Response>((resolve, reject) => {
          resolvePending = resolve;
          rejectPending = reject;
        });
      }
      return Promise.resolve(jsonResponse({}));
    };

    const qc = makeQueryClient();
    seedCaches(qc, [task1, task2]);
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4510", fetch: fetchMock });

    const hookEvents: string[] = [];
    interface Bundle {
      readonly create: ReturnType<typeof useCreateTaskMutation>;
      readonly update: ReturnType<typeof useUpdateTaskMutation>;
      readonly complete: ReturnType<typeof useCompleteTaskMutation>;
      readonly reorder: ReturnType<typeof useReorderTaskMutation>;
      readonly batchUpdate: ReturnType<typeof useBatchUpdateTasksMutation>;
      readonly reschedule: ReturnType<typeof useRescheduleTaskMutation>;
      readonly remove: ReturnType<typeof useDeleteTaskMutation>;
    }
    function Probe({ onReady }: { readonly onReady: (b: Bundle) => void }): null {
      onReady({
        create: useCreateTaskMutation(),
        update: useUpdateTaskMutation({
          onMutate: (vars) => {
            hookEvents.push(`onMutate:${vars.taskId}`);
            return { tag: "caller-ctx-update" };
          },
          onError: (_err, _vars, ctx) => {
            hookEvents.push(`onError:${String((ctx as { tag?: string } | undefined)?.tag)}`);
          },
          onSettled: (_data, _err, _vars, ctx) => {
            hookEvents.push(`onSettled:${String((ctx as { tag?: string } | undefined)?.tag)}`);
          },
        }),
        complete: useCompleteTaskMutation(),
        reorder: useReorderTaskMutation(),
        batchUpdate: useBatchUpdateTasksMutation(),
        reschedule: useRescheduleTaskMutation(),
        remove: useDeleteTaskMutation(),
      });
      return null;
    }

    const bundle = await mountHook<Bundle>((onReady) => (
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <Probe onReady={onReady} />
        </InkadeSdkProvider>
      </QueryClientProvider>
    ));

    const calKey = inkadeQueryKeys.calendarEvents({ start: "2026-12-01", end: "2026-12-31" });
    const listKey = inkadeQueryKeys.tasks({ includeCompleted: true });
    const infKey = inkadeQueryKeys.infiniteTasks({ includeCompleted: true });

    // 1. Update: immediate sync optimism before RTT settles, then 409 rollback + caller context
    let updatePromise!: Promise<unknown>;
    act(() => {
      updatePromise = bundle.update
        .mutateAsync({ taskId: task1Id, input: { title: "Optimistic One", priority: "p1" } })
        .catch((err: unknown) => err);
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.title).toBe("Optimistic One");
    expect(
      qc.getQueryData<TaskRecord[]>(listKey)?.find((t) => t.id === task1Id)?.priority,
    ).toBe("p1");
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task1Id)?.title,
    ).toBe("Optimistic One");

    await act(async () => {
      await Promise.resolve();
      resolvePending(apiErrorResponse(409, "CONFLICT", "Version mismatch"));
      await updatePromise;
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.title).toBe("Initial One");
    expect(qc.getQueryData<TaskRecord[]>(listKey)?.find((t) => t.id === task1Id)?.priority).toBe("p3");
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task1Id)?.title,
    ).toBe("Initial One");
    expect(hookEvents).toEqual([
      `onMutate:${task1Id}`,
      "onError:caller-ctx-update",
      "onSettled:caller-ctx-update",
    ]);

    // 2. Complete: default calendarEvents (includeCompleted !== false) retains completed task, while
    // explicit includeCompleted: false removes it optimistically; network failure rolls both back
    const closedCalKey = inkadeQueryKeys.calendarEvents({
      start: "2026-12-01",
      end: "2026-12-31",
      includeCompleted: false,
    } as never);
    qc.setQueryData<CalendarScheduleOverview>(
      closedCalKey,
      qc.getQueryData<CalendarScheduleOverview>(calKey),
    );
    let completePromise!: Promise<unknown>;
    act(() => {
      completePromise = bundle.complete
        .mutateAsync({ taskId: task1Id, completed: true })
        .catch((err: unknown) => err);
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.completedAt).not.toBeNull();
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task1Id)
        ?.completedAt,
    ).not.toBeNull();
    expect(
      qc.getQueryData<CalendarScheduleOverview>(closedCalKey)?.tasks.some((t) => t.taskId === task1Id),
    ).toBe(false);
    await act(async () => {
      await Promise.resolve();
      rejectPending(new TypeError("Failed to fetch"));
      await completePromise;
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.completedAt).toBeNull();
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task1Id)
        ?.completedAt,
    ).toBeNull();
    expect(
      qc.getQueryData<CalendarScheduleOverview>(closedCalKey)?.tasks.some((t) => t.taskId === task1Id),
    ).toBe(true);
    qc.removeQueries({ queryKey: closedCalKey, exact: true });

    // 3. Reorder, BatchUpdate, Reschedule, Delete: optimistic apply + 409 rollback
    let reorderPromise!: Promise<unknown>;
    act(() => {
      reorderPromise = bundle.reorder
        .mutateAsync({ taskId: task1Id, orderKey: "z9" })
        .catch((err: unknown) => err);
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.orderKey).toBe("z9");
    await act(async () => {
      await Promise.resolve();
      resolvePending(apiErrorResponse(409, "CONFLICT", "conflict"));
      await reorderPromise;
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.orderKey).toBe("a0");

    let batchPromise!: Promise<unknown>;
    act(() => {
      batchPromise = bundle.batchUpdate
        .mutateAsync({ taskIds: [task1Id, task2Id], priority: "p1" })
        .catch((err: unknown) => err);
    });
    expect(
      qc.getQueryData<{ pages: PaginatedTaskListResponse[] }>(infKey)?.pages[0]?.tasks.map(
        (t) => t.priority,
      ),
    ).toEqual(["p1", "p1"]);
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.every((t) => t.priority === "p1"),
    ).toBe(true);
    await act(async () => {
      await Promise.resolve();
      resolvePending(apiErrorResponse(409, "CONFLICT", "conflict"));
      await batchPromise;
    });
    expect(
      qc.getQueryData<{ pages: PaginatedTaskListResponse[] }>(infKey)?.pages[0]?.tasks.map(
        (t) => t.priority,
      ),
    ).toEqual(["p3", "p3"]);

    let reschedulePromise!: Promise<unknown>;
    act(() => {
      reschedulePromise = bundle.reschedule
        .mutateAsync({ taskId: task1Id, scheduledDate: "2026-12-20", durationMin: 90 })
        .catch((err: unknown) => err);
    });
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task1Id)
        ?.scheduledDate,
    ).toBe("2026-12-20");
    await act(async () => {
      await Promise.resolve();
      resolvePending(apiErrorResponse(409, "CONFLICT", "conflict"));
      await reschedulePromise;
    });
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task1Id)
        ?.scheduledDate,
    ).toBe("2026-12-10");

    let deletePromise!: Promise<unknown>;
    act(() => {
      deletePromise = bundle.remove.mutateAsync({ taskId: task2Id }).catch((err: unknown) => err);
    });
    expect(qc.getQueryData(inkadeQueryKeys.task(task2Id))).toBeUndefined();
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.some((t) => t.taskId === task2Id),
    ).toBe(false);
    await act(async () => {
      await Promise.resolve();
      resolvePending(apiErrorResponse(409, "CONFLICT", "conflict"));
      await deletePromise;
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task2Id))?.title).toBe("Initial Two");
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.some((t) => t.taskId === task2Id),
    ).toBe(true);

    // 4. Create: optimistic insert before RTT, rollback removes tempId, success reconciles tempId -> canonical ID
    let createFailPromise!: Promise<unknown>;
    act(() => {
      createFailPromise = bundle.create
        .mutateAsync({ spaceId: spcId, title: "Optimistic Create", scheduledDate: "2026-12-12" })
        .catch((err: unknown) => err);
    });
    expect(
      qc.getQueryData<TaskRecord[]>(listKey)?.some((t) => t.title === "Optimistic Create"),
    ).toBe(true);
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.some(
        (t) => t.title === "Optimistic Create",
      ),
    ).toBe(true);
    await act(async () => {
      await Promise.resolve();
      resolvePending(apiErrorResponse(500, "INTERNAL_ERROR", "boom"));
      await createFailPromise;
    });
    expect(
      qc.getQueryData<TaskRecord[]>(listKey)?.some((t) => t.title === "Optimistic Create"),
    ).toBe(false);
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.some(
        (t) => t.title === "Optimistic Create",
      ),
    ).toBe(false);

    mode = "ok";
    await act(async () => {
      const created = await bundle.create.mutateAsync({
        spaceId: spcId,
        title: "Server Created",
        scheduledDate: "2026-12-12",
      });
      expect(created.id).toBe(asTaskId("tsk_server_created"));
    });
    const listAfterCreate = qc.getQueryData<TaskRecord[]>(listKey) ?? [];
    expect(listAfterCreate.filter((t) => t.title === "Server Created").map((t) => t.id)).toEqual([
      asTaskId("tsk_server_created"),
    ]);
  });

  test("rolls back optimistic cache patch when caller options.onMutate throws", async () => {
    const task1 = makeTestTask({ id: task1Id, spaceId: spcId, statusId: wstOpen, title: "Before" });
    const qc = makeQueryClient();
    seedCaches(qc, [task1]);
    const client = createInkadeClient({
      baseUrl: "http://127.0.0.1:4511",
      fetch: () => Promise.resolve(jsonResponse({ task: task1 })),
    });
    let hook!: ReturnType<typeof useUpdateTaskMutation>;
    function Probe(): null {
      hook = useUpdateTaskMutation({
        onMutate: () => {
          throw new Error("caller onMutate failed");
        },
      });
      return null;
    }
    await mountHook<null>((onReady) => {
      onReady(null);
      return (
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={client}>
            <Probe />
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });
    let caught: unknown;
    await act(async () => {
      try {
        await hook.mutateAsync({ taskId: task1Id, input: { title: "Should Rollback" } });
      } catch (err) {
        caught = err;
      }
    });
    expect(caught).toBeInstanceOf(Error);
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.title).toBe("Before");
  });

  test("concurrent task mutations: task B succeeds while task A returns 409 -> A rolls back to old value and B keeps its committed value", async () => {
    const taskA = makeTestTask({
      id: task1Id,
      spaceId: spcId,
      statusId: wstOpen,
      title: "Task A Old",
      priority: "p3",
      scheduledDate: "2026-12-10",
      orderKey: "a0",
      version: 1,
    });
    const taskB = makeTestTask({
      id: task2Id,
      spaceId: spcId,
      statusId: wstOpen,
      title: "Task B Old",
      priority: "p3",
      scheduledDate: "2026-12-11",
      orderKey: "a1",
      version: 1,
    });

    const deferredByTask = new Map<string, (resp: Response) => void>();
    const fetchMock: FetchLike = (input, init) => {
      const url = new URL(
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      );
      const method = (init?.method ?? "GET").toUpperCase();
      if (method === "PATCH" && url.pathname.startsWith("/api/v1/tasks/")) {
        const id = url.pathname.split("/").pop()!;
        return new Promise<Response>((resolve) => {
          deferredByTask.set(id, resolve);
        });
      }
      return Promise.resolve(jsonResponse({}));
    };

    const qc = makeQueryClient();
    seedCaches(qc, [taskA, taskB]);
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:4512", fetch: fetchMock });

    let updateHook!: ReturnType<typeof useUpdateTaskMutation>;
    function Probe(): null {
      updateHook = useUpdateTaskMutation();
      return null;
    }
    await mountHook<null>((onReady) => {
      onReady(null);
      return (
        <QueryClientProvider client={qc}>
          <InkadeSdkProvider client={client}>
            <Probe />
          </InkadeSdkProvider>
        </QueryClientProvider>
      );
    });

    const listKey = inkadeQueryKeys.tasks({ includeCompleted: true });
    const infKey = inkadeQueryKeys.infiniteTasks({ includeCompleted: true });
    const calKey = inkadeQueryKeys.calendarEvents({ start: "2026-12-01", end: "2026-12-31" });

    let promiseA!: Promise<unknown>;
    let promiseB!: Promise<unknown>;
    act(() => {
      promiseA = updateHook
        .mutateAsync({ taskId: task1Id, input: { title: "Task A Optimistic" } })
        .catch((err: unknown) => err);
      promiseB = updateHook
        .mutateAsync({ taskId: task2Id, input: { title: "Task B Optimistic" } })
        .catch((err: unknown) => err);
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.title).toBe("Task A Optimistic");
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task2Id))?.title).toBe("Task B Optimistic");

    // Task B succeeds first
    const taskBCommitted: TaskRecord = { ...taskB, title: "Task B Committed", version: 2 };
    await act(async () => {
      await Promise.resolve();
      deferredByTask.get(task2Id)!(jsonResponse({ task: taskBCommitted }));
      await promiseB;
    });
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task2Id))?.title).toBe("Task B Committed");

    // Task A fails with 409 Conflict -> A rolls back to "Task A Old", while B stays "Task B Committed"
    await act(async () => {
      await Promise.resolve();
      deferredByTask.get(task1Id)!(apiErrorResponse(409, "CONFLICT", "Version mismatch"));
      await promiseA;
    });

    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task1Id))?.title).toBe("Task A Old");
    expect(qc.getQueryData<TaskRecord>(inkadeQueryKeys.task(task2Id))?.title).toBe("Task B Committed");
    expect(
      qc.getQueryData<TaskRecord[]>(listKey)?.find((t) => t.id === task1Id)?.title,
    ).toBe("Task A Old");
    expect(
      qc.getQueryData<TaskRecord[]>(listKey)?.find((t) => t.id === task2Id)?.title,
    ).toBe("Task B Committed");
    expect(
      qc
        .getQueryData<{ pages: PaginatedTaskListResponse[] }>(infKey)
        ?.pages[0]?.tasks.find((t) => t.id === task2Id)?.title,
    ).toBe("Task B Committed");
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task1Id)
        ?.title,
    ).toBe("Task A Old");
    expect(
      qc.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.find((t) => t.taskId === task2Id)
        ?.title,
    ).toBe("Task B Committed");
  });
});
