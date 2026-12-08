import { describe, expect, test } from "bun:test";
import React from "react";
import { buildMobileTheme, MOBILE_TABULAR_NUMS_STYLE } from "../../theme/tokens.ts";
import {
  buildEnrichedMarkdownStyle,
  preprocessInkadeMarkdownForEnriched,
  resolveReaderProseMetrics,
} from "./enriched-markdown-adapter.ts";
import { classifyNativeMarkdownLink } from "./markdown-blocks.ts";
import {
  createUndoToastTimerController,
  formatDocumentExcerptPreview,
  formatMobileHeaderMetaText,
  resolveBlockquoteTextColor,
  resolveBottomSheetOuterBottomPadding,
  resolveBottomSheetScrollBottomPadding,
  resolveBottomSheetSurfaceColor,
  resolveChipColors,
  resolveChipDotStyle,
  resolveFloatingFabShadow,
  resolveInlineMarkdownSpanPalette,
  resolveMobileHeaderBorderVisible,
  resolveMobileHeaderTopPadding,
  resolveRowBackground,
  resolveRowReadingProgressBar,
  resolveRowReadingProgressTrackInsets,
  resolveRowSurfaceColor,
  resolveRowUnreadDotLayout,
  resolveSegmentedIndicatorMetrics,
  resolveSwipeTileMetrics,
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

  test("MobileHeader joins sync status text and subtitle and defaults to borderless on root & detail", () => {
    expect(formatMobileHeaderMetaText("已同步", "今日")).toBe("已同步 · 今日");
    expect(formatMobileHeaderMetaText("离线", "今日")).toBe("离线 · 今日");
    expect(formatMobileHeaderMetaText("Synced", undefined)).toBe("Synced");
    expect(formatMobileHeaderMetaText(null, "废纸篓")).toBe("废纸篓");
    expect(formatMobileHeaderMetaText(null, undefined)).toBe("");
    expect(resolveMobileHeaderBorderVisible(undefined)).toBe(false);
    expect(resolveMobileHeaderBorderVisible(false)).toBe(false);
    expect(resolveMobileHeaderBorderVisible(true)).toBe(true);
  });

  test("MobileSegmentedControl resolves underline (default) and pill spring indicator geometry", () => {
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
        variant: "underline",
        trackWidth: 0,
        optionCount: 3,
        selectedIndex: 1,
      }),
    ).toEqual({
      trackPadding: 0,
      segmentWidth: 0,
      targetX: 0,
    });
  });

  test("MobileRow defaults to opaque Style 1 canvas at rest and subtleSurface press wash so swipe trays never bleed through", () => {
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
      expect(resolveRowBackground(theme, false, true, "ground")).toBe(theme.colors.subtleSurface);
    }
  });

  test("MobileUndoToast Undo cancels auto-dismiss timer and invokes ONLY onUndo (never onDismiss)", async () => {
    const controller = createUndoToastTimerController();
    let dismissCount = 0;
    let undoCount = 0;

    controller.schedule(35, () => {
      dismissCount += 1;
    });
    controller.handleUndo(() => {
      undoCount += 1;
    });

    await Bun.sleep(60);
    expect(undoCount).toBe(1);
    expect(dismissCount).toBe(0);

    // Without tapping Undo, auto-dismiss still fires cleanly once.
    controller.schedule(25, () => {
      dismissCount += 1;
    });
    await Bun.sleep(50);
    expect(dismissCount).toBe(1);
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
      expect(unselected.borderColor).toBe("transparent");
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

  test("MobileBottomSheet uses borderless canvas in light, matte #1A1B1F in dark, and shields insets.bottom", () => {
    const light = buildMobileTheme({ preference: "light" });
    const dark = buildMobileTheme({ preference: "dark" });
    const linearDark = buildMobileTheme({ preference: "dark", uiSkinId: "linear" });

    expect(resolveBottomSheetSurfaceColor(light)).toBe("#FFFFFF");
    expect(resolveBottomSheetSurfaceColor(dark)).toBe("#1A1B1F");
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
    expect(activeIndigo.wikilinkColor).toBe(lightIndigo.colors.primary);
    expect(activeIndigo.wikilinkUnderline).toBe(true);
    expect(activeIndigo.tagColor).toBe(lightIndigo.colors.primary);
    expect(activeIndigo.codeBackgroundColor).toBeUndefined();

    const activeDarkMono = resolveInlineMarkdownSpanPalette(darkMono);
    expect(activeDarkMono.tagColor).toBe(darkMono.colors.mutedForeground);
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
    expect(normalStyle.linkVariants?.["^wikilink:"]?.color).toBe(androidSerif.colors.primary);
    expect(normalStyle.linkVariants?.["^wikilink:"]?.backgroundColor).toBeUndefined();
    expect(normalStyle.linkVariants?.["^wikilink:"]?.underline).toBe(true);
    expect(normalStyle.linkVariants?.["^tag:"]?.backgroundColor).toBeUndefined();
    expect(normalStyle.blockquote?.color).toBe(resolveBlockquoteTextColor(androidSerif, false));
    expect(normalStyle.blockquote?.borderWidth).toBe(3.5);
    expect(normalStyle.blockquote?.borderRadius).toBeLessThanOrEqual(3);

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

  test("MobileRow inset rounded swipe tiles use uniform tray spacing (8dp gutters, 0 tile horizontal margin)", () => {
    const inkadeTheme = buildMobileTheme({ preference: "light", uiSkinId: "inkade" });
    const win98Theme = buildMobileTheme({ preference: "light", uiSkinId: "windows-98" });

    const standardTile = resolveSwipeTileMetrics(inkadeTheme);
    expect(standardTile).toEqual({
      borderRadius: 12,
      marginVertical: 0,
      marginHorizontal: 0,
      trayPaddingHorizontal: 8,
      trayPaddingVertical: 6,
      trayGap: 8,
      minWidth: 74,
      minHeight: 48,
      labelFontSize: 13,
      labelFontWeight: "600",
    });

    const retroTile = resolveSwipeTileMetrics(win98Theme);
    expect(retroTile.borderRadius).toBe(0);
    expect(retroTile.marginVertical).toBe(0);
    expect(retroTile.marginHorizontal).toBe(0);
    expect(retroTile.trayPaddingHorizontal).toBe(8);
    expect(retroTile.trayPaddingVertical).toBe(6);
    expect(retroTile.trayGap).toBe(8);
    expect(retroTile.minHeight).toBeGreaterThanOrEqual(48);
    expect(retroTile.labelFontSize).toBeGreaterThanOrEqual(13);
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

  test("MobileRow unread dot uses 6-6-6 optical symmetry inside 18dp screen margin gutter without indenting row text", () => {
    const theme = buildMobileTheme({ preference: "light", accentPreset: "indigo" });
    const dot = resolveRowUnreadDotLayout();
    expect(theme.spacing.screenX).toBe(18);
    expect(dot).toEqual({
      size: 6,
      borderRadius: 3,
      left: 6,
      top: 19,
    });
    // Exact 6dp screen edge — 6dp dot — 6dp gap inside screenX: 18 so read and unread rows share one straight left text axis.
    expect(theme.spacing.screenX - (dot.left + dot.size)).toBe(6);
  });

  test("MobileFloatingFab uses neutral dark shadow without blue neon glow halo in dark mode", () => {
    const darkMono = buildMobileTheme({ preference: "dark", accentPreset: "mono" });
    const lightMono = buildMobileTheme({ preference: "light", accentPreset: "mono" });

    expect(resolveFloatingFabShadow(darkMono)).toEqual({
      shadowColor: "#000000",
      shadowOpacity: 0.28,
      shadowRadius: 10,
      elevation: 4,
    });
    expect(resolveFloatingFabShadow(darkMono).shadowColor).not.toBe(darkMono.colors.actionTint);

    expect(resolveFloatingFabShadow(lightMono)).toEqual({
      shadowColor: lightMono.colors.actionTint,
      shadowOpacity: 0.28,
      shadowRadius: 14,
      elevation: 6,
    });
  });

  test("Mobile typography exposes canonical tabular-nums token for aligned counts and timestamps", () => {
    const theme = buildMobileTheme({ preference: "dark", accentPreset: "indigo" });
    expect(MOBILE_TABULAR_NUMS_STYLE).toEqual({ fontVariant: ["tabular-nums"] });
    expect(theme.typography.tabularNums).toEqual({ fontVariant: ["tabular-nums"] });
  });
});
