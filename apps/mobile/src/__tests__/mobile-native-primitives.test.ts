import { describe, expect, test } from "bun:test";
import {
  CANONICAL_ACCENT_PALETTES,
  CANONICAL_PAPER_SEPIA,
  CANONICAL_SKIN_TOKENS,
  CANONICAL_SURFACE_PALETTES,
  cloneDefaultUserPreferences,
  MOBILE_TYPOGRAPHY_SCALE,
  MOBILE_UI_SKIN_IDS,
  type MobileTextRoleSpec,
  type UserPreferencesRecord,
} from "@inkade/core";
import { enUS, zhCN } from "@inkade/i18n";
import {
  buildEnrichedMarkdownStyle,
  preprocessInkadeMarkdownForEnriched,
  resolveEnrichedMarkdownText,
  resolveReaderProseMetrics,
} from "../components/native/enriched-markdown-adapter.ts";
import { MOBILE_NATIVE_I18N_KEYS } from "../components/native/i18n-keys.ts";
import {
  classifyNativeMarkdownLink,
  parseNativeInlineMarkdown,
  splitMarkdownBlocks,
} from "../components/native/markdown-blocks.ts";
import { resolveReanimatedSwipeable } from "../components/native/swipeable-adapter.ts";
import { MOBILE_KV_KEYS } from "../storage/keys.ts";
import { removeKvKey, writeKvString } from "../storage/kv.ts";
import { computeRemoteThemePrefPatch } from "../theme/preferences-sync-logic.ts";
import { readAllThemePrefs, type ThemePrefKey, type ThemePrefsState } from "../theme/theme-prefs.ts";
import {
  buildMobileTheme,
  DARK_ACCENTS,
  LIGHT_ACCENTS,
  PAPER_SEPIA_DARK,
  PAPER_SEPIA_LIGHT,
  SURFACE_PALETTES,
} from "../theme/tokens.ts";

function resolveNestedCatalogValue(catalog: Record<string, unknown>, dottedKey: string): unknown {
  let cursor: unknown = catalog;
  for (const segment of dottedKey.split(".")) {
    if (!cursor || typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

function collectLeafStrings(obj: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const value of Object.values(obj)) {
    if (typeof value === "string") {
      out.push(value);
    } else if (value && typeof value === "object") {
      out.push(...collectLeafStrings(value as Record<string, unknown>));
    }
  }
  return out;
}

describe("Mobile native theme tokens, typography ladder & 10-skin parity", () => {
  test("derives surface, accent, sepia paper, and typography tokens directly from @inkade/core", () => {
    expect(SURFACE_PALETTES).toBe(CANONICAL_SURFACE_PALETTES);
    expect(LIGHT_ACCENTS).toBe(CANONICAL_ACCENT_PALETTES.light);
    expect(DARK_ACCENTS).toBe(CANONICAL_ACCENT_PALETTES.dark);
    expect(PAPER_SEPIA_LIGHT).toBe(CANONICAL_PAPER_SEPIA.light);
    expect(PAPER_SEPIA_DARK).toBe(CANONICAL_PAPER_SEPIA.dark);

    const iosTheme = buildMobileTheme({
      preference: "light",
      accentPreset: "indigo",
      platformOs: "ios",
    });
    const androidTheme = buildMobileTheme({
      preference: "dark",
      accentPreset: "sage",
      platformOs: "android",
    });

    // Mobile 16–17pt typography minimums: every role >= 13pt, rowTitle >= 16pt, proseBody >= 16.5pt
    const typographyRoles: readonly MobileTextRoleSpec[] = [
      iosTheme.typography.pageTitle,
      iosTheme.typography.sectionTitle,
      iosTheme.typography.rowTitle,
      iosTheme.typography.proseBody,
      iosTheme.typography.bodySecondary,
      iosTheme.typography.caption,
    ];
    for (const role of typographyRoles) {
      expect(role.fontSize).toBeGreaterThanOrEqual(13);
      expect(role.lineHeight).toBeGreaterThan(role.fontSize);
      expect(role.maxFontSizeMultiplier).toBeGreaterThanOrEqual(1.25);
    }
    expect(iosTheme.typography.pageTitle.fontSize).toBe(28);
    expect(iosTheme.typography.sectionTitle.fontSize).toBe(20);
    expect(iosTheme.typography.rowTitle.fontSize).toBeGreaterThanOrEqual(16);
    expect(iosTheme.typography.proseBody.fontSize).toBeGreaterThanOrEqual(16.5);
    expect(iosTheme.typography.bodySecondary.fontSize).toBe(MOBILE_TYPOGRAPHY_SCALE.bodySecondary.fontSize);
    expect(iosTheme.typography.caption.fontSize).toBe(13);

    // Ergonomic spacing and platform touch targets
    expect(iosTheme.spacing.screenX).toBe(18);
    expect(iosTheme.spacing.sectionGap).toBe(20);
    expect(iosTheme.spacing.rowMinHeight).toBe(56);
    expect(iosTheme.spacing.cardRowMinHeight).toBe(72);
    expect(iosTheme.spacing.touchTarget).toBe(44);
    expect(androidTheme.spacing.touchTarget).toBe(48);
  });

  test("resolves all 10 Control UI skins across light and dark surfaces with skin radii & polarity", () => {
    expect(MOBILE_UI_SKIN_IDS).toHaveLength(10);

    for (const skinId of MOBILE_UI_SKIN_IDS) {
      const skinSpec = CANONICAL_SKIN_TOKENS[skinId];
      const lightTheme = buildMobileTheme({
        preference: "light",
        uiSkinId: skinId,
        accentPreset: "indigo",
      });
      const darkTheme = buildMobileTheme({
        preference: "dark",
        uiSkinId: skinId,
        accentPreset: "indigo",
      });

      expect(lightTheme.uiSkinId).toBe(skinId);
      expect(lightTheme.skin).toBe(skinSpec);
      expect(lightTheme.borderWidth).toBe(skinSpec.borderWidth);
      expect(darkTheme.uiSkinId).toBe(skinId);
      expect(darkTheme.borderWidth).toBe(skinSpec.borderWidth);

      if (skinSpec.radiusScale === 0) {
        expect(lightTheme.radii).toEqual({ card: 0, control: 0, pill: 0, sheet: 0 });
      } else {
        expect(lightTheme.radii.card).toBe(Math.round(14 * skinSpec.radiusScale));
        expect(lightTheme.radii.control).toBe(Math.round(10 * skinSpec.radiusScale));
        expect(lightTheme.radii.sheet).toBe(Math.round(26 * skinSpec.radiusScale));
        expect(lightTheme.radii.pill).toBe(999);
      }

      if (skinSpec.forceLightMode) {
        expect(darkTheme.isDark).toBe(false);
        expect(darkTheme.surface).toBe("light");
      } else {
        expect(lightTheme.isDark).toBe(false);
        expect(darkTheme.isDark).toBe(true);
      }
    }

    const minimalTheme = buildMobileTheme({ preference: "light", uiSkinId: "minimal" });
    const appleTheme = buildMobileTheme({ preference: "light", uiSkinId: "modern-apple" });
    expect(appleTheme.radii.card).toBeGreaterThan(minimalTheme.radii.card);
    expect(appleTheme.radii.control).toBeGreaterThan(minimalTheme.radii.control);
  });

  test("persists and validates uiSkinId in mobile KV preferences with safe fallback", () => {
    try {
      writeKvString(MOBILE_KV_KEYS.uiSkin, "linear");
      expect(readAllThemePrefs().uiSkinId).toBe("linear");

      writeKvString(MOBILE_KV_KEYS.uiSkin, "not-a-valid-skin");
      expect(readAllThemePrefs().uiSkinId).toBe("inkade");
    } finally {
      removeKvKey(MOBILE_KV_KEYS.uiSkin);
    }
  });
});

describe("useMobilePreferencesSync pure reconciliation", () => {
  const basePrefs: ThemePrefsState = {
    surface: "system",
    accent: "mono",
    uiSkinId: "inkade",
    paper: "default",
    readerFont: "sans",
    fontSize: "base",
    typeset: "standard",
    motionProfile: "comfort",
  };

  function makeRemoteRecord(updatedAt: string | null): UserPreferencesRecord {
    const prefs = cloneDefaultUserPreferences();
    return {
      updatedAt,
      preferences: {
        ...prefs,
        appearance: {
          ...prefs.appearance,
          themePreference: "dark",
          surfaceTheme: "dark-dimmed",
          accentPreset: "terracotta",
          uiSkinId: "linear",
        },
        reader: {
          ...prefs.reader,
          fontFamily: "serif",
          fontSize: "lg",
          paper: "sepia",
        },
      },
    };
  }

  test("never clobbers local overrides during offline cold start or unpersisted defaults", () => {
    const offlineResult = computeRemoteThemePrefPatch({
      isConnected: true,
      isOnline: false,
      remoteRecord: makeRemoteRecord("2026-12-07T12:00:00.000Z"),
      currentPrefs: basePrefs,
      lastAppliedUpdatedAt: null,
    });
    expect(offlineResult.shouldApply).toBe(false);
    expect(offlineResult.patch).toEqual({});
    expect(offlineResult.nextAppliedUpdatedAt).toBeNull();

    const defaultOnlyResult = computeRemoteThemePrefPatch({
      isConnected: true,
      isOnline: true,
      remoteRecord: makeRemoteRecord(null),
      currentPrefs: basePrefs,
      lastAppliedUpdatedAt: null,
    });
    expect(defaultOnlyResult.shouldApply).toBe(false);
    expect(defaultOnlyResult.patch).toEqual({});
  });

  test("preserves cold-start local overrides while syncing untouched remote fields and staying idempotent", () => {
    const localOverrides = new Set<ThemePrefKey>(["uiSkinId", "accent"]);
    const remote = makeRemoteRecord("2026-12-07T12:00:00.000Z");

    const firstSync = computeRemoteThemePrefPatch({
      isConnected: true,
      isOnline: true,
      remoteRecord: remote,
      currentPrefs: { ...basePrefs, uiSkinId: "rig", accent: "sage" },
      lastAppliedUpdatedAt: null,
      locallyOverriddenKeys: localOverrides,
    });
    expect(firstSync.shouldApply).toBe(true);
    expect(firstSync.nextAppliedUpdatedAt).toBe("2026-12-07T12:00:00.000Z");
    expect(firstSync.patch).toEqual({
      surface: "dark-dimmed",
      readerFont: "serif",
      fontSize: "lg",
      paper: "sepia",
    });

    // Re-running with the same remote updatedAt never reverts subsequent local changes
    const sameVersion = computeRemoteThemePrefPatch({
      isConnected: true,
      isOnline: true,
      remoteRecord: remote,
      currentPrefs: { ...basePrefs, surface: "light", uiSkinId: "rig" },
      lastAppliedUpdatedAt: firstSync.nextAppliedUpdatedAt,
      locallyOverriddenKeys: localOverrides,
    });
    expect(sameVersion.shouldApply).toBe(false);
    expect(sameVersion.patch).toEqual({});

    // A genuinely newer remote revision applies cleanly
    const newerSync = computeRemoteThemePrefPatch({
      isConnected: true,
      isOnline: true,
      remoteRecord: makeRemoteRecord("2026-12-07T12:05:00.000Z"),
      currentPrefs: { ...basePrefs, surface: "light", uiSkinId: "rig" },
      lastAppliedUpdatedAt: firstSync.nextAppliedUpdatedAt,
      locallyOverriddenKeys: localOverrides,
    });
    expect(newerSync.shouldApply).toBe(true);
    expect(newerSync.patch.uiSkinId).toBe("linear");
    expect(newerSync.patch.surface).toBe("dark-dimmed");
  });
});

describe("Tier 1 NativeInlineMarkdown token parsing & link safety", () => {
  test("parses rich inline constructs with nesting and preserves snake_case identifiers", () => {
    const nodes = parseNativeInlineMarkdown(
      "Check **bold *nested* span**, ~~old~~, ==mark==, `code_span`, [[Spec Doc|Spec]], #mobile/ui, ((blk_42)), [Inkade](https://inkade.app), snake_case_var [2]",
      { allowCitations: true },
    );

    expect(nodes.some((n) => n.kind === "bold" && n.children.some((c) => c.kind === "italic"))).toBe(
      true,
    );
    expect(nodes.some((n) => n.kind === "strike")).toBe(true);
    expect(nodes.some((n) => n.kind === "highlight")).toBe(true);
    expect(nodes.some((n) => n.kind === "code" && n.value === "code_span")).toBe(true);
    expect(
      nodes.some(
        (n) => n.kind === "wikilink" && n.parsed.target === "Spec Doc" && n.parsed.alias === "Spec",
      ),
    ).toBe(true);
    expect(nodes.some((n) => n.kind === "tag" && n.tag === "mobile/ui")).toBe(true);
    expect(nodes.some((n) => n.kind === "blockref" && n.refId === "blk_42")).toBe(true);
    expect(
      nodes.some((n) => n.kind === "link" && n.url === "https://inkade.app" && n.safe === true),
    ).toBe(true);
    expect(nodes.some((n) => n.kind === "citation" && n.index === 2)).toBe(true);
    expect(nodes.some((n) => n.kind === "text" && n.value.includes("snake_case_var"))).toBe(true);
  });

  test("rejects unsafe link schemes in both inline tokens and Tier 2 link router", () => {
    const unsafeLinks = [
      "javascript:alert(1)",
      "JAVASCRIPT:alert(1)",
      "vbscript:msgbox(1)",
      "data:text/html,%3Cscript%3Ealert(1)%3C/script%3E",
      "data:image/svg+xml,%3Csvg%20onload=alert(1)%3E",
      "//evil.example.com/phish",
    ];

    for (const url of unsafeLinks) {
      const inlineNodes = parseNativeInlineMarkdown(`[bad](${url})`);
      const linkNode = inlineNodes.find((n) => n.kind === "link");
      expect(linkNode).toBeDefined();
      if (linkNode?.kind === "link") {
        expect(linkNode.safe).toBe(false);
      }
      expect(classifyNativeMarkdownLink(url).kind).toBe("unsafe");
    }

    // Space-containing adversarial data URI produces zero clickable safe links
    const spacedDataNodes = parseNativeInlineMarkdown(
      "[bad](data:image/svg+xml,<svg onload=alert(1)>)",
    );
    expect(spacedDataNodes.some((n) => n.kind === "link" && n.safe)).toBe(false);
    expect(classifyNativeMarkdownLink("data:image/svg+xml,<svg onload=alert(1)>").kind).toBe(
      "unsafe",
    );

    expect(classifyNativeMarkdownLink("https://inkade.app/docs")).toEqual({
      kind: "external",
      url: "https://inkade.app/docs",
    });
    expect(classifyNativeMarkdownLink("inkade://doc/doc_123")).toEqual({
      kind: "external",
      url: "inkade://doc/doc_123",
    });
    expect(classifyNativeMarkdownLink("wikilink:Architecture%20Spec%7CArch")).toMatchObject({
      kind: "wikilink",
      target: "Architecture Spec",
      parsed: { target: "Architecture Spec", alias: "Arch" },
    });
    expect(classifyNativeMarkdownLink("blockref:blk_99")).toEqual({
      kind: "blockref",
      refId: "blk_99",
    });
  });
});

describe("Tier 2 NativeRichText fallback block parsing, styling & safe Bun adapters", () => {
  test("splits headings, callouts, blockquotes, fenced code, task/ordered/bullet lists, hr, and paragraphs", () => {
    const md = [
      "# Mobile Architecture",
      "",
      "Intro paragraph line 1",
      "continues on line 2 with [[Daily]].",
      "",
      "> [!TIP] Fast Capture",
      "> Tap the FAB to capture offline.",
      "",
      "> Simple quote",
      "",
      "```ts",
      "const [[ignoredInCode]] = 1;",
      "```",
      "",
      "- [x] Ship tokens",
      "- [ ] Wire screens",
      "- Plain bullet",
      "",
      "1. First step",
      "2. Second step",
      "",
      "---",
    ].join("\n");

    const blocks = splitMarkdownBlocks(md);
    expect(blocks.map((b) => b.kind)).toEqual([
      "heading",
      "paragraph",
      "blockquote",
      "blockquote",
      "code",
      "list",
      "list",
      "hr",
    ]);

    expect(blocks[0]).toEqual({ kind: "heading", level: 1, text: "Mobile Architecture" });
    expect(blocks[1]).toEqual({
      kind: "paragraph",
      text: "Intro paragraph line 1 continues on line 2 with [[Daily]].",
    });
    expect(blocks[2]).toEqual({
      kind: "blockquote",
      calloutKind: "tip",
      calloutTitle: "Fast Capture",
      text: "Tap the FAB to capture offline.",
    });
    expect(blocks[3]).toEqual({ kind: "blockquote", text: "Simple quote" });
    expect(blocks[4]).toEqual({
      kind: "code",
      language: "ts",
      code: "const [[ignoredInCode]] = 1;",
    });
    expect(blocks[5]).toEqual({
      kind: "list",
      ordered: false,
      items: [
        { text: "Ship tokens", checked: true },
        { text: "Wire screens", checked: false },
        { text: "Plain bullet", checked: null },
      ],
    });
    expect(blocks[6]).toEqual({
      kind: "list",
      ordered: true,
      items: [
        { text: "First step", checked: null, ordinal: 1 },
        { text: "Second step", checked: null, ordinal: 2 },
      ],
    });
    expect(blocks[7]).toEqual({ kind: "hr" });
  });

  test("preprocesses wikilinks/blockrefs outside code blocks and builds 16.5pt / 1.65 enriched style", () => {
    const source = "See [[Design Doc|Design]] and ((blk_1)) but keep `[[Raw]]`.\n```md\n[[InFence]]\n```";
    const processed = preprocessInkadeMarkdownForEnriched(source);
    expect(processed).toContain("[Design](wikilink:Design%20Doc%7CDesign)");
    expect(processed).toContain("[blk_1](blockref:blk_1)");
    expect(processed).toContain("`[[Raw]]`");
    expect(processed).toContain("[[InFence]]");

    const baseTheme = buildMobileTheme({
      preference: "light",
      paperMode: "sepia",
      fontSize: "base",
      readerFont: "serif",
    });
    const prose = resolveReaderProseMetrics(baseTheme);
    expect(prose.fontSize).toBe(16.5);
    expect(prose.lineHeight).toBe(Math.round(16.5 * 1.65));
    expect(prose.fontFamily).toBe("Georgia");

    const enrichedStyle = buildEnrichedMarkdownStyle(baseTheme, { usePaperPalette: true });
    expect(enrichedStyle.paragraph?.fontSize).toBe(16.5);
    expect(enrichedStyle.paragraph?.lineHeight).toBe(Math.round(16.5 * 1.65));
    expect(enrichedStyle.paragraph?.color).toBe(PAPER_SEPIA_LIGHT.foreground);
    expect(enrichedStyle.codeBlock?.backgroundColor).toBe(PAPER_SEPIA_LIGHT.code);
    expect(enrichedStyle.link?.color).toBe(baseTheme.colors.actionTint);
    expect(enrichedStyle.linkVariants?.["^wikilink:"]).toBeDefined();

    // Native modules degrade safely to null in Bun unit tests
    expect(resolveEnrichedMarkdownText()).toBeNull();
    expect(resolveReanimatedSwipeable()).toBeNull();
  });
});

describe("Mobile native i18n catalog completeness", () => {
  test("every MOBILE_NATIVE_I18N_KEYS entry resolves to non-empty zh-CN and en-US strings", () => {
    const keys = collectLeafStrings(MOBILE_NATIVE_I18N_KEYS);
    expect(keys.length).toBeGreaterThanOrEqual(110);

    for (const key of keys) {
      const zhVal = resolveNestedCatalogValue(zhCN, key);
      const enVal = resolveNestedCatalogValue(enUS, key);
      expect(typeof zhVal).toBe("string");
      expect(typeof enVal).toBe("string");
      expect((zhVal as string).trim().length).toBeGreaterThan(0);
      expect((enVal as string).trim().length).toBeGreaterThan(0);
    }
  });
});
