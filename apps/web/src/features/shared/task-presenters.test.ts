import { describe, expect, it } from "bun:test";
import {
  AGENDA_CONFIG,
  clampAgendaDurationMin,
  getTaskPriorityLabelKey,
  getTaskRecurrenceLabelKey,
  getTaskSlotLabelKey,
  getWorkflowStateCategoryStyle,
  resolveTaskDisplayTitle,
  TASK_PRIORITY_META,
  TASK_PRIORITY_STYLES,
} from "./task-presenters.ts";

describe("shared task-presenters", () => {
  it("resolves task display title for first-class tasks and outline items with trailing inline tags stripped", () => {
    expect(
      resolveTaskDisplayTitle({
        title: "Ship telemetry #infra #p1",
      }),
    ).toBe("Ship telemetry");

    expect(
      resolveTaskDisplayTitle({
        contentText: "Ship telemetry #infra #p1",
        contentMarkdown: "Ship telemetry #infra #p1",
      }),
    ).toBe("Ship telemetry");

    // Leaves content untouched if all text is hashtags
    expect(
      resolveTaskDisplayTitle({
        title: "#infra",
      }),
    ).toBe("#infra");

    // Falls back to contentMarkdown and untitled fallback cleanly
    expect(
      resolveTaskDisplayTitle(
        {
          contentText: "",
          contentMarkdown: "Draft release notes #docs",
        },
        "Untitled",
      ),
    ).toBe("Draft release notes");

    expect(
      resolveTaskDisplayTitle(
        {
          title: "",
          contentText: "",
          contentMarkdown: "",
        },
        "Untitled",
      ),
    ).toBe("Untitled");
  });

  it("maps priority, slot, recurrence, and workflow category descriptors completely", () => {
    expect(TASK_PRIORITY_STYLES.p1.iconClass).toContain("text-red");
    expect(getTaskPriorityLabelKey("p1")).toBe("tasks.priorityP1");
    expect(getTaskPriorityLabelKey("p2", true)).toBe("tasks.priorityShortP2");
    expect(getTaskPriorityLabelKey("none")).toBe("tasks.priorityNone");
    expect(getTaskPriorityLabelKey(null)).toBe("tasks.priorityNone");

    expect(getTaskSlotLabelKey("morning")).toBe("tasks.slotMorning");
    expect(getTaskSlotLabelKey("afternoon")).toBe("tasks.slotAfternoon");
    expect(getTaskSlotLabelKey("evening")).toBe("tasks.slotEvening");

    expect(getTaskRecurrenceLabelKey("daily")).toBe("tasks.recurrenceDaily");
    expect(getTaskRecurrenceLabelKey("FREQ=WEEKLY;BYDAY=MO,WE")).toBe("tasks.recurrenceCustom");

    expect(getWorkflowStateCategoryStyle("started").dotClass).toContain("bg-indigo");
    expect(getWorkflowStateCategoryStyle("completed").dotClass).toContain("bg-emerald");
    expect(getWorkflowStateCategoryStyle(null).dotClass).toContain("bg-sky");

    expect(TASK_PRIORITY_META.map((m) => [m.priority, m.shortcut])).toEqual([
      ["p1", "1"],
      ["p2", "2"],
      ["p3", "3"],
      ["p4", "4"],
      ["none", "0"],
    ]);
    for (const meta of TASK_PRIORITY_META) {
      expect(TASK_PRIORITY_STYLES[meta.priority]).toEqual({
        iconClass: meta.iconClass,
        dotClass: meta.dotClass,
        pillClass: meta.pillClass,
      });
      expect(getTaskPriorityLabelKey(meta.priority)).toBe(meta.labelKey);
    }
  });

  it("exposes AGENDA_CONFIG and clamps agenda durations safely", () => {
    expect(AGENDA_CONFIG.startHour).toBe(6);
    expect(AGENDA_CONFIG.endHour).toBe(22);
    expect(AGENDA_CONFIG.endHourBound).toBe(22.5);
    expect(AGENDA_CONFIG.defaultDurationMin).toBe(30);

    expect(clampAgendaDurationMin(null)).toBe(30);
    expect(clampAgendaDurationMin(undefined)).toBe(30);
    expect(clampAgendaDurationMin(Number.NaN)).toBe(30);
    expect(clampAgendaDurationMin(5)).toBe(15);
    expect(clampAgendaDurationMin(90)).toBe(90);
    expect(clampAgendaDurationMin(999)).toBe(480);
  });
});
