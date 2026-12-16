import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { createInkadeClient, inkadeQueryKeys } from "@inkade/sdk";
import { SyncEngineProvider, useLocalFirstTaskMutations } from "@inkade/sdk/react";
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
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import type { AppNavigationAdapter } from "../shell/navigation.ts";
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
  openThreads: () => {},
  openGraph: () => {},
  openTrash: () => {},
  openConnect: () => {},
  openSettings: () => {},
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

    const queryClient = createTestQueryClient();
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
});
