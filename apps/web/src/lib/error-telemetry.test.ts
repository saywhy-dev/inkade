import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import {
  clearClientErrors,
  getRecentClientErrors,
  installGlobalErrorTelemetry,
  recordClientError,
  redactSensitiveErrorText,
} from "./error-telemetry.ts";

describe("error-telemetry ring buffer & redaction", () => {
  let harness: WebDomHarness | null = null;
  let uninstall: (() => void) | null = null;

  afterEach(() => {
    uninstall?.();
    uninstall = null;
    clearClientErrors();
    harness?.cleanup();
    harness = null;
  });

  test("redacts Bearer tokens, Inkade API/embed tokens, cookies, passwords, and query secrets", () => {
    const raw =
      'Failed Authorization: Bearer eyJhbGci.secret.sig with ink_live_abcdef123456 and ink_emb_xyz987654321; cookie=sid=secret123; url=https://inkade.test/?embedTicket=tick_secret99&token=abc123 {"password":"my-password-1"}';
    const cleaned = redactSensitiveErrorText(raw);
    expect(cleaned).not.toContain("eyJhbGci.secret.sig");
    expect(cleaned).not.toContain("ink_live_abcdef123456");
    expect(cleaned).not.toContain("ink_emb_xyz987654321");
    expect(cleaned).not.toContain("sid=secret123");
    expect(cleaned).not.toContain("tick_secret99");
    expect(cleaned).not.toContain("my-password-1");
    expect(cleaned).toContain("[REDACTED]");
    expect(cleaned).toContain("[REDACTED_TOKEN]");
  });

  test("caps the in-memory ring buffer at 50 entries and drops oldest records", () => {
    for (let i = 1; i <= 65; i += 1) {
      recordClientError(new Error(`err-${i}`), { kind: "manual", route: `/r/${i}` });
    }
    const recent = getRecentClientErrors();
    expect(recent).toHaveLength(50);
    expect(recent[0]?.message).toBe("err-16");
    expect(recent[49]?.message).toBe("err-65");
  });

  test("installGlobalErrorTelemetry captures window error and unhandledrejection events", () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/daily" });
    uninstall = installGlobalErrorTelemetry();
    const uninstallSecond = installGlobalErrorTelemetry();
    expect(uninstallSecond).toBe(uninstall);

    harness.window.dispatchEvent(
      new harness.window.ErrorEvent("error", {
        message: "Boom Bearer topsecret123",
        error: new TypeError("Boom Bearer topsecret123"),
      }),
    );

    const rejEvent = new harness.window.Event("unhandledrejection") as PromiseRejectionEvent;
    Object.defineProperty(rejEvent, "reason", { value: "Promise failed ink_secret_987654" });
    harness.window.dispatchEvent(rejEvent);

    const entries = getRecentClientErrors();
    expect(entries).toHaveLength(2);
    expect(entries[0]?.kind).toBe("error");
    expect(entries[0]?.message).toContain("Bearer [REDACTED]");
    expect(entries[0]?.message).not.toContain("topsecret123");
    expect(entries[1]?.kind).toBe("unhandledrejection");
    expect(entries[1]?.message).toContain("[REDACTED_TOKEN]");
    expect(entries[1]?.message).not.toContain("ink_secret_987654");
  });
});
