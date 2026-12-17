import { describe, expect, it } from "bun:test";
import { asProjectId, asSpaceId, asWorkflowStateId, type SavedViewTaskFilter } from "@inkade/core";
import { buildQuickSchedulePresets } from "./schedule-presets.ts";
import {
  countActiveTaskFilters,
  DEFAULT_TASK_FILTER_STATE,
  deserializeSavedViewTaskFilter,
  serializeTaskFilterToUrl,
} from "./task-filters.ts";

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
    expect(presets[3]?.patch).toEqual({
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
      durationMin: null,
    });
  });

  it("shares next-week Monday semantics with Native Mobile via @inkade/core", () => {
    const presets = buildQuickSchedulePresets("2026-12-16", null);
    expect(presets.find((p) => p.id === "today")?.patch.scheduledDate).toBe("2026-12-16");
    expect(presets.find((p) => p.id === "tomorrow")?.patch.scheduledDate).toBe("2026-12-17");
    expect(presets.find((p) => p.id === "next_week")?.patch.scheduledDate).toBe("2026-12-21");
  });
});
