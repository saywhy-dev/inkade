/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */
import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import { OnboardingGuideCard } from "./OnboardingGuideCard.tsx";

function click(element: Element | null | undefined): void {
  if (!element) throw new Error("expected clickable element");
  act(() => {
    element.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

describe("OnboardingGuideCard", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("runs step actions, persists completion and dismisses the card", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const calls: string[] = [];
    const handle = await renderWithApp(
      <OnboardingGuideCard
        onDismiss={() => calls.push("dismiss")}
        onNavigate={(to) => calls.push(`nav:${to}`)}
        onOpenCommandPalette={() => calls.push("command")}
        onOpenSettings={() => calls.push("settings")}
      />,
      { container: harness!.container },
    );
    try {
      expect(harness!.container.querySelector('[data-slot="onboarding-guide-card"]')).not.toBeNull();
      const actionButtons = [...harness!.container.querySelectorAll<HTMLButtonElement>("button")];
      click(actionButtons.find((button) => button.textContent?.includes("Open ⌘K")));
      click(actionButtons.find((button) => button.textContent?.includes("Open Settings")));
      click(actionButtons.find((button) => button.textContent?.includes("Mark Done")));
      click(actionButtons.find((button) => button.textContent?.includes("Open Library")));
      expect(calls).toEqual([
        "command",
        "settings",
        "nav:/daily",
        "nav:/library",
      ]);
      const rawStored: unknown = JSON.parse(
        harness.window.localStorage.getItem("inkade:onboarding:completed-steps") ?? "[]",
      );
      const stored = Array.isArray(rawStored)
        ? rawStored.filter((item): item is string => typeof item === "string")
        : [];
      expect(stored).toContain("commandHub");
      expect(stored).toContain("appearance");
      expect(stored).toContain("dailyFlow");
      expect(stored).toContain("libraryStudio");
      click(
        [...harness!.container.querySelectorAll<HTMLButtonElement>("button")].find(
          (button) => button.textContent?.trim() === "Dismiss",
        ),
      );
      expect(calls).toContain("dismiss");
      expect(harness.window.localStorage.getItem("inkade:onboarding:dismissed")).toBe("true");
      expect(harness!.container.querySelector('[data-slot="onboarding-guide-card"]')).toBeNull();
    } finally {
      await handle.unmount();
    }
  });

  it("shows the compact sidebar variant with popover step list and forced visibility", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.localStorage.setItem("inkade:onboarding:dismissed", "true");
    const handle = await renderWithApp(
      <OnboardingGuideCard forceVisible variant="sidebar" />,
      { container: harness!.container },
    );
    try {
      const card = harness!.container.querySelector('[data-slot="onboarding-guide-card"]');
      expect(card?.getAttribute("data-variant")).toBe("sidebar");
      click(card?.querySelector("button"));
      const popover = await waitForCondition(
        () => harness!.document.body.querySelector('[data-testid="onboarding-step-list"]') ??
          harness!.document.body.querySelectorAll('[role="dialog"], [data-slot="popover-popup"]')[0],
        { label: "onboarding popover" },
      );
      expect(popover).toBeTruthy();
      const checkboxes = harness!.document.body.querySelectorAll<HTMLElement>('[role="checkbox"]');
      expect(checkboxes.length).toBeGreaterThan(0);
      act(() => {
        checkboxes[0]?.click();
      });
      expect(
        JSON.parse(harness.window.localStorage.getItem("inkade:onboarding:completed-steps") ?? "[]"),
      ).toContain("commandHub");
    } finally {
      await handle.unmount();
    }
  });
});
