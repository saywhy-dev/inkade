import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  ONBOARDING_DISMISSED_STORAGE_KEY,
  ONBOARDING_STEPS_STORAGE_KEY,
  OnboardingProgressBar,
  OnboardingStepList,
  readCompletedSteps,
  readDismissedFlag,
  type OnboardingStepDescriptor,
} from "./OnboardingParts.tsx";

function makeSteps(run: (id: string) => void): OnboardingStepDescriptor[] {
  return [
    {
      id: "commandHub",
      title: "Command hub",
      description: "Find anything quickly.",
      actionLabel: "Open",
      icon: <span data-icon="command">C</span>,
      run: () => run("commandHub"),
    },
    {
      id: "appearance",
      title: "Appearance",
      description: "Tune the workspace.",
      actionLabel: "Style",
      icon: <span data-icon="appearance">A</span>,
      run: () => run("appearance"),
    },
  ];
}

describe("onboarding parts storage helpers and controls", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("reads dismissed flag and filters completed steps from storage safely", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    expect(readDismissedFlag()).toBe(false);
    expect(readCompletedSteps().size).toBe(0);

    harness.window.localStorage.setItem(ONBOARDING_DISMISSED_STORAGE_KEY, "true");
    harness.window.localStorage.setItem(
      ONBOARDING_STEPS_STORAGE_KEY,
      JSON.stringify(["commandHub", "unknown-step", 42, "dailyFlow"]),
    );
    expect(readDismissedFlag()).toBe(true);
    expect([...readCompletedSteps()]).toEqual(["commandHub", "dailyFlow"]);

    harness.window.localStorage.setItem(ONBOARDING_STEPS_STORAGE_KEY, "not-json");
    expect(readCompletedSteps().size).toBe(0);
  });

  it("renders progress bars for sidebar and card variants with completed state", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const handle = await renderWithApp(
      <div>
        <OnboardingProgressBar completedSteps={new Set(["commandHub"])} steps={makeSteps(() => {})} variant="sidebar" />
        <OnboardingProgressBar completedSteps={new Set()} steps={makeSteps(() => {})} variant="card" />
      </div>,
      { container: harness.container },
    );
    try {
      const segments = harness.container.querySelectorAll("[data-slot='onboarding-progress-segments'] span");
      expect(segments).toHaveLength(4);
      expect(segments[0]?.getAttribute("data-completed")).toBe("true");
      expect(segments[1]?.getAttribute("data-completed")).toBe("false");
    } finally {
      await handle.unmount();
    }
  });

  it("runs step actions and reports checkbox toggles in both layouts", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const toggles: Array<{ id: string; done: boolean }> = [];
    const runs: string[] = [];
    const steps = makeSteps((id) => runs.push(id));
    const handle = await renderWithApp(
      <div>
        <OnboardingStepList
          completedSteps={new Set(["commandHub"])}
          onToggleStep={(id, done) => toggles.push({ id, done })}
          steps={steps}
          variant="sidebar"
        />
        <OnboardingStepList
          completedSteps={new Set()}
          onToggleStep={(id, done) => toggles.push({ id, done })}
          steps={steps}
          variant="card"
        />
      </div>,
      { container: harness.container },
    );
    try {
      const actionButtons = [...harness.container.querySelectorAll<HTMLButtonElement>("button")].filter(
        (button) => button.textContent?.trim() === "Open",
      );
      expect(actionButtons).toHaveLength(2);
      act(() => {
        actionButtons[0]?.click();
      });
      expect(runs).toEqual(["commandHub"]);

      const checkboxes = harness.container.querySelectorAll<HTMLElement>('[role="checkbox"]');
      expect(checkboxes.length).toBeGreaterThanOrEqual(2);
      act(() => {
        checkboxes[0]?.click();
      });
      expect(toggles).toEqual([{ id: "commandHub", done: false }]);
    } finally {
      await handle.unmount();
    }
  });
});
