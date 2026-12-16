import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { PluggableList } from "unified";
import {
  getLoadedKatex,
  loadKatexLazy,
  resetKatexNodeLazyStateForTests,
} from "../article/node-views/katex-node-lazy.ts";
import {
  getLoadedMathPlugins,
  hasMathMarkdownSyntax,
  loadMathPluginsLazy,
  resetKatexLazyStateForTests,
  subscribeKatexLoad,
  useLazyMathPlugins,
  withLazyMathRemarkPlugins,
} from "./katex-lazy.ts";

function remarkGfmStub(): void {}
function containersStub(): void {}
function calloutsStub(): void {}

describe("katex-lazy on-demand math rendering", () => {
  beforeEach(() => {
    resetKatexLazyStateForTests();
    resetKatexNodeLazyStateForTests();
  });

  afterEach(() => {
    resetKatexLazyStateForTests();
    resetKatexNodeLazyStateForTests();
  });

  test("detects unescaped math syntax without loading anything", () => {
    expect(hasMathMarkdownSyntax("Price is $5")).toBe(false);
    expect(hasMathMarkdownSyntax("Price is $5 and $10")).toBe(false);
    expect(hasMathMarkdownSyntax("$x^2$")).toBe(true);
    expect(hasMathMarkdownSyntax("$a + b$")).toBe(true);
    expect(hasMathMarkdownSyntax("$5 + 3 = 8$")).toBe(true);
    expect(hasMathMarkdownSyntax("$x$ and $y$")).toBe(true);
    expect(hasMathMarkdownSyntax("$$\nx^2\n$$")).toBe(true);
    expect(hasMathMarkdownSyntax("Escaped \\$5 and plain text")).toBe(false);
    expect(hasMathMarkdownSyntax("Escaped \\$x^2\\$ and plain text")).toBe(false);
  });

  test("dynamically loads KaTeX once, notifies hosts and caches the module", async () => {
    let requested = 0;
    const unsubscribe = subscribeKatexLoad(() => {
      requested += 1;
    });
    try {
      const katex = await loadKatexLazy();
      expect(getLoadedKatex()).toBe(katex);
      expect(katex.renderToString("x^2", { throwOnError: false })).toContain("katex");
      expect(await loadKatexLazy()).toBe(katex);
      expect(requested).toBe(1);

      let lateNotified = 0;
      const unsubLate = subscribeKatexLoad(() => {
        lateNotified += 1;
      });
      unsubLate();
      expect(lateNotified).toBe(1);
    } finally {
      unsubscribe();
    }
  });

  test("useLazyMathPlugins reads the synchronous plugin cache on the first render", async () => {
    const plugins = await loadMathPluginsLazy();
    function Probe({ markdown }: { readonly markdown: string }) {
      const loaded = useLazyMathPlugins(markdown);
      return createElement("span", null, loaded === plugins ? "cached-math" : "plain");
    }
    expect(renderToStaticMarkup(createElement(Probe, { markdown: "$x^2$" }))).toContain(
      "cached-math",
    );
    expect(renderToStaticMarkup(createElement(Probe, { markdown: "Price is $5" }))).toContain(
      "plain",
    );
  });

  test("loads math plugins once and inserts remarkMath in canonical plugin order", async () => {
    const plugins = await loadMathPluginsLazy();
    expect(await loadMathPluginsLazy()).toBe(plugins);
    expect(getLoadedMathPlugins()).toBe(plugins);
    expect(typeof plugins.remarkMath).toBe("function");
    expect(typeof plugins.rehypeKatex).toBe("function");

    const base: PluggableList = [remarkGfmStub, containersStub, calloutsStub];
    const ordered = withLazyMathRemarkPlugins(base, plugins.remarkMath);
    expect(ordered).toHaveLength(4);
    expect(ordered[0]).toBe(remarkGfmStub);
    expect(ordered[1]).toBe(containersStub);
    expect(ordered[2]).toBe(plugins.remarkMath);
    expect(ordered[3]).toBe(calloutsStub);
    expect(withLazyMathRemarkPlugins(ordered, plugins.remarkMath)).toBe(ordered);
  });
});
