import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { enUS } from "@inkade/i18n";
import React from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let MobileTasksScreen: React.ComponentType;
let NativeTasksList: typeof import("./NativeTasksList.tsx").NativeTasksList;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  MobileTasksScreen = (await import("../../../app/(tabs)/tasks.tsx")).default;
  ({ NativeTasksList } = await import("./NativeTasksList.tsx"));
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Tasks empty state polish", () => {
  test("zero-task state shows descriptive subtitle and one New Task CTA opening TaskCreateSheet", async () => {
    const screen = await renderMobileScreen(<MobileTasksScreen />, {
      seedData: { tasks: [] },
      seedReplicaTasks: [],
    });
    activeScreen = screen;

    expect(screen.getByTestId("tasks-header")).toBeTruthy();
    const empty = await screen.waitFor(() => screen.queryByTestId("tasks-empty-state"));
    expect(empty.textContent).toContain(enUS.mobile.library.tasksEmpty);
    expect(empty.textContent).toContain(enUS.mobile.tasks.emptyDescription);
    expect(empty.querySelectorAll("button")).toHaveLength(1);
    expect(screen.getAllByTestId("tasks-empty-create-btn")).toHaveLength(1);
    expect(screen.queryByTestId("task-create-title-input")).toBeNull();

    const cta = screen.getByTestId("tasks-empty-create-btn");
    expect(cta.textContent).toContain(enUS.mobile.tasks.emptyCreateCta);
    await screen.press(cta);
    await screen.waitFor(() => screen.queryByTestId("task-create-title-input"));
    expect(screen.getAllByTestId("task-create-sheet")).toHaveLength(1);
  });

  test("uncontrolled NativeTasksList CTA opens TaskCreateSheet from the empty state", async () => {
    const screen = await renderMobileScreen(<NativeTasksList />, {
      seedData: { tasks: [] },
      seedReplicaTasks: [],
    });
    activeScreen = screen;

    const cta = await screen.waitFor(() => screen.queryByTestId("tasks-empty-create-btn"));
    expect(screen.queryByTestId("task-create-title-input")).toBeNull();
    await screen.press(cta);
    await screen.waitFor(() => screen.queryByTestId("task-create-title-input"));
    expect(screen.getAllByTestId("task-create-sheet")).toHaveLength(1);
  });
});
