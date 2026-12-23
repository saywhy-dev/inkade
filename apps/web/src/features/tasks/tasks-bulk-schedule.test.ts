import { describe, expect, test } from "bun:test";
import { asProjectId, asSpaceId, asTaskId, asWorkflowStateId } from "@inkade/core";
import { makeTestProject, makeTestTask, makeTestWorkflowState } from "../../test-utils/factories.ts";
import {
  buildBulkSchedulePresetPatch,
  canSelectAllVisibleTasks,
  filterBulkMetaBySelection,
} from "./TasksBulkActionBar.tsx";

describe("buildBulkSchedulePresetPatch", () => {
  test("bulk Anytime clears the start minute and duration as well as the slot", () => {
    expect(buildBulkSchedulePresetPatch({ id: "anytime", targetDate: null })).toEqual({
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });
  });

  test("dated presets only move the date", () => {
    expect(buildBulkSchedulePresetPatch({ id: "tomorrow", targetDate: "2026-12-11" })).toEqual({
      scheduledDate: "2026-12-11",
    });
  });
});

describe("filterBulkMetaBySelection", () => {
  test("filters projects and workflow states by the selected tasks space and project", () => {
    const spcA = asSpaceId("spc_a");
    const spcB = asSpaceId("spc_b");
    const prjA = asProjectId("prj_a");
    const prjB = asProjectId("prj_b");
    const states = [
      makeTestWorkflowState({ id: asWorkflowStateId("wf_ws"), scopeType: "workspace", scopeId: null }),
      makeTestWorkflowState({ id: asWorkflowStateId("wf_sa"), scopeType: "space", scopeId: spcA }),
      makeTestWorkflowState({ id: asWorkflowStateId("wf_sb"), scopeType: "space", scopeId: spcB }),
      makeTestWorkflowState({ id: asWorkflowStateId("wf_pa"), scopeType: "project", scopeId: prjA }),
      makeTestWorkflowState({ id: asWorkflowStateId("wf_pb"), scopeType: "project", scopeId: prjB }),
    ];
    const projects = [
      makeTestProject({ id: prjA, spaceId: spcA, archivedAt: null }),
      makeTestProject({ id: prjB, spaceId: spcB, archivedAt: null }),
    ];

    const singleSpace = filterBulkMetaBySelection(
      [makeTestTask({ spaceId: spcA, projectId: prjA })],
      states,
      projects,
    );
    expect(singleSpace.projects.map((p) => p.id)).toEqual([prjA]);
    expect(singleSpace.workflowStates.map((wf) => wf.id)).toEqual([
      asWorkflowStateId("wf_ws"),
      asWorkflowStateId("wf_sa"),
      asWorkflowStateId("wf_pa"),
    ]);

    const crossSpace = filterBulkMetaBySelection(
      [
        makeTestTask({ spaceId: spcA, projectId: prjA }),
        makeTestTask({ spaceId: spcB, projectId: prjB }),
      ],
      states,
      projects,
    );
    expect(crossSpace.projects).toEqual([]);
    expect(crossSpace.workflowStates.map((wf) => wf.id)).toEqual([asWorkflowStateId("wf_ws")]);
  });
});

describe("canSelectAllVisibleTasks", () => {
  test("accounts for hidden selected items instead of comparing total selectedCount", () => {
    const visible = [
      makeTestTask({ id: asTaskId("tsk_vis_a"), title: "A" }),
      makeTestTask({ id: asTaskId("tsk_vis_b"), title: "B" }),
      makeTestTask({ id: asTaskId("tsk_vis_c"), title: "C" }),
    ];
    const hidden1 = makeTestTask({ id: asTaskId("tsk_hid_1"), title: "Hidden 1" });
    const hidden2 = makeTestTask({ id: asTaskId("tsk_hid_2"), title: "Hidden 2" });

    // 1 visible + 2 hidden selected => selectedCount === visible.length, yet B and C are unselected.
    expect(canSelectAllVisibleTasks(visible, [visible[0]!.id, hidden1.id, hidden2.id])).toBe(true);
    // Duplicate IDs still keep unselected visible items selectable.
    expect(canSelectAllVisibleTasks(visible, [visible[0]!.id, visible[0]!.id, visible[0]!.id])).toBe(true);
    // All visible selected (plus hidden items) => cannot select more.
    expect(
      canSelectAllVisibleTasks(visible, [visible[0]!.id, visible[1]!.id, visible[2]!.id, hidden1.id]),
    ).toBe(false);
    // Empty visible list => false.
    expect(canSelectAllVisibleTasks([], [hidden1.id])).toBe(false);
  });
});
