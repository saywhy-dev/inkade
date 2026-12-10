import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import { DailyInlineWeekStrip } from "./DailyInlineWeekStrip.tsx";

describe("DailyInlineWeekStrip single-line date pill layout", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("keeps every weekday + day-number pill single-line with whitespace-nowrap even when Jump to Today is shown", async () => {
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
      const jumpBtn = harness.container.querySelector('[data-testid="daily-inline-today-jump"]');
      expect(jumpBtn).not.toBeNull();

      const dayButtons = [...harness.container.querySelectorAll("button[data-date]")];
      expect(dayButtons.length).toBe(7);
      for (const btn of dayButtons) {
        expect(btn.className).toContain("whitespace-nowrap");
        expect(btn.className).toContain("min-w-fit");
      }
    } finally {
      await handle.unmount();
    }
  });
});
