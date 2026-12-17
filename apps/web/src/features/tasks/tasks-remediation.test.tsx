import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  type SavedView,
  type TaskRecord,
} from "@inkade/core";
import type { UpdateTaskBodyInput } from "@inkade/core/contracts";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { usePreferencesStore } from "../shell/preferences-store.ts";
import { TaskDetailPropertyStrip } from "./components/TaskDetailPropertyStrip.tsx";
import { TaskItemCard } from "./TaskItemCard.tsx";
import { TasksView, type TasksViewUrlState } from "./TasksView.tsx";

function makeTask(params: {
  readonly id: string;
  readonly title: string;
  readonly priority?: "p1" | "p2" | "p3" | "p4" | "none";
  readonly completed?: boolean;
  readonly scheduledDate?: string | null;
  readonly descriptionMarkdown?: string;
}): TaskRecord {
  return makeTestTask({
    id: asTaskId(params.id),
    spaceId: asSpaceId("spc_work"),
    title: params.title,
    descriptionMarkdown: params.descriptionMarkdown ?? "",
    priority: params.priority ?? "none",
    completedAt: params.completed ? WEB_TEST_ISO : null,
    scheduledDate: params.scheduledDate ?? "2026-12-06",
    tags: ["sprint"],
  });
}

function seedTasksClient(tasks: readonly TaskRecord[], savedViews: readonly SavedView[] = []) {
  const patches: Array<{ id: string; patch: UpdateTaskBodyInput }> = [];
  const client = createTestInkadeClient(() =>
    Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  );
  client.spaces.list = () => Promise.resolve([makeTestSpace({ id: asSpaceId("spc_work"), name: "Work" })]);
  client.documents.list = () => Promise.resolve([]);
  client.savedViews.list = () => Promise.resolve([...savedViews]);
  client.workflows.listStates = () =>
    Promise.resolve([makeTestWorkflowState({ id: asWorkflowStateId("wfs_todo"), name: "Todo" })]);
  client.projects.list = () => Promise.resolve([]);
  client.threadBindings.list = () => Promise.resolve([]);
  client.tasks.listPage = () =>
    Promise.resolve({
      tasks: [...tasks],
      total: tasks.length,
      hasMore: false,
    });
  client.tasks.update = (taskId, patch) => {
    patches.push({ id: taskId, patch });
    return Promise.resolve(makeTestTask({ id: asTaskId(taskId) }));
  };
  return { client, patches };
}

describe("Tasks V2 remediation (SavedView rules, ring toggle, single-row density, Priority Picker)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    if (typeof window !== "undefined") {
      window.sessionStorage.clear();
    }
    usePreferencesStore.getState().updatePreferences({
      tasks: {
        statusFilter: "open",
        viewMode: "list",
        groupFilter: "all",
        boardGroupBy: "schedule",
      },
    });
    harness?.cleanup();
    harness = null;
  });

  it("hydrates multi-select is_any_of + exclusion is_not rules from URL ?filter= and SavedView losslessly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    window.sessionStorage.clear();
    const tasks = [
      makeTask({ id: "tsk_p1", title: "Critical P1", priority: "p1" }),
      makeTask({ id: "tsk_p2", title: "Important P2", priority: "p2" }),
      makeTask({ id: "tsk_p4", title: "Low P4", priority: "p4" }),
      makeTask({ id: "tsk_done_p1", title: "Done P1", priority: "p1", completed: true }),
    ];
    const savedView: SavedView = {
      id: asSavedViewId("sv_p1_p2"),
      workspaceId: asWorkspaceId("ws_default"),
      targetEntityType: "task",
      name: "Urgent & High (Open)",
      displayMode: "table",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: "2026-12-06T00:00:00.000Z",
      updatedAt: "2026-12-06T00:00:00.000Z",
      filter: {
        target: "tasks",
        targetEntityType: "task",
        taskFilter: {
          viewMode: "list",
          status: "all",
          rules: [
            { dimId: "priority", operator: "is_any_of", values: ["p1", "p2"] },
            { dimId: "status", operator: "is_not", values: ["completed"] },
          ],
        },
      },
    };
    const { client } = seedTasksClient(tasks, [savedView]);
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(inkadeQueryKeys.savedViews(), [savedView]);
    const urlPatches: Array<Partial<TasksViewUrlState>> = [];

    const expectedCanonicalFilter = encodeFilterRulesToParam([
      { dimId: "priority", operator: "is_any_of", values: ["p1", "p2"] },
      { dimId: "status", operator: "is_not", values: ["completed"] },
    ]);

    const handle = await renderWithApp(
      <TasksView
        onUrlStateChange={(patch) => urlPatches.push(patch)}
        urlState={{ filter: expectedCanonicalFilter, status: "all", group: "all" }}
      />,
      { container: harness.container, client, queryClient },
    );

    try {
      await waitForCondition(
        () => harness!.container.textContent?.includes("Critical P1") === true,
        { label: "hydrated p1 task from ?filter=" },
      );

      expect(harness.container.textContent).toContain("Critical P1");
      expect(harness.container.textContent).toContain("Important P2");
      expect(harness.container.textContent).not.toContain("Low P4");
      expect(harness.container.textContent).not.toContain("Done P1");
      expect(harness.container.querySelector('[data-filter-chip="priority"]')).not.toBeNull();

      await handle.rerender(
        <TasksView onUrlStateChange={(patch) => urlPatches.push(patch)} urlState={{}} />,
      );
      const savedViewsTrigger = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="tasks-saved-views-trigger"]',
      );
      expect(savedViewsTrigger).not.toBeNull();
      act(() => savedViewsTrigger!.click());
      await waitForCondition(
        () =>
          Array.from(document.body.querySelectorAll('[data-testid="tasks-saved-view-item"]')).some(
            (el) => el.textContent?.includes("Urgent & High (Open)"),
          ),
        { label: "saved view menu option visible" },
      );
      const viewOption = Array.from(
        document.body.querySelectorAll('[data-testid="tasks-saved-view-item"]'),
      ).find((el) => el.textContent?.includes("Urgent & High (Open)")) as HTMLElement | undefined;
      expect(viewOption).toBeDefined();
      act(() => viewOption!.click());

      await waitForCondition(
        () =>
          urlPatches.some(
            (p) =>
              p.filter === expectedCanonicalFilter &&
              decodeFilterRulesFromParam(p.filter).length === 2,
          ),
        { label: "SavedView emitted lossless canonical ?filter= URL patch" },
      );
    } finally {
      await handle.unmount();
    }
  });

  it("renders TaskItemCard ring toggle and TaskDetailPropertyStrip workflow selector", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const wf = makeTestWorkflowState({ id: asWorkflowStateId("wfs_todo"), name: "Todo" });
    const task = makeTask({ id: "tsk_ring_1", title: "Verify ring toggle", priority: "p2" });
    let toggled = false;

    const handle = await renderWithApp(
      <div>
        <TaskItemCard
          onToggleComplete={() => {
            toggled = true;
          }}
          onUpdateSchedule={() => {}}
          showDetails={false}
          task={task}
          todayDate="2026-12-06"
          workflowState={wf}
        />
        <TaskDetailPropertyStrip
          durationDraft={null}
          dueDateDraft=""
          onDeadlineChange={() => {}}
          onRecurrenceSelect={() => {}}
          onScheduleChange={() => {}}
          onSelectPriority={() => {}}
          onSelectProjectId={() => {}}
          onSelectStatusId={() => {}}
          milestoneIdDraft={null}
          onSelectMilestone={() => {}}
          priorityDraft="p2"
          projectIdDraft={null}
          projects={[]}
          readonly={false}
          recurrenceDraft=""
          scheduledDateDraft="2026-12-06"
          startTimeDraft=""
          statusIdDraft={wf.id}
          task={task}
          todayDate="2026-12-06"
          workflowStates={[wf]}
        />
      </div>,
      { container: harness.container },
    );

    try {
      const toggle = harness.container.querySelector<HTMLButtonElement>('[data-testid="task-complete-toggle"]');
      expect(toggle).not.toBeNull();
      act(() => toggle!.click());
      expect(toggled).toBe(true);
      expect(harness.container.querySelector('[data-testid="task-detail-workflow-select"]')).not.toBeNull();
    } finally {
      await handle.unmount();
    }
  });
});
