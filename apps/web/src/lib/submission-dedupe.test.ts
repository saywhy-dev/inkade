import { describe, expect, it } from "bun:test";
import { createSubmissionDedupe } from "./submission-dedupe.ts";

describe("createSubmissionDedupe", () => {
  it("absorbs in-flight and short-cooldown duplicates while releasing on failure", async () => {
    const dedupe = createSubmissionDedupe({ cooldownMs: 60_000 });
    let runs = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });

    const first = dedupe.run("insert:doc_1:cmt_a,cmt_b", async () => {
      runs += 1;
      await gate;
      return "first";
    });
    expect(dedupe.isPending("insert:doc_1:cmt_a,cmt_b")).toBe(true);
    const concurrent = await dedupe.run("insert:doc_1:cmt_a,cmt_b", () => {
      runs += 1;
      return Promise.resolve("second");
    });
    expect(concurrent).toEqual({ status: "duplicate" });

    release();
    expect(await first).toEqual({ status: "ran", value: "first" });
    expect(dedupe.isPending("insert:doc_1:cmt_a,cmt_b")).toBe(false);
    expect(runs).toBe(1);

    const cooldown = await dedupe.run("insert:doc_1:cmt_a,cmt_b", () => {
      runs += 1;
      return Promise.resolve("third");
    });
    expect(cooldown).toEqual({ status: "duplicate" });
    expect(runs).toBe(1);

    let failureRuns = 0;
    const failed = await dedupe
      .run("excerpt:daily:cmt_fail", () => {
        failureRuns += 1;
        return Promise.reject(new Error("network down"));
      })
      .then(
        () => false,
        () => true,
      );
    expect(failed).toBe(true);
    expect(dedupe.isPending("excerpt:daily:cmt_fail")).toBe(false);
    expect(
      await dedupe.run("excerpt:daily:cmt_fail", () => {
        failureRuns += 1;
        return Promise.resolve("retried");
      }),
    ).toEqual({ status: "ran", value: "retried" });
    expect(failureRuns).toBe(2);
  });

  it("enforces deterministic cooldown boundaries with an injected clock", async () => {
    let clock = 10_000;
    const dedupe = createSubmissionDedupe({ cooldownMs: 3_000, now: () => clock });
    let runs = 0;

    // In-flight concurrent merge
    let resolveFirst!: () => void;
    const gate = new Promise<void>((resolve) => {
      resolveFirst = resolve;
    });
    const first = dedupe.run("k", async () => {
      runs += 1;
      await gate;
      return "ok-1";
    });
    expect(dedupe.isPending("k")).toBe(true);
    expect(await dedupe.run("k", () => Promise.resolve("dup"))).toEqual({ status: "duplicate" });

    // Finish at clock = 10_500 -> cooldown measured from completion time
    clock = 10_500;
    resolveFirst();
    expect(await first).toEqual({ status: "ran", value: "ok-1" });
    expect(runs).toBe(1);

    // window - 1ms -> still deduplicated
    clock = 10_500 + 2_999;
    expect(await dedupe.run("k", () => Promise.resolve("too-early"))).toEqual({ status: "duplicate" });
    expect(runs).toBe(1);

    // exact window boundary -> allowed
    clock = 10_500 + 3_000;
    expect(
      await dedupe.run("k", () => {
        runs += 1;
        return Promise.resolve("ok-2");
      }),
    ).toEqual({ status: "ran", value: "ok-2" });
    expect(runs).toBe(2);

    // Failure must not write recentSuccess -> immediate retry at same clock succeeds
    const caughtErr = await dedupe
      .run("fail-key", () => Promise.reject(new Error("boom")))
      .then(
        () => null,
        (err: unknown) => err,
      );
    expect(caughtErr).toBeInstanceOf(Error);
    expect((caughtErr as Error).message).toBe("boom");
    expect(dedupe.isPending("fail-key")).toBe(false);
    expect(await dedupe.run("fail-key", () => Promise.resolve("recovered"))).toEqual({
      status: "ran",
      value: "recovered",
    });
  });
});
