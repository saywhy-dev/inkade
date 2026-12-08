import { describe, expect, test } from "bun:test";
import { enUS, zhCN } from "@inkade/i18n";
import {
  computeTomorrowMorningIso,
  formatInboxExcerptPreview,
  isInboxSnoozeActive,
} from "./inbox-helpers.ts";

describe("Inbox excerpt preview normalization & 1-tap triage helpers", () => {
  test("joins heading and body lines with middle dot instead of gluing words together", () => {
    expect(
      formatInboxExcerptPreview(
        "Designing for Clarity & Deference\nGreat mobile interfaces stay calm and focused.",
        "Apple HIG",
      ),
    ).toBe("Designing for Clarity & Deference · Great mobile interfaces stay calm and focused.");

    expect(
      formatInboxExcerptPreview(
        "# Clip Title\n\n## Key Principle\n\nContent starts here.",
        "Clip Title",
      ),
    ).toBe("Key Principle · Content starts here.");

    expect(
      formatInboxExcerptPreview(
        "First complete sentence.\nSecond sentence follows.",
        "Different Title",
      ),
    ).toBe("First complete sentence. Second sentence follows.");
  });

  test("returns undefined for empty or duplicate-only excerpts", () => {
    expect(formatInboxExcerptPreview(undefined, "Title")).toBeUndefined();
    expect(formatInboxExcerptPreview("   ", "Title")).toBeUndefined();
    expect(formatInboxExcerptPreview("# Exact Title", "Exact Title")).toBeUndefined();
  });

  test("computeTomorrowMorningIso schedules an active future snooze and all 3 dock keys are symmetric", () => {
    const now = new Date(2026, 11, 8, 14, 30, 0, 0);
    const tomorrowMorningIso = computeTomorrowMorningIso(now);
    const parsed = new Date(tomorrowMorningIso);

    expect(parsed.getFullYear()).toBe(2026);
    expect(parsed.getMonth()).toBe(11);
    expect(parsed.getDate()).toBe(9);
    expect(parsed.getHours()).toBe(9);
    expect(parsed.getMinutes()).toBe(0);
    expect(isInboxSnoozeActive(tomorrowMorningIso, now.getTime())).toBe(true);

    for (const key of ["triageLater", "triageMoveSpace", "triageFullDoc"] as const) {
      expect(zhCN.mobile.inbox[key].trim().length).toBeGreaterThan(0);
      expect(enUS.mobile.inbox[key].trim().length).toBeGreaterThan(0);
    }
  });
});
