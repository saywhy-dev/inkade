import { describe, expect, test } from "bun:test";
import { redirectSystemPath } from "../../app/+native-intent.tsx";
import { shouldShowTabsFloatingFab } from "./tab-fab-visibility.ts";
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
    ).toBe("/(tabs)/threads?ade=codex&threadId=thr_99");
    expect(mapDeepLinkToShellAction("inkade://ask?q=sync")).toEqual({
      kind: "native_route",
      path: "/search?q=sync",
    });
  });

  test("hides global + FAB on Daily tab and whenever the soft keyboard is visible", () => {
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)", "daily"],
        pathname: "/daily",
        keyboardVisible: false,
      }),
    ).toBe(false);
    expect(
      shouldShowTabsFloatingFab({
        segments: ["(tabs)"],
        pathname: "/",
        keyboardVisible: false,
      }),
    ).toBe(false);

    for (const tab of ["inbox", "library", "threads"] as const) {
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
  });
});
