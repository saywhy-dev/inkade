import { describe, expect, test } from "bun:test";
import {
  MOBILE_BRIDGE_PROTOCOL_VERSION,
  type MobileCanvasThemePayload,
  type MobileCanvasToHostMessage,
} from "@inkade/core/pure";
import {
  appendMobileBridgeSessionToken,
  buildInjectHostMessageScript,
  buildMobileEditorUrl,
  buildThemePayloadFromMobileTheme,
  clampCanvasFontScale,
  createMobileBridgeSessionToken,
  dispatchMobileCanvasToHostMessage,
} from "./editor-canvas-url.ts";
import { buildMobileTheme } from "../theme/tokens.ts";

const theme: MobileCanvasThemePayload = {
  surface: "light",
  accent: "indigo",
  paperMode: "default",
  readerFont: "sans",
  fontSize: "base",
  typeset: "standard",
  motionProfile: "comfort",
  fontScale: 1,
};

describe("Bridge v2 native session token and flush_ack", () => {
  test("creates an unpredictable 32-byte hex session token", () => {
    const first = createMobileBridgeSessionToken();
    const second = createMobileBridgeSessionToken();
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(second).not.toBe(first);
  });

  test("EXT-21: fails closed when crypto.getRandomValues is unavailable", () => {
    const originalCrypto = globalThis.crypto;
    Object.defineProperty(globalThis, "crypto", {
      value: undefined,
      configurable: true,
    });
    try {
      expect(() => createMobileBridgeSessionToken()).toThrow(/CSPRNG unavailable/);
    } finally {
      Object.defineProperty(globalThis, "crypto", {
        value: originalCrypto,
        configurable: true,
      });
    }
  });

  test("appends the session token to the canvas URL without dropping existing query params", () => {
    const base = buildMobileEditorUrl("https://appassets.androidplatform.net", "doc_1", theme);
    const withToken = appendMobileBridgeSessionToken(base, "session_token_1234567890");
    const params = new URL(withToken).searchParams;
    expect(params.get("surface")).toBe(theme.surface);
    expect(params.get("bridgeToken")).toBe("session_token_1234567890");
  });

  test("injects host messages with the session token while keeping the postMessage fallback", () => {
    const script = buildInjectHostMessageScript(
      { kind: "flush_now", requestId: "req_1" },
      { sessionToken: "session_token_1234567890" },
    );
    expect(script).toContain('window.__INKADE_MOBILE_CANVAS_RECEIVE__(msg,"session_token_1234567890")');
    expect(script).toContain("window.postMessage");
    expect(script).toContain("__inkade_mobile_bridge_token");
    expect(script.endsWith("; true;")).toBe(true);
  });

  test("routes flush_ack to the native host handler", () => {
    const acks: Extract<MobileCanvasToHostMessage, { kind: "flush_ack" }>[] = [];
    const parsed = dispatchMobileCanvasToHostMessage(
      {
        kind: "flush_ack",
        requestId: "flush_1",
        ok: true,
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      },
      { onFlushAck: (ack) => acks.push(ack) },
    );
    expect(parsed?.kind).toBe("flush_ack");
    expect(acks).toEqual([
      {
        kind: "flush_ack",
        requestId: "flush_1",
        ok: true,
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
      },
    ]);
  });

  test("routes runtime_error to the native host handler and rejects malformed error events", () => {
    const runtimeErrors: Extract<MobileCanvasToHostMessage, { kind: "runtime_error" }>[] = [];
    const parsed = dispatchMobileCanvasToHostMessage(
      {
        kind: "runtime_error",
        documentId: "doc_crash",
        error: "TypeError: canvas exploded",
        componentStack: "at Canvas",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        sessionToken: "session_token_1234567890",
      },
      { onRuntimeError: (event) => runtimeErrors.push(event) },
    );
    expect(parsed?.kind).toBe("runtime_error");
    expect(runtimeErrors).toEqual([
      {
        kind: "runtime_error",
        documentId: "doc_crash",
        error: "TypeError: canvas exploded",
        componentStack: "at Canvas",
        protocolVersion: MOBILE_BRIDGE_PROTOCOL_VERSION,
        sessionToken: "session_token_1234567890",
      },
    ]);
    expect(
      dispatchMobileCanvasToHostMessage(
        { kind: "runtime_error", documentId: "doc_crash", error: "" },
        { onRuntimeError: (event) => runtimeErrors.push(event) },
      ),
    ).toBeNull();
    expect(runtimeErrors).toHaveLength(1);
  });

  test("forwards the OS/accessibility font scale into the Bridge v2 theme payload", () => {
    const mobileTheme = buildMobileTheme({ preference: "light", accentPreset: "indigo" });
    expect(buildThemePayloadFromMobileTheme(mobileTheme, { fontScale: 1.3 }).fontScale).toBe(1.3);
    expect(buildThemePayloadFromMobileTheme(mobileTheme, { fontScale: 3 }).fontScale).toBe(1.6);
    expect(buildThemePayloadFromMobileTheme(mobileTheme, { fontScale: 0.1 }).fontScale).toBe(0.8);
    expect(buildThemePayloadFromMobileTheme(mobileTheme).fontScale).toBe(1);
  });

  test("clamps non-finite accessibility scales back to a safe default", () => {
    expect(clampCanvasFontScale(Number.NaN)).toBe(1);
    expect(clampCanvasFontScale(0)).toBe(1);
    expect(clampCanvasFontScale(undefined)).toBe(1);
    expect(clampCanvasFontScale(1.15)).toBe(1.15);
  });
});
