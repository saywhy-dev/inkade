import { describe, expect, it } from "bun:test";

import {
  defaultStartMinForSlot,
  formatScheduledStartMin,
  parseScheduledTimeHm,
  slotForScheduledStartMin,
  TASK_DURATION_MINUTES,
  TASK_SCHEDULE_SLOTS,
} from "./schedule.ts";

describe("task schedule constants and time calculations", () => {
  it("exposes supported schedule slots and preset durations", () => {
    expect(TASK_SCHEDULE_SLOTS).toEqual(["today", "morning", "afternoon", "evening"]);
    expect(TASK_DURATION_MINUTES).toEqual([15, 30, 45, 60, 90, 120]);
  });

  it("slotForScheduledStartMin maps boundary minutes across morning, afternoon, and evening", () => {
    expect(slotForScheduledStartMin(0)).toBe("morning");
    expect(slotForScheduledStartMin(719)).toBe("morning");
    expect(slotForScheduledStartMin(720)).toBe("afternoon");
    expect(slotForScheduledStartMin(1079)).toBe("afternoon");
    expect(slotForScheduledStartMin(1080)).toBe("evening");
    expect(slotForScheduledStartMin(1439)).toBe("evening");
  });

  it("defaultStartMinForSlot returns canonical start minutes for every slot", () => {
    expect(defaultStartMinForSlot("morning")).toBe(9 * 60);
    expect(defaultStartMinForSlot("afternoon")).toBe(14 * 60);
    expect(defaultStartMinForSlot("evening")).toBe(19 * 60 + 30);
    expect(defaultStartMinForSlot("today")).toBe(9 * 60);
  });

  it("formatScheduledStartMin clamps to [0, 1439] and round-trips symmetrically with parseScheduledTimeHm", () => {
    expect(formatScheduledStartMin(-30)).toBe("00:00");
    expect(formatScheduledStartMin(0)).toBe("00:00");
    expect(formatScheduledStartMin(545.4)).toBe("09:05");
    expect(formatScheduledStartMin(1439)).toBe("23:59");
    expect(formatScheduledStartMin(1440)).toBe("23:59");
    expect(formatScheduledStartMin(2000)).toBe("23:59");
    expect(formatScheduledStartMin(Number.NaN)).toBe("00:00");

    expect(parseScheduledTimeHm("00:00")).toBe(0);
    expect(parseScheduledTimeHm("  09:05  ")).toBe(545);
    expect(parseScheduledTimeHm("23:59")).toBe(1439);
    expect(parseScheduledTimeHm("24:00")).toBeNull();
    expect(parseScheduledTimeHm("25:00")).toBeNull();
    expect(parseScheduledTimeHm("12:60")).toBeNull();
    expect(parseScheduledTimeHm("9:00")).toBeNull();
    expect(parseScheduledTimeHm("invalid")).toBeNull();

    for (const mins of [-10, 0, 1, 540, 720, 1080, 1439, 1440, 9999]) {
      const formatted = formatScheduledStartMin(mins);
      const parsed = parseScheduledTimeHm(formatted);
      const expected = Math.max(0, Math.min(1439, Math.round(mins)));
      expect(parsed).toBe(expected);
    }
  });
});
