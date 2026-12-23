import { beforeAll, describe, expect, it } from "bun:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { ACCENT_PRESETS, parseUserPreferences, SURFACE_THEMES, UI_SKIN_IDS, uiSkinIdSchema } from "../preferences.ts";
import {
  CANONICAL_ACCENT_PALETTES,
  CANONICAL_PAPER_SEPIA,
  CANONICAL_SKIN_TOKENS,
  CANONICAL_SURFACE_PALETTES,
  MOBILE_TYPOGRAPHY_SCALE,
  resolveCanonicalSurfaceWithSkin,
} from "./appearance-tokens.ts";

function stripCssComments(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "");
}

function normalizeCssSelector(raw: string): string {
  return raw.replace(/\s+/g, " ").trim();
}

function readCssVarsBySelector(css: string, targetSelector: string): Record<string, string> {
  const clean = stripCssComments(css);
  const vars: Record<string, string> = {};
  const blockRe = /([^{}]+)\{([^{}]*)\}/g;
  const expected = normalizeCssSelector(targetSelector);
  let match: RegExpExecArray | null;
  while ((match = blockRe.exec(clean)) !== null) {
    const rawSelector = match[1] ?? "";
    const body = match[2] ?? "";
    const selectors = rawSelector.split(",").map(normalizeCssSelector);
    if (!selectors.includes(expected)) continue;
    const declRe = /(--[a-z0-9-]+)\s*:\s*([^;]+);/gi;
    let decl: RegExpExecArray | null;
    while ((decl = declRe.exec(body)) !== null) {
      const prop = decl[1]?.trim();
      const val = decl[2]?.replace(/\s+/g, " ").trim();
      if (prop && val) vars[prop] = val;
    }
  }
  return vars;
}

function resolveSimpleCssVar(value: string | undefined, scope: Record<string, string>): string | undefined {
  if (!value) return undefined;
  const varMatch = /^var\((--[a-z0-9-]+)\)$/i.exec(value);
  return varMatch?.[1] ? scope[varMatch[1]] : value;
}

describe("packages/core theme/appearance-tokens parity with @inkade/ui tokens-surfaces.css", () => {
  const cssPath = path.resolve(import.meta.dir, "../../../ui/src/theme/tokens-surfaces.css");
  let css = "";

  beforeAll(async () => {
    css = await readFile(cssPath, "utf8");
  });

  it("matches :root, .dark, light-dimmed, and dark-dimmed surface hex/rgba values 1:1", () => {
    const rootVars = readCssVarsBySelector(css, ":root");
    const darkVars = readCssVarsBySelector(css, ".dark");
    const lightDimmedVars = {
      ...rootVars,
      ...readCssVarsBySelector(css, ':root[data-surface="light-dimmed"]:not(.dark)'),
    };
    const darkDimmedVars = {
      ...darkVars,
      ...readCssVarsBySelector(css, '.dark[data-surface="dark-dimmed"]'),
    };

    const bySurface = {
      light: rootVars,
      "light-dimmed": lightDimmedVars,
      dark: darkVars,
      "dark-dimmed": darkDimmedVars,
    } as const;

    for (const surface of SURFACE_THEMES.values) {
      const palette = CANONICAL_SURFACE_PALETTES[surface];
      const cssVars = bySurface[surface];

      expect(palette.ground).toBe(cssVars["--inkade-surface-studio-ground"]!);
      expect(palette.sidebar).toBe(cssVars["--inkade-surface-sidebar"]!);
      expect(palette.background).toBe(cssVars["--inkade-surface-background"]!);
      expect(palette.card).toBe(cssVars["--inkade-surface-card"]!);
      expect(palette.popover).toBe(cssVars["--inkade-surface-popover"]!);
      expect(palette.foreground).toBe(cssVars["--inkade-surface-foreground"]!);
      expect(palette.mutedForeground).toBe(cssVars["--inkade-surface-muted-foreground"]!);
      expect(palette.surfaceActive).toBe(cssVars["--inkade-surface-surface-active"]!);
      expect(palette.accent).toBe(cssVars["--inkade-surface-accent"]!);
      expect(palette.secondary).toBe(cssVars["--inkade-surface-secondary"]!);
      expect(palette.muted).toBe(cssVars["--inkade-surface-muted"]!);
      expect(palette.border).toBe(cssVars["--inkade-surface-border"]!);
      expect(palette.borderOverlay).toBe(cssVars["--inkade-surface-border-overlay"]!);
      expect(palette.borderFocus).toBe(cssVars["--inkade-surface-border-focus"]!);
      expect(palette.input).toBe(cssVars["--inkade-surface-input"]!);
      expect(palette.sidebarBorder).toBe(cssVars["--inkade-surface-sidebar-border"]!);
      expect(palette.code).toBe(cssVars["--inkade-surface-code"]!);
      expect(palette.codeHighlight).toBe(cssVars["--inkade-surface-code-highlight"]!);
    }

    // Explicitly lock warm paper light ground/card against historical #f5f5f5 / #ffffff drift
    expect(CANONICAL_SURFACE_PALETTES.light.ground).toBe("#f6f5f2");
    expect(CANONICAL_SURFACE_PALETTES.light.card).toBe("#faf9f6");
  });

  it("matches sepia light & dark paper tokens and brand accent palettes 1:1", () => {
    const rootVars = readCssVarsBySelector(css, ":root");
    const darkVars = readCssVarsBySelector(css, ".dark");
    const sepiaLightVars = {
      ...rootVars,
      ...readCssVarsBySelector(css, ':root[data-paper="sepia"]:not(.dark)'),
    };
    const sepiaDarkVars = {
      ...darkVars,
      ...readCssVarsBySelector(css, '.dark[data-paper="sepia"]'),
    };

    for (const [polarity, cssVars] of [
      ["light", sepiaLightVars],
      ["dark", sepiaDarkVars],
    ] as const) {
      const sepia = CANONICAL_PAPER_SEPIA[polarity];
      expect(sepia.ground).toBe(resolveSimpleCssVar(cssVars["--inkade-surface-studio-ground"], cssVars)!);
      expect(sepia.sidebar).toBe(resolveSimpleCssVar(cssVars["--inkade-surface-sidebar"], cssVars)!);
      expect(sepia.background).toBe(resolveSimpleCssVar(cssVars["--inkade-surface-background"], cssVars)!);
      expect(sepia.card).toBe(resolveSimpleCssVar(cssVars["--inkade-surface-card"], cssVars)!);
      expect(sepia.popover).toBe(resolveSimpleCssVar(cssVars["--inkade-surface-popover"], cssVars)!);
      expect(sepia.foreground).toBe(resolveSimpleCssVar(cssVars["--inkade-surface-foreground"], cssVars)!);
      expect(sepia.mutedForeground).toBe(resolveSimpleCssVar(cssVars["--inkade-surface-muted-foreground"], cssVars)!);
      expect(sepia.border).toBe(resolveSimpleCssVar(cssVars["--inkade-surface-border"], cssVars)!);
      expect(sepia.code).toBe(resolveSimpleCssVar(cssVars["--inkade-surface-code"], cssVars)!);
    }

    for (const accent of ["indigo", "sage", "terracotta"] as const) {
      const lightVars = readCssVarsBySelector(css, `:root[data-accent="${accent}"]`);
      const darkAccentVars = readCssVarsBySelector(css, `.dark[data-accent="${accent}"]`);

      expect(CANONICAL_ACCENT_PALETTES.light[accent]).toEqual({
        primary: lightVars["--inkade-accent-primary"]!,
        onPrimary: lightVars["--inkade-accent-primary-foreground"]!,
        subtle: lightVars["--inkade-accent-brand-subtle"]!,
        subtleText: lightVars["--inkade-accent-brand-subtle-foreground"]!,
      });
      expect(CANONICAL_ACCENT_PALETTES.dark[accent]).toEqual({
        primary: darkAccentVars["--inkade-accent-primary"]!,
        onPrimary: darkAccentVars["--inkade-accent-primary-foreground"]!,
        subtle: darkAccentVars["--inkade-accent-brand-subtle"]!,
        subtleText: darkAccentVars["--inkade-accent-brand-subtle-foreground"]!,
      });
    }

    for (const accent of ACCENT_PRESETS.values) {
      expect(CANONICAL_ACCENT_PALETTES.light[accent].primary).toMatch(/^#[0-9a-f]{6}$/i);
      expect(CANONICAL_ACCENT_PALETTES.dark[accent].primary).toMatch(/^#[0-9a-f]{6}$/i);
    }
  });

  it("maps all 3 UI_SKIN_IDS cleanly, rejects/strips legacy skin & pixel prefs, and honors mobile typography floors", () => {
    expect(Object.keys(CANONICAL_SKIN_TOKENS).sort()).toEqual([...UI_SKIN_IDS.values].sort());
    expect([...UI_SKIN_IDS.values]).toEqual(["inkade", "minimal", "linear"]);

    for (const removedSkin of [
      "modern-apple",
      "sketch",
      "cuicui",
      "mastra",
      "rig",
      "xp",
      "windows-98",
    ] as const) {
      expect(uiSkinIdSchema.safeParse(removedSkin).success).toBe(false);
    }

    const parsedLegacyServerPrefs = parseUserPreferences({
      appearance: {
        uiSkinId: "windows-98",
        iconPackPreference: "pixel",
      },
    });
    expect(parsedLegacyServerPrefs.appearance).toEqual({});

    for (const skinId of UI_SKIN_IDS.values) {
      const token = CANONICAL_SKIN_TOKENS[skinId];
      expect(token.id).toBe(skinId);
      expect(token.radiusScale).toBeGreaterThanOrEqual(0);
      expect(token.borderWidth).toBeGreaterThan(0);

      const resolvedLight = resolveCanonicalSurfaceWithSkin("light", skinId);
      const resolvedDark = resolveCanonicalSurfaceWithSkin("dark", skinId);
      expect(resolvedLight.background.length).toBeGreaterThan(0);
      expect(resolvedDark.background.length).toBeGreaterThan(0);
    }

    // Default inkade skin preserves dimmed surfaces without overriding
    expect(resolveCanonicalSurfaceWithSkin("light-dimmed", "inkade")).toEqual(
      CANONICAL_SURFACE_PALETTES["light-dimmed"],
    );

    // Mobile typography ladder & touch targets
    expect(MOBILE_TYPOGRAPHY_SCALE.pageTitle).toMatchObject({ fontSize: 28, lineHeight: 34 });
    expect(MOBILE_TYPOGRAPHY_SCALE.sectionTitle).toMatchObject({ fontSize: 20, lineHeight: 26 });
    expect(MOBILE_TYPOGRAPHY_SCALE.rowTitle).toMatchObject({ fontSize: 16, lineHeight: 22 });
    expect(MOBILE_TYPOGRAPHY_SCALE.proseBody).toMatchObject({ fontSize: 16.5, lineHeight: 27 });
    expect(MOBILE_TYPOGRAPHY_SCALE.bodySecondary).toMatchObject({ fontSize: 14.5, lineHeight: 20 });
    expect(MOBILE_TYPOGRAPHY_SCALE.caption).toMatchObject({ fontSize: 13, lineHeight: 18 });
    expect(MOBILE_TYPOGRAPHY_SCALE.minRowHeight).toBe(52);
    expect(MOBILE_TYPOGRAPHY_SCALE.minCardRowHeight).toBe(68);
    expect(MOBILE_TYPOGRAPHY_SCALE.minTouchTargetIos).toBe(44);
    expect(MOBILE_TYPOGRAPHY_SCALE.minTouchTargetAndroid).toBe(48);
  });
});
