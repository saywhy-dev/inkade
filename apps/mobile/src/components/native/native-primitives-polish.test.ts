import { describe, expect, test } from "bun:test";
import React from "react";
import { buildMobileTheme } from "../../theme/tokens.ts";
import {
  buildEnrichedMarkdownStyle,
  preprocessInkadeMarkdownForEnriched,
  resolveReaderProseMetrics,
} from "./enriched-markdown-adapter.ts";
import { classifyNativeMarkdownLink } from "./markdown-blocks.ts";
import {
  createUndoToastTimerController,
  resolveBottomSheetScrollBottomPadding,
  resolveChipColors,
  resolveMobileHeaderTopPadding,
  resolveRowBackground,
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

  test("MobileRow uses opaque card surface at rest so swipe trays never bleed through", () => {
    const light = buildMobileTheme({ preference: "light", accentPreset: "indigo" });
    const dark = buildMobileTheme({ preference: "dark", accentPreset: "indigo" });

    for (const theme of [light, dark]) {
      const restBg = resolveRowBackground(theme, false, false);
      expect(restBg).not.toBe("transparent");
      expect(restBg).toBe(theme.colors.card);
      expect(resolveRowBackground(theme, true, false)).toBe(theme.colors.subtle);
      expect(resolveRowBackground(theme, false, true)).toBe(theme.colors.surfaceActive);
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

  test("MobileChip selected state uses solid primary fill with onPrimary text across light and dark", () => {
    const light = buildMobileTheme({ preference: "light", accentPreset: "indigo" });
    const dark = buildMobileTheme({ preference: "dark", accentPreset: "mono" });

    for (const theme of [light, dark]) {
      const selected = resolveChipColors(theme, true, "default");
      expect(selected.backgroundColor).toBe(theme.colors.primary);
      expect(selected.borderColor).toBe(theme.colors.primary);
      expect(selected.textColor).toBe(theme.colors.onPrimary);

      const unselected = resolveChipColors(theme, false, "default");
      expect(unselected.backgroundColor).toBe(theme.colors.card);
      expect(unselected.borderColor).toBe(theme.colors.border);
      expect(unselected.textColor).toBe(theme.colors.foreground);
    }
  });

  test("MobileBottomSheet provides generous ScrollView clearance with and without footer", () => {
    expect(resolveBottomSheetScrollBottomPadding({ insetBottom: 0, hasFooter: false })).toBe(40);
    expect(resolveBottomSheetScrollBottomPadding({ insetBottom: 34, hasFooter: false })).toBe(58);
    expect(resolveBottomSheetScrollBottomPadding({ insetBottom: 34, hasFooter: true })).toBe(20);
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
    expect(normalStyle.linkVariants?.["^wikilink:"]?.backgroundColor).toBe(
      androidSerif.colors.primarySubtle,
    );
    expect(normalStyle.linkVariants?.["^tag:"]).toBeDefined();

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
});
