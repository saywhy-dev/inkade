import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSavedViewId,
  asSpaceId,
  asWorkspaceId,
  decodeFilterRulesFromParam,
  encodeFilterRulesToParam,
  type SavedView,
  type WorkspaceTaskItem,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestNode, makeTestSpace } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import { usePreferencesStore } from "../shell/preferences-store.ts";
import { TaskDetailPropertyStrip } from "./components/TaskDetailPropertyStrip.tsx";
import { TaskItemCard } from "./TaskItemCard.tsx";
import { TasksView, type TasksViewUrlState } from "./TasksView.tsx";

function makeTask(params: {
  readonly id: string;
  readonly title: string;
  readonly priority?: "p1" | "p2" | "p3" | "p4" | null;
  readonly checked?: boolean;
  readonly scheduledDate?: string | null;
  readonly noteMarkdown?: string | null;
}): WorkspaceTaskItem {
  const node = makeTestNode({
    id: asOutlineNodeId(params.id),
    documentId: asDocumentId("doc_tasks_1"),
    contentMarkdown: params.title,
    contentText: params.title,
    checked: params.checked ?? false,
    priority: params.priority ?? null,
    scheduledDate: params.scheduledDate ?? "2026-12-06",
    ...(params.noteMarkdown !== undefined && params.noteMarkdown !== null
      ? { noteMarkdown: params.noteMarkdown }
      : {}),
  });
  return {
    sourceEngine: "outline",
    taskId: node.id,
    node,
    document: {
      id: asDocumentId("doc_tasks_1"),
      spaceId: asSpaceId("spc_work"),
      kind: "outline",
      title: "Engineering Roadmap",
      dailyDate: null,
      tags: ["sprint"],
    },
    bindings: [],
  };
}

function seedTasksClient(tasks: readonly WorkspaceTaskItem[], savedViews: readonly SavedView[] = []) {
  const patches: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const client = createTestInkadeClient(() =>
    Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 })),
  );
  client.spaces.list = () => Promise.resolve([makeTestSpace({ id: asSpaceId("spc_work"), name: "Work" })]);
  client.documents.list = () => Promise.resolve([]);
  client.savedViews.list = () => Promise.resolve([...savedViews]);
  client.tasks.listPage = () =>
    Promise.resolve({
      tasks: [...tasks],
      total: tasks.length,
      hasMore: false,
    });
  client.tasks.update = (taskId, patch) => {
    patches.push({ id: taskId, patch });
    return Promise.resolve({ node: makeTestNode({ id: asOutlineNodeId(taskId) }) });
  };
  return { client, patches };
}

describe("Tasks D6 remediation (SavedView rules, ring toggle, single-row density, board keyboard & Priority Picker)", () => {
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
      makeTask({ id: "nod_p1", title: "Critical P1", priority: "p1" }),
      makeTask({ id: "nod_p2", title: "Important P2", priority: "p2" }),
      makeTask({ id: "nod_p4", title: "Low P4", priority: "p4" }),
      makeTask({ id: "nod_done_p1", title: "Done P1", priority: "p1", checked: true }),
    ];
    const savedView: SavedView = {
      id: asSavedViewId("sv_p1_p2"),
      workspaceId: asWorkspaceId("ws_default"),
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
      expect(
        harness.container.querySelector('[data-filter-chip="priority"]'),
      ).not.toBeNull();

      // Switch to neutral URL then apply SavedView: must restore rules + emit ?filter=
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
      await queryClient.cancelQueries();
      await handle.unmount();
    }

    // Legacy semicolon bookmark URL remains read-only backward compatible
    harness.reset();
    const legacyHandle = await renderWithApp(
      <TasksView
        onUrlStateChange={(patch) => urlPatches.push(patch)}
        urlState={{
          filter: "priority:is_any_of:p1,p2;status:is_not:completed",
          status: "all",
          group: "all",
        }}
      />,
      { container: harness.container, client, queryClient },
    );
    try {
      await waitForCondition(
        () => harness!.container.textContent?.includes("Critical P1") === true,
        { label: "hydrated p1 task from legacy semicolon ?filter=" },
      );
      expect(harness.container.textContent).toContain("Important P2");
      expect(harness.container.textContent).not.toContain("Low P4");
      expect(harness.container.textContent).not.toContain("Done P1");
    } finally {
      await queryClient.cancelQueries();
      await legacyHandle.unmount();
    }
  });

  it("renders circular status ring toggle distinct from square batch box and single-row compact list layout", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const item = makeTask({
      id: "nod_ring",
      title: "Tighten single-row list density",
      priority: "p1",
      noteMarkdown: "Secondary prose hidden when showDetails=false",
    });

    const handle = await renderWithApp(
      <TaskItemCard
        checkedForBatch
        item={item}
        onToggleBatchSelect={() => {}}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        selectionActive
        showDetails={false}
        space={makeTestSpace({ id: asSpaceId("spc_work"), name: "WorkSpace" })}
        todayDate="2026-12-06"
      />,
      { container: harness.container },
    );

    try {
      const completeBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="task-complete-toggle"]',
      );
      const batchBtn = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="task-batch-select"]',
      );
      expect(completeBtn).not.toBeNull();
      expect(completeBtn?.getAttribute("role")).toBe("checkbox");
      expect(completeBtn?.className).toContain("rounded-full");
      expect(batchBtn).not.toBeNull();
      expect(harness.container.querySelectorAll('[role="checkbox"]')).toHaveLength(1);
      // Single-row compact list hides notes, document title, and space badge, while stacking cleanly on <640px
      expect(harness.container.textContent).toContain("Tighten single-row list density");
      expect(harness.container.textContent).not.toContain("Secondary prose");
      expect(harness.container.textContent).not.toContain("Engineering Roadmap");
      expect(harness.container.textContent).not.toContain("WorkSpace");

      const titleEl = Array.from(harness.container.querySelectorAll("p")).find((el) =>
        el.textContent?.includes("Tighten single-row list density"),
      );
      expect(titleEl).toBeDefined();
      expect(titleEl?.className).toContain("max-sm:line-clamp-2");
      expect(titleEl?.className).toContain("max-sm:whitespace-normal");
      expect(titleEl?.className).toContain("sm:truncate");

      const contentContainer = titleEl?.parentElement?.parentElement;
      expect(contentContainer?.className).toContain("flex-col");
      expect(contentContainer?.className).toContain("sm:flex-row");
      expect(completeBtn?.parentElement?.className).toContain("max-sm:mt-0.5");
      expect(completeBtn?.parentElement?.className).toContain("sm:mt-0");

      const metaContainer = contentContainer?.children[1];
      expect(metaContainer?.className).toContain("flex-wrap");
      expect(metaContainer?.className).not.toContain("self-end");
    } finally {
      await handle.unmount();
    }
  });

  it("enables j/k selection, P Priority Picker popover, Enter detail drawer, and hides header + on mobile", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const tasks = [
      makeTask({ id: "nod_b1", title: "Board Focus Item", priority: "p3" }),
      makeTask({ id: "nod_b2", title: "Second Item", priority: "p4" }),
    ];
    const { client, patches } = seedTasksClient(tasks);
    const queryClient = createTestQueryClient();

    const handle = await renderWithApp(
      <TasksView onUrlStateChange={() => {}} urlState={{ view: "board", group: "all" }} />,
      { container: harness.container, client, queryClient },
    );

    try {
      await waitForCondition(
        () => harness!.container.textContent?.includes("Board Focus Item") === true,
        { label: "board tasks loaded" },
      );

      // Header '+' button must hide on < md to prevent mobile dual '+' button collision
      const newTaskBtn = harness.container.querySelector('[data-testid="tasks-header-new-task"]');
      expect(newTaskBtn?.className).toContain("hidden md:inline-flex");

      // Press 'j' in Board mode -> selects first card
      act(() => {
        window.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "j", bubbles: true }));
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-slot="task-item-card"][data-selected="true"]') !== null,
        { label: "board card selected via j" },
      );

      // Press 'p' -> opens Priority Picker popover instead of blind cycling
      act(() => {
        window.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "p", bubbles: true }));
      });
      await waitForCondition(
        () => document.body.querySelector('[data-testid="task-priority-picker"]') !== null,
        { label: "priority picker opened on P" },
      );

      // Press '1' inside picker -> sets p1 cleanly
      const picker = document.body.querySelector('[data-testid="task-priority-picker"]') as HTMLElement;
      act(() => {
        picker.dispatchEvent(
          new harness!.window.KeyboardEvent("keydown", { key: "1", bubbles: true }),
        );
      });
      await waitForCondition(() => patches.length === 1, { label: "priority p1 patch dispatched" });
      expect(patches[0]?.patch).toEqual({ priority: "p1" });

      // Press 'Enter' in Board mode -> opens TaskDetailDrawer instead of leaving route
      act(() => {
        window.dispatchEvent(new harness!.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
      });
      await waitForCondition(
        () => document.body.querySelector('[data-testid="task-detail-property-strip"]') !== null,
        { label: "board Enter opens detail drawer" },
      );
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });

  it("renders Due label and distinct non-calendar trigger icon on TaskDetailPropertyStrip deadline", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const item = makeTask({ id: "nod_deadline", title: "Finish specs" });
    const handle = await renderWithApp(
      <TaskDetailPropertyStrip
        dueDateDraft="2026-12-20"
        durationDraft={null}
        item={item}
        onDeadlineChange={() => {}}
        onRecurrenceSelect={() => {}}
        onScheduleChange={() => {}}
        onSelectPriority={() => {}}
        priorityDraft="p2"
        readonly={false}
        recurrenceDraft=""
        scheduledDateDraft="2026-12-10"
        startTimeDraft=""
        todayDate="2026-12-06"
      />,
      { container: harness.container },
    );

    try {
      const strip = harness.container.querySelector('[data-testid="task-detail-property-strip"]');
      const buttons = strip?.querySelectorAll("button") ?? [];
      expect(buttons.length).toBeGreaterThanOrEqual(3);
      expect(buttons[2]?.getAttribute("aria-label")).toBe("Deadline (Due)");
      expect(buttons[2]?.textContent).toContain("Due 2026-12-20");
    } finally {
      await handle.unmount();
    }
  });
});
