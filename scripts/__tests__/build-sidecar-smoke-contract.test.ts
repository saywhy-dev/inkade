import { describe, expect, test } from "bun:test";
import { assertSpaShellHtml } from "../build-sidecar.ts";

const REAL_VITE_SHELL = [
  "<!doctype html>",
  '<html lang="zh-CN"><head><base href="/" />',
  '<script type="module" crossorigin src="./assets/index-abc123.js"></script>',
  "</head><body><div id=\"root\"></div></body></html>",
].join("\n");

const FALLBACK_HTML = [
  "<!doctype html><html><body>",
  '<div id="root"><main><h1>Inkade Local Sidecar</h1>',
  "<p>The local Inkade API and MCP sidecar is running. Open the Inkade Desktop app to access the full workspace UI.</p>",
  "</main></div></body></html>",
].join("\n");

describe("sidecar --smoke SPA shell contract", () => {
  test("accepts a built Vite shell and returns its module entry asset", () => {
    expect(assertSpaShellHtml(REAL_VITE_SHELL, "GET /")).toEqual(["./assets/index-abc123.js"]);
  });

  test("rejects the standalone fallback HTML even though it contains #root", () => {
    expect(() => assertSpaShellHtml(FALLBACK_HTML, "GET /")).toThrow(/standalone sidecar fallback HTML/);
  });

  test("rejects an index shell without a built module entry script", () => {
    expect(() => assertSpaShellHtml('<div id="root"></div>', "GET /")).toThrow(/no built module entry script/);
  });
});
