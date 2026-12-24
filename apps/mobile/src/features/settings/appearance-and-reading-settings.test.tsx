import { afterEach, beforeAll, describe, expect, spyOn, test } from "bun:test";
import { cloneDefaultUserPreferences } from "@inkade/core";
import type { MobileAccentPreset, MobileSurfaceTheme } from "@inkade/core/pure";
import React, { useState } from "react";
import { readKvString } from "../../storage/kv.ts";
import { MOBILE_KV_KEYS } from "../../storage/keys.ts";
import { useAppStore } from "../../store/app-store.ts";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../../test-utils/rn-screen-harness.tsx";
import {
  clearMobilePreferencesSyncMeta,
  createMobilePreferencesStorageAdapter,
} from "../../theme/preferences-sync-adapter.ts";
import * as themeNativeEffects from "../../theme/theme-native-effects.ts";
import { readAllThemePrefs, type ThemePrefsState } from "../../theme/theme-prefs.ts";
import { buildMobileTheme } from "../../theme/tokens.ts";

let SettingsAppearanceRoute: React.ComponentType;
let SettingsReadingRoute: React.ComponentType;
let DocumentTypographySheet: typeof import("../../editor/DocumentTypographySheet.tsx").DocumentTypographySheet;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  SettingsAppearanceRoute = (await import("../../../app/settings/appearance.tsx")).default;
  SettingsReadingRoute = (await import("../../../app/settings/reading.tsx")).default;
  DocumentTypographySheet = (await import("../../editor/DocumentTypographySheet.tsx"))
    .DocumentTypographySheet;
});

afterEach(async () => {
  clearMobilePreferencesSyncMeta();
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function readStyle(element: Element): Record<string, unknown> {
  return JSON.parse(element.getAttribute("data-style") ?? "{}") as Record<string, unknown>;
}

function parseColor(raw: string): readonly [number, number, number, number] {
  const value = raw.trim();
  if (value.startsWith("#")) {
    const hex = value.slice(1);
    const full = hex.length === 3 ? hex.split("").map((c) => `${c}${c}`).join("") : hex;
    return [
      Number.parseInt(full.slice(0, 2), 16),
      Number.parseInt(full.slice(2, 4), 16),
      Number.parseInt(full.slice(4, 6), 16),
      1,
    ];
  }
  const match = value.match(/rgba?\(([^)]+)\)/);
  if (!match) throw new Error(`Unsupported color token: ${raw}`);
  const parts = match[1]!.split(",").map((part) => Number.parseFloat(part.trim()));
  return [parts[0]!, parts[1]!, parts[2]!, parts[3] ?? 1];
}

function compositeOver(foreground: string, background: string): string {
  const [fr, fg, fb, fa] = parseColor(foreground);
  const [br, bg, bb] = parseColor(background);
  const channel = (f: number, b: number) =>
    Math.round(f * fa + b * (1 - fa))
      .toString(16)
      .padStart(2, "0");
  return `#${channel(fr, br)}${channel(fg, bg)}${channel(fb, bb)}`;
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = parseColor(hex).slice(0, 3);
  const toLinear = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * toLinear(r!) + 0.7152 * toLinear(g!) + 0.0722 * toLinear(b!);
}

function contrastRatio(foreground: string, background: string): number {
  const lumA = relativeLuminance(foreground);
  const lumB = relativeLuminance(background);
  const hi = Math.max(lumA, lumB);
  const lo = Math.min(lumA, lumB);
  return (hi + 0.05) / (lo + 0.05);
}

const SURFACES: readonly MobileSurfaceTheme[] = [
  "light",
  "light-dimmed",
  "dark",
  "dark-dimmed",
];
const ACCENTS: readonly MobileAccentPreset[] = ["mono", "indigo", "sage", "terracotta"];

function SettingsAndSheetHarness(): React.ReactElement {
  const [sheetVisible, setSheetVisible] = useState(false);
  return (
    <>
      <SettingsReadingRoute />
      <button
        type="button"
        data-testid="harness-toggle-sheet"
        onClick={() => setSheetVisible((prev) => !prev)}
      />
      <DocumentTypographySheet visible={sheetVisible} onClose={() => setSheetVisible(false)} />
    </>
  );
}

describe("M25 Appearance settings — contrast, Reduce Transparency & route stability", () => {
  test("selected and unselected surface/accent labels satisfy WCAG AA across all 16 palettes", async () => {
    for (const surface of SURFACES) {
      for (const accent of ACCENTS) {
        const theme = buildMobileTheme({
          preference: surface,
          accentPreset: accent,
          systemScheme: null,
        });
        const translucentBg = compositeOver(
          theme.colors.actionTintSubtle,
          theme.colors.groupedCanvas,
        );
        const opaqueBg = theme.isDark
          ? theme.colors.subtleSurface
          : theme.colors.closeWellBg;
        expect(contrastRatio(theme.colors.subtleText, translucentBg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.colors.subtleText, opaqueBg)).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(theme.colors.foreground, opaqueBg)).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(theme.colors.mutedForeground, theme.colors.elevated),
        ).toBeGreaterThanOrEqual(4.5);
      }
    }

    // Verify AppearanceSettingsContent binds the AA-safe subtleText token on selected surface cards.
    const screen = await renderMobileScreen(<SettingsAppearanceRoute />);
    activeScreen = screen;
    await screen.press(screen.getByTestId("settings-surface-card-light-dimmed"));
    await screen.press(screen.getByTestId("settings-accent-chip-sage"));
    await screen.waitFor(
      () =>
        readKvString(MOBILE_KV_KEYS.surface) === "light-dimmed" &&
        readKvString(MOBILE_KV_KEYS.accent) === "sage",
    );

    const selectedLabel = screen
      .getByTestId("settings-surface-card-light-dimmed")
      .querySelector("span");
    const expectedTheme = buildMobileTheme({
      preference: "light-dimmed",
      accentPreset: "sage",
      systemScheme: null,
    });
    expect(readStyle(selectedLabel!).color).toBe(expectedTheme.colors.subtleText);
    expect(screen.routerCalls).toHaveLength(0);
    expect(screen.queryByTestId("settings-skin-entry-row")).toBeNull();
    expect(screen.queryByTestId("settings-skin-sheet")).toBeNull();
  });

  test("Reduce Transparency swaps translucent fills and borders for opaque high-contrast tokens", async () => {
    const rtSpy = spyOn(themeNativeEffects, "useSystemReduceTransparency").mockReturnValue(true);
    try {
      for (const surface of ["light", "dark"] as const) {
        const theme = buildMobileTheme({
          preference: surface,
          accentPreset: "indigo",
          systemScheme: null,
        });
        const screen = await renderMobileScreen(<SettingsAppearanceRoute />, {
          surfacePreference: surface,
        });
        activeScreen = screen;
        await screen.press(screen.getByTestId("settings-accent-chip-indigo"));
        await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.accent) === "indigo");

        const selectedSurface = screen.getByTestId(`settings-surface-card-${surface}`);
        const unselectedSurfaceName = surface === "light" ? "dark" : "light";
        const unselectedSurface = screen.getByTestId(
          `settings-surface-card-${unselectedSurfaceName}`,
        );
        const selectedStyle = readStyle(selectedSurface);
        const unselectedStyle = readStyle(unselectedSurface);
        const expectedSelectedBg = theme.isDark
          ? theme.colors.subtleSurface
          : theme.colors.closeWellBg;

        expect(selectedStyle.backgroundColor).toBe(expectedSelectedBg);
        expect(String(selectedStyle.backgroundColor)).not.toContain("rgba");
        expect(selectedStyle.borderColor).toBe(theme.colors.actionTint);
        expect(unselectedStyle.borderColor).toBe(theme.colors.checkboxBorder);

        const deviceFrame = selectedSurface.querySelector("div");
        const deviceFrameStyle = readStyle(deviceFrame!);
        expect(deviceFrameStyle.borderColor).toBe(theme.colors.checkboxBorder);
        expect(deviceFrameStyle.borderWidth).toBe(1);

        // Device preview ink stays sharp without faint alpha overlays.
        const inkBars = Array.from(deviceFrame!.querySelectorAll("div")).slice(2);
        expect(readStyle(inkBars[0]!).opacity).toBe(1);
        expect(readStyle(inkBars[1]!).opacity).toBe(0.78);

        const selectedAccent = screen.getByTestId("settings-accent-chip-indigo");
        const unselectedAccent = screen.getByTestId("settings-accent-chip-mono");
        expect(readStyle(selectedAccent).backgroundColor).toBe(expectedSelectedBg);
        expect(readStyle(unselectedAccent).borderColor).toBe(theme.colors.checkboxBorder);
        const dotRing = selectedAccent.querySelector("div");
        expect(readStyle(dotRing!).backgroundColor).toBe(theme.colors.elevated);
        expect(readStyle(dotRing!).borderColor).toBe(theme.colors.actionTint);
        expect(screen.routerCalls).toHaveLength(0);

        await screen.unmount();
        activeScreen = null;
      }
    } finally {
      rtSpy.mockRestore();
    }
  });
});

describe("M26 Reading typography — specimen contrast, Reduce Transparency & single source of truth", () => {
  test("specimen card uses harmonized paper palette tokens with AA contrast and RT border hardening", async () => {
    for (const surface of SURFACES) {
      for (const paper of ["default", "sepia"] as const) {
        const theme = buildMobileTheme({
          preference: surface,
          paperMode: paper,
          systemScheme: null,
        });
        expect(
          contrastRatio(theme.colors.paper.foreground, theme.colors.paper.background),
        ).toBeGreaterThanOrEqual(4.5);
        expect(
          contrastRatio(theme.colors.paper.mutedForeground, theme.colors.paper.background),
        ).toBeGreaterThanOrEqual(4.5);
      }
    }

    const rtSpy = spyOn(themeNativeEffects, "useSystemReduceTransparency").mockReturnValue(true);
    try {
      const theme = buildMobileTheme({
        preference: "dark",
        paperMode: "sepia",
        systemScheme: null,
      });
      const screen = await renderMobileScreen(<SettingsReadingRoute />, {
        surfacePreference: "dark",
      });
      activeScreen = screen;
      await screen.press(screen.getByTestId("settings-paper-sepia"));
      await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.paper) === "sepia");

      const cardStyle = readStyle(screen.getByTestId("settings-font-specimen-card"));
      expect(cardStyle.backgroundColor).toBe(theme.colors.paper.background);
      expect(cardStyle.borderColor).toBe(theme.colors.checkboxBorder);
      expect(cardStyle.borderWidth).toBe(1);

      const labelStyle = readStyle(screen.getByTestId("settings-font-specimen-label"));
      expect(labelStyle.color).toBe(theme.colors.paper.mutedForeground);

      const textStyle = readStyle(screen.getByTestId("settings-font-specimen-text"));
      expect(textStyle.color).toBe(theme.colors.paper.foreground);
      expect(screen.routerCalls).toHaveLength(0);
    } finally {
      rtSpy.mockRestore();
    }
  });

  test("settings reading screen and DocumentTypographySheet share preference source without stale overwrite", async () => {
    useAppStore.getState().setReaderToolbarPinned(false);
    const screen = await renderMobileScreen(<SettingsAndSheetHarness />);
    activeScreen = screen;

    // 1. Adjust typography in SettingsReadingRoute.
    await screen.press(screen.getByTestId("settings-reader-font-serif"));
    await screen.press(screen.getByTestId("settings-font-size-lg"));
    await screen.press(screen.getByTestId("settings-paper-sepia"));
    await screen.toggleSwitch(
      screen.getByTestId("settings-pin-reader-toolbar-switch") as HTMLInputElement,
    );
    await screen.waitFor(
      () =>
        readKvString(MOBILE_KV_KEYS.readerFont) === "serif" &&
        readKvString(MOBILE_KV_KEYS.readerFontSize) === "lg" &&
        readKvString(MOBILE_KV_KEYS.paper) === "sepia" &&
        useAppStore.getState().readerToolbarPinned === true,
    );
    expect(screen.routerCalls).toHaveLength(0);

    // 2. Open DocumentTypographySheet: exact same preferences are already active.
    await screen.press(screen.getByTestId("harness-toggle-sheet"));
    await screen.waitFor(() => screen.queryByTestId("doc-typography-sheet"));
    expect(screen.getByTestId("doc-typography-font-serif").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByTestId("doc-typography-size-lg").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(screen.getByTestId("doc-typography-paper-sepia").getAttribute("aria-selected")).toBe(
      "true",
    );

    // 3. Changing in DocumentTypographySheet flows straight back to SettingsReadingRoute.
    await screen.press(screen.getByTestId("doc-typography-font-mono"));
    await screen.waitFor(() => readKvString(MOBILE_KV_KEYS.readerFont) === "mono");
    expect(screen.getByTestId("settings-reader-font-mono").getAttribute("aria-selected")).toBe(
      "true",
    );
    expect(
      (screen.getByTestId("settings-pin-reader-toolbar-switch") as HTMLInputElement).checked,
    ).toBe(true);
    expect(screen.routerCalls).toHaveLength(0);

    // 4. Stale remote snapshot must not overwrite unflushed local settings edits auto-persisted by ThemeProvider.
    const overwritten: Partial<ThemePrefsState>[] = [];
    const adapter = createMobilePreferencesStorageAdapter({
      principalKey: "https://mock.inkade.test|token|t1|ws_main|usr_1",
      readThemePrefs: readAllThemePrefs,
      getPendingPatch: () => null,
      applyRemoteThemePrefs: (patch) => overwritten.push(patch),
      onHydratedPendingPatch: () => undefined,
      onFlushedSnapshot: () => undefined,
      onPrincipalReset: () => undefined,
    });
    const localSnap = await adapter.readLocal();
    expect(localSnap?.pendingPatch).toEqual({
      reader: { fontFamily: "mono", fontSize: "lg", paper: "sepia" },
    });
    const staleRemote = {
      ...cloneDefaultUserPreferences(),
      reader: {
        ...cloneDefaultUserPreferences().reader,
        fontFamily: "sans" as const,
        paper: "default" as const,
      },
    };
    adapter.applyLocal?.({
      preferences: staleRemote,
      updatedAt: "2026-12-20T00:00:00.000Z",
      pendingPatch: localSnap?.pendingPatch ?? null,
    });
    expect(overwritten).toHaveLength(0);
  });
});
