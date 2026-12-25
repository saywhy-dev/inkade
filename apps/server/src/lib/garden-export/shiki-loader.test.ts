import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_SHIKI_IDLE_TTL_MS,
  disposeGardenShikiForTests,
  getShikiLoaderStateForTests,
  highlightGardenCodeToHast,
  setShikiIdleTtlMsForTests,
} from "./shiki-loader.ts";

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

function hasElementNode(
  hast: { readonly children: readonly { readonly type: string }[] } | null,
): boolean {
  return Boolean(hast?.children.some((child) => child.type === "element"));
}

beforeEach(() => {
  disposeGardenShikiForTests();
  setShikiIdleTtlMsForTests(DEFAULT_SHIKI_IDLE_TTL_MS);
});

afterEach(() => {
  disposeGardenShikiForTests();
  setShikiIdleTtlMsForTests(DEFAULT_SHIKI_IDLE_TTL_MS);
});

describe("garden shiki loader", () => {
  test("highlights languages outside the former 54-language whitelist and official aliases", async () => {
    const cases = [
      { lang: "OCAML", code: "let answer = 42" },
      { lang: "Solidity", code: "pragma solidity ^0.8.0; contract Demo {}" },
      { lang: "erlang", code: "-module(demo).\n-export([start/0])." },
      { lang: "c++", code: "int main() { return 0; }" },
      { lang: "objective-c", code: "@interface Demo : NSObject\n@end" },
      { lang: "yml", code: "name: inkade\nenabled: true" },
    ];

    for (const { lang, code } of cases) {
      const hast = await highlightGardenCodeToHast(code, lang);
      expect(hast, `expected HAST for ${lang}`).not.toBeNull();
      expect(hasElementNode(hast), `expected element nodes for ${lang}`).toBe(true);
    }

    const state = getShikiLoaderStateForTests();
    expect(state.hasInstance).toBe(true);
    expect(state.loadedLanguageCount).toBeGreaterThanOrEqual(cases.length);
  });

  test("returns null for plaintext, mermaid, and unknown languages without initializing a highlighter", async () => {
    for (const lang of ["", "text", "txt", "plain", "plaintext", "mermaid", "unknown-gibberish-xyz"]) {
      const hast = await highlightGardenCodeToHast("const x = 1;", lang);
      expect(hast, `expected null for ${JSON.stringify(lang)}`).toBeNull();
    }

    const state = getShikiLoaderStateForTests();
    expect(state.hasInstance).toBe(false);
    expect(state.hasPromise).toBe(false);
    expect(state.loadedLanguageCount).toBe(0);
    expect(state.inFlightLanguageLoadCount).toBe(0);
    expect(state.activeRenders).toBe(0);
    expect(state.hasIdleTimer).toBe(false);
  });

  test("disposes the idle highlighter after TTL and rebuilds seamlessly on the next render", async () => {
    setShikiIdleTtlMsForTests(40);
    const first = await highlightGardenCodeToHast("let x = 1", "ocaml");
    expect(hasElementNode(first)).toBe(true);

    const afterFirst = getShikiLoaderStateForTests();
    expect(afterFirst.hasInstance).toBe(true);
    expect(afterFirst.loadedLanguageCount).toBeGreaterThan(0);
    expect(afterFirst.hasIdleTimer).toBe(true);
    const genBefore = afterFirst.instanceGeneration;

    await sleep(120);
    const disposed = getShikiLoaderStateForTests();
    expect(disposed.hasInstance).toBe(false);
    expect(disposed.hasPromise).toBe(false);
    expect(disposed.loadedLanguageCount).toBe(0);
    expect(disposed.inFlightLanguageLoadCount).toBe(0);
    expect(disposed.hasIdleTimer).toBe(false);
    expect(disposed.instanceGeneration).toBe(genBefore + 1);

    const second = await highlightGardenCodeToHast("let y = 2", "ocaml");
    expect(hasElementNode(second)).toBe(true);
    const rebuilt = getShikiLoaderStateForTests();
    expect(rebuilt.hasInstance).toBe(true);
    expect(rebuilt.loadedLanguageCount).toBeGreaterThan(0);
    expect(rebuilt.instanceGeneration).toBe(genBefore + 1);
  });

  test("keeps the highlighter alive while concurrent renders are in flight and disposes only after all finish", async () => {
    setShikiIdleTtlMsForTests(20);
    const warm = await highlightGardenCodeToHast("let warm = 1", "ocaml");
    expect(hasElementNode(warm)).toBe(true);
    const genBefore = getShikiLoaderStateForTests().instanceGeneration;

    const bigCode = Array.from(
      { length: 500 },
      (_, index) => `export const value${index}: number = ${index} + 1;`,
    ).join("\n");
    const first = highlightGardenCodeToHast(bigCode, "rust");
    const second = highlightGardenCodeToHast(bigCode, "rust");
    for (let i = 0; i < 10 && getShikiLoaderStateForTests().activeRenders < 2; i += 1) {
      await Promise.resolve();
    }

    const during = getShikiLoaderStateForTests();
    expect(during.activeRenders).toBe(2);
    expect(during.hasIdleTimer).toBe(false);
    expect(during.hasInstance).toBe(true);

    await sleep(60);
    const stillAlive = getShikiLoaderStateForTests();
    expect(stillAlive.hasInstance).toBe(true);
    expect(stillAlive.instanceGeneration).toBe(genBefore);

    const [firstHast, secondHast] = await Promise.all([first, second]);
    expect(hasElementNode(firstHast)).toBe(true);
    expect(hasElementNode(secondHast)).toBe(true);
    const afterAll = getShikiLoaderStateForTests();
    expect(afterAll.activeRenders).toBe(0);
    expect(afterAll.hasInstance).toBe(true);
    expect(afterAll.hasIdleTimer).toBe(true);

    await sleep(80);
    const disposed = getShikiLoaderStateForTests();
    expect(disposed.hasInstance).toBe(false);
    expect(disposed.loadedLanguageCount).toBe(0);
    expect(disposed.instanceGeneration).toBe(genBefore + 1);
  });

  test("discards stale in-flight results after generation changes", async () => {
    const pending = highlightGardenCodeToHast("fn main() {}", "rust");
    for (let i = 0; i < 20 && getShikiLoaderStateForTests().activeRenders === 0; i += 1) {
      await Promise.resolve();
    }
    expect(getShikiLoaderStateForTests().activeRenders).toBe(1);

    disposeGardenShikiForTests();
    expect(await pending).toBeNull();
    const staleState = getShikiLoaderStateForTests();
    expect(staleState.hasInstance).toBe(false);
    expect(staleState.loadedLanguageCount).toBe(0);

    const fresh = await highlightGardenCodeToHast("fn main() {}", "rust");
    expect(hasElementNode(fresh)).toBe(true);
    expect(getShikiLoaderStateForTests().hasInstance).toBe(true);
  });
});
