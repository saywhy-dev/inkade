import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { CLIPPER_MESSAGES, type ClipperBackgroundMessage } from "../../shared/runtime-protocol.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { submitClipViaBackground } from "./submitClipViaBackground.ts";

const SAMPLE_MSG: ClipperBackgroundMessage = {
  type: CLIPPER_MESSAGES.flushOfflineQueue,
};
describe("apps/clipper submitClipViaBackground", () => {
  let prevChromeDesc: PropertyDescriptor | undefined;
  let prevBrowserDesc: PropertyDescriptor | undefined;
  let webExt: InstalledWebExtMock | null = null;

  beforeEach(() => {
    prevChromeDesc = Object.getOwnPropertyDescriptor(globalThis, "chrome");
    prevBrowserDesc = Object.getOwnPropertyDescriptor(globalThis, "browser");
    delete (globalThis as Record<string, unknown>)["chrome"];
    delete (globalThis as Record<string, unknown>)["browser"];
  });

  afterEach(() => {
    webExt?.restore();
    webExt = null;
    if (prevChromeDesc) Object.defineProperty(globalThis, "chrome", prevChromeDesc);
    else delete (globalThis as Record<string, unknown>)["chrome"];
    if (prevBrowserDesc) Object.defineProperty(globalThis, "browser", prevBrowserDesc);
    else delete (globalThis as Record<string, unknown>)["browser"];
  });

  test("resolves null when no background runtime is reachable", async () => {
    expect(await submitClipViaBackground(SAMPLE_MSG, "fallback")).toBeNull();
  });

  test("returns the acknowledgement and forwards the message verbatim", async () => {
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: true, queued: true, message: "ok" }),
    });

    const res = await submitClipViaBackground<{ readonly ok: boolean; readonly queued?: boolean }>(
      SAMPLE_MSG,
      "fallback",
    );

    expect(res?.ok).toBe(true);
    expect(res?.queued).toBe(true);
    expect(webExt.sentMessages).toEqual([SAMPLE_MSG]);
  });

  test("throws the background error, falling back when it reports none", async () => {
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: false, error: "scope denied" }),
    });
    const failure = await submitClipViaBackground(SAMPLE_MSG, "fallback").catch(
      (caught: unknown) => caught,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("scope denied");

    webExt.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: false }),
    });
    const silent = await submitClipViaBackground(SAMPLE_MSG, "fallback").catch(
      (caught: unknown) => caught,
    );
    expect((silent as Error).message).toBe("fallback");
  });
});
