import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { todayLocalDateString, type PaginatedTaskListResponse } from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { hydrateQueryClientFromReplica } from "@inkade/client-runtime";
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

    const original = screen.seedState.tasks.find((task) => task.id === "tsk_mobile_open");
    if (!original) throw new Error("Expected the open task fixture");
    await screen.press(checkbox);
    // Completion + refetch removes the finished task from the open-only focus list.
    await screen.waitFor(() => screen.queryByText("Ship mobile component test suite") === null);
    const completed = await screen.waitFor(() => {
      if (screen.queryClient.isMutating() > 0) return null;
      return screen.seedState.tasks.find((task) => task.id === original.id && task.completedAt !== null);
    });
    expect(completed.version).toBeGreaterThan(original.version);

    // Simulate reopening/uncompleting the task on another surface while Daily stays mounted.
    screen.seedState.tasks = screen.seedState.tasks.map((task) =>
      task.id === original.id
        ? { ...task, completedAt: null, statusId: original.statusId, version: task.version + 1 }
        : task,
    );
    const key = inkadeQueryKeys.infiniteTasks({ includeCompleted: true });
    const cached = () => screen.queryClient.getQueryData<{ pages: PaginatedTaskListResponse[] }>(key)
      ?.pages.flatMap((page) => page.tasks).find((task) => task.id === original.id);
    const reopened = { completedAt: null, statusId: original.statusId, version: completed.version + 1 };
    await act(async () => {
      await screen.queryClient.invalidateQueries();
      expect(cached()).toMatchObject(reopened);
      // Deliver the pending local delta after the HTTP response, independent of the coalescing timer.
      await hydrateQueryClientFromReplica(screen.queryClient, screen.replicaStore, {
        online: true,
        hasPendingOutbox: true,
        delta: { upserts: [{ entityType: "task", entityId: original.id }] },
      });
    });
    expect(cached()).toMatchObject(reopened);

    await screen.waitFor(() => screen.queryByText("Ship mobile component test suite"));
    await screen.waitFor(
      () => screen.getByAriaLabel(label).getAttribute("aria-checked") === "false",
    );
  });
});
