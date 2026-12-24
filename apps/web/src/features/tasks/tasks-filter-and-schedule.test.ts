import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asProjectId,
  asSavedViewId,
  asSpaceId,
  asTaskId,
  asWorkflowStateId,
  asWorkspaceId,
  buildClearTaskSchedulePatch,
  type SavedView,
  type SavedViewTaskFilter,
  type TaskRecord,
} from "@inkade/core";
import React, { act } from "react";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { buildTaskScheduleDiscretePatch } from "./hooks/useTaskDraftTextFlusher.ts";
import { useTasksFilterAndUrlState } from "./hooks/useTasksFilterAndUrlState.ts";
import { buildQuickSchedulePresets } from "./schedule-presets.ts";
import {
  countActiveTaskFilters,
  DEFAULT_TASK_FILTER_STATE,
  deserializeSavedViewTaskFilter,
  serializeTaskFilterToSavedView,
  serializeTaskFilterToUrl,
} from "./task-filters.ts";
import type { TasksViewUrlState } from "./types.ts";

describe("tasks V2 filter model & schedule presets", () => {
  it("serializes and deserializes TaskFilterState without sentinel string leaks", () => {
    expect(countActiveTaskFilters(DEFAULT_TASK_FILTER_STATE)).toBe(0);

    const activeState = {
      status: "open" as const,
      statusId: asWorkflowStateId("wfs_doing"),
      priority: "p1" as const,
      projectId: asProjectId("prj_kernel"),
      spaceId: asSpaceId("spc_work"),
      tag: "infra",
      query: "telemetry",
    };

    expect(countActiveTaskFilters(activeState)).toBe(5);

    const urlPatch = serializeTaskFilterToUrl(activeState);
    expect(urlPatch).toEqual({
      statusId: asWorkflowStateId("wfs_doing"),
      priority: "p1",
      project: asProjectId("prj_kernel"),
      space: asSpaceId("spc_work"),
      tag: "infra",
      q: "telemetry",
    });

    const clearedPatch = serializeTaskFilterToUrl(DEFAULT_TASK_FILTER_STATE);
    expect(clearedPatch).toEqual({
      statusId: undefined,
      priority: undefined,
      project: undefined,
      space: undefined,
      tag: undefined,
      q: undefined,
    });
  });

  it("restores SavedViewTaskFilter into typed TaskFilterState with done->completed status", () => {
    const saved: SavedViewTaskFilter = {
      viewMode: "board",
      boardGroup: "priority",
      group: "today",
      status: "completed",
      statusId: asWorkflowStateId("wfs_done"),
      priority: "p2",
      projectId: asProjectId("prj_ops"),
      spaceId: asSpaceId("spc_ops"),
      tag: "release",
      query: "check",
    };

    const parsed = deserializeSavedViewTaskFilter(saved);
    expect(parsed.resolvedStatus).toBe("done");
    expect(parsed.filterState).toEqual({
      status: "completed",
      statusId: asWorkflowStateId("wfs_done"),
      priority: "p2",
      projectId: asProjectId("prj_ops"),
      spaceId: asSpaceId("spc_ops"),
      tag: "release",
      query: "check",
    });
  });

  it("builds schedule presets with localized descriptors and month-day badges", () => {
    const presets = buildQuickSchedulePresets("2026-12-06", null);
    expect(presets.map((p) => p.id)).toEqual([
      "today",
      "tomorrow",
      "next_week",
      "anytime",
    ]);
    expect(presets[0]?.dateLabel).toMatch(/^\d{2}-\d{2}$/);
    expect(presets[0]?.patch).toEqual({
      scheduledDate: "2026-12-06",
    });
    expect(presets[1]?.patch).toEqual({
      scheduledDate: "2026-12-07",
    });
    // Sunday reference -> the coming Monday.
    expect(presets[2]?.patch).toEqual({
      scheduledDate: "2026-12-07",
    });
    expect(presets[3]?.patch).toEqual(buildClearTaskSchedulePatch());
    expect("dueDate" in (presets[3]?.patch ?? {})).toBe(false);
    expect("dueTimeMin" in (presets[3]?.patch ?? {})).toBe(false);
  });

  it("buildTaskScheduleDiscretePatch preserves duration-only updates without emitting scheduledDate: null", () => {
    const unscheduledTask = {
      id: asTaskId("tsk_dur"),
      spaceId: asSpaceId("spc_work"),
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: 30,
      dueDate: "2026-12-20",
      dueTimeMin: 600,
    } as unknown as TaskRecord;

    const durationPatch = buildTaskScheduleDiscretePatch({
      task: unscheduledTask,
      todayDate: "2026-12-12",
      scheduledDateDraft: "",
      startTimeDraft: "",
      durationDraft: 30,
      next: { duration: 45 },
    });
    expect(durationPatch).toEqual({ durationMin: 45 });
    expect("scheduledDate" in durationPatch).toBe(false);

    const clearPatch = buildTaskScheduleDiscretePatch({
      task: { ...unscheduledTask, scheduledDate: "2026-12-12" },
      todayDate: "2026-12-12",
      scheduledDateDraft: "2026-12-12",
      startTimeDraft: "09:00",
      durationDraft: 45,
      next: { date: "" },
    });
    expect(clearPatch).toEqual(buildClearTaskSchedulePatch());
    expect("dueDate" in clearPatch).toBe(false);
  });

  it("shares next-week Monday semantics with Native Mobile via @inkade/core", () => {
    const presets = buildQuickSchedulePresets("2026-12-16", null);
    expect(presets.find((p) => p.id === "today")?.patch.scheduledDate).toBe("2026-12-16");
    expect(presets.find((p) => p.id === "tomorrow")?.patch.scheduledDate).toBe("2026-12-17");
    expect(presets.find((p) => p.id === "next_week")?.patch.scheduledDate).toBe("2026-12-21");
  });

  it("round-trips all 4 extended boardGroupBy modes (schedule/status/priority/project) through SavedView", () => {
    for (const mode of ["schedule", "status", "priority", "project"] as const) {
      const saved = serializeTaskFilterToSavedView(DEFAULT_TASK_FILTER_STATE, {
        viewMode: "board",
        boardGroupBy: mode,
        groupFilter: "all",
        statusFilter: "open",
        filterRules: [],
      });
      const restored = deserializeSavedViewTaskFilter(saved);
      expect(restored.boardGroup).toBe(mode);
    }
  });
});

describe("useTasksFilterAndUrlState URL boardGroup sync (P2-3)", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("writes non-default boardGroup (priority|status|project) to URL, omits schedule default, and resets on browser back", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let latestState: ReturnType<typeof useTasksFilterAndUrlState> | null = null;
    const urlPatches: Partial<TasksViewUrlState>[] = [];

    function Probe({
      urlState,
      onUrlStateChange,
    }: {
      readonly urlState: TasksViewUrlState;
      readonly onUrlStateChange: (patch: Partial<TasksViewUrlState>) => void;
    }): null {
      latestState = useTasksFilterAndUrlState({ urlState, onUrlStateChange });
      return null;
    }

    const handleUrlPatch = (patch: Partial<TasksViewUrlState>) => {
      urlPatches.push(patch);
    };

    rendered = await renderWithApp(
      React.createElement(Probe, {
        urlState: { view: "board", boardGroup: "priority" },
        onUrlStateChange: handleUrlPatch,
      }),
      { container: harness.container },
    );
    expect(latestState!.boardGroupBy).toBe("priority");

    // Switching to "status" writes boardGroup: "status" to the URL so refreshes keep the grouping.
    await act(async () => {
      latestState!.setBoardGroupBy("status");
      await Promise.resolve();
    });
    expect(urlPatches[urlPatches.length - 1]).toEqual({ boardGroup: "status" });
    await rendered.rerender(
      React.createElement(Probe, {
        urlState: { view: "board", boardGroup: "status" },
        onUrlStateChange: handleUrlPatch,
      }),
    );
    expect(latestState!.boardGroupBy).toBe("status");

    await act(async () => {
      latestState!.setBoardGroupBy("project");
      await Promise.resolve();
    });
    expect(urlPatches[urlPatches.length - 1]).toEqual({ boardGroup: "project" });
    await rendered.rerender(
      React.createElement(Probe, {
        urlState: { view: "board", boardGroup: "project" },
        onUrlStateChange: handleUrlPatch,
      }),
    );
    expect(latestState!.boardGroupBy).toBe("project");

    // Default "schedule" omits boardGroup from URL.
    await act(async () => {
      latestState!.setBoardGroupBy("schedule");
      await Promise.resolve();
    });
    expect(urlPatches[urlPatches.length - 1]).toEqual({ boardGroup: undefined });
    await rendered.rerender(
      React.createElement(Probe, {
        urlState: { view: "board" },
        onUrlStateChange: handleUrlPatch,
      }),
    );
    expect(latestState!.boardGroupBy).toBe("schedule");

    // Browser back to ?boardGroup=priority restores priority immediately.
    await rendered.rerender(
      React.createElement(Probe, {
        urlState: { view: "board", boardGroup: "priority" },
        onUrlStateChange: handleUrlPatch,
      }),
    );
    expect(latestState!.boardGroupBy).toBe("priority");

    // Applying a SavedView with boardGroup="status" keeps boardGroup in the URL patch.
    const statusView: SavedView = {
      id: asSavedViewId("view_tasks_status"),
      workspaceId: asWorkspaceId("ws_default"),
      targetEntityType: "task",
      name: "Status Board",
      filter: {
        target: "tasks",
        taskFilter: { viewMode: "board", boardGroup: "status" },
      },
      displayMode: "board",
      groupByField: null,
      visibleColumns: null,
      columnWidths: null,
      sortRules: null,
      sortOrder: 0,
      createdAt: "2026-12-12T00:00:00.000Z",
      updatedAt: "2026-12-12T00:00:00.000Z",
    };
    await act(async () => {
      latestState!.applyTaskSavedView(statusView);
      await Promise.resolve();
    });
    expect(urlPatches[urlPatches.length - 1]).toMatchObject({
      viewId: statusView.id,
      view: "board",
      boardGroup: "status",
    });
    expect(latestState!.boardGroupBy).toBe("status");
  });
});
