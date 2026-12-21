import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { getAppBasePath, sanitizeAppBasePath, withBasePath } from "@inkade/editor/base-path";

describe("base-path resolution (<meta name=\"inkade-base-path\"> + <base href>)", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    if (typeof window !== "undefined") {
      delete window.__INKADE_BASE_PATH__;
    }
    harness?.cleanup();
    harness = null;
  });

  test("reads server-injected <meta name=\"inkade-base-path\"> without inline scripts", () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/proxy/inkade/daily" });
    const meta = harness.document.createElement("meta");
    meta.setAttribute("name", "inkade-base-path");
    meta.setAttribute("content", "/proxy/inkade/");
    harness.document.head.appendChild(meta);

    expect(getAppBasePath()).toBe("/proxy/inkade");
    expect(withBasePath("/api/v1/whoami")).toBe("/proxy/inkade/api/v1/whoami");
  });

  test("honors empty <meta name=\"inkade-base-path\" content=\"\"> as root and rejects unsafe values", () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/" });
    const base = harness.document.createElement("base");
    base.setAttribute("href", "/stale-base/");
    harness.document.head.appendChild(base);

    const meta = harness.document.createElement("meta");
    meta.setAttribute("name", "inkade-base-path");
    meta.setAttribute("content", "");
    harness.document.head.appendChild(meta);

    expect(getAppBasePath()).toBe("");
    expect(sanitizeAppBasePath("javascript:alert(1)")).toBe("");
    expect(sanitizeAppBasePath("https://evil.example/app")).toBe("");
    expect(sanitizeAppBasePath("//evil.example")).toBe("");
  });

  test("falls back to <base href> when <meta name=\"inkade-base-path\"> is absent", () => {
    harness = installWebDomHarness({ url: "http://localhost:3456/notes/daily" });
    const base = harness.document.createElement("base");
    base.setAttribute("href", "/notes/");
    harness.document.head.appendChild(base);

    expect(getAppBasePath()).toBe("/notes");
    expect(withBasePath("daily")).toBe("/notes/daily");
  });
});
