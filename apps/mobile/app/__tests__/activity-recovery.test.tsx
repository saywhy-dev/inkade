import { afterEach, beforeAll, expect, test } from "bun:test";
import { asUserId, asWorkspaceId } from "@inkade/core";
import React, { act, useState } from "react";
import { capturePendingDeepLink } from "../../src/shell/pending-deep-link.ts";
import { saveCredentials } from "../../src/storage/credentials.ts";
import { useAppStore } from "../../src/store/app-store.ts";
import { setMockRouteLocation } from "../../src/test-utils/rn-mock-host-env.ts";
import {
  ensureRnModuleMocks,
  installOfflineShellNativeMock,
  setMockCanGoBack,
  setMockPlatformOs,
  setMockStackScreen,
} from "../../src/test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../src/test-utils/rn-screen-harness.tsx";

let Root: React.ComponentType;
let Index: React.ComponentType;
let Tabs: React.ComponentType;
let Capture: React.ComponentType;
let mounted: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  Root = (await import("../_layout.tsx")).default;
  Index = (await import("../index.tsx")).default;
  Tabs = (await import("../(tabs)/_layout.tsx")).default;
  Capture = (await import("../capture.tsx")).default;
});

afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
  setMockPlatformOs("ios");
  setMockStackScreen(null);
});

// Keep one JS runtime, store and mock server while replacing only the native surface.
async function launch() {
  let lineage = "first-task";
  let render: (replacement: boolean) => void;
  function Host() {
    const [root, setRoot] = useState({ id: 0 });
    render = (replacement) => setRoot(({ id }) => ({ id: replacement ? id + 1 : id }));
    return root.id ? <Root key={root.id} /> : null;
  }
  setMockPlatformOs("android");
  const screen = await renderMobileScreen(<Host />);
  mounted = screen;
  installOfflineShellNativeMock({ getActivityLineage: () => Promise.resolve(lineage) });
  await saveCredentials({ baseUrl: "https://mock.inkade.test", authMode: "token", token: "tok_mobile_test" });
  function show(route: "inbox" | "capture" | "index", replacement = false) {
    const segments = { inbox: ["(tabs)", "inbox"], capture: ["capture"], index: [] }[route];
    setMockRouteLocation({ pathname: `/${segments.join("/")}`, segmentList: segments });
    setMockStackScreen({ inbox: <Tabs />, capture: <Capture />, index: <Index /> }[route]);
    act(() => render(replacement));
  }
  async function recreate(nextLineage = lineage) {
    lineage = nextLineage;
    const offset = screen.routerCalls.length;
    const previous = useAppStore.getState().connection;
    await act(() => {
      show("index", true);
      return Promise.resolve();
    });
    await screen.waitFor(() => {
      const connection = useAppStore.getState().connection;
      return connection !== previous && connection.status === "connected" && screen.routerCalls.length > offset;
    });
    return screen.routerCalls.slice(offset);
  }
  const input = () => screen.getByTestId("capture-content-input") as HTMLTextAreaElement;
  async function compose() {
    await screen.press(screen.getByTestId("tabs-capture-fab"));
    show("capture");
    await screen.changeText(input(), "private draft 🎈");
    expect(input().value).toBe("private draft 🎈");
  }
  await recreate();
  show("inbox");
  return { screen, show, input, compose, recreate };
}

test("a replacement resumes the visible tab and idle Capture once, without saving or leaking text into the route", async () => {
  const { screen, show, input, compose, recreate } = await launch();
  expect(await recreate()).toEqual([{ method: "replace", target: "/(tabs)/inbox" }]);
  show("inbox");
  await compose();
  const offset = screen.routerCalls.length;
  await recreate();
  show("inbox");
  expect(screen.routerCalls.slice(offset)).toEqual([
    { method: "replace", target: "/(tabs)/inbox" },
    { method: "push", target: "/capture" },
  ]);
  show("capture");
  expect(input().value).toBe("private draft 🎈");
  expect(await screen.outboxStore.listMutations()).toHaveLength(0);
  await screen.press(screen.getByTestId("capture-cancel-btn"));
  show("inbox");
  expect(await recreate()).toEqual([{ method: "replace", target: "/(tabs)/inbox" }]);
  show("inbox");
  expect(screen.routerCalls.at(-1)?.method).toBe("replace");
  show("capture");
  expect(input().value).toBe("");
});

test("a restored Capture with no usable back stack still returns to the original tab", async () => {
  const { compose, recreate, show, screen, input } = await launch();
  await compose();
  await recreate();
  show("inbox");
  setMockCanGoBack(false);
  show("capture");
  expect(input().value).toBe("private draft 🎈");
  await screen.press(screen.getByTestId("capture-cancel-btn"));
  expect(screen.routerCalls.at(-1)).toEqual({ method: "replace", target: "/(tabs)/inbox" });
});

test("an explicit deep link beats Activity recovery and does not inherit the old input", async () => {
  const { compose, recreate, input, show } = await launch();
  await compose();
  expect(capturePendingDeepLink("/capture")).toBe(true);
  expect(await recreate()).toEqual([{ method: "replace", target: "/capture" }]);
  show("capture");
  expect(input().value).toBe("");
});

test("successful submit is not a new draft even if the old screen has not unmounted", async () => {
  const { screen, compose, recreate, show } = await launch();
  await compose();
  await act(async () => screen.press(screen.getByTestId("capture-submit-btn")));
  await screen.waitFor(() => screen.routerCalls.at(-1)?.method === "back");
  await recreate();
  show("inbox");
  expect(screen.routerCalls.at(-1)?.method).toBe("replace");
});

for (const boundary of ["new-task", "workspace-return", "expired", "new-account", "new-server", "no-principal"] as const) {
  test(`a replacement rejects old input after ${boundary}`, async () => {
    const { screen, compose, recreate, show, input } = await launch();
    await compose();
    const store = useAppStore.getState();
    if (boundary === "workspace-return") {
      act(() => {
        store.setActiveWorkspaceId(asWorkspaceId("other"));
        store.setActiveWorkspaceId(null);
      });
      expect(input().value).toBe("");
    } else if (boundary === "expired") {
      act(() => store.setSessionExpired(true));
    } else if (boundary === "new-server") {
      screen.seedState.whoami = { ...screen.seedState.whoami, serverInstanceId: "different-instance" };
    } else if (boundary === "new-account" || boundary === "no-principal") {
      screen.seedState.whoami = {
        ...screen.seedState.whoami,
        userId: boundary === "new-account" ? asUserId("usr_other") : null,
      };
    }
    expect(await recreate(boundary === "new-task" ? "new" : undefined)).toEqual([
      { method: "replace", target: "/(tabs)/daily" },
    ]);
    show("capture");
    expect(input().value).toBe("");
  });
}
