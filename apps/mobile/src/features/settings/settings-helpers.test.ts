import { describe, expect, test } from "bun:test";
import { enUS, zhCN } from "@inkade/i18n";
import {
  buildSkinSwatchPreviews,
  PAPER_OPTIONS,
  resolvePaperLabelKey,
  resolveSurfaceSwatchDot,
  SURFACE_OPTIONS,
} from "./settings-helpers.ts";

function resolveKey(catalog: Record<string, unknown>, dotted: string): unknown {
  let cursor: unknown = catalog;
  for (const part of dotted.split(".")) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[part];
  }
  return cursor;
}

describe("settings-helpers appearance swatches and paper labels", () => {
  test("maps paper modes to canonical mobile.settings.paper* keys present in both locales", () => {
    expect(PAPER_OPTIONS).toEqual(["default", "sepia"]);
    expect(resolvePaperLabelKey("default")).toBe("mobile.settings.paperDefault");
    expect(resolvePaperLabelKey("sepia")).toBe("mobile.settings.paperSepia");

    for (const paper of PAPER_OPTIONS) {
      const key = resolvePaperLabelKey(paper);
      expect(typeof resolveKey(zhCN, key)).toBe("string");
      expect(typeof resolveKey(enUS, key)).toBe("string");
    }
  });

  test("returns split swatch for system and distinct colors for all surface modes", () => {
    const systemDot = resolveSurfaceSwatchDot("system");
    expect(systemDot.isSplit).toBe(true);
    expect(systemDot.secondary).toBeDefined();

    const nonSystemPrimaries = SURFACE_OPTIONS.filter((s) => s !== "system").map(
      (surface) => resolveSurfaceSwatchDot(surface).primary,
    );
    expect(new Set(nonSystemPrimaries).size).toBe(4);

    const lightDimmedDot = resolveSurfaceSwatchDot("light-dimmed");
    expect(lightDimmedDot.primary).toBe("#EDE4D0");
    expect(lightDimmedDot.border).toBe("#B8A484");
    expect(lightDimmedDot.primary).not.toBe(resolveSurfaceSwatchDot("light").primary);

    const zhHapticsDesc = resolveKey(zhCN, "mobile.settings.hapticsDesc");
    const enHapticsDesc = resolveKey(enUS, "mobile.settings.hapticsDesc");
    expect(typeof zhHapticsDesc).toBe("string");
    expect(typeof enHapticsDesc).toBe("string");
    expect((zhHapticsDesc as string).length).toBeLessThanOrEqual(18);
  });

  test("builds 10 distinctive skin previews with visual accents and retro chrome bars", () => {
    const lightSwatches = buildSkinSwatchPreviews(false);
    expect(lightSwatches).toHaveLength(10);

    const win98 = lightSwatches.find((s) => s.id === "windows-98");
    const xp = lightSwatches.find((s) => s.id === "xp");
    const sketch = lightSwatches.find((s) => s.id === "sketch");

    expect(win98?.chromeHeaderBg).toBe("#000080");
    expect(win98?.radiusScale).toBe(0);
    expect(xp?.chromeHeaderBg).toBe("#245edb");
    expect(sketch?.borderWidth).toBeGreaterThanOrEqual(1.5);

    const uniqueSignatures = new Set(
      lightSwatches.map(
        (s) => `${s.ground}|${s.card}|${s.accentBar}|${s.chromeHeaderBg ?? "none"}|${s.radiusScale}`,
      ),
    );
    expect(uniqueSignatures.size).toBe(10);
  });
});
