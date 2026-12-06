import { afterEach, describe, expect, test } from "bun:test";
import { CLIPPER_MESSAGES, type ClipperBackgroundMessage } from "../../shared/runtime-protocol.ts";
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

const SAMPLE_MSG: ClipperBackgroundMessage = {
  type: CLIPPER_MESSAGES.flushOfflineQueue,
};

describe("apps/clipper submitClipViaBackground", () => {
  afterEach(() => {
    delete (globalThis as unknown as { chrome?: unknown }).chrome;
  });

  test("resolves null when no background runtime is reachable", async () => {
    expect(await submitClipViaBackground(SAMPLE_MSG, "fallback")).toBeNull();
  });

  test("returns the acknowledgement and forwards the message verbatim", async () => {
    const sent = installMockRuntime(() => Promise.resolve({ ok: true, queued: true, message: "ok" }));

    const res = await submitClipViaBackground<{ readonly ok: boolean; readonly queued?: boolean }>(
      SAMPLE_MSG,
      "fallback",
    );

    expect(res?.ok).toBe(true);
    expect(res?.queued).toBe(true);
    expect(sent).toEqual([SAMPLE_MSG]);
  });

  test("throws the background error, falling back when it reports none", async () => {
    installMockRuntime(() => Promise.resolve({ ok: false, error: "scope denied" }));
    const failure = await submitClipViaBackground(SAMPLE_MSG, "fallback").catch(
      (caught: unknown) => caught,
    );
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("scope denied");

    installMockRuntime(() => Promise.resolve({ ok: false }));
    const silent = await submitClipViaBackground(SAMPLE_MSG, "fallback").catch(
      (caught: unknown) => caught,
    );
    expect((silent as Error).message).toBe("fallback");
  });
});
