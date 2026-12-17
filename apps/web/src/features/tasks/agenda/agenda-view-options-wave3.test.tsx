import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import type { AgendaPreferences } from "@inkade/core";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import { renderWithApp, type RenderedAppHandle } from "../../../test-utils/render-with-app.tsx";
import { AgendaViewOptionsPopover } from "./AgendaViewOptionsPopover.tsx";

const AGENDA: AgendaPreferences = {
  defaultView: "timeGridWeek",
  workHoursStart: "09:00",
  workHoursEnd: "18:00",
  slotDensity: "standard",
  colorMode: "space",
  showWeekends: true,
  secondaryTimezone: null,
  sidebarCollapsed: false,
  showCompleted: true,
};

describe("Wave 3A Agenda view options narrow popover", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("stacks density/timezone fields full-width and wraps work hours instead of overflowing", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    rendered = await renderWithApp(
      <AgendaViewOptionsPopover agenda={AGENDA} onPatch={() => undefined} />,
      { container: dom.container },
    );
    const trigger = dom.container.querySelector<HTMLButtonElement>(
      '[data-testid="agenda-view-options-trigger"]',
    );
    expect(trigger).not.toBeNull();
    act(() => {
      trigger?.click();
    });
    const panel = await waitForCondition(
      () => dom.document.body.querySelector<HTMLElement>('[data-testid="agenda-view-options"]'),
      { label: "agenda options popover" },
    );
    expect(panel.className).toContain("flex-col");

    const densityControl = panel.querySelector<HTMLElement>('[data-agenda-density-option="compact"]')?.closest('[data-slot="segmented-control"]');
    expect(densityControl).not.toBeNull();
    expect(densityControl?.className).toContain("grid");
    expect(densityControl?.className).toContain("w-full");
    expect(densityControl?.className).toContain("grid-cols-3");
    expect(densityControl?.parentElement?.className).toContain("flex-col");

    const selects = panel.querySelectorAll<HTMLButtonElement>('button[role="combobox"]');
    for (const select of selects) {
      expect(select.className).toContain("w-full");
      expect(select.className).toContain("min-w-0");
    }
    const workHoursRow = panel.firstElementChild;
    expect(workHoursRow?.className).toContain("flex-wrap");
  });

  it("disables Show completed with a clear hint and mirrors showCompletedOverride when overridden", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    rendered = await renderWithApp(
      <AgendaViewOptionsPopover
        agenda={{ ...AGENDA, showCompleted: true }}
        onPatch={() => undefined}
        showCompletedOverride={false}
        statusFilterOverridesCompleted
      />,
      { container: dom.container },
    );
    const trigger = dom.container.querySelector<HTMLButtonElement>(
      '[data-testid="agenda-view-options-trigger"]',
    );
    act(() => {
      trigger?.click();
    });
    const panel = await waitForCondition(
      () => dom.document.body.querySelector<HTMLElement>('[data-testid="agenda-view-options"]'),
      { label: "agenda options popover override" },
    );
    const switchEl = panel.querySelector<HTMLElement>('[data-testid="agenda-show-completed-switch"]');
    expect(switchEl?.hasAttribute("data-disabled") || switchEl?.getAttribute("aria-disabled") === "true").toBe(true);
    expect(switchEl?.getAttribute("aria-checked")).toBe("false");
    expect(panel.querySelector("[data-agenda-completed-override-hint]")).not.toBeNull();

    await rendered.rerender(
      <AgendaViewOptionsPopover
        agenda={{ ...AGENDA, showCompleted: false }}
        onPatch={() => undefined}
        showCompletedOverride
        statusFilterOverridesCompleted
      />,
    );
    const updatedSwitch = dom.document.body.querySelector<HTMLElement>(
      '[data-testid="agenda-show-completed-switch"]',
    );
    expect(updatedSwitch?.getAttribute("aria-checked")).toBe("true");
  });
});
