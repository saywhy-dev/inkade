import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { enUS } from "@inkade/i18n";
import React, { act } from "react";
import { setMockScreenFocused } from "../../test-utils/rn-mock-host-env.ts";
import {
  capturePendingDeepLink,
  clearPendingDeepLink,
  peekPendingDeepLink,
} from "../../shell/pending-deep-link.ts";
import { useAppStore } from "../../store/app-store.ts";
import { createOfflineFallbackWhoami } from "../../store/whoami-cache.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";

let ConnectScreen: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;
let clipboardRaw = "";
let clipboardReject = false;
let clipboardReadAttempted = false;

beforeAll(async () => {
  await ensureRnModuleMocks();
  void mock.module("expo-clipboard", () => ({
    getStringAsync: () => {
      clipboardReadAttempted = true;
      return clipboardReject
        ? Promise.reject(new Error("clipboard permission denied"))
        : Promise.resolve(clipboardRaw);
    },
    setStringAsync: () => Promise.resolve(true),
  }));
  ConnectScreen = (await import("../../../app/connect.tsx")).default;
});

beforeEach(() => {
  clipboardRaw = "";
  clipboardReject = false;
  clipboardReadAttempted = false;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function getTextInputs(
  screen: RenderedMobileScreen,
): readonly (HTMLInputElement | HTMLTextAreaElement)[] {
  return Array.from(
    screen.container.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("input, textarea"),
  );
}

describe("Connect clipboard URL banner and recovery guidance", () => {
  test("shows clipboard banner without overwriting input, preserves contract, and applies + dismisses on tap", async () => {
    clipboardRaw = "https://notes.example.com///";
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;

    const banner = await screen.waitFor(() =>
      screen.queryByTestId("connect-clipboard-url-banner"),
    );
    expect(banner.textContent).toContain("https://notes.example.com");
    expect(banner.textContent).toContain(enUS.mobile.connect.clipboardUrlApply);

    // Existing Android smoke contract: EditText order [0]=Server URL, [1]=API Token,
    // connect-auth-mode-* testIDs, and Verify & Connect CTA label.
    const inputs = getTextInputs(screen);
    expect(inputs).toHaveLength(2);
    expect(inputs[0]?.placeholder).toBe(enUS.mobile.connect.serverUrlPlaceholder);
    expect(inputs[1]?.placeholder).toBe(enUS.mobile.connect.tokenPlaceholder);
    expect(inputs[0]?.value).toBe("http://127.0.0.1:3456");
    expect(screen.getByTestId("connect-auth-mode-segmented")).toBeTruthy();
    expect(screen.getByTestId("connect-auth-mode-token")).toBeTruthy();
    expect(screen.getByTestId("connect-auth-mode-local-auto")).toBeTruthy();
    expect(screen.getByText("Verify & Connect").closest("button")).not.toBeNull();

    await screen.press(banner);
    await screen.waitFor(() => screen.queryByTestId("connect-clipboard-url-banner") === null);
    const appliedInputs = getTextInputs(screen);
    expect(appliedInputs).toHaveLength(2);
    expect(appliedInputs[0]?.value).toBe("https://notes.example.com");
    expect(appliedInputs[1]?.placeholder).toBe(enUS.mobile.connect.tokenPlaceholder);

    // Dismissed suggestion stays hidden even if the user edits the server URL afterwards.
    await screen.changeText(appliedInputs[0]!, "https://other.example.com");
    await screen.waitFor(() => appliedInputs[0]?.value === "https://other.example.com");
    expect(screen.queryByTestId("connect-clipboard-url-banner")).toBeNull();
  });

  test("ignores clipboard permission failures without crashing or showing error UI", async () => {
    clipboardReject = true;
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;

    await screen.waitFor(() => clipboardReadAttempted);
    await screen.waitFor(() => screen.queryByTestId("connect-auth-mode-segmented"));
    expect(screen.queryByTestId("connect-clipboard-url-banner")).toBeNull();
    expect(screen.container.querySelector('[role="alert"]')).toBeNull();
    expect(screen.queryByText(enUS.mobile.connect.errorRecoveryHint)).toBeNull();
    expect(getTextInputs(screen)[0]?.value).toBe("http://127.0.0.1:3456");
  });

  test("does not show banner when clipboard URL matches current server URL after normalization", async () => {
    clipboardRaw = "http://127.0.0.1:3456///";
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;

    await screen.waitFor(() => clipboardReadAttempted);
    await screen.waitFor(() => screen.queryByTestId("connect-auth-mode-segmented"));
    expect(screen.queryByTestId("connect-clipboard-url-banner")).toBeNull();
  });

  test("shows calm recovery hint alongside displayed connection error", async () => {
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;

    const urlInput = screen.getByPlaceholder(enUS.mobile.connect.serverUrlPlaceholder);
    const tokenInput = screen.getByPlaceholder(enUS.mobile.connect.tokenPlaceholder);
    await screen.changeText(urlInput, "https://unreachable.example.test");
    await screen.changeText(tokenInput, "tok_retry");
    globalThis.fetch = Object.assign(
      () => Promise.reject(new Error("Failed to fetch")),
      { preconnect: () => undefined },
    );

    const connectBtn = screen.getByText(enUS.mobile.connect.connectButton).closest("button");
    expect(connectBtn).not.toBeNull();
    await screen.press(connectBtn!);

    const alert = await screen.waitFor(() => screen.container.querySelector('[role="alert"]'));
    const expectedError = enUS.mobile.connect.connectionFailed.replace(
      "{{error}}",
      enUS.mobile.connect.networkUnreachableHint,
    );
    await screen.waitFor(() => alert.textContent?.includes(expectedError));
    expect(alert.textContent).toContain(enUS.mobile.connect.errorRecoveryHint);
    expect(screen.queryByTestId("connect-clipboard-url-banner")).toBeNull();
  });

  test("a successful interactive connection dispatches its deep link exactly once", async () => {
    const screen = await renderMobileScreen(<ConnectScreen />, { connected: false });
    activeScreen = screen;
    await screen.press(screen.getByTestId("connect-auth-mode-local-auto"));
    const path = "/doc/doc_interactive_42?page=2";
    expect(capturePendingDeepLink(path)).toBe(true);
    const button = screen.getByText("Verify & Connect").closest("button");
    if (!button) throw new Error("Missing connect button");
    await screen.press(button);
    await screen.waitFor(() => screen.routerCalls.length > 0);
    expect(screen.routerCalls).toEqual([{ method: "replace", target: path }]);
    expect(screen.queryByTestId("expo-router-redirect")).toBeNull();
    expect(peekPendingDeepLink()).toBeNull();
  });

  test("a background gate leaves the deep link for the focused screen", async () => {
    const IndexGateScreen = (await import("../../../app/index.tsx")).default;
    const screen = await renderMobileScreen(<IndexGateScreen />, { connected: false });
    activeScreen = screen;
    act(() => setMockScreenFocused(false));
    const path = "/doc/doc_visible_only";
    expect(capturePendingDeepLink(path)).toBe(true);
    act(() => useAppStore.getState().setConnectionReady({
      baseUrl: "https://mock.inkade.test",
      authMode: "token",
      token: "tok_gate",
      whoami: createOfflineFallbackWhoami("token"),
    }));
    expect(screen.routerCalls).toHaveLength(0);
    expect(peekPendingDeepLink()).toBe(path);
    act(() => setMockScreenFocused(true));
    expect(screen.routerCalls).toEqual([{ method: "replace", target: path }]);
    expect(peekPendingDeepLink()).toBeNull();
  });

  test("StrictMode double-render does not drop pendingDeepLink on ConnectScreen or IndexGateScreen", async () => {
    const IndexGateScreen = (await import("../../../app/index.tsx")).default;
    let gateScreen: RenderedMobileScreen | null = null;
    try {
      const screen = await renderMobileScreen(
        <React.StrictMode>
          <ConnectScreen />
        </React.StrictMode>,
        { connected: false },
      );
      activeScreen = screen;
      capturePendingDeepLink("/doc/doc_strict_42?page=3");
      act(() => useAppStore.getState().setConnectionReady({
        baseUrl: "https://mock.inkade.test",
        authMode: "token",
        token: "tok_strict",
        whoami: createOfflineFallbackWhoami("token"),
      }));
      await screen.waitFor(() =>
        screen.routerCalls.some(
          (c) => c.method === "replace" && c.target === "/doc/doc_strict_42?page=3",
        ),
      );
      expect(screen.routerCalls).toEqual([{ method: "replace", target: "/doc/doc_strict_42?page=3" }]);
      expect(screen.queryByTestId("expo-router-redirect")).toBeNull();
      expect(peekPendingDeepLink()).toBeNull();

      await screen.unmount();
      activeScreen = null;
      gateScreen = await renderMobileScreen(
        <React.StrictMode>
          <IndexGateScreen />
        </React.StrictMode>,
        { connected: false },
      );
      capturePendingDeepLink("/doc/doc_gate_99");
      act(() => useAppStore.getState().setConnectionConnecting("https://mock.inkade.test", "token"));
      expect(peekPendingDeepLink()).toBe("/doc/doc_gate_99");
      act(() => useAppStore.getState().setConnectionReady({
        baseUrl: "https://mock.inkade.test",
        authMode: "token",
        token: "tok_gate",
        whoami: createOfflineFallbackWhoami("token"),
      }));
      await gateScreen.waitFor(() =>
        gateScreen!.routerCalls.some(
          (c) => c.method === "replace" && c.target === "/doc/doc_gate_99",
        ),
      );
      expect(gateScreen.routerCalls).toEqual([{ method: "replace", target: "/doc/doc_gate_99" }]);
      expect(gateScreen.queryByTestId("expo-router-redirect")).toBeNull();
      expect(peekPendingDeepLink()).toBeNull();
    } finally {
      await gateScreen?.unmount();
      clearPendingDeepLink();
    }
  });
});
