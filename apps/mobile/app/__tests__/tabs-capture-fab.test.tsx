import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import { enUS } from "@inkade/i18n";
import React, { act } from "react";
import { computeFloatingDockBottomOffset } from "../../src/shell/tab-fab-visibility.ts";
import { buildMobileTheme, type MobileTheme } from "../../src/theme/tokens.ts";
import {
  emitMockKeyboardEvent,
  MOCK_SAFE_AREA_INSETS,
} from "../../src/test-utils/rn-mock-host-env.ts";
import { ensureRnModuleMocks } from "../../src/test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderMobileScreenOptions,
  type RenderedMobileScreen,
} from "../../src/test-utils/rn-screen-harness.tsx";

/**
 * Guards the real production capture entry (P2-29): `app/(tabs)/_layout.tsx` renders
 * `FloatingCapsuleTabBar` → `FloatingDockCaptureButton` (`tabs-capture-fab`). These tests mount the
 * actual tabs layout, so cutting the production press / long-press / safe-area / keyboard wiring
 * turns them red instead of leaving a decorative helper protected by a shadow-only assertion.
 */

let MobileTabsLayout: React.ComponentType;
let activeScreen: RenderedMobileScreen | null = null;

const INBOX_ROUTE = { pathname: "/(tabs)/inbox", segmentList: ["(tabs)", "inbox"] } as const;
const CAPTURE_FAB_TEST_ID = "tabs-capture-fab";

beforeAll(async () => {
  await ensureRnModuleMocks();
  MobileTabsLayout = (await import("../(tabs)/_layout.tsx")).default;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

function readStyleAttribute(element: Element | null): Record<string, unknown> {
  const raw = element?.getAttribute("data-style") ?? null;
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

/** Collects every serialized `style` on the ancestors of `element`, nearest first. */
function ancestorStyles(element: Element): readonly Record<string, unknown>[] {
  const styles: Record<string, unknown>[] = [];
  for (let node = element.parentElement; node !== null; node = node.parentElement) {
    const style = readStyleAttribute(node);
    if (Object.keys(style).length > 0) styles.push(style);
  }
  return styles;
}

interface Rgba {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
}

function parseColor(value: unknown): Rgba | null {
  if (typeof value !== "string") return null;
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value.trim());
  if (hex) {
    const digits = hex[1] ?? "";
    const expanded =
      digits.length === 3
        ? digits
            .split("")
            .map((digit) => `${digit}${digit}`)
            .join("")
        : digits;
    return {
      r: Number.parseInt(expanded.slice(0, 2), 16),
      g: Number.parseInt(expanded.slice(2, 4), 16),
      b: Number.parseInt(expanded.slice(4, 6), 16),
      a: 1,
    };
  }
  const rgba = /^rgba?\(([^)]+)\)$/i.exec(value.trim());
  if (!rgba) return null;
  const parts = (rgba[1] ?? "")
    .split(",")
    .map((part) => Number.parseFloat(part.trim()))
    .filter((part) => Number.isFinite(part));
  if (parts.length < 3) return null;
  return { r: parts[0] ?? 0, g: parts[1] ?? 0, b: parts[2] ?? 0, a: parts[3] ?? 1 };
}

function compositeOver(top: Rgba, bottom: Rgba): Rgba {
  const alpha = top.a + bottom.a * (1 - top.a);
  const blend = (topChannel: number, bottomChannel: number): number =>
    (topChannel * top.a + bottomChannel * bottom.a * (1 - top.a)) / alpha;
  return { r: blend(top.r, bottom.r), g: blend(top.g, bottom.g), b: blend(top.b, bottom.b), a: alpha };
}

function relativeLuminance(color: Rgba): number {
  const channel = (value: number): number => {
    const scaled = value / 255;
    return scaled <= 0.03928 ? scaled / 12.92 : ((scaled + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(color.r) + 0.7152 * channel(color.g) + 0.0722 * channel(color.b);
}

function contrastRatio(foreground: Rgba, background: Rgba): number {
  const lighter = Math.max(relativeLuminance(foreground), relativeLuminance(background));
  const darker = Math.min(relativeLuminance(foreground), relativeLuminance(background));
  return (lighter + 0.05) / (darker + 0.05);
}

interface CaptureSurfaceProbe {
  readonly surface: Record<string, unknown>;
  readonly iconColor: string | null;
  readonly dockPaddingBottom: number | null;
}

function probeCaptureSurface(screen: RenderedMobileScreen): CaptureSurfaceProbe {
  const fab = screen.getByTestId(CAPTURE_FAB_TEST_ID);
  const styles = ancestorStyles(fab);
  const surface = styles.find((style) => typeof style.backgroundColor === "string") ?? {};
  const dockPaddingBottom =
    styles
      .map((style) => style.paddingBottom)
      .find((value): value is number => typeof value === "number") ?? null;
  return {
    surface,
    iconColor: fab.querySelector("svg")?.getAttribute("color") ?? null,
    dockPaddingBottom,
  };
}

function resolveTheme(preference: "light" | "dark"): MobileTheme {
  return buildMobileTheme({ preference, accentPreset: "mono" });
}

async function renderTabsLayout(
  options: RenderMobileScreenOptions = {},
): Promise<RenderedMobileScreen> {
  const screen = await renderMobileScreen(<MobileTabsLayout />, {
    routeLocation: INBOX_ROUTE,
    ...options,
  });
  activeScreen = screen;
  await screen.waitFor(() => screen.queryByTestId(CAPTURE_FAB_TEST_ID));
  return screen;
}

describe("Mobile tabs capture FAB — real production entry (P2-29)", () => {
  test("real tabs layout renders tabs-capture-fab on eligible tabs and hides it on daily", async () => {
    const screen = await renderTabsLayout();
    const fab = screen.getByTestId(CAPTURE_FAB_TEST_ID);

    expect(fab.getAttribute("aria-label")).toBe(enUS.mobile.capture.title);
    expect(fab.getAttribute("aria-description")).toBe(enUS.mobile.capture.quickHint);

    await screen.unmount();
    activeScreen = null;

    const dailyScreen = await renderMobileScreen(<MobileTabsLayout />, {});
    activeScreen = dailyScreen;
    await dailyScreen.waitFor(() => dailyScreen.queryByTestId("tab-btn-daily"));
    expect(dailyScreen.queryByTestId(CAPTURE_FAB_TEST_ID)).toBeNull();
  });

  test("pressing tabs-capture-fab opens the real capture route", async () => {
    const screen = await renderTabsLayout();
    await screen.press(screen.getByTestId(CAPTURE_FAB_TEST_ID));

    expect(screen.routerCalls).toEqual([{ method: "push", target: "/capture" }]);
  });

  test("long-pressing tabs-capture-fab opens voice capture", async () => {
    const screen = await renderTabsLayout();
    await screen.longPress(screen.getByTestId(CAPTURE_FAB_TEST_ID));

    expect(screen.routerCalls).toEqual([{ method: "push", target: "/capture?voice=1" }]);
  });

  test("dark theme keeps the capture surface, icon and rim visible instead of disappearing", async () => {
    const darkScreen = await renderTabsLayout({ surfacePreference: "dark" });
    const darkTheme = resolveTheme("dark");
    const dark = probeCaptureSurface(darkScreen);

    const darkSurfaceBg = parseColor(dark.surface.backgroundColor);
    const darkBorder = parseColor(dark.surface.borderColor);
    const darkIcon = parseColor(dark.iconColor);
    expect(darkSurfaceBg).not.toBeNull();
    expect(darkIcon).not.toBeNull();
    expect(darkBorder).not.toBeNull();

    expect(darkTheme.isDark).toBe(true);
    expect(dark.surface.backgroundColor).toBe(darkTheme.colors.glassTintStrong);
    expect(dark.surface.borderColor).toBe(darkTheme.colors.surfaceRim);
    expect(dark.surface.shadowColor).toBe("#000000");
    expect(dark.surface.shadowOpacity as number).toBeGreaterThan(0);
    expect(dark.surface.shadowRadius as number).toBeGreaterThan(0);
    expect(dark.iconColor).toBe(darkTheme.colors.foreground);

    // Surface tint must stay mostly opaque and the icon must remain legible over the composited
    // glass surface (WCAG AA 4.5:1), so neither the "+" nor its pill can vanish on dark canvas.
    expect(darkSurfaceBg?.a ?? 0).toBeGreaterThanOrEqual(0.5);
    const compositedSurface = compositeOver(
      darkSurfaceBg as Rgba,
      parseColor(darkTheme.colors.canvas) as Rgba,
    );
    expect(contrastRatio(darkIcon as Rgba, compositedSurface)).toBeGreaterThanOrEqual(4.5);
    expect(darkBorder?.a ?? 0).toBeGreaterThan(0);
    expect(dark.surface.borderColor).not.toBe(dark.surface.backgroundColor);

    await darkScreen.unmount();
    activeScreen = null;

    const lightScreen = await renderTabsLayout({ surfacePreference: "light" });
    const lightTheme = resolveTheme("light");
    const light = probeCaptureSurface(lightScreen);
    const lightSurfaceBg = parseColor(light.surface.backgroundColor);

    expect(lightTheme.isDark).toBe(false);
    expect(light.surface.backgroundColor).toBe(lightTheme.colors.glassTintStrong);
    expect(light.iconColor).toBe(lightTheme.colors.foreground);
    expect(light.surface.backgroundColor).not.toBe(dark.surface.backgroundColor);
    expect(light.iconColor).not.toBe(dark.iconColor);
    expect(lightSurfaceBg?.a ?? 0).toBeGreaterThanOrEqual(0.5);
    expect(
      contrastRatio(
        parseColor(light.iconColor) as Rgba,
        compositeOver(lightSurfaceBg as Rgba, parseColor(lightTheme.colors.canvas) as Rgba),
      ),
    ).toBeGreaterThanOrEqual(4.5);
  });

  test("keyboard hides the dock and the bottom safe-area inset keeps the FAB above the gesture bar", async () => {
    const screen = await renderTabsLayout();
    const probe = probeCaptureSurface(screen);
    const expectedBottomOffset = computeFloatingDockBottomOffset(MOCK_SAFE_AREA_INSETS.bottom);

    expect(expectedBottomOffset).toBe(MOCK_SAFE_AREA_INSETS.bottom + 8);
    expect(probe.dockPaddingBottom).toBe(expectedBottomOffset);
    expect(probe.dockPaddingBottom as number).toBeGreaterThan(MOCK_SAFE_AREA_INSETS.bottom);

    await act(async () => {
      emitMockKeyboardEvent("keyboardWillShow");
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });

    expect(screen.queryByTestId(CAPTURE_FAB_TEST_ID)).toBeNull();
    expect(screen.queryByTestId("tab-btn-inbox")).toBeNull();

    await act(async () => {
      emitMockKeyboardEvent("keyboardWillHide");
      await new Promise((resolveTimer) => setTimeout(resolveTimer, 5));
    });

    await screen.waitFor(() => screen.queryByTestId(CAPTURE_FAB_TEST_ID));
    expect(screen.getByTestId(CAPTURE_FAB_TEST_ID)).toBeTruthy();
    expect(screen.getByTestId("tab-btn-inbox")).toBeTruthy();
  });
});
