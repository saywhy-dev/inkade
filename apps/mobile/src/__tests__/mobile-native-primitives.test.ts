import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import React from "react";
import {
  CANONICAL_ACCENT_PALETTES,
  CANONICAL_PAPER_SEPIA,
  CANONICAL_SURFACE_PALETTES,
  cloneDefaultUserPreferences,
  MOBILE_TYPOGRAPHY_SCALE,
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
import { MOBILE_KV_KEYS, MOBILE_THEME_PREF_KV_KEYS } from "../storage/keys.ts";
import { readKvString, removeKvKey, writeKvString } from "../storage/kv.ts";
import { useMobileWriteAccess } from "../lib/useMobileWriteAccess.ts";
import { useAppStore } from "../store/app-store.ts";
import { createOfflineFallbackWhoami } from "../store/whoami-cache.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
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

describe("Mobile native theme tokens, typography ladder & locked Inkade Native parity", () => {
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
    expect(iosTheme.spacing.sectionGap).toBe(28);
    expect(iosTheme.spacing.rowMinHeight).toBe(56);
    expect(iosTheme.spacing.cardRowMinHeight).toBe(72);
    expect(iosTheme.spacing.touchTarget).toBe(44);
    expect(androidTheme.spacing.touchTarget).toBe(48);
  });

  test("locks one Inkade Native radius, spacing, and four-domain surface grammar across all four surfaces", () => {
    const expectedRadii = { control: 10, card: 14, group: 16, sheet: 24, pill: 999 };
    for (const preference of ["light", "light-dimmed", "dark", "dark-dimmed"] as const) {
      const theme = buildMobileTheme({ preference, accentPreset: "indigo" });
      expect(theme.radii).toEqual(expectedRadii);
      expect(theme.spacing.screenX).toBe(18);
      expect(theme.spacing.sectionGap).toBe(28);
      expect(theme.spacing.rowMinHeight).toBeGreaterThanOrEqual(56);
      expect(theme.colors.canvas.length).toBeGreaterThan(0);
      expect(theme.colors.groupedCanvas.length).toBeGreaterThan(0);
      expect(theme.colors.trough).toBe(theme.colors.subtleSurface);
      expect(theme.colors.elevated).toBe(theme.colors.elevatedSurface);
      expect(theme.colors.glass).toBe(theme.colors.glassTint);
      expect(Object.hasOwn(theme, "uiSkinId")).toBe(false);
      expect(Object.hasOwn(theme, "skin")).toBe(false);
    }
    expect(buildMobileTheme({ preference: "light", platformOs: "ios" }).spacing.touchTarget).toBe(44);
    expect(buildMobileTheme({ preference: "light", platformOs: "android" }).spacing.touchTarget).toBe(48);
  });

  test("removes mobile skin KV storage and ignores any legacy ui-skin value", () => {
    const legacyKey = "inkade:mobile:ui-skin";
    try {
      writeKvString(legacyKey, "linear");
      const prefs = readAllThemePrefs();
      expect(Object.hasOwn(prefs, "uiSkinId")).toBe(false);
      expect(Object.hasOwn(MOBILE_KV_KEYS, "uiSkin")).toBe(false);
      const themeKvKeys: readonly string[] = MOBILE_THEME_PREF_KV_KEYS;
      expect(themeKvKeys).not.toContain(legacyKey);
      expect(readKvString(legacyKey)).toBe("linear");
      expect(prefs.surface).toBeDefined();
      expect(prefs.accent).toBeDefined();
    } finally {
      removeKvKey(legacyKey);
    }
  });
});

describe("useMobilePreferencesSync pure reconciliation", () => {
  const basePrefs: ThemePrefsState = {
    surface: "system",
    accent: "mono",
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

  test("preserves cold-start local overrides and device-local appearance while syncing reader fields", () => {
    const localOverrides = new Set<ThemePrefKey>(["accent", "paper"]);
    const remote = makeRemoteRecord("2026-12-07T12:00:00.000Z");

    const firstSync = computeRemoteThemePrefPatch({
      isConnected: true,
      isOnline: true,
      remoteRecord: remote,
      currentPrefs: { ...basePrefs, accent: "sage", paper: "default" },
      lastAppliedUpdatedAt: null,
      locallyOverriddenKeys: localOverrides,
    });
    expect(firstSync.shouldApply).toBe(true);
    expect(firstSync.nextAppliedUpdatedAt).toBe("2026-12-07T12:00:00.000Z");
    expect(firstSync.patch).toEqual({
      readerFont: "serif",
      fontSize: "lg",
    });
    expect(Object.hasOwn(firstSync.patch, "uiSkinId")).toBe(false);

    // Re-running with the same remote updatedAt never reverts subsequent local changes
    const sameVersion = computeRemoteThemePrefPatch({
      isConnected: true,
      isOnline: true,
      remoteRecord: remote,
      currentPrefs: { ...basePrefs, surface: "light" },
      lastAppliedUpdatedAt: firstSync.nextAppliedUpdatedAt,
      locallyOverriddenKeys: localOverrides,
    });
    expect(sameVersion.shouldApply).toBe(false);
    expect(sameVersion.patch).toEqual({});

    // A genuinely newer remote revision applies synced reader fields without touching device appearance
    const newerSync = computeRemoteThemePrefPatch({
      isConnected: true,
      isOnline: true,
      remoteRecord: makeRemoteRecord("2026-12-07T12:05:00.000Z"),
      currentPrefs: { ...basePrefs, surface: "light" },
      lastAppliedUpdatedAt: firstSync.nextAppliedUpdatedAt,
      locallyOverriddenKeys: localOverrides,
    });
    expect(newerSync.shouldApply).toBe(true);
    expect(Object.hasOwn(newerSync.patch, "uiSkinId")).toBe(false);
    expect(newerSync.patch.surface).toBeUndefined();
    expect(newerSync.patch.paper).toBe("sepia");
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

describe("V2.3 22-primitive barrel completeness & interactive rendering", () => {
  let primitives: typeof import("../components/native/index.ts");
  let activeScreen: RenderedMobileScreen | null = null;

  beforeAll(async () => {
    await ensureRnModuleMocks();
    primitives = await import("../components/native/index.ts");
  });

  afterEach(async () => {
    if (activeScreen) {
      await activeScreen.unmount();
      activeScreen = null;
    }
  });

  test("exports and renders Header, SectionHeader, Badge, EmptyState, SearchInput, Chip, FilterBar, SegmentedControl, TaskCheckbox, RichText, GlassSurface, and Sheets", async () => {
    const {
      ConfirmActionSheet,
      MobileBadge,
      MobileBottomSheet,
      MobileChip,
      MobileEmptyState,
      MobileFilterBar,
      MobileHeader,
      MobileSearchInput,
      MobileSectionHeader,
      MobileSegmentedControl,
      MobileTaskCheckbox,
      NativeGlassSurface,
      NativeInlineMarkdown,
      NativeRichText,
    } = primitives;

    expect(typeof MobileBottomSheet).toBe("function");
    expect(typeof ConfirmActionSheet).toBe("function");

    let segment = "a";
    let checked = false;
    let searchValue = "";
    const screen = await renderMobileScreen(
      React.createElement(
        NativeGlassSurface,
        { testID: "glass-surface" },
        React.createElement(MobileHeader, { testID: "hdr", variant: "root", title: "Overview" }),
        React.createElement(MobileSectionHeader, { testID: "sec-hdr", title: "Section" }),
        React.createElement(MobileBadge, { testID: "badge", label: "New", tone: "accent" }),
        React.createElement(MobileSearchInput, {
          testID: "search-input",
          value: searchValue,
          onChangeText: (next: string) => {
            searchValue = next;
          },
          placeholder: "Search items",
        }),
        React.createElement(MobileFilterBar, {
          testID: "filter-bar",
          selectedKey: "all",
          allKey: "all",
          options: [
            { key: "all", label: "All", testID: "chip-all" },
            { key: "open", label: "Open", testID: "chip-open" },
          ],
          onSelect: () => undefined,
        }),
        React.createElement(MobileChip, {
          testID: "standalone-chip",
          label: "Standalone",
          selected: true,
          onPress: () => undefined,
        }),
        React.createElement(MobileSegmentedControl, {
          testID: "seg-ctrl",
          value: segment,
          options: [
            { value: "a", label: "Alpha", testID: "seg-a" },
            { value: "b", label: "Beta", testID: "seg-b" },
          ],
          onChange: (next: string) => {
            segment = next;
          },
        }),
        React.createElement(MobileTaskCheckbox, {
          testID: "task-chk",
          checked,
          accessibilityLabel: "Toggle item",
          onPress: () => {
            checked = !checked;
          },
        }),
        React.createElement(NativeInlineMarkdown, { text: "Inline **bold** check" }),
        React.createElement(NativeRichText, { markdown: "# Heading" }),
        React.createElement(MobileEmptyState, { testID: "empty-state", title: "Nothing yet" }),
      ),
    );
    activeScreen = screen;

    expect(screen.getByTestId("glass-surface")).toBeTruthy();
    expect(screen.getByTestId("hdr").textContent).toContain("Overview");
    expect(screen.getByTestId("sec-hdr").textContent).toContain("Section");
    expect(screen.getByTestId("badge").textContent).toContain("New");
    expect(screen.getByTestId("search-input")).toBeTruthy();
    expect(screen.getByTestId("filter-bar")).toBeTruthy();
    expect(screen.getByTestId("chip-all").getAttribute("aria-selected")).toBe("true");
    expect(screen.getByTestId("seg-ctrl")).toBeTruthy();
    await screen.press(screen.getByTestId("seg-b"));
    expect(segment).toBe("b");
    await screen.press(screen.getByTestId("task-chk"));
    expect(checked).toBe(true);
    expect(screen.getByText("Heading")).toBeTruthy();
    expect(screen.getByTestId("empty-state").textContent).toContain("Nothing yet");
  });

  test("useMobileWriteAccess hook reflects sessionExpired and read-only scope reactively", async () => {
    const { MobileBadge } = await import("../components/native/index.ts");
    const Probe = () => {
      const access = useMobileWriteAccess({ entityType: "document" });
      return React.createElement(MobileBadge, {
        testID: "write-access-probe",
        label: access.canWrite ? "rw" : access.sessionExpired ? "expired" : "ro",
        tone: access.canWrite ? "accent" : "warning",
      });
    };

    const baseWhoami = createOfflineFallbackWhoami("token");
    useAppStore.getState().setConnectionReady({
      baseUrl: "https://notes.example.com",
      authMode: "token",
      token: "tok_probe",
      whoami: {
        ...baseWhoami,
        scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
        effectiveSummary: {
          permission: "write",
          allowedSpaceIds: "*",
          includeDescendants: true,
          tagAllowlist: null,
          allowedEntityTypes: null,
          allowedTrustTiers: null,
          denyHardDelete: true,
        },
      },
    });
    const screen = await renderMobileScreen(React.createElement(Probe));
    activeScreen = screen;
    expect(screen.getByTestId("write-access-probe").textContent).toBe("rw");

    await React.act(async () => {
      useAppStore.getState().setSessionExpired(true, "Session expired");
      await Promise.resolve();
    });
    expect(screen.getByTestId("write-access-probe").textContent).toBe("expired");
    useAppStore.getState().clearConnection();
  });
});
