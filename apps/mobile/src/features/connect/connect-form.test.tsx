import { afterEach, beforeAll, beforeEach, describe, expect, mock, test } from "bun:test";
import { enUS } from "@inkade/i18n";
import React from "react";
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
});
