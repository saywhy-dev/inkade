import { describe, expect, test } from "bun:test";
import { formatUtcWeekdayName } from "./dates.ts";
import { renderTemplateVariables } from "./template-vars.ts";

describe("template-vars: weekday formatting and placeholder interpolation", () => {
  test("formatUtcWeekdayName returns exact English UTC weekday names for all 7 days", () => {
    const expected = [
      ["2026-11-29T00:00:00.000Z", "Sunday"],
      ["2026-11-30T12:00:00.000Z", "Monday"],
      ["2026-12-01T23:59:59.000Z", "Tuesday"],
      ["2026-12-02T08:00:00.000Z", "Wednesday"],
      ["2026-12-03T08:00:00.000Z", "Thursday"],
      ["2026-12-04T08:00:00.000Z", "Friday"],
      ["2026-12-05T08:00:00.000Z", "Saturday"],
    ] as const;

    for (const [iso, weekday] of expected) {
      expect(formatUtcWeekdayName(new Date(iso))).toBe(weekday);
    }
  });

  test("renderTemplateVariables interpolates strings, numbers, booleans, dotted keys, and blanks missing/null values", () => {
    const rendered = renderTemplateVariables(
      "Daily {{ date }} ({{weekday}}) — count={{count}}, active={{ active }}, missing={{unknown}}, null={{empty}}, dotted={{meta.author}}",
      {
        date: "2026-12-06",
        weekday: "Sunday",
        count: 3,
        active: true,
        empty: null,
        "meta.author": "Ada",
      },
    );

    expect(rendered).toBe(
      "Daily 2026-12-06 (Sunday) — count=3, active=true, missing=, null=, dotted=Ada",
    );

    // Non-placeholder braces remain untouched
    expect(renderTemplateVariables("Keep {single} and {{ invalid space }}", {})).toBe(
      "Keep {single} and {{ invalid space }}",
    );
  });
});
