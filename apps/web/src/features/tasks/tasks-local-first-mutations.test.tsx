import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
  type CalendarScheduleOverview,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { SyncEngineProvider, useLocalFirstTaskMutations } from "@inkade/client-runtime";
import {
  createSdkSyncTransport,
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
} from "@inkade/sync-engine";
import { QueryClient } from "@tanstack/react-query";
import type React from "react";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
} from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
import { inkadeNotifier, type UndoToastActionOptions } from "../shell/notifier.ts";
import { useTasksMutations } from "./useTasksMutations.ts";

const NOOP_NAV: AppNavigationAdapter = {
  openDocument: () => {},
  openDaily: () => {},
  openSpace: () => {},
  openProjects: () => {},
  openProject: () => {},
  openLibrary: () => {},
  openTasks: () => {},
  openInbox: () => {},
  openGraph: () => {},
  openTrash: () => {},
  openSettings: () => {},
  openSidePeek: () => {},
  closeSidePeek: () => {},
};

function createTestSyncHarness(online: boolean) {
  const replicaStore = new MemoryReplicaStore("ns_tasks_lf_v2");
  const outboxStore = new MemoryOutboxStore("ns_tasks_lf_v2");
  const engine = new SyncEngine({
    namespace: "ns_tasks_lf_v2",
    replicaStore,
    outboxStore,
    transport: createSdkSyncTransport(createTestInkadeClient()),
    initialOnline: online,
    localDebounceMs: 250,
  });
  return { engine, replicaStore, outboxStore };
}

describe("useTasksMutations & useLocalFirstTaskMutations V2 offline write path", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("queues task object.upsert, object.patch, and atomic promoteChecklistWithLink relation.mutate in SyncEngine Outbox offline", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const { engine, replicaStore, outboxStore } = createTestSyncHarness(false);
    const space = makeTestSpace({ id: asSpaceId("spc_research") });
    const todoState = makeTestWorkflowState({ id: asWorkflowStateId("wst_todo"), category: "unstarted", isDefault: true });
    const doneState = makeTestWorkflowState({ id: asWorkflowStateId("wst_done"), category: "completed", isDefault: false });
    const task: TaskRecord = makeTestTask({
      id: asTaskId("tsk_lf_1"),
      spaceId: space.id,
      statusId: todoState.id,
      title: "Offline V2 task",
    });

    await replicaStore.applyEntriesMonotonic([
      {
        key: `workflow_state:${todoState.id}`,
        entityType: "workflow_state",
        entityId: todoState.id,
        spaceId: null,
        scopeRootType: "workspace",
        scopeRootId: todoState.workspaceId,
        version: 1,
        updatedAt: todoState.updatedAt,
        syncSeq: 1,
        data: todoState,
      },
      {
        key: `workflow_state:${doneState.id}`,
        entityType: "workflow_state",
        entityId: doneState.id,
        spaceId: null,
        scopeRootType: "workspace",
        scopeRootId: doneState.workspaceId,
        version: 1,
        updatedAt: doneState.updatedAt,
        syncSeq: 2,
        data: doneState,
      },
      {
        key: `task:${task.id}`,
        entityType: "task",
        entityId: task.id,
        spaceId: task.spaceId,
        scopeRootType: "space",
        scopeRootId: task.spaceId,
        version: task.version,
        updatedAt: task.updatedAt,
        syncSeq: 3,
        data: task,
      },
    ]);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 60_000 }, mutations: { retry: false } },
    });
    queryClient.setQueryData(inkadeQueryKeys.task(task.id), task);

    let networkCalls = 0;
    const offlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:0",
      fetch: () => {
        networkCalls += 1;
        return Promise.reject(new TypeError("Failed to fetch"));
      },
    });

    let capturedMutations: ReturnType<typeof useTasksMutations> | null = null;
    let capturedLocalTasks: ReturnType<typeof useLocalFirstTaskMutations> | null = null;
    const Harness: React.FC = () => {
      const { t } = useInkadeTranslation();
      capturedMutations = useTasksMutations({
        t,
        isReadOnly: false,
        todayStr: "2026-12-08",
        tomorrowStr: "2026-12-09",
        quickAddPreset: "today",
        spaceFilter: null,
        projectFilter: null,
        spaces: [space],
        navigation: NOOP_NAV,
        onCreatedTask: () => {},
        onClearBatchSelection: () => {},
      });
      capturedLocalTasks = useLocalFirstTaskMutations();
      return null;
    };

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <Harness />
      </SyncEngineProvider>,
      { container: harness.container, client: offlineClient, queryClient },
    );

    try {
      await act(async () => {
        capturedMutations!.toggleTodoMutation.mutate({ task, nextCompleted: true });
        await Promise.resolve();
        await Promise.resolve();
      });
      expect(networkCalls).toBe(0);

      await act(async () => {
        await capturedLocalTasks!.promoteChecklistWithLink.mutateAsync({
          sourceDocumentId: asDocumentId("doc_article_1"),
          groupId: "grp_promote_1",
          input: {
            spaceId: space.id,
            title: "Promoted item",
          },
        });
      });

      const outbox = await outboxStore.listMutations();
      expect(outbox.some((m) => m.op.op === "object.patch" && m.op.entityType === "task")).toBe(true);
      expect(outbox.some((m) => m.op.op === "object.upsert" && m.op.entityType === "task")).toBe(true);
      expect(outbox.some((m) => m.op.op === "relation.mutate" && m.op.relation === "entity_link")).toBe(true);
    } finally {
      await handle.unmount();
    }
  });

  it("online SyncEngine mode syncs infinite & filter task caches immediately with 0 premature remote GETs", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const { engine, replicaStore, outboxStore } = createTestSyncHarness(true);
    const space = makeTestSpace({ id: asSpaceId("spc_research") });
    const todoState = makeTestWorkflowState({ id: asWorkflowStateId("wst_todo"), category: "unstarted", isDefault: true });
    const doneState = makeTestWorkflowState({ id: asWorkflowStateId("wst_done"), category: "completed", name: "Done" });
    const task = makeTestTask({ id: asTaskId("tsk_online_sync_1"), spaceId: space.id, statusId: todoState.id, scheduledDate: "2026-12-08" });

    await replicaStore.putMeta({
      key: "primary",
      syncEpoch: "ep_1",
      lastSeq: 10,
      scopeHash: "hash_1",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_1",
    });
    await replicaStore.applyEntriesMonotonic([
      { key: `workflow_state:${todoState.id}`, entityType: "workflow_state", entityId: todoState.id, spaceId: null, scopeRootType: null, scopeRootId: null, version: 1, updatedAt: todoState.updatedAt, syncSeq: 1, data: todoState },
      { key: `workflow_state:${doneState.id}`, entityType: "workflow_state", entityId: doneState.id, spaceId: null, scopeRootType: null, scopeRootId: null, version: 1, updatedAt: doneState.updatedAt, syncSeq: 2, data: doneState },
      { key: `task:${task.id}`, entityType: "task", entityId: task.id, spaceId: task.spaceId, scopeRootType: "task", scopeRootId: task.id, version: task.version, updatedAt: task.updatedAt, syncSeq: 3, data: task },
    ]);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 60_000 }, mutations: { retry: false } },
    });
    const infiniteKey = [...inkadeQueryKeys.tasks({}), "infinite"] as const;
    const dailyFilterKey = inkadeQueryKeys.tasks({ scheduledDate: "2026-12-08", includeCompleted: true, limit: 100 });
    queryClient.setQueryData(infiniteKey, { pages: [{ tasks: [task], total: 1, hasMore: false }], pageParams: [0] });
    queryClient.setQueryData(dailyFilterKey, [task]);

    const invalidationKeys: string[] = [];
    const origInvalidate = queryClient.invalidateQueries.bind(queryClient);
    queryClient.invalidateQueries = (filters, opts) => {
      invalidationKeys.push(JSON.stringify(filters?.queryKey));
      return origInvalidate(filters, opts);
    };

    let capturedMutations: ReturnType<typeof useTasksMutations> | null = null;
    const Harness: React.FC = () => {
      const { t } = useInkadeTranslation();
      capturedMutations = useTasksMutations({
        t,
        isReadOnly: false,
        todayStr: "2026-12-08",
        tomorrowStr: "2026-12-09",
        quickAddPreset: "today",
        spaceFilter: null,
        projectFilter: null,
        spaces: [space],
        navigation: NOOP_NAV,
        onCreatedTask: () => {},
        onClearBatchSelection: () => {},
      });
      return null;
    };

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <Harness />
      </SyncEngineProvider>,
      { container: harness.container, queryClient },
    );

    try {
      await act(async () => {
        capturedMutations!.toggleTodoMutation.mutate({ task, nextCompleted: true });
        await new Promise((resolve) => setTimeout(resolve, 25));
      });

      const infiniteData = queryClient.getQueryData<{ pages: Array<{ tasks: TaskRecord[]; total: number }> }>(infiniteKey);
      const updated = infiniteData?.pages[0]?.tasks.find((item) => item.id === task.id);
      expect(updated?.completedAt).not.toBeNull();
      expect(invalidationKeys).not.toContain(JSON.stringify(inkadeQueryKeys.tasksPrefix()));

      await act(async () => {
        capturedMutations!.quickAddMutation.mutate({ rawText: "Quick Add Sync Task", spaceId: space.id });
        await new Promise((resolve) => setTimeout(resolve, 25));
      });

      const dailyList = queryClient.getQueryData<TaskRecord[]>(dailyFilterKey) ?? [];
      expect(dailyList.some((item) => item.title === "Quick Add Sync Task")).toBe(true);
      expect(invalidationKeys).not.toContain(JSON.stringify(inkadeQueryKeys.tasksPrefix()));

      const recurTask = makeTestTask({
        id: asTaskId("tsk_recur_toast_1"),
        spaceId: space.id,
        statusId: todoState.id,
        title: "Recurring Weekly Test",
        scheduledDate: "2026-12-08",
        recurrenceRule: "weekly",
      });
      await replicaStore.applyEntriesMonotonic([
        { key: `task:${recurTask.id}`, entityType: "task", entityId: recurTask.id, spaceId: recurTask.spaceId, scopeRootType: "task", scopeRootId: recurTask.id, version: 1, updatedAt: recurTask.updatedAt, syncSeq: 4, data: recurTask },
      ]);
      await act(async () => {
        capturedMutations!.toggleTodoMutation.mutate({ task: recurTask, nextCompleted: true });
        await new Promise((resolve) => setTimeout(resolve, 30));
      });
      expect(document.body.textContent ?? "").toContain(
        'Completed "Recurring Weekly Test" & scheduled next (2026-12-15)',
      );
    } finally {
      await handle.unmount();
    }
  });

  it("applies SDK optimistic tasks & calendarEvents updates in !syncCtx?.engine mode and rolls back on 409 Conflict", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_online_opt") });
    const todoState = makeTestWorkflowState({
      id: asWorkflowStateId("wst_online_todo"),
      category: "unstarted",
      isDefault: true,
    });
    const doneState = makeTestWorkflowState({
      id: asWorkflowStateId("wst_online_done"),
      category: "completed",
      isDefault: false,
    });
    const task = makeTestTask({
      id: asTaskId("tsk_online_opt_1"),
      spaceId: space.id,
      statusId: todoState.id,
      title: "Before Optimism",
      priority: "p3",
      scheduledDate: "2026-12-08",
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 60_000 }, mutations: { retry: false } },
    });
    const listKey = inkadeQueryKeys.tasks({ includeCompleted: true });
    const calKey = inkadeQueryKeys.calendarEvents({ start: "2026-12-01", end: "2026-12-31" });
    queryClient.setQueryData(inkadeQueryKeys.workflowStates({}), [todoState, doneState]);
    queryClient.setQueryData(inkadeQueryKeys.task(task.id), task);
    queryClient.setQueryData(listKey, [task]);
    queryClient.setQueryData<CalendarScheduleOverview>(calKey, {
      events: [],
      tasks: [
        {
          taskId: task.id,
          taskKey: task.taskKey,
          spaceId: task.spaceId,
          projectId: task.projectId,
          statusId: task.statusId,
          priority: task.priority,
          title: task.title,
          scheduledDate: task.scheduledDate,
          scheduledEndDate: null,
          scheduledSlot: task.scheduledSlot,
          scheduledStartMin: task.scheduledStartMin,
          durationMin: task.durationMin,
          dueDate: task.dueDate,
          dueTimeMin: task.dueTimeMin,
          recurrenceRule: task.recurrenceRule,
          completedAt: task.completedAt,
          canceledAt: task.canceledAt,
        },
      ],
    });

    let resolveHttp!: (res: Response) => void;
    const onlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4599",
      fetch: () =>
        new Promise<Response>((resolve) => {
          resolveHttp = resolve;
        }),
    });

    let capturedMutations: ReturnType<typeof useTasksMutations> | null = null;
    const Harness: React.FC = () => {
      const { t } = useInkadeTranslation();
      capturedMutations = useTasksMutations({
        t,
        isReadOnly: false,
        todayStr: "2026-12-08",
        tomorrowStr: "2026-12-09",
        quickAddPreset: "today",
        spaceFilter: null,
        projectFilter: null,
        spaces: [space],
        navigation: NOOP_NAV,
        onCreatedTask: () => {},
        onClearBatchSelection: () => {},
      });
      return null;
    };

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client: onlineClient,
      queryClient,
    });

    try {
      let pendingUpdate!: Promise<void>;
      act(() => {
        pendingUpdate = capturedMutations!.updateDetailMutation
          .mutateAsync({ task, patch: { title: "After Optimism", priority: "p1" } })
          .catch(() => undefined);
      });
      // Immediately reflected synchronously before slow RTT settles
      expect(queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(task.id))?.title).toBe(
        "After Optimism",
      );
      expect(
        queryClient
          .getQueryData<CalendarScheduleOverview>(calKey)
          ?.tasks.find((item) => item.taskId === task.id)?.title,
      ).toBe("After Optimism");

      // Server rejects with 409 Conflict -> deterministic rollback
      await act(async () => {
        await Promise.resolve();
        resolveHttp(
          new Response(JSON.stringify({ error: { code: "CONFLICT", message: "stale" } }), {
            status: 409,
            headers: { "Content-Type": "application/json" },
          }),
        );
        await pendingUpdate;
      });
      expect(queryClient.getQueryData<TaskRecord>(inkadeQueryKeys.task(task.id))?.title).toBe(
        "Before Optimism",
      );
      expect(
        queryClient
          .getQueryData<CalendarScheduleOverview>(calKey)
          ?.tasks.find((item) => item.taskId === task.id)?.title,
      ).toBe("Before Optimism");
    } finally {
      await handle.unmount();
    }
  });

  it("does not block recurring task completion or markRecentlyCompleted on slow syncNow()", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const { engine, replicaStore, outboxStore } = createTestSyncHarness(true);
    const space = makeTestSpace({ id: asSpaceId("spc_recur_web") });
    const todoState = makeTestWorkflowState({
      id: asWorkflowStateId("wst_rw_todo"),
      category: "unstarted",
      isDefault: true,
    });
    const doneState = makeTestWorkflowState({
      id: asWorkflowStateId("wst_rw_done"),
      category: "completed",
      isDefault: false,
    });
    const recurTask = makeTestTask({
      id: asTaskId("tsk_rw_1"),
      spaceId: space.id,
      statusId: todoState.id,
      title: "Weekly Review",
      scheduledDate: "2026-12-08",
      recurrenceRule: "weekly",
    });

    await replicaStore.applyEntriesMonotonic([
      {
        key: `workflow_state:${todoState.id}`,
        entityType: "workflow_state",
        entityId: todoState.id,
        spaceId: null,
        scopeRootType: null,
        scopeRootId: null,
        version: 1,
        updatedAt: todoState.updatedAt,
        syncSeq: 1,
        data: todoState,
      },
      {
        key: `workflow_state:${doneState.id}`,
        entityType: "workflow_state",
        entityId: doneState.id,
        spaceId: null,
        scopeRootType: null,
        scopeRootId: null,
        version: 1,
        updatedAt: doneState.updatedAt,
        syncSeq: 2,
        data: doneState,
      },
      {
        key: `task:${recurTask.id}`,
        entityType: "task",
        entityId: recurTask.id,
        spaceId: recurTask.spaceId,
        scopeRootType: "task",
        scopeRootId: recurTask.id,
        version: recurTask.version,
        updatedAt: recurTask.updatedAt,
        syncSeq: 3,
        data: recurTask,
      },
    ]);

    let releaseSyncNow!: () => void;
    let syncNowResolved = false;
    Object.defineProperty(engine, "syncNow", {
      value: () =>
        new Promise<{ pushed: number; pulled: number; conflicts: number; deadLetters: number }>(
          (resolve) => {
            releaseSyncNow = () => {
              syncNowResolved = true;
              resolve({ pushed: 0, pulled: 0, conflicts: 0, deadLetters: 0 });
            };
          },
        ),
      configurable: true,
    });

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 60_000 }, mutations: { retry: false } },
    });
    queryClient.setQueryData(inkadeQueryKeys.task(recurTask.id), recurTask);

    let capturedMutations: ReturnType<typeof useTasksMutations> | null = null;
    const Harness: React.FC = () => {
      const { t } = useInkadeTranslation();
      capturedMutations = useTasksMutations({
        t,
        isReadOnly: false,
        todayStr: "2026-12-08",
        tomorrowStr: "2026-12-09",
        quickAddPreset: "today",
        spaceFilter: null,
        projectFilter: null,
        spaces: [space],
        navigation: NOOP_NAV,
        onCreatedTask: () => {},
        onClearBatchSelection: () => {},
      });
      return null;
    };

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <Harness />
      </SyncEngineProvider>,
      { container: harness.container, queryClient },
    );

    try {
      await act(async () => {
        capturedMutations!.toggleTodoMutation.mutate({ task: recurTask, nextCompleted: true });
        await new Promise((resolve) => setTimeout(resolve, 25));
      });
      // Toast & recentlyCompletedIds are updated even while syncNow() is still pending
      expect(syncNowResolved).toBe(false);
      expect(capturedMutations!.recentlyCompletedIds.has(recurTask.id)).toBe(true);
      expect(document.body.textContent ?? "").toContain(
        'Completed "Weekly Review" & scheduled next (2026-12-15)',
      );
      releaseSyncNow();
    } finally {
      await handle.unmount();
    }
  });

  it("Sync delete undo writes non-downgraded version and refreshes tasks & calendarEvents via syncTaskCachesFromReplica", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const { engine, replicaStore, outboxStore } = createTestSyncHarness(true);
    const space = makeTestSpace({ id: asSpaceId("spc_del_undo") });
    const todoState = makeTestWorkflowState({
      id: asWorkflowStateId("wst_du_todo"),
      category: "unstarted",
      isDefault: true,
    });
    const task = makeTestTask({
      id: asTaskId("tsk_du_1"),
      spaceId: space.id,
      statusId: todoState.id,
      title: "Restorable Task",
      scheduledDate: "2026-12-08",
      version: 2,
    });
    await replicaStore.putMeta({
      key: "primary",
      syncEpoch: "ep_du",
      lastSeq: 5,
      scopeHash: "sc_du",
      bootstrapComplete: true,
      bootstrapPhase: "ready",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_du",
    });
    await replicaStore.applyEntriesMonotonic([
      {
        key: `workflow_state:${todoState.id}`,
        entityType: "workflow_state",
        entityId: todoState.id,
        spaceId: null,
        scopeRootType: null,
        scopeRootId: null,
        version: 1,
        updatedAt: todoState.updatedAt,
        syncSeq: 1,
        data: todoState,
      },
      {
        key: `task:${task.id}`,
        entityType: "task",
        entityId: task.id,
        spaceId: task.spaceId,
        scopeRootType: "task",
        scopeRootId: task.id,
        version: 5,
        updatedAt: task.updatedAt,
        syncSeq: 2,
        data: { ...task, version: 5 },
      },
    ]);

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 60_000 }, mutations: { retry: false } },
    });
    const listKey = inkadeQueryKeys.tasks({ includeCompleted: true });
    const calKey = inkadeQueryKeys.calendarEvents({ start: "2026-12-01", end: "2026-12-31" });
    queryClient.setQueryData(inkadeQueryKeys.task(task.id), task);
    queryClient.setQueryData(listKey, [task]);
    queryClient.setQueryData<CalendarScheduleOverview>(calKey, {
      events: [],
      tasks: [
        {
          taskId: task.id,
          taskKey: task.taskKey,
          spaceId: task.spaceId,
          projectId: task.projectId,
          statusId: task.statusId,
          priority: task.priority,
          title: task.title,
          scheduledDate: task.scheduledDate,
          scheduledEndDate: null,
          scheduledSlot: task.scheduledSlot,
          scheduledStartMin: task.scheduledStartMin,
          durationMin: task.durationMin,
          dueDate: task.dueDate,
          dueTimeMin: task.dueTimeMin,
          recurrenceRule: task.recurrenceRule,
          completedAt: task.completedAt,
          canceledAt: task.canceledAt,
        },
      ],
    });

    const capturedUndo: UndoToastActionOptions[] = [];
    const undoSpy = spyOn(inkadeNotifier, "withUndo").mockImplementation((opts) => {
      capturedUndo.push(opts);
      return "toast_du";
    });

    let capturedMutations: ReturnType<typeof useTasksMutations> | null = null;
    const Harness: React.FC = () => {
      const { t } = useInkadeTranslation();
      capturedMutations = useTasksMutations({
        t,
        isReadOnly: false,
        todayStr: "2026-12-08",
        tomorrowStr: "2026-12-09",
        quickAddPreset: "today",
        spaceFilter: null,
        projectFilter: null,
        spaces: [space],
        navigation: NOOP_NAV,
        onCreatedTask: () => {},
        onClearBatchSelection: () => {},
      });
      return null;
    };

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <Harness />
      </SyncEngineProvider>,
      { container: harness.container, queryClient },
    );
    try {
      await act(async () => {
        await capturedMutations!.deleteTaskMutation.mutateAsync(task);
      });
      expect(queryClient.getQueryData<TaskRecord[]>(listKey)).toEqual([]);
      expect(queryClient.getQueryData<CalendarScheduleOverview>(calKey)?.tasks).toEqual([]);
      expect(capturedUndo).toHaveLength(1);

      await act(async () => {
        await capturedUndo[0]!.onUndo();
      });
      const restoredEntry = await replicaStore.getEntity<TaskRecord>("task", task.id);
      expect(restoredEntry?.version).toBe(5);
      expect(restoredEntry?.data.trashedAt).toBeNull();
      expect(queryClient.getQueryData<TaskRecord[]>(listKey)?.map((t) => t.id)).toEqual([task.id]);
      expect(
        queryClient.getQueryData<CalendarScheduleOverview>(calKey)?.tasks.map((t) => t.taskId),
      ).toEqual([task.id]);
    } finally {
      undoSpy.mockRestore();
      await handle.unmount();
    }
  });

  it("P1-3: undo restore captures confirmedBaselines via enqueueMutationWithProjection and rolls back on server reject/conflict", async () => {
    for (const rejectCode of ["FORBIDDEN", "VERSION_CONFLICT"] as const) {
      harness = installWebDomHarness({ locale: "en-US" });
      const replicaStore = new MemoryReplicaStore(`ns_tasks_undo_rb_${rejectCode}`);
      const outboxStore = new MemoryOutboxStore(`ns_tasks_undo_rb_${rejectCode}`);
      const space = makeTestSpace({ id: asSpaceId("spc_undo_rb") });
      const todoState = makeTestWorkflowState({
        id: asWorkflowStateId("wst_undo_rb_todo"),
        category: "unstarted",
        isDefault: true,
      });
      const trashedTask = makeTestTask({
        id: asTaskId(`tsk_undo_rb_${rejectCode}`),
        spaceId: space.id,
        statusId: todoState.id,
        title: "Ghost task guard",
        version: 4,
        trashedAt: "2026-12-08T10:00:00.000Z",
      });
      await replicaStore.applyEntriesMonotonic(
        [
          {
            key: `task:${trashedTask.id}`,
            entityType: "task",
            entityId: trashedTask.id,
            spaceId: trashedTask.spaceId,
            scopeRootType: "task",
            scopeRootId: trashedTask.id,
            version: 4,
            updatedAt: trashedTask.updatedAt,
            syncSeq: 2,
            data: trashedTask,
          },
        ],
        [],
        {
          lastSeq: 2,
          syncEpoch: "ep_undo_rb",
          bootstrapComplete: true,
          bootstrapPhase: "ready",
          bootstrapCursor: null,
          lastChecksumAt: Date.now(),
        },
      );

      let pushStep = 0;
      const engine = new SyncEngine({
        namespace: `ns_tasks_undo_rb_${rejectCode}`,
        replicaStore,
        outboxStore,
        initialOnline: true,
        localDebounceMs: 10,
        transport: {
          ...createSdkSyncTransport(createTestInkadeClient()),
          pull: () =>
            Promise.resolve({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 4,
              serverInstanceId: "srv_undo_rb",
              syncEpoch: "ep_undo_rb",
              serverCurrentSeq: 2,
              bootstrapStartSeq: null,
              scopeHash: "scope_undo_rb",
              entries: [],
              hasMore: false,
              nextCursor: null,
              appliedSeq: 2,
              rebootstrapRequired: false,
              rebootstrapReason: null,
            }),
          push: (req) => {
            pushStep += 1;
            const results = req.mutations.map((m) => {
              if (pushStep === 1 && m.op.op === "object.lifecycle" && m.op.transition === "delete") {
                return {
                  mutationId: m.mutationId,
                  status: "applied" as const,
                  entityType: "task" as const,
                  entityId: trashedTask.id,
                  newVersion: 5,
                  syncSeq: 3,
                };
              }
              if (rejectCode === "VERSION_CONFLICT") {
                return {
                  mutationId: m.mutationId,
                  status: "conflict" as const,
                  entityType: "task" as const,
                  entityId: trashedTask.id,
                  entity: { ...trashedTask, version: 6 },
                  newVersion: 6,
                  syncSeq: 4,
                };
              }
              return {
                mutationId: m.mutationId,
                status: "rejected" as const,
                entityType: "task" as const,
                entityId: trashedTask.id,
                errorCode: rejectCode,
                errorMessage: `server ${rejectCode}`,
                retryable: false,
              };
            });
            return Promise.resolve({
              protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
              entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
              workspaceSchemaVersion: 4,
              syncEpoch: "ep_undo_rb",
              serverCurrentSeq: pushStep === 1 ? 3 : 4,
              results,
            });
          },
          checksums: () =>
            Promise.resolve({
              syncEpoch: "ep_undo_rb",
              serverCurrentSeq: 2,
              stale: false,
              buckets: [],
            }),
        },
      });
      const enqueueWithProjSpy = spyOn(engine, "enqueueMutationWithProjection");
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: 60_000 }, mutations: { retry: false } },
      });
      const capturedUndo: UndoToastActionOptions[] = [];
      const undoSpy = spyOn(inkadeNotifier, "withUndo").mockImplementation((opts) => {
        capturedUndo.push(opts);
        return "toast_rb";
      });

      let capturedMutations: ReturnType<typeof useTasksMutations> | null = null;
      const Harness: React.FC = () => {
        const { t } = useInkadeTranslation();
        capturedMutations = useTasksMutations({
          t,
          isReadOnly: false,
          todayStr: "2026-12-08",
          tomorrowStr: "2026-12-09",
          quickAddPreset: "today",
          spaceFilter: null,
          projectFilter: null,
          spaces: [space],
          navigation: NOOP_NAV,
          onCreatedTask: () => {},
          onClearBatchSelection: () => {},
        });
        return null;
      };

      const handle = await renderWithApp(
        <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
          <Harness />
        </SyncEngineProvider>,
        { container: harness.container, queryClient },
      );
      try {
        await act(async () => {
          await capturedMutations!.deleteTaskMutation.mutateAsync(trashedTask);
        });
        const callsAfterDelete = enqueueWithProjSpy.mock.calls.length;
        await act(async () => {
          await engine.syncNow();
        });
        await act(async () => {
          await capturedUndo[0]!.onUndo();
        });
        expect(enqueueWithProjSpy.mock.calls.length).toBe(callsAfterDelete + 1);
        const afterUndoOptimistic = await replicaStore.getEntity<TaskRecord>("task", trashedTask.id);
        expect(afterUndoOptimistic?.data.trashedAt).toBeNull();

        // Server rejects or conflicts the restore -> baseline/authoritative server entity wins, zero ghost task.
        await act(async () => {
          await engine.syncNow();
        });
        const afterRollback = await replicaStore.getEntity<TaskRecord>("task", trashedTask.id);
        if (rejectCode === "FORBIDDEN") {
          expect(afterRollback).toBeNull();
        } else {
          expect(afterRollback?.data.trashedAt).toBe("2026-12-08T10:00:00.000Z");
        }
      } finally {
        enqueueWithProjSpy.mockRestore();
        undoSpy.mockRestore();
        await handle.unmount();
        harness.cleanup();
        harness = null;
      }
    }
  });

  it("marks recentlyCompletedIds synchronously before slow !syncCtx complete RTT and clears on error", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const space = makeTestSpace({ id: asSpaceId("spc_rc_sync") });
    const task = makeTestTask({
      id: asTaskId("tsk_rc_1"),
      spaceId: space.id,
      title: "Hold while saving",
      version: 1,
    });

    let resolveComplete!: (res: Response) => void;
    const onlineClient = createInkadeClient({
      baseUrl: "http://127.0.0.1:4598",
      fetch: () =>
        new Promise<Response>((resolve) => {
          resolveComplete = resolve;
        }),
    });

    let capturedMutations: ReturnType<typeof useTasksMutations> | null = null;
    const Harness: React.FC = () => {
      const { t } = useInkadeTranslation();
      capturedMutations = useTasksMutations({
        t,
        isReadOnly: false,
        todayStr: "2026-12-08",
        tomorrowStr: "2026-12-09",
        quickAddPreset: "today",
        spaceFilter: null,
        projectFilter: null,
        spaces: [space],
        navigation: NOOP_NAV,
        onCreatedTask: () => {},
        onClearBatchSelection: () => {},
      });
      return null;
    };

    const handle = await renderWithApp(<Harness />, {
      container: harness.container,
      client: onlineClient,
    });
    try {
      act(() => {
        capturedMutations!.toggleTodoMutation.mutate({ task, nextCompleted: true });
      });
      expect(capturedMutations!.recentlyCompletedIds.has(task.id)).toBe(true);

      await act(async () => {
        await Promise.resolve();
        resolveComplete(
          new Response(JSON.stringify({ error: { code: "CONFLICT", message: "stale" } }), {
            status: 409,
            headers: { "Content-Type": "application/json" },
          }),
        );
        await new Promise((r) => setTimeout(r, 20));
      });
      expect(capturedMutations!.recentlyCompletedIds.has(task.id)).toBe(false);
    } finally {
      await handle.unmount();
    }
  });

  it("suppresses the mutation undo toast when suppressUndoToast is true (Agenda single-source undo)", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const replicaStore = new MemoryReplicaStore("ns_tasks_suppress_undo");
    const outboxStore = new MemoryOutboxStore("ns_tasks_suppress_undo");
    const space = makeTestSpace({ id: asSpaceId("spc_suppress_undo") });
    const todoState = makeTestWorkflowState({
      id: asWorkflowStateId("wst_suppress_undo_todo"),
      category: "unstarted",
      isDefault: true,
    });
    const task = makeTestTask({
      id: asTaskId("tsk_suppress_undo"),
      spaceId: space.id,
      statusId: todoState.id,
      title: "Agenda single undo",
      scheduledDate: "2026-12-08",
      version: 2,
    });
    await replicaStore.applyEntriesMonotonic(
      [
        {
          key: `task:${task.id}`,
          entityType: "task",
          entityId: task.id,
          spaceId: task.spaceId,
          scopeRootType: "task",
          scopeRootId: task.id,
          version: 2,
          updatedAt: task.updatedAt,
          syncSeq: 1,
          data: task,
        },
      ],
      [],
      {
        lastSeq: 1,
        syncEpoch: "ep_suppress_undo",
        bootstrapComplete: true,
        bootstrapPhase: "ready",
        bootstrapCursor: null,
        lastChecksumAt: Date.now(),
      },
    );
    const engine = new SyncEngine({
      namespace: "ns_tasks_suppress_undo",
      replicaStore,
      outboxStore,
      initialOnline: false,
      localDebounceMs: 10,
      transport: createSdkSyncTransport(createTestInkadeClient()),
    });
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const capturedUndo: UndoToastActionOptions[] = [];
    const undoSpy = spyOn(inkadeNotifier, "withUndo").mockImplementation((opts) => {
      capturedUndo.push(opts);
      return "toast_sched";
    });

    let capturedMutations: ReturnType<typeof useTasksMutations> | null = null;
    const Harness: React.FC = () => {
      const { t } = useInkadeTranslation();
      capturedMutations = useTasksMutations({
        t,
        isReadOnly: false,
        todayStr: "2026-12-08",
        tomorrowStr: "2026-12-09",
        quickAddPreset: "today",
        spaceFilter: null,
        projectFilter: null,
        spaces: [space],
        navigation: NOOP_NAV,
        onCreatedTask: () => {},
        onClearBatchSelection: () => {},
      });
      return null;
    };

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <Harness />
      </SyncEngineProvider>,
      { container: harness.container, queryClient },
    );
    try {
      await act(async () => {
        await capturedMutations!.updateScheduleMutation.mutateAsync({
          task,
          patch: { scheduledDate: "2026-12-09" },
          suppressUndoToast: true,
        });
      });
      expect(capturedUndo).toHaveLength(0);

      await act(async () => {
        await capturedMutations!.updateScheduleMutation.mutateAsync({
          task: { ...task, version: 3, scheduledDate: "2026-12-09" },
          patch: { scheduledDate: "2026-12-10" },
        });
      });
      expect(capturedUndo).toHaveLength(1);
    } finally {
      undoSpy.mockRestore();
      await handle.unmount();
    }
  });
});
