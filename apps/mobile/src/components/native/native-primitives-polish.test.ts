import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { enUS, zhCN } from "@inkade/i18n";
import React from "react";
import { ensureRnModuleMocks } from "../../test-utils/rn-module-mocks.ts";
import { useAppStore } from "../../store/app-store.ts";
import { buildMobileTheme, MOBILE_TABULAR_NUMS_STYLE } from "../../theme/tokens.ts";
import {
  buildEnrichedMarkdownStyle,
  preprocessInkadeMarkdownForEnriched,
  resolveReaderProseMetrics,
} from "./enriched-markdown-adapter.ts";
import {
  resolveNativeGlassAdapter,
  resolveNativeGlassBackend,
} from "./glass-surface-adapter.ts";
import { classifyNativeMarkdownLink } from "./markdown-blocks.ts";
import {
  formatDocumentExcerptPreview,
  formatMobileHeaderMetaText,
  resolveBlockquoteTextColor,
  resolveBottomSheetOuterBottomPadding,
  resolveBottomSheetScrollBottomPadding,
  resolveBottomSheetSurfaceColor,
  resolveChipColors,
  resolveChipDotStyle,
  resolveInlineMarkdownSpanPalette,
  resolveMobileHeaderBorderVisible,
  resolveMobileHeaderTopPadding,
  resolvePillSegmentRadii,
  resolveRowBackground,
  resolveRowReadingProgressBar,
  resolveRowReadingProgressTrackInsets,
  resolveRowSurfaceColor,
  resolveRowUnreadDotLayout,
  resolveSegmentedIndicatorMetrics,
  resolveSwipeCircleColors,
  resolveSwipeTileMetrics,
  resolveToastHostBottomOffset,
  resolveUnderlineIndicatorWidth,
  resolveUndoToastRadii,
  resolveVisibleHeaderSyncStatus,
  shouldRenderRowDivider,
} from "./native-primitive-helpers.ts";
import {
  TopSafeAreaConsumedProvider,
  useTopSafeAreaConsumed,
} from "./TopSafeAreaContext.tsx";

describe("Native primitives polish contracts", () => {
  test("TopSafeAreaConsumedProvider avoids double insets.top in MobileHeader", () => {
    const child = React.createElement("span", null, "header");
    const consumedEl = TopSafeAreaConsumedProvider({ consumed: true, children: child });
    const freeEl = TopSafeAreaConsumedProvider({ consumed: false, children: child });

    expect(typeof useTopSafeAreaConsumed).toBe("function");
    expect((consumedEl.props as { readonly value: boolean }).value).toBe(true);
    expect((freeEl.props as { readonly value: boolean }).value).toBe(false);

    expect(
      resolveMobileHeaderTopPadding({
        includeTopInset: true,
        topSafeAreaConsumed: false,
        insetTop: 44,
      }),
    ).toBe(52);
    expect(
      resolveMobileHeaderTopPadding({
        includeTopInset: true,
        topSafeAreaConsumed: true,
        insetTop: 44,
      }),
    ).toBe(10);
    expect(
      resolveMobileHeaderTopPadding({
        includeTopInset: false,
        topSafeAreaConsumed: false,
        insetTop: 44,
      }),
    ).toBe(10);
  });

  test("MobileHeader suppresses healthy 'synced' state, surfaces non-healthy sync states, and defaults to borderless", () => {
    expect(resolveVisibleHeaderSyncStatus(undefined)).toBeNull();
    expect(resolveVisibleHeaderSyncStatus("synced")).toBeNull();
    expect(resolveVisibleHeaderSyncStatus("syncing")).toBe("syncing");
    expect(resolveVisibleHeaderSyncStatus("offline")).toBe("offline");
    expect(resolveVisibleHeaderSyncStatus("conflicts")).toBe("conflicts");

    // When synced is suppressed, subtitle still renders cleanly on its own.
    expect(formatMobileHeaderMetaText(null, "今日")).toBe("今日");
    expect(formatMobileHeaderMetaText("离线", "今日")).toBe("离线 · 今日");
    expect(formatMobileHeaderMetaText("同步中", undefined)).toBe("同步中");
    expect(formatMobileHeaderMetaText(null, "废纸篓")).toBe("废纸篓");
    expect(formatMobileHeaderMetaText(null, undefined)).toBe("");
    expect(resolveMobileHeaderBorderVisible(undefined)).toBe(false);
    expect(resolveMobileHeaderBorderVisible(false)).toBe(false);
    expect(resolveMobileHeaderBorderVisible(true)).toBe(true);
  });

  test("NativeGlassSurface backend router picks official native libraries per OS and stays crash-free in Bun", () => {
    expect(
      resolveNativeGlassBackend({
        platformOs: "ios",
        liquidGlassAvailable: true,
        hasBlurTarget: false,
      }),
    ).toBe("ios-liquid-glass");
    expect(
      resolveNativeGlassBackend({
        platformOs: "ios",
        liquidGlassAvailable: false,
        hasBlurTarget: false,
      }),
    ).toBe("ios-blur");
    expect(
      resolveNativeGlassBackend({
        platformOs: "ios",
        liquidGlassAvailable: true,
        hasBlurTarget: false,
        hasGlassView: false,
        hasBlurView: true,
      }),
    ).toBe("ios-blur");
    expect(
      resolveNativeGlassBackend({
        platformOs: "android",
        liquidGlassAvailable: false,
        hasBlurTarget: true,
      }),
    ).toBe("android-blur");
    expect(
      resolveNativeGlassBackend({
        platformOs: "android",
        liquidGlassAvailable: false,
        hasBlurTarget: false,
      }),
    ).toBe("translucent-fallback");
    expect(
      resolveNativeGlassBackend({
        platformOs: "android",
        liquidGlassAvailable: false,
        hasBlurTarget: false,
        hasAndroidNativeGlass: true,
      }),
    ).toBe("android-native-glass");
    expect(
      resolveNativeGlassBackend({
        platformOs: "android",
        liquidGlassAvailable: false,
        hasBlurTarget: true,
        hasAndroidNativeGlass: true,
      }),
    ).toBe("android-native-glass");
    expect(
      resolveNativeGlassBackend({
        platformOs: "ios",
        liquidGlassAvailable: true,
        hasBlurTarget: false,
        reduceTransparency: true,
      }),
    ).toBe("translucent-fallback");
    expect(
      resolveNativeGlassBackend({
        platformOs: "android",
        liquidGlassAvailable: false,
        hasBlurTarget: true,
        hasAndroidNativeGlass: true,
        reduceTransparency: true,
      }),
    ).toBe("translucent-fallback");
    expect(
      resolveNativeGlassBackend({
        platformOs: "web",
        liquidGlassAvailable: false,
        hasBlurTarget: true,
      }),
    ).toBe("translucent-fallback");

    // Bun runtime gracefully degrades without crashing on native RN modules
    const adapter = resolveNativeGlassAdapter();
    expect(adapter.isLiquidGlassAvailable()).toBe(false);
    expect(adapter.GlassView).toBeNull();
    expect(adapter.BlurView).toBeNull();
    expect(adapter.BlurTargetView).toBeNull();
    expect(adapter.AndroidGlassTargetView).toBeNull();
    expect(adapter.AndroidGlassView).toBeNull();
    expect(adapter.ScrollEdgeBlurView).toBeNull();
    expect(adapter.isAndroidNativeGlassAvailable()).toBe(false);
    expect(adapter.isAndroidAgslRefractionAvailable()).toBe(false);
  });

  test("NativeGlassCanvasHost prefers the single-draw AndroidGlassTargetView and falls back to BlurTargetView", async () => {
    const surfaceSource = await Bun.file(join(import.meta.dir, "NativeGlassSurface.tsx")).text();
    const adapterSource = await Bun.file(join(import.meta.dir, "glass-surface-adapter.ts")).text();

    expect(adapterSource).toContain("AndroidGlassTargetView");
    expect(adapterSource).toContain("androidNativeGlassAvailable ? InkadeAndroidGlassTargetView : null");
    expect(surfaceSource).toContain("adapter.isAndroidNativeGlassAvailable()");
    expect(surfaceSource).toContain("adapter.AndroidGlassTargetView");
    expect(surfaceSource).toContain("const TargetView = AndroidGlassTargetView ?? BlurTargetView");
    expect(surfaceSource).toContain("<TargetView ref={handleTargetRef} style={styles.targetFill}>");
    expect(surfaceSource).toContain("resolveNodeHandleFromRef");
    expect(surfaceSource).toContain("findNodeHandle");

    const editorWebViewSource = await Bun.file(
      join(import.meta.dir, "../../editor/EditorCanvasWebView.tsx"),
    ).text();
    expect(editorWebViewSource).toContain('androidLayerType="hardware"');
  });

  test("NativeGlassSurface tunes Android blur scrims and eliminates Android elevation grey-ring bleed on fallback glass", async () => {
    await ensureRnModuleMocks();

    const {
      resolveAndroidBlurScrim,
      resolveAndroidBlurSurfaceMetrics,
      resolveNativeGlassFallbackStyle,
    } = await import("./NativeGlassSurface.tsx");

    // Tuned airy Android BlurView fallback scrims (light & dark, regular & strong) paired with
    // tint="default" so the capsule never stacks two opaque scrims into a muddy slab.
    expect(resolveAndroidBlurScrim(false, false)).toBe("rgba(244, 246, 250, 0.22)");
    expect(resolveAndroidBlurScrim(false, true)).toBe("rgba(244, 246, 250, 0.28)");
    expect(resolveAndroidBlurScrim(true, false)).toBe("rgba(18, 20, 26, 0.20)");
    expect(resolveAndroidBlurScrim(true, true)).toBe("rgba(18, 20, 26, 0.26)");

    const { resolveIosGlassBlurTint } = await import("./NativeGlassSurface.tsx");
    expect(resolveIosGlassBlurTint(false, false)).toBe("systemThinMaterialLight");
    expect(resolveIosGlassBlurTint(true, false)).toBe("systemThinMaterialDark");
    expect(resolveIosGlassBlurTint(false, true)).toBe("systemMaterialLight");
    expect(resolveIosGlassBlurTint(true, true)).toBe("systemMaterialDark");

    // Android BlurView capsule uses 1px specular rim and zero elevation to prevent grey outline bleed
    expect(resolveAndroidBlurSurfaceMetrics(false, true)).toEqual({
      scrimColor: "rgba(244, 246, 250, 0.28)",
      borderWidth: 1,
      borderColor: "rgba(15, 23, 42, 0.11)",
      elevation: 0,
    });
    expect(resolveAndroidBlurSurfaceMetrics(true, false)).toEqual({
      scrimColor: "rgba(18, 20, 26, 0.20)",
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.12)",
      elevation: 0,
    });

    const light = buildMobileTheme({ preference: "light", accentPreset: "indigo" });
    const dark = buildMobileTheme({ preference: "dark", accentPreset: "indigo" });

    // Android translucent-fallback uses crisp opaque-tinted surfaces + 1px rim + elevation: 0 (zero grey bleed)
    const androidLightFallback = resolveNativeGlassFallbackStyle({
      platformOs: "android",
      isDark: false,
      strong: false,
      glassTint: light.colors.glassTint,
      glassTintStrong: light.colors.glassTintStrong,
      surfaceRim: light.colors.surfaceRim,
      hairlineWidth: 0.5,
    });
    expect(androidLightFallback).toEqual({
      backgroundColor: "#F6F7FA",
      borderWidth: 1,
      borderColor: "rgba(15, 23, 42, 0.10)",
      elevation: 0,
      overflow: "hidden",
    });

    const androidDarkFallback = resolveNativeGlassFallbackStyle({
      platformOs: "android",
      isDark: true,
      strong: true,
      glassTint: dark.colors.glassTint,
      glassTintStrong: dark.colors.glassTintStrong,
      surfaceRim: dark.colors.surfaceRim,
      hairlineWidth: 0.5,
    });
    expect(androidDarkFallback).toEqual({
      backgroundColor: "#181A20",
      borderWidth: 1,
      borderColor: "rgba(255, 255, 255, 0.12)",
      elevation: 0,
      overflow: "hidden",
    });

    // iOS retains soft translucent shadow and hairline rim; non-iOS/non-Android omits both
    const iosLightFallback = resolveNativeGlassFallbackStyle({
      platformOs: "ios",
      isDark: false,
      strong: true,
      glassTint: light.colors.glassTint,
      glassTintStrong: light.colors.glassTintStrong,
      surfaceRim: light.colors.surfaceRim,
      hairlineWidth: 0.5,
    });
    expect(iosLightFallback.backgroundColor).toBe(light.colors.glassTintStrong);
    expect(iosLightFallback.shadowColor).toBe("#000000");
    expect(iosLightFallback.shadowOpacity).toBe(0.1);
    expect(iosLightFallback.elevation).toBeUndefined();

    const webFallback = resolveNativeGlassFallbackStyle({
      platformOs: "web",
      isDark: true,
      strong: false,
      glassTint: dark.colors.glassTint,
      glassTintStrong: dark.colors.glassTintStrong,
      surfaceRim: dark.colors.surfaceRim,
      hairlineWidth: 0.5,
    });
    expect(webFallback.shadowOpacity).toBeUndefined();
    expect(webFallback.elevation).toBeUndefined();
  });

  test("useBottomSheetMotion softens Android 12+ modal backdrop while keeping legacy iOS dim level", async () => {
    await ensureRnModuleMocks();
    const { resolveBottomSheetBackdropMaxOpacity } = await import("./useBottomSheetMotion.ts");

    expect(
      resolveBottomSheetBackdropMaxOpacity({ platformOs: "android", platformVersion: 31, isDark: false }),
    ).toBe(0.26);
    expect(
      resolveBottomSheetBackdropMaxOpacity({ platformOs: "android", platformVersion: 31, isDark: true }),
    ).toBe(0.28);
    expect(
      resolveBottomSheetBackdropMaxOpacity({ platformOs: "android", platformVersion: 30, isDark: false }),
    ).toBe(0.46);
    expect(
      resolveBottomSheetBackdropMaxOpacity({ platformOs: "android", platformVersion: "33", isDark: true }),
    ).toBe(0.28);
    expect(
      resolveBottomSheetBackdropMaxOpacity({ platformOs: "ios", platformVersion: 18, isDark: false }),
    ).toBe(0.46);
  });

  test("Daily non-today i18n labels stay symmetric across zh-CN and en-US catalogs", () => {
    expect(zhCN.mobile.daily.dayFocusTasks).toBe("当日聚焦任务");
    expect(enUS.mobile.daily.dayFocusTasks).toBe("Day's Focus Tasks");
    expect(zhCN.mobile.daily.dayStream).toBe("当日记录流");
    expect(enUS.mobile.daily.dayStream).toBe("Day's Stream");
    expect(zhCN.mobile.daily.quickAppendDayPlaceholder).toBe("向当日追加一条记录…");
    expect(enUS.mobile.daily.quickAppendDayPlaceholder).toBe("Append a note for this day…");
  });

  test("MobileSegmentedControl resolves underline, concentric pill, and chips filter geometry", () => {
    expect(
      resolveSegmentedIndicatorMetrics({
        variant: "underline",
        trackWidth: 360,
        optionCount: 4,
        selectedIndex: 2,
      }),
    ).toEqual({
      trackPadding: 0,
      segmentWidth: 90,
      targetX: 180,
    });

    expect(
      resolveSegmentedIndicatorMetrics({
        variant: "pill",
        trackWidth: 306,
        optionCount: 3,
        selectedIndex: 1,
      }),
    ).toEqual({
      trackPadding: 3,
      segmentWidth: 100,
      targetX: 100,
    });

    expect(
      resolveSegmentedIndicatorMetrics({
        variant: "chips",
        trackWidth: 360,
        optionCount: 4,
        selectedIndex: 1,
      }),
    ).toEqual({
      trackPadding: 0,
      segmentWidth: 0,
      targetX: 0,
    });

    // Content-matched underline width clamps cleanly within [24, segmentWidth - 16]
    expect(resolveUnderlineIndicatorWidth(42, 100)).toBe(50);
    expect(resolveUnderlineIndicatorWidth(12, 100)).toBe(24);
    expect(resolveUnderlineIndicatorWidth(120, 100)).toBe(84);
    expect(resolveUnderlineIndicatorWidth(0, 100)).toBe(80);
    expect(resolveUnderlineIndicatorWidth(42, 0)).toBe(0);

    // Exact concentric pill radii: 11dp outer - 3dp padding = 8dp thumb
    const standard = buildMobileTheme({ preference: "dark" });
    const win98 = buildMobileTheme({ preference: "light", uiSkinId: "windows-98" });
    expect(resolvePillSegmentRadii(standard)).toEqual({
      trackRadius: 11,
      thumbRadius: 8,
      trackPadding: 3,
    });
    expect(resolvePillSegmentRadii(win98)).toEqual({
      trackRadius: 0,
      thumbRadius: 0,
      trackPadding: 3,
    });
  });

  test("ToastHost uses exact concentric 14dp - 5dp = 9dp radii and computes dock/route avoidance dynamically", () => {
    const standard = buildMobileTheme({ preference: "dark" });
    const win98 = buildMobileTheme({ preference: "light", uiSkinId: "windows-98" });
    expect(resolveUndoToastRadii(standard)).toEqual({
      containerRadius: 14,
      buttonRadius: 9,
      paddingRight: 5,
      paddingVertical: 5,
    });
    expect(resolveUndoToastRadii(win98)).toEqual({
      containerRadius: 0,
      buttonRadius: 0,
      paddingRight: 5,
      paddingVertical: 5,
    });

    const dailyBottom = resolveToastHostBottomOffset({
      bottomInset: 34,
      pathname: "/(tabs)/daily",
      segments: ["(tabs)", "daily"],
    });
    const inboxBottom = resolveToastHostBottomOffset({
      bottomInset: 34,
      pathname: "/(tabs)/inbox",
      segments: ["(tabs)", "inbox"],
    });
    const docBottom = resolveToastHostBottomOffset({
      bottomInset: 34,
      pathname: "/doc/doc_1",
      segments: ["doc", "[docId]"],
    });
    const modalBottom = resolveToastHostBottomOffset({
      bottomInset: 34,
      pathname: "/search",
      segments: ["search"],
    });
    const captureBottom = resolveToastHostBottomOffset({
      bottomInset: 34,
      pathname: "/capture",
      segments: ["capture"],
    });
    const insideSheetBottom = resolveToastHostBottomOffset({
      bottomInset: 34,
      pathname: "/(tabs)/daily",
      segments: ["(tabs)", "daily"],
      insideModal: true,
    });
    expect(dailyBottom).toBeGreaterThan(inboxBottom);
    expect(inboxBottom).toBeGreaterThan(docBottom);
    expect(docBottom).toBeGreaterThan(modalBottom);
    expect(captureBottom).toBe(34 + 116);
    expect(insideSheetBottom).toBe(34 + 16);
  });

  test("MobileRow defaults to opaque canvas at rest and whisper-soft press wash so swipe trays never bleed through", () => {
    const light = buildMobileTheme({ preference: "light", accentPreset: "indigo" });
    const dark = buildMobileTheme({ preference: "dark", accentPreset: "indigo" });

    for (const theme of [light, dark]) {
      const restBg = resolveRowBackground(theme, false, false);
      expect(restBg).not.toBe("transparent");
      expect(restBg).toBe(theme.colors.canvas);
      expect(resolveRowSurfaceColor(theme)).toBe(theme.colors.canvas);
      expect(resolveRowSurfaceColor(theme, "canvas")).toBe(theme.colors.canvas);
      expect(resolveRowSurfaceColor(theme, "card")).toBe(theme.colors.card);
      expect(resolveRowSurfaceColor(theme, "popover")).toBe(theme.colors.popover);
      expect(resolveRowSurfaceColor(theme, "ground")).toBe(theme.colors.ground);
      expect(resolveRowBackground(theme, false, false, "popover")).toBe(theme.colors.popover);
      expect(resolveRowBackground(theme, false, false, "ground")).toBe(theme.colors.ground);
      expect(resolveRowBackground(theme, true, false, "popover")).toBe(theme.colors.actionTintSubtle);
      expect(resolveRowBackground(theme, false, true, "ground")).toBe(
        theme.isDark ? "rgba(255, 255, 255, 0.045)" : "rgba(15, 23, 42, 0.035)",
      );
    }
  });

  test("Global ToastHost store Undo cancels auto-dismiss timer and skips onDismiss", async () => {
    const store = useAppStore.getState();
    store.clearConnection();
    let dismissCount = 0;

    const id = store.showToast(
      {
        message: "Trashed",
        tone: "warning",
        onUndo: () => undefined,
        onDismiss: () => {
          dismissCount += 1;
        },
      },
      35,
    );
    store.dismissToast(id, "undo");
    await Bun.sleep(60);
    expect(dismissCount).toBe(0);

    store.showToast(
      {
        message: "Expires cleanly",
        tone: "default",
        onDismiss: () => {
          dismissCount += 1;
        },
      },
      25,
    );
    await Bun.sleep(50);
    expect(dismissCount).toBe(1);
    store.clearConnection();
  });

  test("MobileChip uses quiet borderless subtleSurface / actionTintSubtle washes and keeps swatch dots visible", () => {
    const light = buildMobileTheme({ preference: "light", accentPreset: "indigo" });
    const lightMono = buildMobileTheme({ preference: "light", accentPreset: "mono" });
    const darkMono = buildMobileTheme({ preference: "dark", accentPreset: "mono" });

    for (const theme of [light, lightMono, darkMono]) {
      const selected = resolveChipColors(theme, true, "default");
      expect(selected.backgroundColor).toBe(theme.colors.actionTintSubtle);
      expect(selected.borderColor).toBe("transparent");
      expect(selected.textColor).toBe(theme.colors.actionTint);

      const unselected = resolveChipColors(theme, false, "default");
      expect(unselected.backgroundColor).toBe(theme.colors.subtleSurface);
      expect(unselected.borderColor).toBe(theme.isDark ? theme.colors.surfaceRim : "transparent");
      expect(unselected.textColor).toBe(theme.colors.mutedForeground);
    }

    // Selected translucent wash chips preserve true swatch hue with a subtle contrasting ring.
    const darkMonoSelected = resolveChipColors(darkMono, true, "default");
    const darkMonoDot = resolveChipDotStyle("#f5f5f5", darkMonoSelected, true);
    expect(darkMonoDot.backgroundColor).toBe("#f5f5f5");
    expect(darkMonoDot.borderWidth).toBe(1);

    const emeraldDot = resolveChipDotStyle("#059669", darkMonoSelected, true);
    expect(emeraldDot.backgroundColor).toBe("#059669");
    expect(emeraldDot.borderWidth).toBe(1);

    // Solid hex selected colors that match dotColor still flip dot to textColor so it never disappears.
    const matchingSolidDot = resolveChipDotStyle(
      "#2563EB",
      { backgroundColor: "#2563EB", borderColor: "transparent", textColor: "#FFFFFF" },
      true,
    );
    expect(matchingSolidDot.backgroundColor).toBe("#FFFFFF");
    expect(matchingSolidDot.borderWidth).toBe(1);

    // Low-contrast unselected swatch dot (white on light subtleSurface) gets a crisp 1px ring.
    const lightUnselected = resolveChipColors(lightMono, false, "default");
    const whiteDotOnLight = resolveChipDotStyle("#FFFFFF", lightUnselected, false);
    expect(whiteDotOnLight.borderWidth).toBe(1);

    // High-contrast unselected swatch dot renders cleanly with no border ring.
    const unselectedDot = resolveChipDotStyle(
      "#f5f5f5",
      resolveChipColors(darkMono, false, "default"),
      false,
    );
    expect(unselectedDot).toEqual({
      backgroundColor: "#f5f5f5",
      borderColor: "transparent",
      borderWidth: 0,
    });
  });

  test("MobileBottomSheet uses borderless canvas in light, subtleSurface #1C1E24 in dark, and shields insets.bottom", () => {
    const light = buildMobileTheme({ preference: "light" });
    const dark = buildMobileTheme({ preference: "dark" });
    const linearDark = buildMobileTheme({ preference: "dark", uiSkinId: "linear" });

    expect(resolveBottomSheetSurfaceColor(light)).toBe("#FFFFFF");
    expect(dark.colors.subtleSurface).toBe("#1C1E24");
    expect(resolveBottomSheetSurfaceColor(dark)).toBe("#1C1E24");
    expect(resolveBottomSheetSurfaceColor(dark)).toBe(dark.colors.subtleSurface);
    expect(resolveBottomSheetSurfaceColor(linearDark)).toBe(linearDark.colors.popover);

    expect(
      resolveBottomSheetOuterBottomPadding({ insetBottom: 24, hasFooter: false, scrollable: true }),
    ).toBe(32);
    expect(
      resolveBottomSheetOuterBottomPadding({ insetBottom: 0, hasFooter: false, scrollable: true }),
    ).toBe(20);
    expect(
      resolveBottomSheetOuterBottomPadding({ insetBottom: 0, hasFooter: false, scrollable: false }),
    ).toBe(16);
    expect(
      resolveBottomSheetOuterBottomPadding({ insetBottom: 34, hasFooter: true, scrollable: true }),
    ).toBe(0);

    expect(resolveBottomSheetScrollBottomPadding({ insetBottom: 0, hasFooter: false })).toBe(20);
    expect(resolveBottomSheetScrollBottomPadding({ insetBottom: 34, hasFooter: false })).toBe(20);
    expect(resolveBottomSheetScrollBottomPadding({ insetBottom: 34, hasFooter: true })).toBe(16);
  });

  test("NativeInlineMarkdown removes background slabs and forces uniform muted color when muted", () => {
    const lightIndigo = buildMobileTheme({ preference: "light", accentPreset: "indigo" });
    const darkMono = buildMobileTheme({ preference: "dark", accentPreset: "mono" });

    const activeIndigo = resolveInlineMarkdownSpanPalette(lightIndigo);
    expect(activeIndigo.wikilinkColor).toBe(lightIndigo.colors.actionTint);
    expect(activeIndigo.wikilinkUnderline).toBe(true);
    expect(activeIndigo.tagColor).toBe(lightIndigo.colors.actionTint);
    expect(activeIndigo.codeBackgroundColor).toBeUndefined();

    const activeDarkMono = resolveInlineMarkdownSpanPalette(darkMono);
    expect(activeDarkMono.tagColor).toBe(darkMono.colors.actionTint);
    expect(activeDarkMono.codeBackgroundColor).toBeUndefined();

    const secondaryMutedPreview = resolveInlineMarkdownSpanPalette(lightIndigo, {
      baseColor: lightIndigo.colors.mutedForeground,
    });
    expect(secondaryMutedPreview.codeColor).toBe(lightIndigo.colors.mutedForeground);
    expect(secondaryMutedPreview.codeBackgroundColor).toBeUndefined();

    const mutedIndigo = resolveInlineMarkdownSpanPalette(lightIndigo, { muted: true });
    expect(mutedIndigo.baseColor).toBe(lightIndigo.colors.mutedForeground);
    expect(mutedIndigo.codeColor).toBe(lightIndigo.colors.mutedForeground);
    expect(mutedIndigo.codeBackgroundColor).toBeUndefined();
    expect(mutedIndigo.wikilinkColor).toBe(lightIndigo.colors.mutedForeground);
    expect(mutedIndigo.wikilinkUnderline).toBe(false);
    expect(mutedIndigo.tagColor).toBe(lightIndigo.colors.mutedForeground);
    expect(mutedIndigo.linkColor).toBe(lightIndigo.colors.mutedForeground);
    expect(mutedIndigo.linkUnderline).toBe(false);
    expect(mutedIndigo.highlightBackgroundColor).toBeUndefined();
  });

  test("formatDocumentExcerptPreview normalizes heading/prose newlines cleanly", () => {
    expect(
      formatDocumentExcerptPreview(
        "# HIG Notes\n\nDesigning for Clarity & Deference\nGreat mobile apps respect focus.",
        "HIG Notes",
      ),
    ).toBe("Designing for Clarity & Deference · Great mobile apps respect focus.");
    expect(
      formatDocumentExcerptPreview("## Intro\nFirst sentence.\nSecond sentence.", "Other"),
    ).toBe("Intro · First sentence. Second sentence.");
    expect(
      formatDocumentExcerptPreview("Intro summary ## Next Section Body text", "Other"),
    ).toBe("Intro summary · Next Section Body text");
    expect(formatDocumentExcerptPreview("Same Title", "Same Title")).toBeUndefined();
  });

  test("NativeRichText supports compact mode, Android font families, #tag links & crisp border colors", () => {
    const androidMono = buildMobileTheme({
      preference: "dark",
      accentPreset: "indigo",
      fontSize: "sm",
      readerFont: "mono",
      platformOs: "android",
    });
    const androidSerif = buildMobileTheme({
      preference: "light",
      accentPreset: "indigo",
      fontSize: "base",
      readerFont: "serif",
      platformOs: "android",
    });

    const compactProse = resolveReaderProseMetrics(androidMono, {
      compact: true,
      platformOs: "android",
    });
    expect(compactProse.fontSize).toBeGreaterThanOrEqual(15);
    expect(compactProse.fontFamily).toBe("monospace");

    const normalStyle = buildEnrichedMarkdownStyle(androidSerif, {
      usePaperPalette: false,
      compact: false,
      platformOs: "android",
    });
    const compactStyle = buildEnrichedMarkdownStyle(androidSerif, {
      usePaperPalette: false,
      compact: true,
      platformOs: "android",
    });

    expect(normalStyle.paragraph?.fontFamily).toBe("serif");
    expect(normalStyle.code?.fontFamily).toBe("monospace");
    expect(normalStyle.codeBlock?.fontFamily).toBe("monospace");
    expect(normalStyle.taskList?.borderColor).toBe(androidSerif.colors.mutedForeground);
    expect(compactStyle.paragraph?.marginBottom).toBeLessThan(
      normalStyle.paragraph?.marginBottom ?? 99,
    );
    expect(compactStyle.paragraph?.fontSize).toBeGreaterThanOrEqual(15);
    expect(compactStyle.h1?.marginTop).toBeLessThan(normalStyle.h1?.marginTop ?? 99);
    expect(normalStyle.linkVariants?.["^wikilink:"]?.color).toBe(androidSerif.colors.actionTint);
    expect(normalStyle.linkVariants?.["^wikilink:"]?.backgroundColor).toBeUndefined();
    expect(normalStyle.linkVariants?.["^wikilink:"]?.underline).toBe(true);
    expect(normalStyle.linkVariants?.["^tag:"]?.backgroundColor).toBeUndefined();
    expect(normalStyle.blockquote?.color).toBe(resolveBlockquoteTextColor(androidSerif, false));
    expect(normalStyle.blockquote?.borderWidth).toBe(0);
    expect(normalStyle.blockquote?.borderRadius).toBe(androidSerif.radii.control);

    const processed = preprocessInkadeMarkdownForEnriched(
      [
        "# Heading Title",
        "Check [[Spec|Alias]] and #mobile/ui and (#架构) with `inline #notTag`.",
        "Keep https://example.com/#frag and [Link #inside](https://example.com).",
        "```ts",
        "#notTagInCode",
        "```",
      ].join("\n"),
    );
    expect(processed).toContain("# Heading Title");
    expect(processed).toContain("[Alias](wikilink:Spec%7CAlias)");
    expect(processed).toContain("[#mobile/ui](tag:mobile%2Fui)");
    expect(processed).toContain("([#架构](tag:%E6%9E%B6%E6%9E%84))");
    expect(processed).toContain("`inline #notTag`");
    expect(processed).toContain("https://example.com/#frag");
    expect(processed).toContain("[Link #inside](https://example.com)");
    expect(processed).toContain("#notTagInCode");

    expect(classifyNativeMarkdownLink("tag:mobile%2Fui")).toEqual({
      kind: "tag",
      tag: "mobile/ui",
    });
    expect(classifyNativeMarkdownLink("tag:")).toEqual({
      kind: "unsafe",
      rawUrl: "tag:",
    });
  });

  test("MobileRow circular soft-tint swipe actions use 42dp circles inside 54dp ergonomic slots", () => {
    const inkadeLight = buildMobileTheme({ preference: "light", uiSkinId: "inkade" });
    const inkadeDark = buildMobileTheme({ preference: "dark", uiSkinId: "inkade" });
    const win98Theme = buildMobileTheme({ preference: "light", uiSkinId: "windows-98" });

    const standardCircle = resolveSwipeTileMetrics(inkadeLight);
    expect(standardCircle).toEqual({
      circleSize: 42,
      borderRadius: 21,
      slotSize: 54,
      trayPaddingHorizontal: 10,
      trayPaddingVertical: 6,
      trayGap: 4,
      iconSize: 20,
    });
    expect(standardCircle.slotSize).toBeGreaterThanOrEqual(48);

    const retroCircle = resolveSwipeTileMetrics(win98Theme);
    expect(retroCircle.borderRadius).toBe(0);
    expect(retroCircle.circleSize).toBe(42);
    expect(retroCircle.slotSize).toBeGreaterThanOrEqual(48);

    expect(resolveSwipeCircleColors(inkadeLight, "primary")).toEqual({
      bg: "rgba(59, 114, 222, 0.16)",
      fg: inkadeLight.colors.actionTint,
    });
    expect(resolveSwipeCircleColors(inkadeDark, "primary")).toEqual({
      bg: "rgba(96, 165, 250, 0.16)",
      fg: inkadeDark.colors.actionTint,
    });
    expect(resolveSwipeCircleColors(inkadeLight, "success")).toEqual({
      bg: "rgba(16, 185, 129, 0.16)",
      fg: inkadeLight.colors.success,
    });
    expect(resolveSwipeCircleColors(inkadeDark, "destructive")).toEqual({
      bg: "rgba(239, 68, 68, 0.16)",
      fg: inkadeDark.colors.destructive,
    });
  });

  test("MobileRow 2px reading progress bar sits flush at bottom: 0 aligned to screenX and suppresses double-hairline divider", () => {
    for (const hidden of [undefined, -0.1, 0, 0.02, 0.05, 0.98, 0.99, 1, Number.NaN]) {
      expect(resolveRowReadingProgressBar(hidden)).toBeNull();
    }

    const low = resolveRowReadingProgressBar(0.06);
    expect(low).toEqual({
      visible: true,
      percent: 6,
      widthPercent: "6%",
      height: 2,
      borderRadius: 1,
      bottom: 0,
    });

    const mid = resolveRowReadingProgressBar(0.424);
    expect(mid).toEqual({
      visible: true,
      percent: 42,
      widthPercent: "42%",
      height: 2,
      borderRadius: 1,
      bottom: 0,
    });

    const high = resolveRowReadingProgressBar(0.974);
    expect(high).toEqual({
      visible: true,
      percent: 97,
      widthPercent: "97%",
      height: 2,
      borderRadius: 1,
      bottom: 0,
    });

    const theme = buildMobileTheme({ preference: "light", accentPreset: "indigo" });
    expect(resolveRowReadingProgressTrackInsets(theme.spacing.screenX)).toEqual({
      left: theme.spacing.screenX,
      right: theme.spacing.screenX,
      bottom: 0,
    });
    expect(shouldRenderRowDivider(true, true)).toBe(false);
    expect(shouldRenderRowDivider(true, false)).toBe(true);
    expect(shouldRenderRowDivider(false, false)).toBe(false);
  });

  test("MobileRow unread dot uses 6.5dp cap-height optical layout inside 18dp screen margin gutter without indenting row text", () => {
    const theme = buildMobileTheme({ preference: "light", accentPreset: "indigo" });
    const dot = resolveRowUnreadDotLayout();
    expect(theme.spacing.screenX).toBe(18);
    expect(dot).toEqual({
      size: 6.5,
      borderRadius: 3.25,
      left: 6,
      top: 19,
    });
    // Dot stays strictly inside [0, screenX) so read and unread rows share one straight left text axis.
    expect(dot.left + dot.size).toBeLessThan(theme.spacing.screenX);
  });

  test("Mobile typography exposes canonical tabular-nums token for aligned counts and timestamps", () => {
    const theme = buildMobileTheme({ preference: "dark", accentPreset: "indigo" });
    expect(MOBILE_TABULAR_NUMS_STYLE).toEqual({ fontVariant: ["tabular-nums"] });
    expect(theme.typography.tabularNums).toEqual({ fontVariant: ["tabular-nums"] });
  });
});
