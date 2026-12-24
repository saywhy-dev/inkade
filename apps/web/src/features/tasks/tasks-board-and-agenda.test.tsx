import "../../test-utils/bootstrap-dom.ts";
import { afterAll, afterEach, describe, expect, it } from "bun:test";
import {
  asProjectId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  type Space,
  type TaskRecord,
  type WorkspaceMember,
} from "@inkade/core";
import { parseQuickTaskSyntax } from "@inkade/core/schedule-runtime";
import { InkadeI18nProvider, initInkadeI18n, t as translate } from "@inkade/i18n";
import { createInkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { ToastProvider } from "@inkade/ui";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  makeTestBinding,
  makeTestProject,
  makeTestSpace,
  makeTestTask,
  makeTestWorkflowState,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { agendaPreferencesSchema } from "@inkade/core";
import { AgendaPlanningSidebar } from "./agenda/AgendaPlanningSidebar.tsx";
import { AgendaCalendarToolbar } from "./components/AgendaToolbar.tsx";
import { TaskItemCard } from "./TaskItemCard.tsx";
import { buildBoardUpcomingDropOptions, TasksBoardView } from "./TasksBoardView.tsx";
import { buildTasksBoardColumns, computeBoardDropSchedulePatch } from "./tasks-board-helpers.ts";
import { buildScheduleUpdateInput } from "./tasks-mutation-helpers.ts";

function renderStaticWithProviders(
  node: React.ReactElement,
  locale: "zh-CN" | "en-US" = "en-US",
): string {
  initInkadeI18n(locale);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Number.POSITIVE_INFINITY } },
  });
  const client = createInkadeClient({
    baseUrl: "http://127.0.0.1:0",
    fetch: () => Promise.resolve(new Response("[]", { status: 200 })),
  });
  return renderToStaticMarkup(
    <InkadeI18nProvider locale={locale}>
      <QueryClientProvider client={queryClient}>
        <ToastProvider>
          <InkadeSdkProvider client={client}>{node}</InkadeSdkProvider>
        </ToastProvider>
      </QueryClientProvider>
    </InkadeI18nProvider>,
  );
}

const SAMPLE_SPACE: Space = makeTestSpace({
  id: asSpaceId("spc_eng"),
  workspaceId: asWorkspaceId("ws_1"),
  name: "Engineering",
});

describe("Tasks V2 cards, WorkflowState board columns & quick-syntax", () => {
  afterEach(() => {
    initInkadeI18n("en-US");
  });
  afterAll(() => {
    initInkadeI18n("zh-CN");
  });

  it("renders TaskItemCard with taskKey, workflowState badge, project pill, human assignee, and AI delegate chip", () => {
    const project = makeTestProject({ id: asProjectId("prj_1"), name: "Kernel V2", keyPrefix: "KRN" });
    const wf = makeTestWorkflowState({ id: asWorkflowStateId("wfs_doing"), name: "In Progress", category: "started" });
    const binding = makeTestBinding({
      id: asThreadBindingId("bnd_1"),
      target: { entityType: "task", entityId: asTaskId("tsk_1") },
      adeKind: "codex",
      title: "Verify telemetry migration",
      status: "running",
    });
    const assignee: WorkspaceMember = {
      workspaceId: asWorkspaceId("ws_1"),
      userId: asUserId("usr_bob"),
      email: "bob@inkade.local",
      name: "Bob",
      role: "editor",
      joinedAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };
    const task: TaskRecord = makeTestTask({
      id: asTaskId("tsk_1"),
      spaceId: SAMPLE_SPACE.id,
      projectId: project.id,
      statusId: wf.id,
      taskKey: "KRN-1",
      title: "Ship enterprise telemetry #infra",
      priority: "p1",
      assigneeId: assignee.userId,
      delegatedBindingId: binding.id,
      scheduledDate: "2026-11-25",
      scheduledStartMin: 14 * 60 + 30,
      scheduledSlot: "afternoon",
      durationMin: 90,
      dueDate: "2026-11-25",
      recurrenceRule: "weekly",
    });

    const html = renderStaticWithProviders(
      <TaskItemCard
        assignee={assignee}
        bindings={[binding]}
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        project={project}
        showTaskKey
        space={SAMPLE_SPACE}
        task={task}
        todayDate="2026-11-25"
        workflowState={wf}
      />,
    );

    expect(html).toContain("KRN-1");
    expect(html).toContain("In Progress");
    expect(html).toContain("Kernel V2");
    expect(html).toContain("Bob");
    expect(html).toContain("Codex");
    expect(html).toContain("Running");
    expect(html).toContain("14:30");
  });

  it("builds WorkflowState board columns and computes statusId drop patch", () => {
    const todo = makeTestWorkflowState({ id: asWorkflowStateId("wfs_todo"), name: "Todo", category: "unstarted", position: 1 });
    const doing = makeTestWorkflowState({ id: asWorkflowStateId("wfs_doing"), name: "Doing", category: "started", position: 2 });
    const task = makeTestTask({ id: asTaskId("tsk_1"), statusId: todo.id });

    const cols = buildTasksBoardColumns({
      tasks: [task],
      groupBy: "status",
      todayDate: "2026-12-01",
      t: translate,
      workflowStates: [doing, todo],
    });

    expect(cols.map((c) => c.title)).toEqual(["Todo", "Doing"]);
    expect(cols[0]?.items).toHaveLength(1);
    expect(computeBoardDropSchedulePatch(task, cols[1]!, "status", "2026-12-01")).toEqual({
      statusId: doing.id,
    });

    const schedTask = makeTestTask({ id: asTaskId("tsk_sched"), scheduledDate: "2026-12-01" });
    const anytimeCols = buildTasksBoardColumns({
      tasks: [schedTask],
      groupBy: "schedule",
      todayDate: "2026-12-01",
      t: translate,
    });
    const anytimeCol = anytimeCols.find((c) => c.id === "schedule:anytime");
    expect(anytimeCol).toBeDefined();
    expect(computeBoardDropSchedulePatch(schedTask, anytimeCol!, "schedule", "2026-12-01")).toEqual({
      scheduledDate: null,
      scheduledEndDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });
    expect(
      buildScheduleUpdateInput({
        statusId: doing.id,
        orderKey: "m0",
      }),
    ).toEqual({
      statusId: doing.id,
      orderKey: "m0",
    });
  });

  it("parses bilingual quick-add syntax into priority/schedule/duration", () => {
    const parsed = parseQuickTaskSyntax("Review RFC !1 tomorrow morning 45m #arch", new Date(2026, 11, 1));
    expect(parsed.priority).toBe("p1");
    expect(parsed.scheduledDate).toBe("2026-12-02");
    expect(parsed.scheduledSlot).toBe("morning");
    expect(parsed.durationMin).toBe(45);
    expect(parsed.tags).toEqual(["arch"]);
  });

  it("mounts Agenda rail and toolbar on the same 40px task-agenda pane seam", () => {
    const agendaPreferences = agendaPreferencesSchema.parse({});
    const railHtml = renderStaticWithProviders(
      <AgendaPlanningSidebar
        activeDate={WEB_TEST_ISO}
        backlogTasks={[]}
        busyDates={new Set()}
        collapsed={false}
        colorMode="space"
        dragActive={false}
        locale="en-US"
        onColorModeChange={() => undefined}
        onSelectDate={() => undefined}
        onToggleCollapsed={() => undefined}
        onToggleComplete={() => undefined}
        onUpdateSchedule={() => undefined}
        plannedMin={0}
        readonly={false}
        rangeEnd={WEB_TEST_ISO}
        rangeStart={WEB_TEST_ISO}
        schedulePendingTaskId={null}
        todayDate={WEB_TEST_ISO}
        unscheduleDropZoneRef={{ current: null }}
        weekStartsOn={1}
        workHoursEnd="18:00"
        workHoursStart="09:00"
      />,
    );
    const toolbarHtml = renderStaticWithProviders(
      <AgendaCalendarToolbar
        activeDate={WEB_TEST_ISO}
        agenda={agendaPreferences}
        calendarView="timeGridDay"
        externalCount={0}
        onNext={() => undefined}
        onPatchAgenda={() => undefined}
        onPrev={() => undefined}
        onSwitchView={() => undefined}
        onToday={() => undefined}
        onToggleSidebar={() => undefined}
        plannedCount={0}
        sidebarCollapsed={false}
        todayDate={WEB_TEST_ISO}
        totalPlannedMin={0}
        visibleRange={{ start: WEB_TEST_ISO, end: WEB_TEST_ISO }}
      />,
    );

    for (const html of [railHtml, toolbarHtml]) {
      expect(html).toContain('data-pane-header="true"');
      expect(html).toContain('data-pane-seam-group="tasks-agenda"');
      expect(html).toContain("h-[var(--inkade-pane-header-h)]");
      const headerTag = /<div[^>]*data-pane-header="true"[^>]*>/.exec(html)?.[0] ?? "";
      expect(headerTag).toContain("flex-nowrap");
      expect(headerTag).not.toContain("flex-wrap");
      expect(html).not.toContain("py-2.5");
    }
  });

  it("renders compact 11px pills and preserves fixed rail placeholder slots in single-line task rows", () => {
    const wf = makeTestWorkflowState({
      id: asWorkflowStateId("wfs_rail_doing"),
      name: "In Progress",
      category: "started",
    });
    const hiddenTask = makeTestTask({
      id: asTaskId("tsk_rail_hidden"),
      statusId: wf.id,
      priority: "none",
      scheduledDate: "2026-11-25",
    });
    const hiddenHtml = renderStaticWithProviders(
      <TaskItemCard
        hideRepeatedDate
        hideRepeatedStatus
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        showDetails={false}
        task={hiddenTask}
        todayDate="2026-11-25"
        workflowState={wf}
      />,
    );

    expect(hiddenHtml).toContain('data-slot="task-rail-status-placeholder"');
    expect(hiddenHtml).toContain('data-slot="task-rail-priority-placeholder"');
    expect(hiddenHtml).toContain('data-slot="task-rail-date-placeholder"');
    for (const placeholderClass of [
      "hidden xl:inline-block xl:w-[5.75rem] xl:shrink-0",
      "hidden xl:inline-block xl:w-10 xl:shrink-0",
      "hidden xl:inline-block xl:w-36 xl:shrink-0",
    ]) {
      expect(hiddenHtml).toContain(placeholderClass);
    }
    expect(hiddenHtml).not.toContain('data-slot="task-workflow-state-pill"');
    expect(hiddenHtml).not.toContain('data-slot="task-scheduled-date-badge"');

    const visibleTask = makeTestTask({
      id: asTaskId("tsk_rail_visible"),
      statusId: wf.id,
      priority: "p2",
      scheduledDate: "2026-11-26",
    });
    const visibleHtml = renderStaticWithProviders(
      <TaskItemCard
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        showDetails={false}
        task={visibleTask}
        todayDate="2026-11-25"
        workflowState={wf}
      />,
    );
    const pillTag =
      /<span[^>]*data-slot="task-workflow-state-pill"[^>]*>/.exec(visibleHtml)?.[0] ?? "";
    expect(pillTag).toContain("px-1.5");
    expect(pillTag).toContain("h-[var(--inkade-pill-h-compact)]");
    expect(pillTag).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");
    expect(pillTag).toContain("text-[length:var(--inkade-pill-text)]");
    expect(pillTag).toContain("leading-none");
    expect(pillTag).toContain("border-indigo-500/25");
    expect(pillTag).not.toContain("py-[2px]");
    expect(pillTag).toContain("xl:w-[5.75rem]");
    expect(pillTag).toContain("xl:shrink-0");
    expect(pillTag).toContain("xl:justify-center");
    expect(visibleHtml).toContain('data-slot="task-priority-badge"');

    const dateTag =
      /<span[^>]*data-slot="task-scheduled-date-badge"[^>]*>/.exec(visibleHtml)?.[0] ?? "";
    expect(dateTag).toContain("text-[11px]");
    expect(dateTag).toContain("leading-[1.2]");
    expect(dateTag).toContain("xl:w-36");
    expect(visibleHtml).toContain("· Tomorrow");
    expect(visibleHtml).not.toContain('data-slot="task-rail-status-placeholder"');
    expect(visibleHtml).not.toContain('data-slot="task-rail-priority-placeholder"');
    expect(visibleHtml).not.toContain('data-slot="task-rail-date-placeholder"');

    const todayTask = makeTestTask({
      id: asTaskId("tsk_rail_today"),
      statusId: wf.id,
      priority: "p1",
      scheduledDate: "2026-11-25",
    });
    const todayHtml = renderStaticWithProviders(
      <TaskItemCard
        onToggleComplete={() => {}}
        onUpdateSchedule={() => {}}
        showDetails={false}
        task={todayTask}
        todayDate="2026-11-25"
        workflowState={wf}
      />,
    );
    const todayDateTag =
      /<span[^>]*data-slot="task-scheduled-date-badge"[^>]*>/.exec(todayHtml)?.[0] ?? "";
    expect(todayDateTag).toContain("text-primary");
    expect(todayHtml).toContain("· Today");
  });

  it("renders task sync issue badge on TasksBoardView cards", () => {
    const failedTask = makeTestTask({
      id: asTaskId("tsk_board_issue"),
      spaceId: SAMPLE_SPACE.id,
      title: "Failed sync board card",
    });
    const html = renderStaticWithProviders(
      <TasksBoardView
        onToggleComplete={() => undefined}
        onUpdateSchedule={() => undefined}
        spacesById={new Map([[SAMPLE_SPACE.id, SAMPLE_SPACE]])}
        taskSyncIssues={
          new Map([
            [
              failedTask.id,
              {
                kind: "dead_letter",
                mutationId: "dl_board_1",
                errorCode: "FORBIDDEN",
                errorMessage: "Denied",
              },
            ],
          ])
        }
        tasks={[failedTask]}
        todayDate="2026-11-25"
      />,
    );
    expect(html).toContain('data-testid="task-sync-issue-badge"');
  });

  it("deduplicates board upcoming drop target dates on Sundays and Fridays", () => {
    // Sunday 2026-12-27: tomorrow and next Monday are both 2026-12-28.
    const sundayOptions = buildBoardUpcomingDropOptions("2026-12-27");
    expect(sundayOptions.map((o) => o.targetDate)).toEqual(["2026-12-28", "2026-12-30"]);
    expect(sundayOptions.map((o) => o.key)).toEqual(["tomorrow", "in_three_days"]);

    // Friday 2026-12-25: in 3 days and next Monday are both 2026-12-28.
    const fridayOptions = buildBoardUpcomingDropOptions("2026-12-25");
    expect(fridayOptions.map((o) => o.targetDate)).toEqual(["2026-12-26", "2026-12-28"]);
    expect(fridayOptions.map((o) => o.key)).toEqual(["tomorrow", "in_three_days"]);

    // Saturday 2026-12-26: +1 Sun, +2 Mon, +3 Tue are all distinct.
    const saturdayOptions = buildBoardUpcomingDropOptions("2026-12-26");
    expect(saturdayOptions.map((o) => o.targetDate)).toEqual(["2026-12-27", "2026-12-29", "2026-12-28"]);
  });
});
