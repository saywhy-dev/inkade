import { describe, expect, it } from "bun:test";
import { INKADE_ICON_NAMES } from "@inkade/ui/icons";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as pageUiIcons from "./page-ui-icons.tsx";
import { PAGE_UI_ICON_NAMES } from "./page-ui-icons.tsx";

describe("injected page UI icon subset", () => {
  it("vendors only catalog-defined semantic icons", () => {
    const catalog = new Set<string>(INKADE_ICON_NAMES);
    const unknown = Object.values(PAGE_UI_ICON_NAMES).filter((name) => !catalog.has(name));
    expect(unknown).toEqual([]);
  });

  it("exports exactly the declared icon set", () => {
    const exported = Object.keys(pageUiIcons)
      .filter((name) => name.endsWith("Icon"))
      .sort();
    expect(exported).toEqual(Object.keys(PAGE_UI_ICON_NAMES).sort());
  });

  it("keeps the Solar Linear rendering contract (size, stroke, class hooks, a11y)", () => {
    const markup = renderToStaticMarkup(createElement(pageUiIcons.CloseIcon, { size: 13 }));
    expect(markup).toContain('viewBox="0 0 24 24"');
    expect(markup).toContain('fill="none"');
    expect(markup).toContain("inkade-icon--solar-linear");
    expect(markup).toContain("solar-close-linear");
    expect(markup).toContain("width:13px");
    expect(markup).toContain('aria-hidden="true"');

    const sized = renderToStaticMarkup(createElement(pageUiIcons.CheckIcon, { size: "1.25em" }));
    expect(sized).toContain("width:1.25em");

    const accessible = renderToStaticMarkup(
      createElement(pageUiIcons.CopyIcon, { alt: "Copy highlight" }),
    );
    expect(accessible).toContain("<title>Copy highlight</title>");
    expect(accessible).not.toContain("aria-hidden");

    const bare = renderToStaticMarkup(createElement(pageUiIcons.CloseIcon, { className: "size-3.5" }));
    expect(bare).toContain('width="1em"');
    expect(bare).toContain('height="1em"');
    expect(bare).not.toContain("--solar-size");
    expect(bare).not.toContain("24px");
    expect(bare).not.toMatch(/style="[^"]*(?:width|height)\s*:/);
  });
});
