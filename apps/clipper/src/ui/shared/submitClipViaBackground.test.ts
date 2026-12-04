import { afterEach, describe, expect, test } from "bun:test";
import { submitClipViaBackground } from "./submitClipViaBackground.ts";

function installMockRuntime(
  sendMessage: (message: unknown) => Promise<unknown>,
): unknown[] {
  const sent: unknown[] = [];
  (globalThis as unknown as { chrome: unknown }).chrome = {
    runtime: {
      sendMessage: (message: unknown) => {
        sent.push(message);
        return sendMessage(message);
      },
    },
  };
  return sent;
}

describe("apps/clipper submitClipViaBackground", () => {
  afterEach(() => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  });

  test("resolves null when no background runtime is reachable", async () => {
    expect(await submitClipViaBackground({ type: "INKADE_BG_CLIP_PAGE" }, "fallback")).toBeNull();
  });

  test("returns the acknowledgement and forwards the message verbatim", async () => {
    const message = { type: "INKADE_BG_CLIP_PAGE", title: "Example" };
    const sent = installMockRuntime(() => Promise.resolve({ ok: true, queued: true, message: "ok" }));

    const res = await submitClipViaBackground<{ readonly ok: boolean; readonly queued?: boolean }>(
      message,
      "fallback",
    );

    expect(res?.ok).toBe(true);
    expect(res?.queued).toBe(true);
    expect(sent).toEqual([message]);
  });

  test("throws the background error, falling back when it reports none", async () => {
    installMockRuntime(() => Promise.resolve({ ok: false, error: "scope denied" }));
    const failure = await submitClipViaBackground({ type: "x" }, "fallback").catch(
      (caught: unknown) => caught,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("scope denied");

    installMockRuntime(() => Promise.resolve({ ok: false }));
    const silent = await submitClipViaBackground({ type: "x" }, "fallback").catch(
      (caught: unknown) => caught,
    );
    expect((silent as Error).message).toBe("fallback");
  });
});
