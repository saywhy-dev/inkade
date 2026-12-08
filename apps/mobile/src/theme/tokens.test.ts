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
        } else {
          expect(recessed).toBe("#4b5058");
          // Strictly lighter than primary light foreground (#171717) so completed/recessed copy recedes.
          expect(relativeLuminance(recessed)).toBeGreaterThan(
            relativeLuminance(theme.colors.foreground),
          );
          expect(contrastRatio(recessed, theme.colors.card)).toBeGreaterThanOrEqual(7.0);
          expect(contrastRatio(recessed, theme.colors.background)).toBeGreaterThanOrEqual(7.0);
        }
      }
    }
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
