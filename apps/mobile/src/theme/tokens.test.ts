import { describe, expect, test } from "bun:test";
import type { MobileAccentPreset, MobileSurfaceTheme } from "@inkade/core";
import { buildMobileTheme, resolveNativeColorSchemeOverride } from "./tokens.ts";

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

  test("2026 4-step charcoal & specular rim tokens enforce ladder separation and WCAG AA contrast across all 4 surfaces × 4 accents", () => {
    const expectedCanvas: Record<MobileSurfaceTheme, string> = {
      light: "#FFFFFF",
      "light-dimmed": "#FBFAF7",
      dark: "#0B0C0E",
      "dark-dimmed": "#111318",
    };
    const expectedSubtleSurface: Record<MobileSurfaceTheme, string> = {
      light: "#F5F6F8",
      "light-dimmed": "#F1EFEA",
      dark: "#14161B",
      "dark-dimmed": "#1A1D24",
    };
    const expectedElevatedSurface: Record<MobileSurfaceTheme, string> = {
      light: "#FFFFFF",
      "light-dimmed": "#FFFFFF",
      dark: "#1D2026",
      "dark-dimmed": "#242831",
    };

    for (const surface of SURFACES) {
      for (const accentPreset of ACCENTS) {
        const theme = buildMobileTheme({ preference: surface, accentPreset });
        const { colors } = theme;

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
        expect(colors.hairline).toBe(theme.isDark ? "rgba(255, 255, 255, 0.08)" : "#EAECEF");
        expect(colors.checkboxBorder).toBe(theme.isDark ? "#6E7787" : "#9BA3B1");
        expect(theme.spacing.screenX).toBe(18);
        expect(theme.radii.sheet).toBe(26);

        // Dark 4-step luminance ladder strictly increases: canvas < subtleSurface < elevatedSurface
        if (theme.isDark) {
          expect(relativeLuminance(colors.canvas)).toBeLessThan(
            relativeLuminance(colors.subtleSurface),
          );
          expect(relativeLuminance(colors.subtleSurface)).toBeLessThan(
            relativeLuminance(colors.elevatedSurface),
          );
        }

        // WCAG AA secondary metadata >= 4.8:1 across all surfaces, >= 6.5:1 on default dark canvas/subtleSurface
        expect(contrastRatio(colors.mutedForeground, colors.canvas)).toBeGreaterThanOrEqual(4.8);
        expect(contrastRatio(colors.mutedForeground, colors.subtleSurface)).toBeGreaterThanOrEqual(4.8);
        if (surface === "dark") {
          expect(colors.mutedForeground).toBe("#969FAD");
          expect(contrastRatio(colors.mutedForeground, colors.canvas)).toBeGreaterThanOrEqual(6.5);
          expect(contrastRatio(colors.mutedForeground, colors.subtleSurface)).toBeGreaterThanOrEqual(
            6.5,
          );
        }

        // Crisp status icon legibility in both light and dark modes
        expect(contrastRatio(colors.statusIconForeground, colors.canvas)).toBeGreaterThanOrEqual(4.8);

        // Crisp unchecked checkbox border: >= 4.0:1 on dark OLED charcoal, distinct subtle stroke on light paper
        expect(contrastRatio(colors.checkboxBorder, colors.canvas)).toBeGreaterThanOrEqual(
          theme.isDark ? 4.0 : 2.4,
        );

        // Bare coral-red todayFlag >= 4.5:1 across all light & dark surfaces
        expect(contrastRatio(colors.todayFlag, colors.canvas)).toBeGreaterThanOrEqual(4.5);

        // Interactive actionTint >= 4.5:1 on light & >= 5.0:1 on dark, and >= 7.0:1 for dark mono #60A5FA
        expect(contrastRatio(colors.actionTint, colors.canvas)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(colors.actionTintOnSolid, colors.actionTint)).toBeGreaterThanOrEqual(4.5);
        if (theme.isDark) {
          expect(contrastRatio(colors.actionTint, colors.canvas)).toBeGreaterThanOrEqual(5.0);
        }
        if (surface === "dark" && accentPreset === "mono") {
          expect(colors.actionTint).toBe("#60A5FA");
          expect(colors.actionTintOnSolid).toBe("#0B1220");
          expect(colors.actionTintSubtle).toBe("rgba(96, 165, 250, 0.15)");
          expect(contrastRatio(colors.actionTint, colors.canvas)).toBeGreaterThanOrEqual(7.0);
        }
        if (surface === "light" && accentPreset === "mono") {
          expect(colors.actionTint).toBe("#2563EB");
          expect(colors.actionTintOnSolid).toBe("#FFFFFF");
          expect(colors.actionTintSubtle).toBe("rgba(37, 99, 235, 0.10)");
          expect(contrastRatio(colors.actionTint, colors.canvas)).toBeGreaterThanOrEqual(5.1);
        }
      }
    }

    // Non-inkade skins with explicit background overrides keep their skin canvas cleanly & respect skin radiusScale
    const linearDark = buildMobileTheme({ preference: "dark", uiSkinId: "linear" });
    expect(linearDark.colors.canvas).toBe(linearDark.colors.background);
    const appleDark = buildMobileTheme({ preference: "dark", uiSkinId: "modern-apple" });
    expect(appleDark.colors.canvas).toBe("#1e1e1e");
    expect(appleDark.colors.subtleSurface).toBe("#252525");
    expect(appleDark.colors.elevatedSurface).toBe(appleDark.colors.popover);
    const win98 = buildMobileTheme({ preference: "light", uiSkinId: "windows-98" });
    expect(win98.radii.sheet).toBe(0);
  });

  test("resolves native Appearance colorScheme override for dark/light/system and forceLightMode skins", () => {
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
        buildMobileTheme({ preference: "system", systemScheme: "dark", uiSkinId: "windows-98" }),
      ),
    ).toBe("light");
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
});
