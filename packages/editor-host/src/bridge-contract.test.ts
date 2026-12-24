import "./test-utils/bootstrap-dom.ts";
import { describe, expect, spyOn, test } from "bun:test";
import * as inkadeCorePure from "@inkade/core/pure";
import {
  MOBILE_BRIDGE_PROTOCOL_VERSION,
  MOBILE_BRIDGE_SESSION_TOKEN_FIELD,
  MOBILE_BRIDGE_SESSION_TOKEN_PARAM,
  type MobileHostToCanvasMessage,
} from "@inkade/core/pure";
import {
  EditorBridgeContract,
  isTrustedCanvasMessageEvent,
  registerMobileCanvasBridge,
  resolveMobileBridgeSessionToken,
} from "./bridge-contract.ts";
import { MobileEditorCanvasPage } from "./index.ts";
import { installEditorHostDomHarness } from "./test-utils/dom-harness.ts";

const VALID_MESSAGE = { kind: "set_mode", mode: "edit" } as const;
const INVALID_MESSAGE = { kind: "exec_command", command: "not_a_real_command" } as const;

interface FakeBridgeWindowOptions {
  readonly origin: string;
  readonly protocol: string;
  readonly hostname?: string;
  readonly search?: string;
  readonly nativeHost?: boolean;
}

function createFakeBridgeWindow(options: FakeBridgeWindowOptions): Window {
  const win = new EventTarget() as unknown as Window;
  Object.defineProperty(win, "location", {
    configurable: true,
    value: {
      origin: options.origin,
      protocol: options.protocol,
      hostname: options.hostname ?? "",
      search: options.search ?? "",
    },
  });
  if (options.nativeHost) {
    Object.defineProperty(win, "ReactNativeWebView", {
      configurable: true,
      value: { postMessage: () => undefined },
    });
  }
  return win;
}

function dispatchFakeBridgeMessage(
  win: Window,
  data: unknown,
  origin: string,
  source: unknown,
  sessionToken: string | null = null,
): void {
  const event = new Event("message");
  const envelope =
    sessionToken === null
      ? data
      : { [MOBILE_BRIDGE_SESSION_TOKEN_FIELD]: sessionToken, message: data };
  Object.defineProperties(event, {
    data: { value: JSON.stringify(envelope) },
    origin: { value: origin },
    source: { value: source },
  });
  win.dispatchEvent(event);
}

function tokenSearch(token: string): string {
  return `?${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=${token}`;
}

describe("hardened EditorBridgeContract trust boundary", () => {
  test("missing sessionToken fails closed even with mock/WebView/webdriver environments", () => {
    expect(EditorBridgeContract.protocolVersion).toBe(MOBILE_BRIDGE_PROTOCOL_VERSION);
    expect(EditorBridgeContract.isTrustedCanvasMessageEvent).toBe(isTrustedCanvasMessageEvent);
    expect(EditorBridgeContract.registerMobileCanvasBridge).toBe(registerMobileCanvasBridge);
    expect(EditorBridgeContract.resolveMobileBridgeSessionToken).toBe(
      resolveMobileBridgeSessionToken,
    );
    expect(typeof MobileEditorCanvasPage).toBe("function");
    expect(resolveMobileBridgeSessionToken(tokenSearch("session_abc"))).toBe("session_abc");

    const harness = installEditorHostDomHarness({ locale: "en-US" });
    try {
      Object.defineProperty(window.navigator, "webdriver", {
        configurable: true,
        value: true,
      });
      window.ReactNativeWebView = { postMessage: () => undefined };

      const received: MobileHostToCanvasMessage[] = [];
      const cleanup = registerMobileCanvasBridge((message) => received.push(message));
      expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE)).toBe(false);
      expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE, "any_token")).toBe(false);
      window.dispatchEvent(
        new window.MessageEvent("message", {
          data: JSON.stringify({
            [MOBILE_BRIDGE_SESSION_TOKEN_FIELD]: "any_token",
            message: VALID_MESSAGE,
          }),
          origin: window.location.origin,
          source: window,
        }),
      );
      expect(received).toEqual([]);
      cleanup();
    } finally {
      harness.cleanup();
    }

    const tokenHarness = installEditorHostDomHarness({
      locale: "en-US",
      url: `http://localhost/${tokenSearch("session_abc")}`,
    });
    try {
      const received: MobileHostToCanvasMessage[] = [];
      const cleanup = registerMobileCanvasBridge((message) => received.push(message));
      expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE)).toBe(false);
      expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE, "")).toBe(false);
      expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE, "session_abc")).toBe(true);
      expect(received).toEqual([VALID_MESSAGE]);
      cleanup();
    } finally {
      tokenHarness.cleanup();
    }
  });

  test("wrong sessionToken in envelope or receive hook is rejected fail-closed", () => {
    const token = "correct_session_token";
    const win = createFakeBridgeWindow({
      origin: "https://app.inkade.test",
      protocol: "https:",
      hostname: "app.inkade.test",
      search: tokenSearch(token),
    });
    const received: MobileHostToCanvasMessage[] = [];
    const cleanup = registerMobileCanvasBridge((message) => received.push(message), {
      win,
      doc: null,
    });
    const receive = win.__INKADE_MOBILE_CANVAS_RECEIVE__;

    expect(receive?.(VALID_MESSAGE, "wrong_session_token")).toBe(false);
    expect(receive?.(VALID_MESSAGE)).toBe(false);
    dispatchFakeBridgeMessage(win, VALID_MESSAGE, "https://app.inkade.test", win, "wrong_token");
    dispatchFakeBridgeMessage(win, VALID_MESSAGE, "https://app.inkade.test", win);
    expect(received).toEqual([]);

    expect(receive?.(VALID_MESSAGE, token)).toBe(true);
    dispatchFakeBridgeMessage(win, VALID_MESSAGE, "https://app.inkade.test", win, token);
    expect(received).toEqual([VALID_MESSAGE, VALID_MESSAGE]);
    cleanup();
  });

  test("cross-origin events and forged opaque origins on a web page are rejected", () => {
    const token = "web_page_token";
    const harness = installEditorHostDomHarness({
      locale: "en-US",
      url: `http://localhost/mobile-editor/preload${tokenSearch(token)}`,
    });
    try {
      window.ReactNativeWebView = { postMessage: () => undefined };
      const received: MobileHostToCanvasMessage[] = [];
      const cleanup = registerMobileCanvasBridge((message) => received.push(message));
      const envelope = JSON.stringify({
        [MOBILE_BRIDGE_SESSION_TOKEN_FIELD]: token,
        message: VALID_MESSAGE,
      });

      window.dispatchEvent(
        new window.MessageEvent("message", {
          data: envelope,
          origin: "https://evil.example",
          source: window,
        }),
      );
      window.dispatchEvent(
        new window.MessageEvent("message", {
          data: envelope,
          origin: "null",
          source: window,
        }),
      );
      window.dispatchEvent(
        new window.MessageEvent("message", {
          data: envelope,
          origin: "",
          source: window,
        }),
      );
      window.dispatchEvent(
        new window.MessageEvent("message", {
          data: envelope,
          origin: "null",
          source: null,
        }),
      );
      window.dispatchEvent(
        new window.MessageEvent("message", {
          data: envelope,
          origin: window.location.origin,
          source: {} as MessageEventSource,
        }),
      );
      expect(received).toEqual([]);

      window.dispatchEvent(
        new window.MessageEvent("message", {
          data: envelope,
          origin: window.location.origin,
          source: window,
        }),
      );
      expect(received).toEqual([VALID_MESSAGE]);
      cleanup();
    } finally {
      harness.cleanup();
    }
  });

  test("stale mount cleanup never removes a newer registration and late dispatches are ignored", () => {
    const token = "stale_mount_token";
    const win = createFakeBridgeWindow({
      origin: "https://app.inkade.test",
      protocol: "https:",
      hostname: "app.inkade.test",
      search: tokenSearch(token),
    });
    const first: MobileHostToCanvasMessage[] = [];
    const second: MobileHostToCanvasMessage[] = [];
    const cleanupFirst = registerMobileCanvasBridge((message) => first.push(message), {
      win,
      doc: null,
    });
    const staleReceive = win.__INKADE_MOBILE_CANVAS_RECEIVE__;
    const cleanupSecond = registerMobileCanvasBridge((message) => second.push(message), {
      win,
      doc: null,
    });
    const activeReceive = win.__INKADE_MOBILE_CANVAS_RECEIVE__;
    expect(activeReceive).not.toBe(staleReceive);

    cleanupFirst();
    expect(win.__INKADE_MOBILE_CANVAS_RECEIVE__).toBe(activeReceive);
    expect(staleReceive?.(VALID_MESSAGE, token)).toBe(false);
    expect(activeReceive?.(VALID_MESSAGE, token)).toBe(true);

    dispatchFakeBridgeMessage(win, { kind: "set_mode", mode: "read" }, "https://app.inkade.test", win, token);
    expect(first).toEqual([]);
    expect(second).toEqual([VALID_MESSAGE, { kind: "set_mode", mode: "read" }]);
    cleanupSecond();
    expect(win.__INKADE_MOBILE_CANVAS_RECEIVE__).toBeUndefined();
  });

  test("set_keyboard_inset and clear_selection require a trusted origin and matching session token plus valid Zod payloads", () => {
    const token = "keyboard_inset_session_token";
    const win = createFakeBridgeWindow({
      origin: "https://app.inkade.test",
      protocol: "https:",
      hostname: "app.inkade.test",
      search: tokenSearch(token),
    });
    const received: MobileHostToCanvasMessage[] = [];
    const cleanup = registerMobileCanvasBridge((message) => received.push(message), {
      win,
      doc: null,
    });
    const receive = win.__INKADE_MOBILE_CANVAS_RECEIVE__;
    const insetMessage = { kind: "set_keyboard_inset", insetPx: 320 } as const;
    const clearMessage = { kind: "clear_selection" } as const;

    expect(receive?.(insetMessage)).toBe(false);
    expect(receive?.(insetMessage, "wrong_session_token")).toBe(false);
    expect(receive?.(clearMessage)).toBe(false);
    expect(receive?.(clearMessage, "wrong_session_token")).toBe(false);
    dispatchFakeBridgeMessage(win, insetMessage, "https://app.inkade.test", win);
    dispatchFakeBridgeMessage(win, clearMessage, "https://evil.example", win, token);
    dispatchFakeBridgeMessage(
      win,
      insetMessage,
      "https://app.inkade.test",
      {},
      token,
    );
    expect(received).toEqual([]);

    expect(receive?.({ kind: "set_keyboard_inset", insetPx: -1 }, token)).toBe(false);
    expect(receive?.({ kind: "set_keyboard_inset", insetPx: 1201 }, token)).toBe(false);
    expect(receive?.({ kind: "set_keyboard_inset" }, token)).toBe(false);
    expect(received).toEqual([]);

    expect(receive?.(insetMessage, token)).toBe(true);
    expect(receive?.(clearMessage, token)).toBe(true);
    dispatchFakeBridgeMessage(
      win,
      insetMessage,
      "https://app.inkade.test",
      win,
      token,
    );
    expect(received).toEqual([insetMessage, clearMessage, insetMessage]);
    cleanup();
  });

  test("offline native WebView schemes with a valid token accept trusted payloads and reject invalid Zod payloads", () => {
    const token = "native_token";
    const search = tokenSearch(token);

    const appShell = createFakeBridgeWindow({
      origin: "inkade-app://localhost",
      protocol: "inkade-app:",
      hostname: "localhost",
      search,
      nativeHost: true,
    });
    const appReceived: MobileHostToCanvasMessage[] = [];
    const cleanupApp = registerMobileCanvasBridge((message) => appReceived.push(message), {
      win: appShell,
      doc: null,
    });
    dispatchFakeBridgeMessage(appShell, VALID_MESSAGE, "null", appShell, token);
    expect(appReceived).toEqual([VALID_MESSAGE]);
    dispatchFakeBridgeMessage(appShell, INVALID_MESSAGE, "null", appShell, token);
    dispatchFakeBridgeMessage(appShell, INVALID_MESSAGE, "", appShell, token);
    expect(appShell.__INKADE_MOBILE_CANVAS_RECEIVE__?.(INVALID_MESSAGE, token)).toBe(false);
    expect(appReceived).toEqual([VALID_MESSAGE]);
    cleanupApp();

    const androidShell = createFakeBridgeWindow({
      origin: "https://appassets.androidplatform.net",
      protocol: "https:",
      hostname: "appassets.androidplatform.net",
      search,
      nativeHost: true,
    });
    const androidReceived: MobileHostToCanvasMessage[] = [];
    const cleanupAndroid = registerMobileCanvasBridge((message) => androidReceived.push(message), {
      win: androidShell,
      doc: null,
    });
    dispatchFakeBridgeMessage(
      androidShell,
      VALID_MESSAGE,
      "https://appassets.androidplatform.net",
      androidShell,
      token,
    );
    expect(androidReceived).toEqual([VALID_MESSAGE]);
    dispatchFakeBridgeMessage(
      androidShell,
      INVALID_MESSAGE,
      "https://appassets.androidplatform.net",
      androidShell,
      token,
    );
    expect(androidReceived).toEqual([VALID_MESSAGE]);
    cleanupAndroid();

    const fileShell = createFakeBridgeWindow({
      origin: "file:///bundle",
      protocol: "file:",
      search,
      nativeHost: true,
    });
    const fileReceived: MobileHostToCanvasMessage[] = [];
    const cleanupFile = registerMobileCanvasBridge((message) => fileReceived.push(message), {
      win: fileShell,
      doc: null,
    });
    dispatchFakeBridgeMessage(fileShell, VALID_MESSAGE, "null", null, token);
    expect(fileReceived).toEqual([VALID_MESSAGE]);
    dispatchFakeBridgeMessage(fileShell, INVALID_MESSAGE, "null", fileShell, token);
    expect(fileReceived).toEqual([VALID_MESSAGE]);
    cleanupFile();
  });

  test("rotate_session_token rejects spoofed/wrong old tokens and invalidates old token once rotated", () => {
    const initialToken = "session_token_initial_123456";
    const nextToken = "session_token_rotated_654321";
    const finalToken = "session_token_final_abcdef12";
    const origin = "https://inkade.test";
    const shell = createFakeBridgeWindow({
      origin,
      protocol: "https:",
      hostname: "inkade.test",
      search: tokenSearch(initialToken),
      nativeHost: true,
    });
    const received: MobileHostToCanvasMessage[] = [];
    const posted: string[] = [];
    const sink = { postMessage: (raw: string) => posted.push(raw) };
    const cleanup = registerMobileCanvasBridge(
      (msg) => received.push(msg),
      { win: shell, doc: null },
      { sink },
    );

    try {
      // Negative: wrong old token via receive hook stays 100% silent
      expect(
        shell.__INKADE_MOBILE_CANVAS_RECEIVE__?.(
          { kind: "rotate_session_token", sessionToken: nextToken, requestId: "rot_bad" },
          "wrong_old_token_000000",
        ),
      ).toBe(false);
      expect(posted).toEqual([]);

      // Negative: wrong old token via trusted-origin MessageEvent emits only payload-free bridge_auth_mismatch
      dispatchFakeBridgeMessage(
        shell,
        { kind: "rotate_session_token", sessionToken: nextToken, requestId: "rot_bad_2" },
        origin,
        shell,
        "wrong_old_token_000000",
      );
      expect(posted).toHaveLength(1);
      expect(JSON.parse(posted[0] ?? "{}")).toEqual({
        kind: "bridge_auth_mismatch",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        reason: "token_mismatch",
      });

      // Existing valid token still works
      expect(shell.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE, initialToken)).toBe(true);
      expect(received).toHaveLength(1);

      // Rotate authenticated with current valid token
      expect(
        shell.__INKADE_MOBILE_CANVAS_RECEIVE__?.(
          { kind: "rotate_session_token", sessionToken: nextToken, requestId: "rot_1" },
          initialToken,
        ),
      ).toBe(true);
      expect(posted).toHaveLength(2);
      expect(JSON.parse(posted[1] ?? "{}")).toMatchObject({
        kind: "session_token_rotated",
        requestId: "rot_1",
        ok: true,
      });

      // Immediately after rotation, old token is rejected and new token is required
      expect(shell.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE, initialToken)).toBe(false);
      expect(received).toHaveLength(2); // initial VALID_MESSAGE + rotate_session_token

      expect(
        shell.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "set_mode", mode: "read" }, nextToken),
      ).toBe(true);
      expect(received).toHaveLength(3);

      // Second chained rotation using current valid nextToken via postMessage envelope
      dispatchFakeBridgeMessage(
        shell,
        { kind: "rotate_session_token", sessionToken: finalToken, requestId: "rot_2" },
        origin,
        shell,
        nextToken,
      );
      expect(shell.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE, nextToken)).toBe(false);
      expect(shell.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE, finalToken)).toBe(true);
    } finally {
      cleanup();
    }
  });

  test("emits payload-free bridge_auth_mismatch once per mount on trusted-origin mismatch while untrusted origins and receive hook remain 100% silent", () => {
    const token = "trusted_mount_token_123456";
    const origin = "https://appassets.androidplatform.net";
    const posted: string[] = [];
    const win = createFakeBridgeWindow({
      origin,
      protocol: "https:",
      hostname: "appassets.androidplatform.net",
      search: tokenSearch(token),
      nativeHost: true,
    });
    Object.defineProperty(win, "ReactNativeWebView", {
      configurable: true,
      value: { postMessage: (data: string) => posted.push(data) },
    });

    const received: MobileHostToCanvasMessage[] = [];
    const cleanup = registerMobileCanvasBridge((msg) => received.push(msg), {
      win,
      doc: null,
    });

    try {
      // Negative: untrusted origin, forged opaque origin, wrong source -> zero postMessage
      dispatchFakeBridgeMessage(win, VALID_MESSAGE, "https://evil.example", win, "wrong_token_0000");
      dispatchFakeBridgeMessage(win, VALID_MESSAGE, "https://evil.example", win, token);
      dispatchFakeBridgeMessage(win, VALID_MESSAGE, origin, {}, "wrong_token_0000");
      // Negative: __INKADE_MOBILE_CANVAS_RECEIVE__ with wrong/missing token -> zero postMessage
      expect(win.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE, "wrong_token_0000")).toBe(false);
      expect(win.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE)).toBe(false);
      expect(win.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE, "")).toBe(false);
      // Negative: unrelated same-origin MessageEvent -> zero postMessage
      dispatchFakeBridgeMessage(win, { source: "react-devtools-bridge" }, origin, win);
      expect(posted).toEqual([]);
      expect(received).toEqual([]);

      // Positive: trusted-origin mismatch emits payload-free bridge_auth_mismatch exactly once per mount
      dispatchFakeBridgeMessage(win, VALID_MESSAGE, origin, win, "wrong_token_0000");
      dispatchFakeBridgeMessage(win, VALID_MESSAGE, origin, win, "wrong_token_1111");
      dispatchFakeBridgeMessage(win, VALID_MESSAGE, origin, win);
      expect(received).toEqual([]);
      expect(posted).toHaveLength(1);
      const parsedMismatch = JSON.parse(posted[0] ?? "{}") as Record<string, unknown>;
      expect(parsedMismatch).toEqual({
        kind: "bridge_auth_mismatch",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        reason: "token_mismatch",
      });
      expect(Object.keys(parsedMismatch).sort()).toEqual(["kind", "protocolVersion", "reason"]);
    } finally {
      cleanup();
    }

    // Separate mount with missing session token: receive hook stays silent, trusted-origin bridge message emits missing_session_token once
    const noTokenPosted: string[] = [];
    const noTokenWin = createFakeBridgeWindow({
      origin: "inkade-app://localhost",
      protocol: "inkade-app:",
      hostname: "localhost",
      nativeHost: true,
    });
    Object.defineProperty(noTokenWin, "ReactNativeWebView", {
      configurable: true,
      value: { postMessage: (data: string) => noTokenPosted.push(data) },
    });
    const cleanupNoToken = registerMobileCanvasBridge(() => undefined, {
      win: noTokenWin,
      doc: null,
    });
    try {
      expect(noTokenWin.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE)).toBe(false);
      expect(noTokenWin.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE, "any_token_123456")).toBe(false);
      expect(noTokenPosted).toEqual([]);

      dispatchFakeBridgeMessage(noTokenWin, VALID_MESSAGE, "null", noTokenWin, "any_token_123456");
      dispatchFakeBridgeMessage(noTokenWin, VALID_MESSAGE, "null", noTokenWin);
      expect(noTokenPosted).toHaveLength(1);
      expect(JSON.parse(noTokenPosted[0] ?? "{}")).toEqual({
        kind: "bridge_auth_mismatch",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        reason: "missing_session_token",
      });
    } finally {
      cleanupNoToken();
    }
  });

  test("unauthenticated messages run zero parseMobileHostMessage calls and authenticated messages parse exactly once", () => {
    const token = "single_parse_token_123456";
    const origin = "https://app.inkade.test";
    const posted: string[] = [];
    const win = createFakeBridgeWindow({
      origin,
      protocol: "https:",
      hostname: "app.inkade.test",
      search: tokenSearch(token),
    });
    const received: MobileHostToCanvasMessage[] = [];
    const parseSpy = spyOn(inkadeCorePure, "parseMobileHostMessage");
    const cleanup = registerMobileCanvasBridge(
      (msg) => received.push(msg),
      { win, doc: null },
      { sink: { postMessage: (raw: string) => posted.push(raw) } },
    );

    try {
      dispatchFakeBridgeMessage(win, VALID_MESSAGE, origin, win, "wrong_token_000000");
      dispatchFakeBridgeMessage(win, VALID_MESSAGE, origin, win);
      expect(win.__INKADE_MOBILE_CANVAS_RECEIVE__?.(VALID_MESSAGE, "wrong_token_000000")).toBe(false);
      expect(parseSpy).toHaveBeenCalledTimes(0);
      expect(received).toHaveLength(0);
      expect(posted).toHaveLength(1);

      dispatchFakeBridgeMessage(win, VALID_MESSAGE, origin, win, token);
      expect(parseSpy).toHaveBeenCalledTimes(1);
      expect(received).toEqual([VALID_MESSAGE]);
    } finally {
      cleanup();
      parseSpy.mockRestore();
    }
  });

  test("unauthenticated non-object, malformed JSON, array, and unknown-kind events never emit bridge_auth_mismatch", () => {
    const token = "kind_probe_token_123456";
    const origin = "https://app.inkade.test";
    const posted: string[] = [];
    const win = createFakeBridgeWindow({
      origin,
      protocol: "https:",
      hostname: "app.inkade.test",
      search: tokenSearch(token),
    });
    const parseSpy = spyOn(inkadeCorePure, "parseMobileHostMessage");
    const cleanup = registerMobileCanvasBridge(
      () => undefined,
      { win, doc: null },
      { sink: { postMessage: (raw: string) => posted.push(raw) } },
    );

    const dispatchRawEvent = (data: unknown): void => {
      const event = new Event("message");
      Object.defineProperties(event, {
        data: { value: data },
        origin: { value: origin },
        source: { value: win },
      });
      win.dispatchEvent(event);
    };

    try {
      dispatchRawEvent("not-valid-json{");
      dispatchRawEvent(null);
      dispatchRawEvent(42);
      dispatchRawEvent([VALID_MESSAGE]);
      dispatchRawEvent({ kind: "unknown_kind" });
      dispatchRawEvent(JSON.stringify(JSON.stringify({ kind: "unknown_kind" })));
      dispatchRawEvent(JSON.stringify("not-valid-json{"));
      expect(posted).toEqual([]);
      expect(parseSpy).toHaveBeenCalledTimes(0);

      // Double-encoded string payload with a known kind still signals mismatch without invoking Zod
      dispatchRawEvent(JSON.stringify(JSON.stringify(VALID_MESSAGE)));
      expect(parseSpy).toHaveBeenCalledTimes(0);
      expect(posted).toHaveLength(1);
      expect(JSON.parse(posted[0] ?? "{}")).toMatchObject({
        kind: "bridge_auth_mismatch",
        reason: "missing_session_token",
      });
    } finally {
      cleanup();
      parseSpy.mockRestore();
    }
  });

  test("delivers flush_ack through window.ReactNativeWebView and suppresses stale acks after unmount", () => {
    const token = "mount_gen_token_123456";
    const origin = "https://appassets.androidplatform.net";
    const posted: string[] = [];
    const win = createFakeBridgeWindow({
      origin,
      protocol: "https:",
      hostname: "appassets.androidplatform.net",
      search: tokenSearch(token),
      nativeHost: true,
    });
    Object.defineProperty(win, "ReactNativeWebView", {
      configurable: true,
      value: { postMessage: (raw: string) => posted.push(raw) },
    });

    let cleanupFirst: (() => void) | null = null;
    cleanupFirst = registerMobileCanvasBridge(
      (msg) => {
        if (msg.kind === "flush_now" && msg.requestId === "stale_unmount") {
          cleanupFirst?.();
        }
      },
      { win, doc: null },
    );

    expect(
      win.__INKADE_MOBILE_CANVAS_RECEIVE__?.(
        { kind: "flush_now", requestId: "live_ack" },
        token,
      ),
    ).toBe(true);
    expect(posted).toHaveLength(1);
    expect(JSON.parse(posted[0] ?? "{}")).toMatchObject({
      kind: "flush_ack",
      requestId: "live_ack",
      ok: true,
    });

    // If unmounted synchronously while handling flush_now, no stale flush_ack is emitted.
    expect(
      win.__INKADE_MOBILE_CANVAS_RECEIVE__?.(
        { kind: "flush_now", requestId: "stale_unmount" },
        token,
      ),
    ).toBe(true);
    expect(posted).toHaveLength(1);
  });
});
