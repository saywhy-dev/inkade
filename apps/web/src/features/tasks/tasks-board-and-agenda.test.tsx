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
  parseQuickTaskSyntax,
  type Space,
  type TaskRecord,
  type WorkspaceMember,
} from "@inkade/core";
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
import { TaskItemCard } from "./TaskItemCard.tsx";
import { buildTasksBoardColumns, computeBoardDropSchedulePatch } from "./tasks-board-helpers.ts";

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
  });

  it("parses bilingual quick-add syntax into priority/schedule/duration", () => {
    const parsed = parseQuickTaskSyntax("Review RFC !1 tomorrow morning 45m #arch", new Date(2026, 11, 1));
    expect(parsed.priority).toBe("p1");
    expect(parsed.scheduledDate).toBe("2026-12-02");
    expect(parsed.scheduledSlot).toBe("morning");
    expect(parsed.durationMin).toBe(45);
    expect(parsed.tags).toEqual(["arch"]);
  });
});
