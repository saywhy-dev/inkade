import { describe, expect, test } from "bun:test";
import { buildBulkSchedulePresetPatch } from "./TasksBulkActionBar.tsx";

describe("buildBulkSchedulePresetPatch", () => {
  test("bulk Anytime clears the start minute as well as the slot", () => {
    expect(buildBulkSchedulePresetPatch({ id: "anytime", targetDate: null })).toEqual({
      scheduledDate: null,
      scheduledSlot: null,
      scheduledStartMin: null,
    });
  });

  test("dated presets only move the date", () => {
    expect(buildBulkSchedulePresetPatch({ id: "tomorrow", targetDate: "2026-12-11" })).toEqual({
      scheduledDate: "2026-12-11",
    });
  });
});
