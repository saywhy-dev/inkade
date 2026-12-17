import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { enUS } from "@inkade/i18n";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";

let MobileTabsLayout: typeof import("../../app/(tabs)/_layout.tsx").default;
let NativeDailyTabScreen: typeof import("../../app/(tabs)/daily.tsx").default;
let MobileTasksTabScreen: typeof import("../../app/(tabs)/tasks.tsx").default;
let InboxTabScreen: typeof import("../../app/(tabs)/inbox.tsx").default;
let LibraryTabScreen: typeof import("../../app/(tabs)/library.tsx").default;
let NativeThreadsScreen: typeof import("../../app/threads.tsx").default;

let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  MobileTabsLayout = (await import("../../app/(tabs)/_layout.tsx")).default;
  NativeDailyTabScreen = (await import("../../app/(tabs)/daily.tsx")).default;
  MobileTasksTabScreen = (await import("../../app/(tabs)/tasks.tsx")).default;
  InboxTabScreen = (await import("../../app/(tabs)/inbox.tsx")).default;
  LibraryTabScreen = (await import("../../app/(tabs)/library.tsx")).default;
  NativeThreadsScreen = (await import("../../app/threads.tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Mobile navigation noise reduction — unified [Search, Settings] headers across 5 core pages", () => {
  test("Daily exposes [search, settings] + calendar entry and MobileFilterBar with focus toggle-deselect", async () => {
    const screen = await renderMobileScreen(<NativeDailyTabScreen />);
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("daily-search-btn"));
    expect(screen.getByTestId("daily-settings-btn")).toBeTruthy();
    const calendarBtn = screen.getByTestId("daily-calendar-btn");
    expect(calendarBtn.getAttribute("aria-label")).toBe(enUS.mobile.daily.calendarPicker);
    expect(screen.queryByTestId("daily-search-trigger")).toBeNull();
    expect(screen.getByTestId("daily-filter-bar")).toBeTruthy();
    await screen.waitFor(() => screen.queryByTestId("daily-resurfacing-strip"));
    expect(screen.queryByText(enUS.mobile.daily.focusTasks)).toBeTruthy();

    await screen.press(screen.getByTestId("daily-search-btn"));
    expect(screen.routerCalls.some((c) => c.target === "/search")).toBe(true);
    await screen.press(screen.getByTestId("daily-settings-btn"));
    expect(screen.routerCalls.some((c) => c.target === "/settings")).toBe(true);

    // Filter to Focus only -> outline stream & resurfacing hide.
    await screen.press(screen.getByTestId("daily-filter-focus"));
    expect(screen.queryByText(enUS.mobile.daily.focusTasks)).toBeTruthy();
    expect(screen.queryByTestId("daily-resurfacing-strip") === null).toBe(true);

    // Tap active Focus chip again -> toggles back to "all".
    await screen.press(screen.getByTestId("daily-filter-focus"));
    await screen.waitFor(() => screen.queryByTestId("daily-resurfacing-strip"));
  });

  test("Tasks exposes [search, settings] + compact control band, single contextual FAB, and project filter toggle-deselect", async () => {
    const screen = await renderMobileScreen(
      <>
        <MobileTabsLayout />
        <MobileTasksTabScreen />
      </>,
      { routeLocation: { pathname: "/(tabs)/tasks", segmentList: ["(tabs)", "tasks"] } },
    );
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("tasks-search-btn"));
    expect(screen.getByTestId("tasks-settings-btn")).toBeTruthy();
    expect(screen.queryByTestId("tasks-search-trigger")).toBeNull();
    expect(screen.queryByTestId("tasks-create-btn")).toBeNull();
    expect(screen.queryByTestId("tasks-inline-create-btn")).toBeNull();
    expect(screen.getAllByTestId("tabs-capture-fab")).toHaveLength(1);
    expect(screen.getByTestId("tasks-open-projects-btn")).toBeTruthy();
    expect(screen.getByTestId("tasks-mode-list")).toBeTruthy();
    expect(screen.getByTestId("tasks-mode-agenda")).toBeTruthy();
    expect(screen.getByTestId("tasks-mode-unscheduled")).toBeTruthy();
    await screen.waitFor(() => screen.queryByTestId("tasks-project-filter-bar"));
    await screen.waitFor(() => screen.queryByTestId("task-row-tsk_mobile_open"));

    await screen.press(screen.getByTestId("tasks-search-btn"));
    expect(screen.routerCalls.some((c) => c.target === "/search")).toBe(true);
    await screen.press(screen.getByTestId("tasks-settings-btn"));
    expect(screen.routerCalls.some((c) => c.target === "/settings")).toBe(true);

    const projectChip = await screen.waitFor(() =>
      screen.queryByTestId("tasks-filter-project-prj_mobile"),
    );
    await screen.press(projectChip);
    expect(screen.getByTestId("tasks-filter-project-prj_mobile").getAttribute("aria-selected")).toBe(
      "true",
    );

    // Tap selected project chip again -> resets to All Projects.
    await screen.press(screen.getByTestId("tasks-filter-project-prj_mobile"));
    await screen.waitFor(
      () => screen.getByTestId("tasks-filter-all-projects").getAttribute("aria-selected") === "true",
    );
    expect(screen.getByTestId("tasks-filter-all-projects").getAttribute("aria-selected")).toBe(
      "true",
    );

    // Contextual floating '+' FAB is the sole task creation entry and routes to /capture.
    await screen.press(screen.getByTestId("tabs-capture-fab"));
    expect(screen.routerCalls).toContainEqual({ method: "push", target: "/capture" });

    // Switching to Agenda / Unscheduled still leaves zero duplicate inline create chips.
    await screen.press(screen.getByTestId("tasks-mode-agenda"));
    await screen.waitFor(() => screen.queryByTestId("tasks-list") === null);
    expect(screen.queryByTestId("tasks-inline-create-btn")).toBeNull();
    expect(screen.queryByTestId("tasks-create-btn")).toBeNull();
  });

  test("Inbox exposes [search, settings] and MobileFilterBar with bucket toggle-deselect", async () => {
    const screen = await renderMobileScreen(<InboxTabScreen />);
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("inbox-search-btn"));
    expect(screen.getByTestId("inbox-settings-btn")).toBeTruthy();
    expect(screen.queryByTestId("inbox-search-trigger")).toBeNull();
    expect(screen.getByTestId("inbox-segmented-control")).toBeTruthy();
    await screen.press(screen.getByTestId("inbox-seg-clips"));
    await screen.waitFor(() => screen.queryByTestId("inbox-row-doc_clip_1"));

    await screen.press(screen.getByTestId("inbox-search-btn"));
    expect(screen.routerCalls.some((c) => c.target === "/search")).toBe(true);
    await screen.press(screen.getByTestId("inbox-settings-btn"));
    expect(screen.routerCalls.some((c) => c.target === "/settings")).toBe(true);

    await screen.press(screen.getByTestId("inbox-seg-sync"));
    await screen.waitFor(() => screen.queryByTestId("inbox-row-doc_clip_1") === null);

    // Tapping active "sync" chip again returns to the pending fallback bucket.
    await screen.press(screen.getByTestId("inbox-seg-sync"));
    await screen.waitFor(
      () => screen.getByTestId("inbox-seg-pending").getAttribute("aria-selected") === "true",
    );
  });

  test("Library exposes [search, settings], in-page filter button, 4 views and space toggle-deselect", async () => {
    const screen = await renderMobileScreen(<LibraryTabScreen />);
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("library-search-btn"));
    expect(screen.getByTestId("library-settings-btn")).toBeTruthy();
    expect(screen.queryByTestId("library-search-trigger")).toBeNull();
    expect(screen.getByTestId("library-view-filter-btn")).toBeTruthy();
    expect(screen.getByTestId("library-seg-documents")).toBeTruthy();
    expect(screen.getByTestId("library-seg-projects")).toBeTruthy();
    expect(screen.getByTestId("library-seg-highlights")).toBeTruthy();
    expect(screen.getByTestId("library-seg-trash")).toBeTruthy();
    expect(screen.queryByTestId("library-seg-tasks")).toBeNull();
    expect(screen.getByTestId("library-space-filter-bar")).toBeTruthy();

    await screen.press(screen.getByTestId("library-search-btn"));
    expect(screen.routerCalls.some((c) => c.target === "/search")).toBe(true);
    await screen.press(screen.getByTestId("library-settings-btn"));
    expect(screen.routerCalls.some((c) => c.target === "/settings")).toBe(true);

    const spaceChip = await screen.waitFor(() =>
      screen.queryByTestId("library-space-spc_research"),
    );
    await screen.press(spaceChip);
    expect(spaceChip.getAttribute("aria-selected")).toBe("true");

    await screen.press(spaceChip);
    await screen.waitFor(
      () => screen.getByTestId("library-space-all").getAttribute("aria-selected") === "true",
    );

    await screen.press(screen.getByTestId("library-view-filter-btn"));
    await screen.waitFor(() => screen.queryByTestId("library-view-sheet"));
    expect(screen.getByTestId("library-mode-documents")).toBeTruthy();
    expect(screen.getByTestId("library-mode-projects")).toBeTruthy();
    expect(screen.getByTestId("library-mode-highlights")).toBeTruthy();
    expect(screen.getByTestId("library-mode-trash")).toBeTruthy();
    expect(screen.queryByTestId("library-mode-tasks")).toBeNull();
  });

  test("Library legacy ?view=tasks redirects to /(tabs)/tasks without mounting the retired tasks view", async () => {
    const screen = await renderMobileScreen(<LibraryTabScreen />, {
      routeParams: { view: "tasks" },
      routeLocation: { pathname: "/(tabs)/library", segmentList: ["(tabs)", "library"] },
    });
    activeScreen = screen;

    await screen.waitFor(
      () =>
        screen.queryByTestId("library-seg-tasks") === null &&
        screen.getByTestId("library-seg-documents") !== null,
    );
    expect(screen.queryByTestId("tasks-list")).toBeNull();
    expect(screen.queryByTestId("tasks-project-filter-bar")).toBeNull();
    await screen.waitFor(() =>
      screen.routerCalls.some(
        (call) => call.method === "replace" && call.target === "/(tabs)/tasks",
      ),
    );
  });

  test("Threads exposes [search, settings] and MobileFilterBar with status toggle-deselect", async () => {
    const screen = await renderMobileScreen(<NativeThreadsScreen />);
    activeScreen = screen;

    await screen.waitFor(() => screen.queryByTestId("threads-search-btn"));
    expect(screen.getByTestId("threads-settings-btn")).toBeTruthy();
    expect(screen.queryByTestId("threads-search-trigger")).toBeNull();
    expect(screen.getByTestId("threads-segmented-control")).toBeTruthy();
    await screen.waitFor(() => screen.queryByTestId("thread-card-thr_approval_1"));

    await screen.press(screen.getByTestId("threads-search-btn"));
    expect(screen.routerCalls.some((c) => c.target === "/search")).toBe(true);
    await screen.press(screen.getByTestId("threads-settings-btn"));
    expect(screen.routerCalls.some((c) => c.target === "/settings")).toBe(true);

    await screen.press(screen.getByTestId("threads-seg-waiting"));
    expect(screen.getByTestId("threads-seg-waiting").getAttribute("aria-selected")).toBe("true");

    await screen.press(screen.getByTestId("threads-seg-waiting"));
    await screen.waitFor(
      () => screen.getByTestId("threads-seg-all").getAttribute("aria-selected") === "true",
    );
  });
});
