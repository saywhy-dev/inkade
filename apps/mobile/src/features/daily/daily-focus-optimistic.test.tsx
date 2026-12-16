import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { todayLocalDateString } from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { act } from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let DailyFocusTasksCard: typeof import("./DailyFocusTasksCard.tsx").DailyFocusTasksCard;

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  DailyFocusTasksCard = (await import("./DailyFocusTasksCard.tsx")).DailyFocusTasksCard;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("DailyFocusTasksCard optimistic completion", () => {
  test("clears optimisticDoneIds after completion refetch so cross-tab uncomplete is reflected", async () => {
    const today = todayLocalDateString();
    const screen = await renderMobileScreen(
      <DailyFocusTasksCard selectedDate={today} todayDate={today} onOpenTasks={() => undefined} />,
    );
    activeScreen = screen;

    const label = enUS.tasks.toggleTaskAria.replace(
      "{{title}}",
      "Ship mobile component test suite",
    );
    await screen.waitFor(() => screen.queryByText("Ship mobile component test suite"));
    const checkbox = screen.getByAriaLabel(label);
    expect(checkbox.getAttribute("aria-checked")).toBe("false");

    await screen.press(checkbox);
    // Completion + refetch removes the finished task from the open-only focus list.
    await screen.waitFor(() => screen.queryByText("Ship mobile component test suite") === null);
    await screen.waitFor(
      () => screen.seedState.tasks.find((task) => task.id === "tsk_mobile_open")?.completedAt !== null,
    );

    // Simulate reopening/uncompleting the task on another surface while Daily stays mounted.
    screen.seedState.tasks = screen.seedState.tasks.map((task) =>
      task.id === "tsk_mobile_open"
        ? {
            ...task,
            completedAt: null,
            statusId: "wst_todo" as typeof task.statusId,
            version: task.version + 1,
          }
        : task,
    );
    await act(async () => {
      await screen.queryClient.invalidateQueries();
    });

    await screen.waitFor(() => screen.queryByText("Ship mobile component test suite"));
    await screen.waitFor(
      () => screen.getByAriaLabel(label).getAttribute("aria-checked") === "false",
    );
  });
});
