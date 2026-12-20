import { describe, expect, test } from "bun:test";
import { probeLocalInkadeServers } from "./local-probe.ts";

describe("@inkade/clipper local-probe cancellation", () => {
  test("inherits caller AbortSignal and skips fetch when already aborted", async () => {
    let calls = 0;
    const alreadyAborted = new AbortController();
    alreadyAborted.abort();
    const skipped = await probeLocalInkadeServers(
      () => {
        calls += 1;
        return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
      },
      ["http://127.0.0.1:3456"],
      alreadyAborted.signal,
    );
    expect(skipped).toBeNull();
    expect(calls).toBe(0);

    const ac = new AbortController();
    let seenAborted = false;
    const pending = probeLocalInkadeServers(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            seenAborted = true;
            reject(init.signal?.reason instanceof Error ? init.signal.reason : new Error("aborted"));
          });
        }),
      ["http://127.0.0.1:3456", "http://127.0.0.1:4100"],
      ac.signal,
    );
    await Bun.sleep(15);
    ac.abort();
    const result = await pending;
    expect(result).toBeNull();
    expect(seenAborted).toBe(true);
  });
});
