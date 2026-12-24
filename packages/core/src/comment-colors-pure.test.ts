import { describe, expect, it } from "bun:test";
import { COMMENT_COLORS } from "./domain-constants-pure.ts";
import {
  COMMENT_COLOR_SPEC_MAP,
  COMMENT_COLOR_SPECS,
  getCommentColorSpec,
  normalizeCommentColor,
} from "./comment-colors-pure.ts";
import * as clipperLite from "./clipper-lite.ts";
import * as pure from "./pure.ts";

describe("comment-colors-pure single source of truth", () => {
  it("defines complete specs for all six comment colors", () => {
    expect(COMMENT_COLOR_SPECS.map((spec) => spec.color)).toEqual([...COMMENT_COLORS.values]);
    for (const spec of COMMENT_COLOR_SPECS) {
      expect(COMMENT_COLOR_SPEC_MAP[spec.color]).toBe(spec);
      expect(spec.i18nKey).toMatch(/^reader\./);
      expect(spec.markColor).toBeTruthy();
      expect(spec.dotClass).toMatch(/^bg-/);
      expect(spec.swatchClass).toMatch(/^bg-/);
      expect(spec.borderClass).toBe("border-border");
      expect(spec.swatchHex).toMatch(/^#[0-9a-f]{6}$/);
      expect(spec.pinHex).toMatch(/^#[0-9a-f]{6}$/);
      expect(spec.overlayFillRgba).toMatch(/^rgba\(/);
      expect(spec.overlayHoverRgba).toMatch(/^rgba\(/);
      expect(spec.overlayBorderRgba).toMatch(/^rgba\(/);
    }
  });

  it("normalizes legacy blue to sky and falls back to amber safely", () => {
    expect(normalizeCommentColor("blue")).toBe("sky");
    expect(normalizeCommentColor(" BLUE ")).toBe("sky");
    expect(normalizeCommentColor("violet")).toBe("violet");
    expect(normalizeCommentColor("neon")).toBe("amber");
    expect(normalizeCommentColor(null)).toBe("amber");
    for (const protoKey of ["constructor", "__proto__", "prototype", "toString"]) {
      expect(normalizeCommentColor(protoKey)).toBe("amber");
    }
    expect(getCommentColorSpec(null).color).toBe("amber");
    expect(getCommentColorSpec(normalizeCommentColor("blue")).color).toBe("sky");
  });

  it("re-exports identical specs from pure and clipper-lite with zero Zod", () => {
    expect(clipperLite.COMMENT_COLOR_SPECS).toBe(pure.COMMENT_COLOR_SPECS);
    expect(clipperLite.COMMENT_COLOR_SPEC_MAP).toBe(pure.COMMENT_COLOR_SPEC_MAP);
    expect(clipperLite.normalizeCommentColor).toBe(pure.normalizeCommentColor);
    expect(clipperLite.getCommentColorSpec).toBe(pure.getCommentColorSpec);
    expect(clipperLite.READER_MEASURES).toBe(pure.READER_MEASURES);
  });
});
