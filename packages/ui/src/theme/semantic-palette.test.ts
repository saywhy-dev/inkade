import { describe, expect, it } from "bun:test";
import { HOST_TONE_STYLES, type UiHostBadgeTone } from "../primitives/domain-badges.tsx";
import { PROPERTY_OPTION_COLOR_STYLES } from "../primitives/property-option-pill.tsx";
import { SPACE_COLOR_NAMES, SPACE_COLOR_PALETTE } from "../primitives/space-icon.tsx";
import {
  getSemanticHueEntry,
  isSemanticHue,
  SEMANTIC_HUES,
  SEMANTIC_PALETTE,
} from "./semantic-palette.ts";

describe("semantic-palette SSOT", () => {
  it("exposes 10 hues consistently across Space, PropertyOption, and HostBadge maps", () => {
    expect(SEMANTIC_HUES).toHaveLength(10);
    expect(SPACE_COLOR_NAMES).toBe(SEMANTIC_HUES);

    for (const hue of SEMANTIC_HUES) {
      const entry = SEMANTIC_PALETTE[hue];
      const spaceToken = SPACE_COLOR_PALETTE[hue];
      const optionStyle = PROPERTY_OPTION_COLOR_STYLES[hue];

      expect(spaceToken.iconText).toBe(entry.iconText);
      expect(spaceToken.chipBg).toBe(entry.chipBg);
      expect(spaceToken.dotBg).toBe(entry.dotBg);
      expect(optionStyle.badgeClass).toBe(entry.optionBadgeClass);
      expect(optionStyle.dotClass).toBe(entry.optionDotClass);
      expect(optionStyle.laneTintClass).toBe(entry.laneTintClass);
    }

    const hostTones: readonly UiHostBadgeTone[] = [
      "blue",
      "emerald",
      "violet",
      "amber",
      "rose",
      "slate",
    ];
    for (const tone of hostTones) {
      expect(HOST_TONE_STYLES[tone].badgeClass).toBe(SEMANTIC_PALETTE[tone].hostBadgeClass);
      expect(HOST_TONE_STYLES[tone].dotClass).toBe(SEMANTIC_PALETTE[tone].dotBg);
      expect(HOST_TONE_STYLES[tone].pillClass).toBe(SEMANTIC_PALETTE[tone].hostPillClass);
    }
  });

  it("falls back to slate for unknown or null hues and validates with isSemanticHue", () => {
    expect(isSemanticHue("teal")).toBe(true);
    expect(isSemanticHue("missing")).toBe(false);
    expect(isSemanticHue("constructor")).toBe(false);
    expect(isSemanticHue(null)).toBe(false);
    expect(isSemanticHue(undefined)).toBe(false);
    expect(getSemanticHueEntry("missing").id).toBe("slate");
    expect(getSemanticHueEntry(null).id).toBe("slate");
    expect(getSemanticHueEntry("teal").id).toBe("teal");
  });
});
