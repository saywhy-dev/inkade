import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { asProjectId, asSpaceId, asWorkflowStateId } from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { makeTestProject, makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { resolveInitialQuickCaptureDraft } from "../../components/quick-capture/quick-capture-types.ts";
import { TasksHeaderBar } from "./TasksHeaderBar.tsx";

describe("Tasks header & QuickCapture prefill unification", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  test("TasksHeaderBar + button triggers QuickCapture callback", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let clicks = 0;
    rendered = await renderWithApp(
      <TasksHeaderBar
        activeSavedViewId={null}
        boardGroupBy="status"
        canvasWidth="fluid"
        groupFilter="all"
        isReadOnly={false}
        kpiGroups={[]}
        onApplySavedView={() => undefined}
        onBoardGroupByChange={() => undefined}
        onCanvasWidthChange={() => undefined}
        onCreateSavedView={() => undefined}
        onDeleteSavedView={() => undefined}
        onGroupFilterChange={() => undefined}
        onOpenQuickAdd={() => {
          clicks += 1;
        }}
        onShowCompletedInAllChange={() => undefined}
        onViewModeChange={() => undefined}
        savedViewDeletePending={false}
        showCompletedInAll={false}
        taskSavedViews={[]}
        viewMode="list"
      />,
    );
    const button = rendered.container.querySelector<HTMLButtonElement>(
      '[data-testid="tasks-header-new-task"]',
    );
    expect(button).not.toBeNull();
    act(() => {
      button!.click();
    });
    expect(clicks).toBe(1);
  });

  test("QuickCapture prefill preserves board column priority, workflow status, project, and schedule", () => {
    const space = makeTestSpace({ id: asSpaceId("spc_a") });
    const project = makeTestProject({ id: asProjectId("prj_a"), spaceId: space.id });
    const statusId = asWorkflowStateId("wfs_started");
    const init = resolveInitialQuickCaptureDraft(
      {
        intent: "task",
        destination: "space",
        spaceId: space.id,
        projectId: project.id,
        priority: "p1",
        statusId,
        scheduledDate: "2026-12-17",
      },
      asSpaceId("spc_default"),
      { intent: "note", destination: "inbox" },
      null,
    );
    expect(init.formValues.intent).toBe("task");
    expect(init.formValues.destination).toBe("space");
    expect(init.formValues.spaceId).toBe(space.id);
    expect(init.formValues.projectId).toBe(project.id);
    expect(init.formValues.priority).toBe("p1");
    expect(init.formValues.statusId).toBe(statusId);
    expect(init.formValues.scheduledDate).toBe("2026-12-17");
  });
});
