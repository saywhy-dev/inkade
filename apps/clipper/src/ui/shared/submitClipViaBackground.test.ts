import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { submitClipViaBackground } from "./submitClipViaBackground.ts";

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
    expect(await submitClipViaBackground({ type: "INKADE_BG_CLIP_PAGE" }, "fallback")).toBeNull();
  });

  test("returns the acknowledgement and forwards the message verbatim", async () => {
    const message = { type: "INKADE_BG_CLIP_PAGE", title: "Example" };
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: true, queued: true, message: "ok" }),
    });

    const res = await submitClipViaBackground<{ readonly ok: boolean; readonly queued?: boolean }>(
      message,
      "fallback",
    );

    expect(res?.ok).toBe(true);
    expect(res?.queued).toBe(true);
    expect(webExt.sentMessages).toEqual([message]);
  });

  test("throws the background error, falling back when it reports none", async () => {
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: false, error: "scope denied" }),
    });
    const failure = await submitClipViaBackground({ type: "x" }, "fallback").catch(
      (caught: unknown) => caught,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("scope denied");

    webExt.restore();
    webExt = installWebExtMock({
      runtimeSendMessage: () => Promise.resolve({ ok: false }),
    });
    const silent = await submitClipViaBackground({ type: "x" }, "fallback").catch(
      (caught: unknown) => caught,
    );
    expect((silent as Error).message).toBe("fallback");
  });
});
