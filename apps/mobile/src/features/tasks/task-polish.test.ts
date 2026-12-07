import { describe, expect, test } from "bun:test";
import { classifyTaskDateTone } from "./task-helpers.ts";

describe("Tasks visual date tone classification", () => {
  test("classifies overdue, today, upcoming, none, and completed past-date tasks cleanly", () => {
    const todayIso = "2026-12-07";

    expect(classifyTaskDateTone(null, todayIso, false)).toBe("none");
    expect(classifyTaskDateTone("2026-12-06", todayIso, false)).toBe("overdue");
    expect(classifyTaskDateTone("2026-12-07", todayIso, false)).toBe("today");
    expect(classifyTaskDateTone("2026-12-08", todayIso, false)).toBe("upcoming");

    // Completed tasks from past dates should not flash red as overdue.
    expect(classifyTaskDateTone("2026-12-05", todayIso, true)).toBe("upcoming");
    expect(classifyTaskDateTone("2026-12-07", todayIso, true)).toBe("today");
  });
});
