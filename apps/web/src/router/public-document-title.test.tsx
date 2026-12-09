import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import {
  formatPublicDocumentTitle,
  usePublicDocumentTitle,
} from "./public-document-title.ts";
import { shouldSkipSettingsEscape } from "../pages/settings/SettingsLayout.tsx";

describe("formatPublicDocumentTitle", () => {
  test("mirrors the server-rendered share and garden title shapes", () => {
    expect(formatPublicDocumentTitle(["Roadmap"], "Inkade")).toBe("Roadmap — Inkade");
    expect(formatPublicDocumentTitle(["Roadmap", "My Garden"], "Inkade")).toBe(
      "Roadmap · My Garden — Inkade",
    );
    expect(formatPublicDocumentTitle([null, "  ", "My Garden"], "Inkade")).toBe(
      "My Garden — Inkade",
    );
    expect(formatPublicDocumentTitle(["My Garden", "My Garden"], "Inkade")).toBe(
      "My Garden — Inkade",
    );
    expect(formatPublicDocumentTitle([], "Inkade")).toBe("Inkade");
  });
});

describe("usePublicDocumentTitle", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
    harness.window.document.title = "Server rendered — Inkade";
  });

  afterEach(() => {
    harness.cleanup();
  });

  test("follows client-side navigation between public articles", async () => {
    function Probe({ title }: { readonly title: string | null }): null {
      usePublicDocumentTitle(title);
      return null;
    }
    const rendered = await renderWithApp(<Probe title={"Article A — Inkade"} />);
    expect(harness.window.document.title).toBe("Article A — Inkade");

    await rendered.rerender(<Probe title={"Article B — Inkade"} />);
    expect(harness.window.document.title).toBe("Article B — Inkade");

    // `null` (payload still loading) must not blank the tab.
    await rendered.rerender(<Probe title={null} />);
    expect(harness.window.document.title).toBe("Article B — Inkade");

    await rendered.unmount();
  });
});

describe("shouldSkipSettingsEscape", () => {
  let harness: WebDomHarness;

  beforeEach(() => {
    harness = installWebDomHarness();
  });

  afterEach(() => {
    harness.cleanup();
  });

  test("does not let <a>/<button> focus swallow Escape", () => {
    const link = harness.window.document.createElement("a");
    link.setAttribute("href", "/settings/tokens");
    const button = harness.window.document.createElement("button");
    harness.window.document.body.append(link, button);

    expect(shouldSkipSettingsEscape(link)).toBe(false);
    expect(shouldSkipSettingsEscape(button)).toBe(false);
    expect(shouldSkipSettingsEscape(harness.window.document.body)).toBe(false);
  });

  test("still yields to real text-editing controls", () => {
    const input = harness.window.document.createElement("input");
    const textarea = harness.window.document.createElement("textarea");
    const editable = harness.window.document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    harness.window.document.body.append(input, textarea, editable);

    expect(shouldSkipSettingsEscape(input)).toBe(true);
    expect(shouldSkipSettingsEscape(textarea)).toBe(true);
    expect(shouldSkipSettingsEscape(editable)).toBe(true);
  });
});
