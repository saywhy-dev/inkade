/* eslint-disable @typescript-eslint/no-unnecessary-type-assertion */
import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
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
        onCaptureLink={() => calls.push("clip")}
        onCreateNote={() => calls.push("note")}
        onCreateSpace={() => calls.push("space")}
        onDismiss={() => calls.push("dismiss")}
        onOpenToday={() => calls.push("today")}
      />,
      { container: harness!.container },
    );
    try {
      expect(harness!.container.querySelector('[data-slot="onboarding-guide-card"]')).not.toBeNull();
      const actionButtons = [...harness!.container.querySelectorAll<HTMLButtonElement>("button")];
      click(actionButtons.find((button) => button.textContent?.includes("Write a note")));
      click(actionButtons.find((button) => button.textContent?.includes("Capture link")));
      click(actionButtons.find((button) => button.textContent?.includes("Create space")));
      click(actionButtons.find((button) => button.textContent?.includes("Open Today")));
      expect(calls).toEqual(["note", "clip", "space", "today"]);
      const rawStored: unknown = JSON.parse(
        harness.window.localStorage.getItem("inkade:onboarding:completed-steps") ?? "[]",
      );
      const stored = Array.isArray(rawStored)
        ? rawStored.filter((item): item is string => typeof item === "string")
        : [];
      expect(stored).toContain("firstNote");
      expect(stored).toContain("firstClip");
      expect(stored).toContain("firstSpace");
      expect(stored).toContain("todayPage");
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

  it("routes the Today step through the app router instead of mutating history directly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const rootRoute = createRootRoute({ component: () => <Outlet /> });
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <OnboardingGuideCard />,
    });
    const dailyRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/daily",
      component: () => <div data-testid="daily-route-probe">Daily</div>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([indexRoute, dailyRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const handle = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
    });
    try {
      const actionButtons = [...harness.container.querySelectorAll<HTMLButtonElement>("button")];
      click(actionButtons.find((button) => button.textContent?.includes("Open Today")));
      await waitForCondition(
        () => harness?.container.querySelector('[data-testid="daily-route-probe"]') !== null,
        { label: "router navigated to /daily" },
      );
      expect(router.state.location.pathname).toBe("/daily");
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
      ).toContain("firstNote");
    } finally {
      await handle.unmount();
    }
  });
});
