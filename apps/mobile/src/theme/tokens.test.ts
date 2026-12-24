import { describe, expect, test } from "bun:test";
import { CANONICAL_ACCENT_PALETTES, CANONICAL_SURFACE_PALETTES } from "@inkade/core";
import type { MobileAccentPreset, MobileSurfaceTheme } from "@inkade/core/pure";
import {
  buildMobileTheme,
  LIGHT_DIMMED_SWATCH_TOKENS,
  resolveNativeColorSchemeOverride,
} from "./tokens.ts";

function parseHexRgb(hex: string): readonly [number, number, number] {
  const match = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex.trim());
  if (!match) {
    throw new Error(`Expected 6-digit hex color, got: ${hex}`);
  }
  return [
    Number.parseInt(match[1]!, 16),
    Number.parseInt(match[2]!, 16),
    Number.parseInt(match[3]!, 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseHexRgb(hex).map((channel) => {
    const s = channel / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

function alphaCompositeOverHex(rgbaCss: string, backdropHex: string): string {
  const match =
    /^rgba?\(\s*([0-9.]+)\s*,\s*([0-9.]+)\s*,\s*([0-9.]+)(?:\s*,\s*([0-9.]+))?\s*\)$/i.exec(
      rgbaCss.trim(),
    );
  if (!match) return rgbaCss;
  const fgR = Number(match[1]);
  const fgG = Number(match[2]);
  const fgB = Number(match[3]);
  const alpha = match[4] !== undefined ? Number(match[4]) : 1;
  const [bgR, bgG, bgB] = parseHexRgb(backdropHex);
  const blend = (fg: number, bg: number): string =>
    Math.round(fg * alpha + bg * (1 - alpha))
      .toString(16)
      .padStart(2, "0");
  return `#${blend(fgR, bgR)}${blend(fgG, bgG)}${blend(fgB, bgB)}`;
}

const SURFACES: readonly MobileSurfaceTheme[] = [
  "light",
  "light-dimmed",
  "dark",
  "dark-dimmed",
];
const ACCENTS: readonly MobileAccentPreset[] = ["mono", "indigo", "sage", "terracotta"];

describe("Mobile recessedForeground token & system appearance override", () => {
  test("provides strictly neutral, high-contrast recessedForeground across all 4 surfaces × 4 accents", () => {
    for (const surface of SURFACES) {
      for (const accentPreset of ACCENTS) {
        const theme = buildMobileTheme({ preference: surface, accentPreset });
        const recessed = theme.colors.recessedForeground;
        const [r, g, b] = parseHexRgb(recessed);

        // Must stay strictly neutral gray (never accent-tinted in indigo/sage/terracotta).
        expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(20);

        if (theme.isDark) {
          expect(recessed).toBe("#a8adb8");
          // Strictly dimmer than primary dark foreground (#eeeeef) so completed/recessed copy recedes.
          expect(relativeLuminance(recessed)).toBeLessThan(
            relativeLuminance(theme.colors.foreground),
          );
          expect(contrastRatio(recessed, theme.colors.card)).toBeGreaterThanOrEqual(6.5);
          expect(contrastRatio(recessed, theme.colors.ground)).toBeGreaterThanOrEqual(6.5);
          expect(contrastRatio(recessed, theme.colors.canvas)).toBeGreaterThanOrEqual(5.0);
        } else {
          expect(recessed).toBe("#4b5058");
          // Strictly lighter than primary light foreground (#171717) so completed/recessed copy recedes.
          expect(relativeLuminance(recessed)).toBeGreaterThan(
            relativeLuminance(theme.colors.foreground),
          );
          expect(contrastRatio(recessed, theme.colors.card)).toBeGreaterThanOrEqual(7.0);
          expect(contrastRatio(recessed, theme.colors.background)).toBeGreaterThanOrEqual(7.0);
          expect(contrastRatio(recessed, theme.colors.canvas)).toBeGreaterThanOrEqual(5.0);
        }
      }
    }
  });

  test("2026 4-step warm charcoal, groupedCanvas & specular rim tokens enforce ladder separation and WCAG AA/AAA contrast across all 4 surfaces × 4 accents", () => {
    const expectedGroupedCanvas: Record<MobileSurfaceTheme, string> = {
      light: "#F4F5F7",
      "light-dimmed": "#F2EFE8",
      dark: "#111215",
      "dark-dimmed": "#141518",
    };
    const expectedCanvas: Record<MobileSurfaceTheme, string> = {
      light: "#FFFFFF",
      "light-dimmed": "#FBFAF7",
      dark: "#141518",
      "dark-dimmed": "#191B1F",
    };
    const expectedSubtleSurface: Record<MobileSurfaceTheme, string> = {
      light: "#F4F5F7",
      "light-dimmed": "#F1EFEA",
      dark: "#1C1E24",
      "dark-dimmed": "#21242B",
    };
    const expectedElevatedSurface: Record<MobileSurfaceTheme, string> = {
      light: "#FFFFFF",
      "light-dimmed": "#FFFFFF",
      dark: "#252830",
      "dark-dimmed": "#2A2E37",
    };

    for (const surface of SURFACES) {
      for (const accentPreset of ACCENTS) {
        const theme = buildMobileTheme({ preference: surface, accentPreset });
        const { colors } = theme;

        expect(colors.groupedCanvas).toBe(expectedGroupedCanvas[surface]);
        expect(colors.canvas).toBe(expectedCanvas[surface]);
        expect(colors.subtleSurface).toBe(expectedSubtleSurface[surface]);
        expect(colors.elevatedSurface).toBe(expectedElevatedSurface[surface]);
        expect(colors.surfaceRim).toBe(
          theme.isDark ? "rgba(255, 255, 255, 0.10)" : "rgba(15, 23, 42, 0.08)",
        );
        expect(colors.glassTint).toBe(
          theme.isDark ? "rgba(22, 24, 30, 0.78)" : "rgba(255, 255, 255, 0.82)",
        );
        expect(colors.glassTintStrong).toBe(
          theme.isDark ? "rgba(26, 29, 36, 0.88)" : "rgba(255, 255, 255, 0.90)",
        );
        expect(colors.hairline).toBe(
          theme.isDark ? "rgba(255, 255, 255, 0.08)" : "#E8EAEF",
        );
        expect(colors.checkboxBorder).toBe(theme.isDark ? "#6E7787" : "#9BA3B1");
        expect(colors.todayFlag).toBe(theme.isDark ? "#F87171" : "#CE4035");
        expect(theme.spacing.screenX).toBe(18);
        expect(theme.spacing.sectionGap).toBe(28);
        expect(theme.radii).toEqual({
          control: 10,
          card: 14,
          group: 16,
          sheet: 24,
          pill: 999,
        });
        expect(colors.trough).toBe(colors.subtleSurface);
        expect(colors.elevated).toBe(colors.elevatedSurface);
        expect(colors.glass).toBe(colors.glassTint);

        // Dark 4-step luminance ladder strictly increases: groupedCanvas < canvas < subtleSurface < elevatedSurface
        if (theme.isDark) {
          expect(relativeLuminance(colors.groupedCanvas)).toBeLessThan(
            relativeLuminance(colors.canvas),
          );
          expect(relativeLuminance(colors.canvas)).toBeLessThan(
            relativeLuminance(colors.subtleSurface),
          );
          expect(relativeLuminance(colors.subtleSurface)).toBeLessThan(
            relativeLuminance(colors.elevatedSurface),
          );
        }

        // WCAG AA secondary metadata >= 4.8:1 across all surfaces, >= 6.5:1 on default dark canvas/groupedCanvas
        expect(contrastRatio(colors.mutedForeground, colors.canvas)).toBeGreaterThanOrEqual(4.8);
        expect(contrastRatio(colors.mutedForeground, colors.groupedCanvas)).toBeGreaterThanOrEqual(4.8);
        expect(contrastRatio(colors.mutedForeground, colors.subtleSurface)).toBeGreaterThanOrEqual(4.8);
        if (surface === "dark") {
          expect(colors.mutedForeground).toBe("#969FAD");
          expect(contrastRatio(colors.mutedForeground, colors.canvas)).toBeGreaterThanOrEqual(6.5);
          expect(contrastRatio(colors.mutedForeground, colors.groupedCanvas)).toBeGreaterThanOrEqual(
            6.5,
          );
          // New #1C1E24 subtleSurface keeps dark muted metadata above 6:1 AA even on the lighter step.
          expect(contrastRatio(colors.mutedForeground, colors.subtleSurface)).toBeGreaterThanOrEqual(
            6.0,
          );
        }

        // Crisp status icon legibility in both light and dark modes
        expect(contrastRatio(colors.statusIconForeground, colors.canvas)).toBeGreaterThanOrEqual(4.8);

        // Crisp unchecked checkbox border: >= 4.0:1 on default dark, >= 3.5:1 on lighter dark-dimmed, subtle stroke on light paper
        expect(contrastRatio(colors.checkboxBorder, colors.canvas)).toBeGreaterThanOrEqual(
          surface === "dark" ? 4.0 : theme.isDark ? 3.5 : 2.4,
        );

        // Bare coral-red todayFlag stays reserved for overdue/today task semantics >= 4.5:1 on canvas
        expect(contrastRatio(colors.todayFlag, colors.canvas)).toBeGreaterThanOrEqual(4.5);

        // Interactive actionTint >= 4.5:1 on canvas and >= 5.0:1 on dark
        expect(contrastRatio(colors.actionTint, colors.canvas)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(colors.actionTintOnSolid, colors.actionTint)).toBeGreaterThanOrEqual(4.5);
        if (theme.isDark) {
          expect(contrastRatio(colors.actionTint, colors.canvas)).toBeGreaterThanOrEqual(5.0);
        }

        if (accentPreset === "mono") {
          // Editorial Ink mono accent: restrained ink-black light / warm off-white dark at WCAG AAA.
          if (theme.isDark) {
            expect(colors.actionTint).toBe("#F3F4F6");
            expect(colors.actionTintOnSolid).toBe("#141518");
            expect(colors.actionTintSubtle).toBe("rgba(243, 244, 246, 0.12)");
          } else {
            expect(colors.actionTint).toBe("#1F2937");
            expect(colors.actionTintOnSolid).toBe("#FFFFFF");
            expect(colors.actionTintSubtle).toBe("rgba(31, 41, 55, 0.08)");
          }
          expect(contrastRatio(colors.actionTint, colors.canvas)).toBeGreaterThanOrEqual(7.0);
          expect(contrastRatio(colors.actionTint, colors.groupedCanvas)).toBeGreaterThanOrEqual(7.0);
          expect(contrastRatio(colors.actionTint, colors.subtleSurface)).toBeGreaterThanOrEqual(7.0);
          expect(contrastRatio(colors.actionTint, colors.elevatedSurface)).toBeGreaterThanOrEqual(7.0);
          expect(contrastRatio(colors.actionTintOnSolid, colors.actionTint)).toBeGreaterThanOrEqual(7.0);
        } else {
          // Optional semantic accents stay on canonical @inkade/core palettes untouched.
          const canonical =
            CANONICAL_ACCENT_PALETTES[theme.isDark ? "dark" : "light"][accentPreset];
          expect(colors.actionTint).toBe(canonical.primary);
          expect(colors.actionTintOnSolid).toBe(canonical.onPrimary);
          expect(colors.actionTintSubtle).toBe(canonical.subtle);
        }
      }
    }

    // Single locked Inkade Native theme: no per-skin fields or surface overrides survive.
    for (const surface of SURFACES) {
      const theme = buildMobileTheme({ preference: surface });
      expect(Object.hasOwn(theme, "uiSkinId")).toBe(false);
      expect(theme.radii).toEqual({ control: 10, card: 14, group: 16, sheet: 24, pill: 999 });
      expect(theme.spacing.sectionGap).toBe(28);
      expect(theme.spacing.rowMinHeight).toBeGreaterThanOrEqual(56);
      expect(theme.spacing.touchTarget).toBeGreaterThanOrEqual(44);
    }
  });

  test("resolves native Appearance colorScheme override for dark/light/system preference", () => {
    expect(
      resolveNativeColorSchemeOverride(buildMobileTheme({ preference: "dark" })),
    ).toBe("dark");
    expect(
      resolveNativeColorSchemeOverride(buildMobileTheme({ preference: "dark-dimmed" })),
    ).toBe("dark");
    expect(
      resolveNativeColorSchemeOverride(buildMobileTheme({ preference: "light" })),
    ).toBe("light");
    expect(
      resolveNativeColorSchemeOverride(buildMobileTheme({ preference: "light-dimmed" })),
    ).toBe("light");
    expect(
      resolveNativeColorSchemeOverride(
        buildMobileTheme({ preference: "system", systemScheme: "dark" }),
      ),
    ).toBe("unspecified");
    expect(
      resolveNativeColorSchemeOverride(
        buildMobileTheme({ preference: "system", systemScheme: "light" }),
      ),
    ).toBe("unspecified");
  });

  test("with-android-monochrome-accent Expo config plugin sets monochrome AppTheme accent styles idempotently", async () => {
    const plugin = (await import("../../plugins/with-android-monochrome-accent.js")) as unknown as {
      readonly applyMonochromeAccentStyles: (stylesXml: {
        resources: { style: { $: { name: string }; item: { $: { name: string }; _: string }[] }[] };
      }) => {
        resources: { style: { $: { name: string }; item: { $: { name: string }; _: string }[] }[] };
      };
      readonly ACCENT_STYLE_KEYS: readonly string[];
      readonly MONOCHROME_ACCENT_HEX: string;
    };

    const initialStyles = {
      resources: {
        style: [
          {
            $: { name: "AppTheme" },
            item: [{ $: { name: "colorPrimary" }, _: "@color/colorPrimary" }],
          },
        ],
      },
    };

    const once = plugin.applyMonochromeAccentStyles(initialStyles);
    const twice = plugin.applyMonochromeAccentStyles(once);
    const appTheme = twice.resources.style.find((s) => s.$.name === "AppTheme");
    expect(appTheme).toBeDefined();

    for (const key of plugin.ACCENT_STYLE_KEYS) {
      const matching = (appTheme?.item ?? []).filter((item) => item.$.name === key);
      expect(matching).toHaveLength(1);
      expect(matching[0]?._).toBe(plugin.MONOCHROME_ACCENT_HEX);
    }
  });

  test("warning text on warningSubtle meets WCAG AA >= 4.5:1 across all 4 surfaces and surface tiers", () => {
    for (const surface of SURFACES) {
      const theme = buildMobileTheme({ preference: surface });
      const { colors } = theme;
      const backdrops = [
        colors.canvas,
        colors.groupedCanvas,
        colors.subtleSurface,
        colors.elevatedSurface,
      ] as const;

      for (const backdrop of backdrops) {
        const compositedBg = alphaCompositeOverHex(colors.warningSubtle, backdrop);
        expect(contrastRatio(colors.warning, compositedBg)).toBeGreaterThanOrEqual(4.5);

        const waitingBg = alphaCompositeOverHex(colors.ade.waiting_input.bg, backdrop);
        expect(contrastRatio(colors.ade.waiting_input.text, waitingBg)).toBeGreaterThanOrEqual(4.5);

        const expiredBg = alphaCompositeOverHex(colors.ade.expired.bg, backdrop);
        expect(contrastRatio(colors.ade.expired.text, expiredBg)).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  test("LIGHT_DIMMED_SWATCH_TOKENS derives directly from CANONICAL_SURFACE_PALETTES['light-dimmed']", () => {
    const canonical = CANONICAL_SURFACE_PALETTES["light-dimmed"];
    expect(LIGHT_DIMMED_SWATCH_TOKENS).toEqual({
      primary: canonical.ground,
      card: canonical.card,
      border: canonical.border,
    });
  });
});
