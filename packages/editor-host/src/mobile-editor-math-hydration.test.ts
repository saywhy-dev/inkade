import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { resetKatexStylesheetLoaderForTests } from "@inkade/editor/katex-css";
import {
  getLoadedMathPlugins,
  hasMathMarkdownSyntax,
  resetKatexLazyStateForTests,
} from "@inkade/editor/katex-lazy";
import { hydrateMobileCanvasMath } from "./mobile-editor-math-hydration.ts";

describe("hydrateMobileCanvasMath", () => {
  beforeEach(() => {
    resetKatexLazyStateForTests();
    resetKatexStylesheetLoaderForTests();
  });

  afterEach(() => {
    resetKatexLazyStateForTests();
    resetKatexStylesheetLoaderForTests();
  });

  test("ignores plain markdown without loading the lazy math chunk", () => {
    expect(hasMathMarkdownSyntax("Plain prose and $5 currency only")).toBe(false);
    expect(hydrateMobileCanvasMath("Plain prose and $5 currency only")).toBeNull();
  });

  test("cold-load math syntax dynamically hydrates the KaTeX CSS and runtime chunk", async () => {
    const markdown = "Inline $E = mc^2$ and display $$\\int_0^1 x^2 dx$$";
    expect(hasMathMarkdownSyntax(markdown)).toBe(true);
    const pending = hydrateMobileCanvasMath(markdown);
    expect(pending).not.toBeNull();
    await pending;
    const plugins = getLoadedMathPlugins();
    expect(plugins).not.toBeNull();
    expect(typeof plugins?.remarkMath).toBe("function");
    expect(typeof plugins?.rehypeKatex).toBe("function");
  });
});
