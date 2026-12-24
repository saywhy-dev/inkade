import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it, spyOn } from "bun:test";
import {
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
  type SyncPushResponse,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  buildReplicaEntityRecord,
  SyncEngineProvider,
  useLocalFirstTaskMutations,
} from "@inkade/client-runtime";
import {
  MemoryOutboxStore,
  MemoryReplicaStore,
  SyncEngine,
  type SyncTransport,
} from "@inkade/sync-engine";
import { QueryClient } from "@tanstack/react-query";
import { act } from "react";
import { getTodayDailyDate } from "../shell/dates.ts";
import { inkadeNotifier } from "../shell/notifier.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
} from "../../test-utils/factories.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { useTaskBatchAndBindingMutations } from "./hooks/useTaskLifecycleMutations.ts";
import { TasksView } from "./TasksView.tsx";

async function waitFor<T>(predicate: () => T | null | undefined | false, label: string, timeoutMs = 4000): Promise<T> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const val = predicate();
    if (val) return val;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
  const testIds = Array.from(document.querySelectorAll("[data-testid]")).map((el) => el.getAttribute("data-testid")).slice(0, 20);
  throw new Error(`Timed out waiting for: ${label} (testIds=${JSON.stringify(testIds)}, text=${JSON.stringify((document.body.textContent ?? "").slice(0, 200))})`);
}

async function clickEl(el: Element): Promise<void> {
  await act(async () => {
    el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
    await Promise.resolve();
  });
}

function makeBulkClient(tasks: readonly TaskRecord[], space: ReturnType<typeof makeTestSpace>, wf: ReturnType<typeof makeTestWorkflowState>) {
  return createTestInkadeClient((input) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    let payload: unknown = { ok: true };
    if (url.includes("/whoami")) {
      payload = {
        principalId: "usr_rw",
        workspaceId: "ws_default",
        scope: { permission: "admin", spaceIds: "*" },
      };
    } else if (url.includes("/api/v1/spaces")) payload = { spaces: [space] };
    else if (url.includes("/api/v1/projects")) payload = { projects: [] };
    else if (url.includes("/workflow-states")) payload = { states: [wf] };
    else if (url.includes("/api/v1/tasks/stats")) {
      const open = tasks.filter((t) => !t.completedAt && !t.canceledAt && !t.trashedAt).length;
      const completed = tasks.filter((t) => Boolean(t.completedAt || t.canceledAt) && !t.trashedAt).length;
      payload = {
        stats: {
          open,
          completed,
          total: open + completed,
          completionPercent: open + completed > 0 ? Math.round((completed / (open + completed)) * 100) : 0,
          today: 0,
          overdue: 0,
          anytime: open,
          ade: 0,
        },
      };
    } else if (url.includes("/api/v1/tasks")) payload = { tasks, total: tasks.length, hasMore: false };
    else if (url.includes("/api/v1/documents")) payload = { documents: [], total: 0, hasMore: false };
    else if (url.includes("/api/v1/saved-views")) payload = { savedViews: [] };
    else if (url.includes("/thread-bindings")) payload = { bindings: [] };
    return Promise.resolve(
      new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  });
}

function makeServerBackedTransport(serverTasks: Map<TaskId, TaskRecord>, failTaskId: TaskId | null) {
  const pushBatchSizes: number[] = [];
  const pushedExpectedVersions: Array<{ readonly entityId: string; readonly expectedVersion: number | undefined }> = [];
  let seq = 10;

  const transport: SyncTransport = {
    whoami: () => Promise.reject(new Error("unused")),
    checksums: () =>
      Promise.resolve({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        workspaceSchemaVersion: 1,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        serverInstanceId: "srv_bulk_120",
        syncEpoch: "ep_bulk_120",
        serverCurrentSeq: seq,
        scopeHash: "sc_bulk_120",
        buckets: [],
        stale: false,
      }),
    pull: (req) => {
      const isBootstrap = req.cursor === null || req.cursor === undefined;
      return Promise.resolve({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        workspaceSchemaVersion: 1,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        serverInstanceId: "srv_bulk_120",
        syncEpoch: "ep_bulk_120",
        serverCurrentSeq: seq,
        scopeHash: "sc_bulk_120",
        entries: isBootstrap
          ? [...serverTasks.values()].map((task) => ({
              op: "put" as const,
              entityType: "task" as const,
              entityId: task.id,
              spaceId: task.spaceId,
              scopeRootType: "task" as const,
              scopeRootId: task.id,
              syncSeq: seq,
              data: task,
            }))
          : [],
        hasMore: false,
        nextCursor: null,
        appliedSeq: seq,
        bootstrapStartSeq: null,
        rebootstrapRequired: false,
        rebootstrapReason: null,
      });
    },
    push: (req) => {
      pushBatchSizes.push(req.mutations.length);
      const results: SyncPushResponse["results"] = req.mutations.map((mut) => {
        if (mut.op.op !== "object.patch" || mut.op.entityType !== "task") {
          return {
            mutationId: mut.mutationId,
            status: "rejected",
            errorCode: "VALIDATION_ERROR",
            errorMessage: "Unexpected op",
          };
        }
        const taskId = asTaskId(mut.op.entityId);
        pushedExpectedVersions.push({
          entityId: taskId,
          expectedVersion: mut.op.expectedVersion,
        });
        const existing = serverTasks.get(taskId);
        if (!existing) {
          return {
            mutationId: mut.mutationId,
            status: "rejected",
            errorCode: "NOT_FOUND",
            errorMessage: "Task not found",
          };
        }
        if (failTaskId !== null && taskId === failTaskId) {
          return {
            mutationId: mut.mutationId,
            status: "rejected",
            errorCode: "FORBIDDEN",
            errorMessage: "Permission denied for target task",
          };
        }
        if (mut.op.expectedVersion !== undefined && existing.version !== mut.op.expectedVersion) {
          return {
            mutationId: mut.mutationId,
            status: "conflict",
            entityType: "task",
            entityId: taskId,
            conflict: {
              reason: "version_conflict",
              baseVersion: mut.op.expectedVersion,
              serverVersion: existing.version,
              ancestorMarkdown: "",
              serverMarkdown: "",
              localMarkdown: "",
              serverEntity: existing,
            },
          };
        }
        seq += 1;
        const next: TaskRecord = {
          ...existing,
          ...(mut.op.patch.scheduledDate !== undefined ? { scheduledDate: mut.op.patch.scheduledDate } : {}),
          ...(mut.op.patch.scheduledSlot !== undefined ? { scheduledSlot: mut.op.patch.scheduledSlot } : {}),
          ...(mut.op.patch.title !== undefined ? { title: mut.op.patch.title } : {}),
          version: existing.version + 1,
          updatedAt: new Date().toISOString(),
        };
        serverTasks.set(taskId, next);
        return {
          mutationId: mut.mutationId,
          status: "applied",
          entityType: "task",
          entityId: next.id,
          canonicalEntityId: next.id,
          newVersion: next.version,
          syncSeq: seq,
          entity: next,
        };
      });
      return Promise.resolve({
        protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
        workspaceSchemaVersion: 1,
        entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
        serverInstanceId: "srv_bulk_120",
        syncEpoch: "ep_bulk_120",
        serverCurrentSeq: seq,
        results,
      });
    },
    uploadBlobChunk: () => Promise.reject(new Error("unused")),
    getOversizeEntity: () => Promise.reject(new Error("unused")),
    uploadAttachment: () => Promise.reject(new Error("unused")),
  };
  return { transport, pushBatchSizes, pushedExpectedVersions };
}

describe("Tasks 120-item bulk schedule & partial failure isolation (#5)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("selects all 120 tasks, bulk schedules with independent mutations, syncs follow-up edit, and marks only the single failed item", async () => {
    harness = installWebDomHarness({ url: "http://localhost/tasks", locale: "en-US" });
    const today = getTodayDailyDate();
    const space = makeTestSpace({ id: asSpaceId("spc_bulk_120"), name: "Bulk Space" });
    const wf = makeTestWorkflowState({ id: asWorkflowStateId("wst_bulk_todo"), category: "unstarted", isDefault: true });
    const tasks: TaskRecord[] = Array.from({ length: 120 }, (_, i) =>
      makeTestTask({
        id: asTaskId(`tsk_bulk_${String(i + 1).padStart(3, "0")}`),
        spaceId: space.id,
        statusId: wf.id,
        title: `Bulk Task ${String(i + 1).padStart(3, "0")}`,
        orderKey: `a${String(i).padStart(4, "0")}`,
        scheduledDate: null,
        scheduledSlot: null,
        version: 1,
      }),
    );
    const failedTaskId = asTaskId("tsk_bulk_001");
    const followUpTaskId = asTaskId("tsk_bulk_120");
    const serverTasks = new Map(tasks.map((t) => [t.id, t]));
    const { transport, pushBatchSizes, pushedExpectedVersions } = makeServerBackedTransport(serverTasks, failedTaskId);

    const outboxStore = new MemoryOutboxStore("ns_bulk_120");
    const replicaStore = new MemoryReplicaStore("ns_bulk_120");
    const engine = new SyncEngine({
      namespace: "ns_bulk_120",
      outboxStore,
      replicaStore,
      transport,
      initialOnline: false,
      fallbackPullIntervalMs: 0,
      checksumCooldownMs: 60 * 60 * 1000,
    });
    await engine.start();
    await replicaStore.putMeta({
      key: "primary",
      syncEpoch: "ep_bulk_120",
      lastSeq: 10,
      scopeHash: "sc_bulk_120",
      bootstrapComplete: true,
      bootstrapPhase: "full",
      bootstrapStartSeq: 0,
      bootstrapCursor: null,
      lastChecksumAt: null,
      lastPullAt: 1_700_000_000_000,
      lastPushAt: null,
      serverInstanceId: "srv_bulk_120",
    });
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("space", space.id, space, {
        spaceId: space.id,
        scopeRootType: "space",
        scopeRootId: space.id,
        version: 1,
        updatedAt: space.updatedAt,
      }),
      buildReplicaEntityRecord("workflow_state", wf.id, wf, {
        spaceId: null,
        scopeRootType: "workspace",
        scopeRootId: wf.workspaceId,
        version: 1,
        updatedAt: wf.updatedAt,
      }),
      ...tasks.map((task) =>
        buildReplicaEntityRecord("task", task.id, task, {
          spaceId: task.spaceId,
          scopeRootType: "task",
          scopeRootId: task.id,
          version: task.version,
          updatedAt: task.updatedAt,
        }),
      ),
    ]);

    let localTaskMutations: ReturnType<typeof useLocalFirstTaskMutations> | null = null;
    function LocalTasksCapture(): null {
      localTaskMutations = useLocalFirstTaskMutations();
      return null;
    }

    const client = makeBulkClient(tasks, space, wf);
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 60_000 }, mutations: { retry: false } },
    });

    const handle = await renderWithApp(
      <SyncEngineProvider engine={engine} outboxStore={outboxStore} replicaStore={replicaStore}>
        <LocalTasksCapture />
        <TasksView />
      </SyncEngineProvider>,
      { container: harness.container, client, queryClient },
    );

    try {
      const selectAllHeader = await waitFor(
        () => harness!.container.querySelector('[data-testid="tasks-list-select-all-header"]'),
        "tasks-list-select-all-header",
      );
      const selectAllLabel = selectAllHeader.querySelector("label");
      const selectAllControl = selectAllHeader.querySelector('[role="checkbox"]') ?? selectAllLabel;
      expect(selectAllControl).not.toBeNull();
      await clickEl(selectAllControl!);

      const bulkBar = await waitFor(
        () => harness!.container.querySelector('[data-testid="tasks-bulk-bar"]'),
        "tasks-bulk-bar with 120 selected",
      );
      expect(bulkBar.textContent).toContain("120 selected");

      // Confirm off-screen virtualized rows are NOT all mounted while all 120 IDs remain selected.
      const mountedBefore = harness.container.querySelectorAll('[data-slot="task-item-card"]').length;
      expect(mountedBefore).toBeLessThan(120);

      // Click Schedule menu -> Tonight (sets scheduledDate=today, scheduledSlot="evening")
      const scheduleTrigger = Array.from(bulkBar.querySelectorAll("button")).find((btn) =>
        btn.textContent?.includes("Schedule"),
      );
      expect(scheduleTrigger).toBeDefined();
      await clickEl(scheduleTrigger!);
      const tonightItem = await waitFor(
        () =>
          Array.from(harness!.document.querySelectorAll('[role="menuitem"]')).find((el) =>
            el.textContent?.includes("Tonight"),
          ),
        "Tonight menu item",
      );
      await clickEl(tonightItem);

      await waitFor(
        async () => (await outboxStore.listMutations()).length === 120,
        "120 independent outbox mutations queued",
      );
      const queued = await outboxStore.listMutations();
      expect(queued).toHaveLength(120);
      expect(queued.every((m) => m.groupId === undefined || m.groupId === null)).toBe(true);
      const queuedIds = new Set(
        queued.map((m) => (m.op.op === "object.patch" ? m.op.entityId : "")),
      );
      expect(queuedIds.size).toBe(120);
      for (const t of tasks) expect(queuedIds.has(t.id)).toBe(true);

      // Push online across chunks (100 + 20) where exactly 1 task fails
      await act(async () => {
        engine.setOnline(true);
        await engine.syncNow();
      });
      expect(pushBatchSizes).toEqual([100, 20]);

      // Verify exact server state: 119 updated, 1 failed untouched
      let appliedOnServer = 0;
      for (const task of tasks) {
        const srv = serverTasks.get(task.id);
      if (!srv) throw new Error(`Missing server task ${task.id}`);
        if (task.id === failedTaskId) {
          expect(srv.version).toBe(1);
          expect(srv.scheduledDate).toBeNull();
          expect(srv.scheduledSlot).toBeNull();
        } else {
          expect(srv.version).toBe(2);
          expect(srv.scheduledDate).toBe(today);
          expect(srv.scheduledSlot).toBe("evening");
          appliedOnServer += 1;
        }
      }
      expect(appliedOnServer).toBe(119);

      // Verify UI marks ONLY the single affected task card and shows issues banner
      await waitFor(
        () => harness!.container.querySelector('[data-testid="tasks-sync-issues-banner"]'),
        "tasks-sync-issues-banner",
      );
      const issueBadges = Array.from(
        harness.container.querySelectorAll('[data-testid="task-sync-issue-badge"]'),
      );
      expect(issueBadges).toHaveLength(1);
      const failedCard = harness.container.querySelector(`[data-task-id="${failedTaskId}"]`);
      expect(failedCard).not.toBeNull();
      expect(failedCard?.getAttribute("data-task-sync-issue")).toBe("dead_letter");
      expect(failedCard?.querySelector('[data-testid="task-sync-issue-badge"]')).not.toBeNull();

      // Verify NO other mounted task card carries a sync issue badge
      const otherCards = Array.from(
        harness.container.querySelectorAll('[data-slot="task-item-card"]'),
      ).filter((el) => el.getAttribute("data-task-id") !== failedTaskId);
      expect(otherCards.length).toBeGreaterThan(0);
      for (const card of otherCards) {
        expect(card.querySelector('[data-testid="task-sync-issue-badge"]')).toBeNull();
      }

      // Follow-up single edit on an applied task (task 120, off-screen) uses new version=2 and syncs!
      await act(async () => {
        await localTaskMutations!.update.mutateAsync({
          taskId: followUpTaskId,
          patch: { title: "Bulk Task 120 Follow-up" },
        });
        await engine.syncNow();
      });
      const lastPush = pushedExpectedVersions[pushedExpectedVersions.length - 1];
      expect(lastPush).toEqual({ entityId: followUpTaskId, expectedVersion: 2 });
      expect(serverTasks.get(followUpTaskId)?.title).toBe("Bulk Task 120 Follow-up");
      expect(serverTasks.get(followUpTaskId)?.version).toBe(3);
    } finally {
      await engine.stop();
      await handle.unmount();
    }
  });

  it("reports partial failure honestly via warning toast when REST batchUpdate returns fewer updated rows than requested", async () => {
    harness = installWebDomHarness({ url: "http://localhost/tasks", locale: "en-US" });
    const warnSpy = spyOn(inkadeNotifier, "warning").mockImplementation(() => "warn_partial");
    const undoSpy = spyOn(inkadeNotifier, "withUndo").mockImplementation(() => "undo_fake");
    const taskA = makeTestTask({ id: asTaskId("tsk_partial_a"), title: "Partial A", version: 1 });
    const taskB = makeTestTask({ id: asTaskId("tsk_partial_b"), title: "Partial B", version: 1 });

    const client = createTestInkadeClient((url) => {
      const path = new URL(typeof url === "string" ? url : url instanceof URL ? url.toString() : url.url).pathname;
      if (path === "/api/v1/tasks/batch") {
        return Promise.resolve(
          new Response(JSON.stringify({ updated: [{ ...taskA, scheduledDate: "2026-12-20", version: 2 }] }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });

    let batchApi: ReturnType<typeof useTaskBatchAndBindingMutations> | null = null;
    function Probe(): null {
      const { t } = useInkadeTranslation();
      batchApi = useTaskBatchAndBindingMutations({
        t,
        isReadOnly: false,
        onClearBatchSelection: () => undefined,
      });
      return null;
    }

    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    queryClient.setQueryData(inkadeQueryKeys.task(taskA.id), taskA);
    queryClient.setQueryData(inkadeQueryKeys.task(taskB.id), taskB);

    const handle = await renderWithApp(<Probe />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      await act(async () => {
        await batchApi!.batchUpdateMutation.mutateAsync({
          taskIds: [taskA.id, taskB.id],
          scheduledDate: "2026-12-20",
        });
      });
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0]?.[0])).toContain("1");
      expect(undoSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      undoSpy.mockRestore();
      await handle.unmount();
    }
  });
});
