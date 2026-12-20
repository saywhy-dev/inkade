import { describe, expect, it } from "bun:test";
import { HIGHLIGHT_COLORS } from "../types/index.ts";
import {
  GFM_CALLOUT_HEADER_REGEX,
  GFM_CALLOUT_SPEC_MAP,
  GFM_CALLOUT_SPECS,
  HIGHLIGHT_COLOR_SPEC_MAP,
  HIGHLIGHT_COLOR_SPECS,
  normalizeCalloutKind,
  normalizeHighlightColor,
} from "./block-specs.ts";

describe("markdown block-specs single source of truth", () => {
  it("defines unique callout specs matching dynamically built GFM header regex", () => {
    expect(GFM_CALLOUT_SPECS.map((s) => s.kind)).toEqual([
      "note",
      "tip",
      "important",
      "warning",
      "caution",
    ]);

    for (const spec of GFM_CALLOUT_SPECS) {
      expect(GFM_CALLOUT_SPEC_MAP[spec.kind]).toBe(spec);
      const match = GFM_CALLOUT_HEADER_REGEX.exec(`[!${spec.kind.toUpperCase()}] Custom Title\n`);
      expect(match?.[1]?.toLowerCase()).toBe(spec.kind);
      expect(match?.[2]).toBe("Custom Title");
      expect(normalizeCalloutKind(` ${spec.kind.toUpperCase()} `)).toBe(spec.kind);
    }

    expect(normalizeCalloutKind("unknown")).toBe("note");
    expect(normalizeCalloutKind(null)).toBe("note");
    // Prototype-chain names must fall back to the default instead of resolving to Object members.
    for (const protoKey of ["constructor", "__proto__", "prototype", "toString", "valueOf"]) {
      expect(normalizeCalloutKind(protoKey)).toBe("note");
    }
  });

  it("derives highlight specs strictly from HIGHLIGHT_COLORS", () => {
    expect(HIGHLIGHT_COLOR_SPECS.map((s) => s.color)).toEqual([...HIGHLIGHT_COLORS.values]);
    for (const color of HIGHLIGHT_COLORS.values) {
      expect(HIGHLIGHT_COLOR_SPEC_MAP[color].i18nKey).toMatch(/^reader\.highlight/);
      expect(normalizeHighlightColor(color.toUpperCase())).toBe(color);
    }
    expect(normalizeHighlightColor("neon")).toBe("amber");
    for (const protoKey of ["constructor", "__proto__", "prototype", "hasOwnProperty"]) {
      expect(normalizeHighlightColor(protoKey)).toBe("amber");
    }
  });
});
