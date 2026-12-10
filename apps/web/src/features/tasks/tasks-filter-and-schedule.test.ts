import { describe, expect, it } from "bun:test";
import { asSpaceId, type SavedViewTaskFilter } from "@inkade/core";
import { buildQuickSchedulePresets } from "./schedule-presets.ts";
import {
  countActiveTaskFilters,
  DEFAULT_TASK_FILTER_STATE,
  deserializeSavedViewTaskFilter,
  serializeTaskFilterToUrl,
} from "./task-filters.ts";

describe("tasks filter model & schedule presets", () => {
  it("serializes and deserializes TaskFilterState without sentinel string leaks", () => {
    const emptyCount = countActiveTaskFilters(DEFAULT_TASK_FILTER_STATE);
    expect(emptyCount).toBe(0);

    const activeState = {
      status: "open" as const,
      priority: "p1" as const,
      sourceEngine: "markdown" as const,
      spaceId: asSpaceId("spc_work"),
      tag: "infra",
      query: "telemetry",
    };

    expect(countActiveTaskFilters(activeState)).toBe(4);

    const urlPatch = serializeTaskFilterToUrl(activeState);
    expect(urlPatch).toEqual({
      priority: "p1",
      engine: "markdown",
      space: asSpaceId("spc_work"),
      tag: "infra",
      q: "telemetry",
    });

    const clearedPatch = serializeTaskFilterToUrl(DEFAULT_TASK_FILTER_STATE);
    expect(clearedPatch).toEqual({
      priority: undefined,
      engine: undefined,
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
      priority: "p2",
      sourceEngine: "outline",
      spaceId: asSpaceId("spc_ops"),
      tag: "release",
      query: "check",
    };

    const parsed = deserializeSavedViewTaskFilter(saved);
    expect(parsed.resolvedStatus).toBe("done");
    expect(parsed.filterState).toEqual({
      status: "completed",
      priority: "p2",
      sourceEngine: "outline",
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
      scheduledSlot: "today",
    });
    expect(presets[3]?.patch).toEqual({
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
    });
  });
});
