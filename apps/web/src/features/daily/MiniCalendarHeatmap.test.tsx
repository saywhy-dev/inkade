import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { MiniCalendarHeatmap, toWeekStartsOn } from "./MiniCalendarHeatmap.tsx";

const EMPTY_ACTIVITY: readonly never[] = [];

function readWeekdayHeader(container: HTMLElement): readonly string[] {
  const grid = container.querySelector(".grid.grid-cols-7");
  expect(grid).not.toBeNull();
  return Array.from(grid!.querySelectorAll("span"))
    .slice(0, 7)
    .map((node) => (node.textContent ?? "").trim());
}

function countLeadingBlanks(container: HTMLElement): number {
  const grid = container.querySelector(".grid.grid-cols-7");
  expect(grid).not.toBeNull();
  const children = Array.from(grid!.children).slice(7);
  let blanks = 0;
  for (const child of children) {
    if (child.tagName === "SPAN" && !child.querySelector("span")) blanks += 1;
    else break;
  }
  return blanks;
}

describe("MiniCalendarHeatmap weekStartDay wiring", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("maps the preference onto buildDailyActivityGrid's 0/1 week start", () => {
    expect(toWeekStartsOn("monday")).toBe(1);
    expect(toWeekStartsOn("sunday")).toBe(0);
  });

  it("rotates weekday headers and the first-day offset column for Sunday vs Monday starts", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    // 2026-07-01 is a Wednesday, so the leading pad differs by exactly one column.
    const shared = {
      activeDate: "2026-07-01",
      dailyActivity: EMPTY_ACTIVITY,
      onSelectDate: () => undefined,
      todayDate: "2026-07-01",
    } as const;

    const mondayHandle = await renderWithApp(
      <div data-testid="monday-calendar">
        <MiniCalendarHeatmap {...shared} weekStartDay="monday" />
      </div>,
      { container: harness.container },
    );
    const mondayContainer = mondayHandle.container;
    const mondayLabels = readWeekdayHeader(mondayContainer);
    const mondayBlanks = countLeadingBlanks(mondayContainer);

    await mondayHandle.unmount();

    const sundayContainer = document.createElement("div");
    document.body.appendChild(sundayContainer);
    const sundayHandle = await renderWithApp(
      <div data-testid="sunday-calendar">
        <MiniCalendarHeatmap {...shared} weekStartDay="sunday" />
      </div>,
      { container: sundayContainer },
    );
    const sundayLabels = readWeekdayHeader(sundayContainer);
    const sundayBlanks = countLeadingBlanks(sundayContainer);

    try {
      expect(mondayLabels[0]).toBe("一");
      expect(mondayLabels[6]).toBe("日");
      expect(sundayLabels[0]).toBe("日");
      expect(sundayLabels[1]).toBe("一");

      expect(mondayBlanks).toBe(2);
      expect(sundayBlanks).toBe(3);
    } finally {
      await sundayHandle.unmount();
    }
  });
});
