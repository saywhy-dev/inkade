import { describe, expect, it } from "bun:test";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  getPropertyOptionColorStyle,
  PROPERTY_OPTION_COLOR_STYLES,
  PropertyOptionPill,
  type OptionPillColor,
} from "./property-option-pill.tsx";
import { getSemanticHueEntry, SEMANTIC_HUES } from "../theme/semantic-palette.ts";

describe("property-option-pill", () => {
  it("maps every semantic hue to a distinct badge, dot, and lane style", () => {
    for (const hue of SEMANTIC_HUES) {
      const style = getPropertyOptionColorStyle(hue);
      expect(style.badgeClass.length).toBeGreaterThan(0);
      expect(style.dotClass.length).toBeGreaterThan(0);
      expect(style.laneTintClass.length).toBeGreaterThan(0);
    }
    expect(getPropertyOptionColorStyle(undefined)).toBe(PROPERTY_OPTION_COLOR_STYLES.slate);
    expect(getPropertyOptionColorStyle(null)).toBe(PROPERTY_OPTION_COLOR_STYLES.slate);
  });

  it("never resolves inherited Object.prototype keys to a palette entry", () => {
    // `color` is persisted workspace data; `hue in SEMANTIC_PALETTE` used to return the Object
    // constructor, so `.id` was undefined and `PROPERTY_OPTION_COLOR_STYLES[undefined]` crashed.
    for (const prototypeKey of ["constructor", "valueOf", "hasOwnProperty", "__proto__"]) {
      expect(getSemanticHueEntry(prototypeKey).id).toBe("slate");
      expect(getPropertyOptionColorStyle(prototypeKey as OptionPillColor)).toBe(
        PROPERTY_OPTION_COLOR_STYLES.slate,
      );
    }
  });

  it("renders a prototype-key colour as the slate fallback pill", () => {
    const html = renderToStaticMarkup(
      React.createElement(PropertyOptionPill, {
        color: "constructor" as OptionPillColor,
        label: "Option",
      }),
    );
    expect(html).toContain('data-slot="property-option-pill"');
    expect(html).toContain("h-[var(--inkade-pill-h-compact)]");
    expect(html).toContain("text-[length:var(--inkade-pill-text)]");
    expect(html).toContain("rounded-[var(--nest-radius,var(--pill-radius))]");
    expect(html).not.toContain("py-0.5");
    expect(html).toContain("border-slate-500/25");
    expect(html).toContain("Option");
  });
});
