import { describe, expect, it } from "bun:test";
import {
  AGENDA_CONFIG,
  clampAgendaDurationMin,
  getTaskPriorityLabelKey,
  getTaskRecurrenceLabelKey,
  getTaskSlotLabelKey,
  getTaskSourceEngineBadgeKey,
  isMarkdownTaskItem,
  resolveTaskDisplayTitle,
  TASK_PRIORITY_STYLES,
} from "./task-presenters.ts";

describe("shared task-presenters", () => {
  it("resolves task display title with trailing inline tags stripped", () => {
    expect(
      resolveTaskDisplayTitle({
        contentText: "Ship telemetry #infra #p1",
        contentMarkdown: "Ship telemetry #infra #p1",
      }),
    ).toBe("Ship telemetry");

    // Leaves content untouched if all text is hashtags
    expect(
      resolveTaskDisplayTitle({
        contentText: "#infra",
        contentMarkdown: "#infra",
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
          contentText: "",
          contentMarkdown: "",
        },
        "Untitled",
      ),
    ).toBe("Untitled");
  });

  it("identifies markdown tasks from either sourceEngine or document kind", () => {
    expect(isMarkdownTaskItem({ sourceEngine: "markdown", document: { kind: "outline" } })).toBe(true);
    expect(isMarkdownTaskItem({ sourceEngine: "outline", document: { kind: "article" } })).toBe(true);
    expect(isMarkdownTaskItem({ sourceEngine: "outline", document: { kind: "clip" } })).toBe(true);
    expect(isMarkdownTaskItem({ sourceEngine: "outline", document: { kind: "outline" } })).toBe(false);
    expect(isMarkdownTaskItem({ document: { kind: "outline" } })).toBe(false);
  });

  it("maps priority, slot, recurrence, and engine descriptor keys completely", () => {
    expect(TASK_PRIORITY_STYLES.p1.iconClass).toContain("text-red");
    expect(getTaskPriorityLabelKey("p1")).toBe("tasks.priorityP1");
    expect(getTaskPriorityLabelKey("p2", true)).toBe("tasks.priorityShortP2");
    expect(getTaskPriorityLabelKey("none")).toBe("tasks.priorityNone");
    expect(getTaskPriorityLabelKey(null)).toBe("tasks.priorityNone");

    expect(getTaskSlotLabelKey("morning")).toBe("tasks.slotMorning");
    expect(getTaskSlotLabelKey("afternoon")).toBe("tasks.slotAfternoon");
    expect(getTaskSlotLabelKey("evening")).toBe("tasks.slotEvening");
    expect(getTaskSlotLabelKey("today")).toBe("tasks.slotToday");

    expect(getTaskRecurrenceLabelKey("daily")).toBe("tasks.recurrenceDaily");
    expect(getTaskRecurrenceLabelKey("custom")).toBe("tasks.recurrenceCustom");

    expect(getTaskSourceEngineBadgeKey("markdown", "article")).toBe("tasks.sourceBadgeArticle");
    expect(getTaskSourceEngineBadgeKey("outline", "clip")).toBe("tasks.sourceBadgeClip");
    expect(getTaskSourceEngineBadgeKey("outline", "outline")).toBe("tasks.sourceBadgeOutline");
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
