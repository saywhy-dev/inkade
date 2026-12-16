import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { asProjectId, asSpaceId } from "@inkade/core";
import { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { makeTestProject, makeTestSpace } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { TasksHeaderBar } from "./TasksHeaderBar.tsx";
import {
  filterProjectsForSpace,
  resolveProjectSelectionAfterSpaceChange,
  resolveSpaceAfterProjectSelection,
} from "./tasks-quick-add-scope.ts";

describe("Wave 1A tasks fixes", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  test("quick-add project scope helpers never keep a cross-space selection", () => {
    const spaceA = asSpaceId("spc_a");
    const spaceB = asSpaceId("spc_b");
    const projectA = makeTestProject({ id: asProjectId("prj_a"), spaceId: spaceA });
    const projectB = makeTestProject({ id: asProjectId("prj_b"), spaceId: spaceB });
    const projects = [projectA, projectB];

    expect(filterProjectsForSpace(projects, spaceA).map((p) => p.id)).toEqual([projectA.id]);
    expect(resolveProjectSelectionAfterSpaceChange(projects, projectA.id, spaceB)).toBeNull();
    expect(resolveSpaceAfterProjectSelection(projects, projectB.id)).toBe(spaceB);
  });

  test("TasksHeaderBar + button calls the inline quick-add callback", async () => {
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
        onShowCompletedInAllChange={() => undefined}
        onToggleQuickAdd={() => {
          clicks += 1;
        }}
        onViewModeChange={() => undefined}
        quickAddExpanded={false}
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

  test("space-scoped quick-add options exclude projects from other spaces", () => {
    const spaceA = makeTestSpace({ id: asSpaceId("spc_a") });
    const projectA = makeTestProject({ id: asProjectId("prj_a"), spaceId: spaceA.id });
    const projectB = makeTestProject({
      id: asProjectId("prj_b"),
      spaceId: asSpaceId("spc_b"),
    });
    expect(filterProjectsForSpace([projectA, projectB], spaceA.id)).toEqual([projectA]);
  });
});
