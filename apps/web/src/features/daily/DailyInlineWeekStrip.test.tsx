import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { DailyInlineWeekStrip } from "./DailyInlineWeekStrip.tsx";

describe("DailyInlineWeekStrip compact two-row layout", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("keeps all seven days inside one 7-column grid and stacks actions in a second row", async () => {
    harness = installWebDomHarness({ locale: "zh-CN" });
    const handle = await renderWithApp(
      <DailyInlineWeekStrip
        activeDate="2026-12-10"
        onSelectDate={() => undefined}
        todayStr="2026-12-11"
      />,
      { container: harness.container },
    );

    try {
      const strip = harness.container.querySelector('[data-testid="daily-inline-date-strip"]');
      expect(strip).not.toBeNull();
      expect(strip!.className).toContain("flex-col");
      expect(strip!.className).not.toContain("overflow-x-auto");

      const grid = strip!.querySelector(".grid-cols-7");
      expect(grid).not.toBeNull();

      const dayButtons = [...harness.container.querySelectorAll("button[data-date]")];
      expect(dayButtons.length).toBe(7);
      for (const btn of dayButtons) {
        expect(btn.className).toContain("flex-col");
        expect(btn.className).not.toContain("min-w-fit");
      }

      const todayDot = harness.container.querySelector<HTMLElement>(
        '[data-date="2026-12-11"] span.absolute',
      );
      expect(todayDot).not.toBeNull();
      expect(todayDot?.className).not.toContain("-right-2");
      expect(todayDot?.className).toContain("translate-x-1/2");

      const jumpBtn = harness.container.querySelector('[data-testid="daily-inline-today-jump"]');
      expect(jumpBtn).not.toBeNull();
      expect(jumpBtn!.parentElement?.className).toContain("justify-between");
      expect(grid!.contains(jumpBtn)).toBe(false);
    } finally {
      await handle.unmount();
    }
  });
});
