import { describe, expect, test } from "bun:test";
import { redirectSystemPath } from "../../app/+native-intent.tsx";
import {
  computeFloatingDockBottomOffset,
  computeFloatingDockClearance,
  FLOATING_DOCK_HEIGHT,
  getActiveLibraryView,
  resolveActiveMobileTab,
  setActiveLibraryView,
  shouldShowTabsFloatingFab,
  subscribeActiveLibraryView,
} from "./tab-fab-visibility.ts";
import { mapDeepLinkToShellAction } from "./web-shell-bridge.ts";

describe("Native intent auth-gate routing & deep-link query preservation", () => {
  test("routes bare launcher and empty scheme URLs to '/' so index.tsx enforces auth gate", () => {
    const bareInputs = ["", "   ", "/", "inkade://", "inkade:///", "inkade://?"] as const;
    for (const input of bareInputs) {
      expect(redirectSystemPath({ path: input, initial: true })).toBe("/");
    }
  });

  test("preserves query parameters across search, library, daily, settings, doc, and threads deep links", () => {
    expect(redirectSystemPath({ path: "inkade://search?q=%23mobile", initial: false })).toBe(
      "/search?q=%23mobile",
    );
    expect(redirectSystemPath({ path: "inkade://library?view=trash", initial: false })).toBe(
      "/(tabs)/library?view=trash",
    );
    expect(
      redirectSystemPath({
        path: "inkade://library?view=highlights&spaceId=spc_work",
        initial: false,
      }),
    ).toBe("/(tabs)/library?view=highlights&spaceId=spc_work");
    expect(redirectSystemPath({ path: "inkade://trash", initial: false })).toBe(
      "/(tabs)/library?view=trash",
    );
    expect(
      redirectSystemPath({
        path: "inkade://daily?date=2026-12-07&nodeId=nod_7",
        initial: false,
      }),
    ).toBe("/(tabs)/daily?date=2026-12-07&nodeId=nod_7");
    expect(
      redirectSystemPath({
        path: "inkade://daily?date=2026-02-31&nodeId=nod_7",
        initial: false,
      }),
    ).toBe("/(tabs)/daily?nodeId=nod_7");
    expect(
      redirectSystemPath({ path: "inkade://settings?section=conflicts", initial: false }),
    ).toBe("/settings?section=conflicts");
    expect(
      redirectSystemPath({ path: "inkade://doc/doc_42?nodeId=nod_8&mode=edit", initial: false }),
    ).toBe("/doc/doc_42?nodeId=nod_8&mode=edit");
    expect(
      redirectSystemPath({
        path: "inkade://threads?ade=codex&threadId=thr_99",
        initial: false,
      }),
    ).toBe("/threads?ade=codex&threadId=thr_99");
    expect(mapDeepLinkToShellAction("inkade://ask?q=sync")).toEqual({
      kind: "native_route",
      path: "/search?q=sync",
    });
  });

  test("shows the global + FAB on Daily, hides it on Threads, Library trash, and whenever the soft keyboard is visible", () => {
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "daily"],
        pathname: "/daily",
        keyboardVisible: false,
      }),
    ).toBe(true);
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "daily"],
        pathname: "/(tabs)/daily",
        keyboardVisible: false,
      }),
    ).toBe(true);
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "daily"],
        pathname: "/daily",
        keyboardVisible: true,
      }),
    ).toBe(false);
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)"],
        pathname: "/",
        keyboardVisible: false,
      }),
    ).toBe(false);
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "threads"],
        pathname: "/threads",
        keyboardVisible: false,
      }),
    ).toBe(false);
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "threads"],
        pathname: "/(tabs)/threads",
        keyboardVisible: false,
      }),
    ).toBe(false);

    // Library hides global + FAB when showing Trash view, while keeping it visible on
    // Documents, Projects, and Highlights for 0px dock symmetry across sibling views.
    for (const hiddenView of ["trash", "TRASH"] as const) {
      expect(
        shouldShowTabsFloatingFab({
          segments: ["(tabs)", "library"],
          pathname: "/library",
          keyboardVisible: false,
          libraryView: hiddenView,
        }),
      ).toBe(false);
    }
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "library"],
        pathname: "/library",
        keyboardVisible: false,
        libraryView: ["TRASH"],
      }),
    ).toBe(false);
    for (const view of ["documents", "projects", "highlights", undefined] as const) {
      expect(
        shouldShowTabsFloatingFab({
          segments: ["(tabs)", "library"],
          pathname: "/library",
          keyboardVisible: false,
          libraryView: view,
        }),
      ).toBe(true);
    }

    // Active library view store notifies listeners and resets cleanly.
    let notifyCount = 0;
    const unsub = subscribeActiveLibraryView(() => {
      notifyCount += 1;
    });
    try {
      setActiveLibraryView("trash");
      expect(getActiveLibraryView()).toBe("trash");
      expect(notifyCount).toBe(1);
      setActiveLibraryView("documents");
      expect(getActiveLibraryView()).toBe("documents");
      expect(notifyCount).toBe(2);
    } finally {
      unsub();
      setActiveLibraryView(null);
    }

    for (const tab of ["tasks", "inbox", "library"] as const) {
      expect(
        shouldShowTabsFloatingFab({
          segments: ["(tabs)", tab],
          pathname: `/${tab}`,
          keyboardVisible: false,
        }),
      ).toBe(true);
      expect(
        shouldShowTabsFloatingFab({
          segments: ["(tabs)", tab],
          pathname: `/${tab}`,
          keyboardVisible: true,
        }),
      ).toBe(false);
    }
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "tasks"],
        pathname: "/(tabs)/tasks",
        keyboardVisible: false,
      }),
    ).toBe(true);
  });

  test("computes floating split-capsule dock geometry and resolves active mobile tabs", () => {
    expect(FLOATING_DOCK_HEIGHT).toBe(58);
    expect(computeFloatingDockBottomOffset(0)).toBe(18);
    expect(computeFloatingDockBottomOffset(24)).toBe(32);
    expect(computeFloatingDockClearance(0)).toBe(94);
    expect(computeFloatingDockClearance(10)).toBe(94);
    expect(computeFloatingDockClearance(34)).toBe(118);

    expect(resolveActiveMobileTab(["(tabs)", "daily"], "/daily")).toBe("daily");
    expect(resolveActiveMobileTab(["(tabs)"], "/")).toBe("daily");
    expect(resolveActiveMobileTab(["(tabs)", "inbox"], "/(tabs)/inbox/")).toBe("inbox");
    expect(resolveActiveMobileTab(["(tabs)", "library"], "/library")).toBe("library");
    expect(resolveActiveMobileTab(["(tabs)", "tasks"], "/(tabs)/tasks")).toBe("tasks");
    expect(resolveActiveMobileTab(["(tabs)", "tasks"], "/tasks")).toBe("tasks");
    expect(resolveActiveMobileTab(["threads"], "/threads")).toBe("daily");
  });
});
