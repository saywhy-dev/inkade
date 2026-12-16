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
});
