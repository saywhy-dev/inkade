import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { enUS } from "@inkade/i18n";
import React from "react";
import { ensureRnModuleMocks } from "../../src/test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../src/test-utils/rn-screen-harness.tsx";

let NativeThreadsScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  NativeThreadsScreen = (await import("../threads.tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Threads empty state polish", () => {
  test("shows descriptive copy without a reset CTA when no filter is active", async () => {
    const screen = await renderMobileScreen(<NativeThreadsScreen />, {
      seedData: { threadBindings: [] },
    });
    activeScreen = screen;

    expect(screen.getByTestId("threads-header")).toBeTruthy();
    const empty = await screen.waitFor(() => screen.queryByTestId("threads-empty-state"));
    expect(empty.textContent).toContain(enUS.mobile.threads.noThreads);
    expect(empty.textContent).toContain(enUS.mobile.threads.noThreadsDescription);
    expect(empty.querySelectorAll("button")).toHaveLength(0);
    expect(screen.queryByTestId("threads-empty-reset-btn")).toBeNull();
  });

  test("filtered empty state renders one reset CTA that restores all threads", async () => {
    const screen = await renderMobileScreen(<NativeThreadsScreen />);
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("thread-card-thr_running_1"));
    await screen.press(screen.getByTestId("threads-seg-done"));

    const empty = await screen.waitFor(() => screen.queryByTestId("threads-empty-state"));
    expect(empty.textContent).toContain(enUS.mobile.threads.noThreadsDescription);
    expect(empty.querySelectorAll("button")).toHaveLength(1);
    expect(screen.getAllByTestId("threads-empty-reset-btn")).toHaveLength(1);
    expect(screen.getByTestId("threads-empty-reset-btn").textContent).toContain(
      enUS.mobile.threads.resetFilterCta,
    );

    await screen.press(screen.getByTestId("threads-empty-reset-btn"));
    await screen.waitFor(() => screen.queryByTestId("thread-card-thr_running_1"));
    expect(screen.queryByTestId("threads-empty-reset-btn")).toBeNull();
    expect(screen.getByTestId("threads-seg-all").getAttribute("aria-selected")).toBe("true");
  });

  test("ADE deep-link filter empty state resets filter even with zero bindings", async () => {
    const screen = await renderMobileScreen(<NativeThreadsScreen />, {
      seedData: { threadBindings: [] },
      routeParams: { ade: "codex" },
    });
    activeScreen = screen;

    const cta = await screen.waitFor(() => screen.queryByTestId("threads-empty-reset-btn"));
    expect(cta.textContent).toContain(enUS.mobile.threads.resetFilterCta);
    expect(screen.getByTestId("threads-ade-filter-chip")).toBeTruthy();

    await screen.press(cta);
    await screen.waitFor(() => screen.queryByTestId("threads-empty-reset-btn") === null);
    expect(screen.queryByTestId("threads-ade-filter-chip")).toBeNull();
    expect(screen.getByTestId("threads-empty-state").textContent).toContain(
      enUS.mobile.threads.noThreadsDescription,
    );
  });
});
