import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  ensureKatexCssLoaded,
  resetKatexStylesheetLoaderForTests,
} from "./katex-css.ts";

describe("ensureKatexCssLoaded", () => {
  beforeEach(() => {
    resetKatexStylesheetLoaderForTests();
  });

  afterEach(() => {
    resetKatexStylesheetLoaderForTests();
  });

  test("a failed chunk load is retried on the next mount instead of disabling math for the session", async () => {
    resetKatexStylesheetLoaderForTests();
    const attempts: string[] = [];
    const firstLoad = await ensureKatexCssLoaded(() => {
      attempts.push("reject");
      return Promise.reject(new Error("vendor-katex chunk 404"));
    });
    expect(firstLoad).toBe(false);

    const secondLoad = await ensureKatexCssLoaded(() => {
      attempts.push("resolve");
      return Promise.resolve({});
    });
    expect(secondLoad).toBe(true);
    expect(attempts).toEqual(["reject", "resolve"]);

    const thirdLoad = await ensureKatexCssLoaded(() => {
      attempts.push("resolve-again");
      return Promise.resolve({});
    });
    expect(thirdLoad).toBe(true);
    expect(attempts).toEqual(["reject", "resolve"]);
  });

  test("concurrent callers share one in-flight stylesheet load and retry after a failure", async () => {
    let attempts = 0;
    const pending: Array<{ readonly resolve: (value: unknown) => void }> = [];
    const importer = (): Promise<unknown> => {
      attempts += 1;
      return new Promise<unknown>((resolve) => {
        pending.push({ resolve });
      });
    };

    const first = ensureKatexCssLoaded(importer);
    const second = ensureKatexCssLoaded(importer);
    expect(attempts).toBe(1);
    expect(pending).toHaveLength(1);
    pending[0]?.resolve({});
    expect(await Promise.all([first, second])).toEqual([true, true]);
    expect(attempts).toBe(1);

    // Already loaded: a later caller reuses the cached success without importing again.
    expect(await ensureKatexCssLoaded(importer)).toBe(true);
    expect(attempts).toBe(1);

    // Concurrent failure clears the cache so a later mount retries with a fresh import.
    resetKatexStylesheetLoaderForTests();
    let failAttempts = 0;
    const failingImporter = (): Promise<unknown> => {
      failAttempts += 1;
      if (failAttempts === 1) return Promise.reject(new Error("transient-katex-css-404"));
      return Promise.resolve({});
    };
    const [failedFirst, failedSecond] = await Promise.all([
      ensureKatexCssLoaded(failingImporter),
      ensureKatexCssLoaded(failingImporter),
    ]);
    expect(failedFirst).toBe(false);
    expect(failedSecond).toBe(false);
    expect(failAttempts).toBe(1);
    expect(await ensureKatexCssLoaded(failingImporter)).toBe(true);
    expect(failAttempts).toBe(2);
  });

});
