import {
  INKADE_BLOCK_REF_REGEX,
  INKADE_WIKILINK_REGEX,
  mapMarkdownOutsideCode,
  parseWikilinkInner,
} from "@inkade/core";
import {
  INLINE_TAG_BODY_PATTERN,
  INLINE_TAG_BOUNDARY_BEFORE_CHARS,
  MOBILE_READER_FONT_SIZES,
  MOBILE_READER_FONTS,
} from "@inkade/core/pure";
import type React from "react";
import type { EnrichedMarkdownTextProps, MarkdownStyle } from "react-native-enriched-markdown";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  resolveBlockquoteTextColor,
  resolveInlineMarkdownSpanPalette,
} from "./native-primitive-helpers.ts";

export type NativeEnrichedMarkdownComponent = React.ComponentType<EnrichedMarkdownTextProps>;

export interface ReaderProseMetrics {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly fontFamily?: string | undefined;
}

export interface ReaderProseMetricsOptions {
  readonly compact?: boolean | undefined;
  readonly platformOs?: string | undefined;
}

export interface BuildEnrichedMarkdownStyleOptions {
  readonly usePaperPalette?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly platformOs?: string | undefined;
}

function resolvePlatformMonoFont(platformOs?: string): string {
  return platformOs === "android" ? "monospace" : "Menlo";
}

function resolvePlatformSerifFont(platformOs?: string): string {
  return platformOs === "android" ? "serif" : "Georgia";
}

export function resolveReaderProseMetrics(
  theme: MobileTheme,
  options: ReaderProseMetricsOptions = {},
): ReaderProseMetrics {
  let fontSize: number = theme.typography.proseBody.fontSize;
  if (theme.fontSize === MOBILE_READER_FONT_SIZES.byKey.Sm) {
    fontSize = 15.5;
  } else if (theme.fontSize === MOBILE_READER_FONT_SIZES.byKey.Lg) {
    fontSize = 18.5;
  }

  if (options.compact) {
    fontSize = Math.max(15, fontSize - 1);
  }

  const lineHeightRatio = options.compact ? 1.52 : 1.65;
  const lineHeight = Math.round(fontSize * lineHeightRatio);
  let fontFamily: string | undefined;
  if (theme.readerFont === MOBILE_READER_FONTS.byKey.Serif) {
    fontFamily = resolvePlatformSerifFont(options.platformOs);
  } else if (theme.readerFont === MOBILE_READER_FONTS.byKey.Mono) {
    fontFamily = resolvePlatformMonoFont(options.platformOs);
  }

  return {
    fontSize,
    lineHeight,
    ...(fontFamily ? { fontFamily } : {}),
  };
}

// Skips existing markdown links `[label](url)` while matching Inkade `#tag` tokens outside links.
const LINK_OR_INLINE_TAG_RE = new RegExp(
  `\\[[^\\]\\n]+\\]\\([^)\\n]+\\)|(^|[${INLINE_TAG_BOUNDARY_BEFORE_CHARS}])#${INLINE_TAG_BODY_PATTERN}`,
  "gm",
);

/**
 * Converts Inkade `[[Target|Alias]]` wikilinks, `((refId))` block references, and `#tag` tokens
 * outside code spans into markdown links (`wikilink:` / `blockref:` / `tag:` schemes) so
 * `EnrichedMarkdownText` renders them as interactive links routed through `onLinkPress`.
 */
export function preprocessInkadeMarkdownForEnriched(markdown: string): string {
  if (!markdown.includes("[[") && !markdown.includes("((") && !markdown.includes("#")) {
    return markdown;
  }
  return mapMarkdownOutsideCode(markdown, (chunk) => {
    const withWikilinks = chunk.replace(INKADE_WIKILINK_REGEX, (full, rawInner: string) => {
      const parsed = parseWikilinkInner(rawInner);
      if (!parsed) return full;
      const label = (parsed.alias ?? parsed.target).replace(/[\[\]]/g, "\\$&");
      return `[${label}](wikilink:${encodeURIComponent(rawInner.trim())})`;
    });
    const withBlockRefs = withWikilinks.replace(INKADE_BLOCK_REF_REGEX, (full, rawRef: string) => {
      const refId = rawRef.trim();
      if (!refId) return full;
      return `[${refId}](blockref:${encodeURIComponent(refId)})`;
    });
    return withBlockRefs.replace(
      LINK_OR_INLINE_TAG_RE,
      (full, prefix: string | undefined, tag: string | undefined) => {
        if (!tag) return full;
        return `${prefix ?? ""}[#${tag}](tag:${encodeURIComponent(tag)})`;
      },
    );
  });
}

function buildHeadingStyles(
  prose: ReaderProseMetrics,
  compact: boolean,
  textColor: string,
  mutedColor: string,
  familyPatch: { readonly fontFamily?: string },
): Pick<MarkdownStyle, "h1" | "h2" | "h3" | "h4" | "h5" | "h6"> {
  return {
    h1: {
      fontSize: Math.round(prose.fontSize * (compact ? 1.4 : 1.58)),
      lineHeight: Math.round(prose.fontSize * (compact ? 1.82 : 2.05)),
      fontWeight: "700",
      color: textColor,
      marginTop: compact ? 14 : 22,
      marginBottom: compact ? 6 : 10,
      ...familyPatch,
    },
    h2: {
      fontSize: Math.round(prose.fontSize * (compact ? 1.24 : 1.34)),
      lineHeight: Math.round(prose.fontSize * (compact ? 1.64 : 1.8)),
      fontWeight: "700",
      color: textColor,
      marginTop: compact ? 12 : 20,
      marginBottom: compact ? 6 : 8,
      ...familyPatch,
    },
    h3: {
      fontSize: Math.round(prose.fontSize * (compact ? 1.12 : 1.16)),
      lineHeight: Math.round(prose.fontSize * (compact ? 1.48 : 1.58)),
      fontWeight: "600",
      color: textColor,
      marginTop: compact ? 10 : 16,
      marginBottom: compact ? 4 : 6,
      ...familyPatch,
    },
    h4: {
      fontSize: Math.round(prose.fontSize * 1.04),
      lineHeight: Math.round(prose.fontSize * 1.45),
      fontWeight: "600",
      color: textColor,
      marginTop: compact ? 8 : 14,
      marginBottom: compact ? 4 : 6,
      ...familyPatch,
    },
    h5: {
      fontSize: prose.fontSize,
      lineHeight: prose.lineHeight,
      fontWeight: "600",
      color: mutedColor,
      marginTop: compact ? 8 : 12,
      marginBottom: compact ? 3 : 4,
      ...familyPatch,
    },
    h6: {
      fontSize: Math.max(14, prose.fontSize - 1),
      lineHeight: Math.round(Math.max(14, prose.fontSize - 1) * 1.45),
      fontWeight: "600",
      color: mutedColor,
      marginTop: compact ? 6 : 10,
      marginBottom: compact ? 3 : 4,
      ...familyPatch,
    },
  };
}

function buildBlockAndTableStyles(args: {
  readonly theme: MobileTheme;
  readonly prose: ReaderProseMetrics;
  readonly compact: boolean;
  readonly textColor: string;
  readonly mutedColor: string;
  readonly blockquoteColor: string;
  readonly borderColor: string;
  readonly codeBg: string;
  readonly monoFont: string;
  readonly familyPatch: { readonly fontFamily?: string };
}): Pick<MarkdownStyle, "blockquote" | "list" | "codeBlock" | "thematicBreak" | "taskList" | "table"> {
  const { theme, prose, compact, textColor, mutedColor, blockquoteColor, borderColor, codeBg, monoFont, familyPatch } = args;
  const blockCodeFontSize = Math.max(13.5, prose.fontSize - 2);
  return {
    blockquote: {
      fontSize: prose.fontSize,
      lineHeight: prose.lineHeight,
      color: blockquoteColor,
      borderColor: "transparent",
      borderWidth: 0,
      gapWidth: 0,
      backgroundColor: theme.colors.muted,
      borderRadius: theme.radii.control,
      padding: compact ? 10 : 12,
      marginTop: compact ? 6 : 8,
      marginBottom: compact ? 8 : 12,
      ...familyPatch,
    },
    list: {
      fontSize: prose.fontSize,
      lineHeight: prose.lineHeight,
      color: textColor,
      bulletColor: mutedColor,
      markerColor: mutedColor,
      itemSpacing: compact ? 4 : 6,
      marginTop: compact ? 2 : 4,
      marginBottom: compact ? 8 : 12,
      ...familyPatch,
    },
    codeBlock: {
      fontFamily: monoFont,
      fontSize: blockCodeFontSize,
      lineHeight: Math.round(blockCodeFontSize * 1.5),
      color: theme.colors.codeForeground,
      backgroundColor: codeBg,
      borderColor,
      borderWidth: theme.borderWidth,
      borderRadius: theme.radii.control,
      padding: compact ? 10 : 12,
      marginTop: compact ? 6 : 8,
      marginBottom: compact ? 10 : 14,
    },
    thematicBreak: {
      color: borderColor,
      height: Math.max(1, theme.borderWidth),
      marginTop: compact ? 10 : 16,
      marginBottom: compact ? 10 : 16,
    },
    taskList: {
      checkedColor: theme.colors.actionTint,
      borderColor: theme.colors.mutedForeground,
      checkmarkColor: theme.colors.actionTintOnSolid,
      checkedTextColor: mutedColor,
      checkedStrikethrough: true,
      checkboxSize: 18,
      checkboxBorderRadius: Math.min(9, theme.radii.control),
    },
    table: {
      fontSize: Math.max(14, prose.fontSize - 1.5),
      lineHeight: 22,
      color: textColor,
      headerBackgroundColor: theme.colors.muted,
      headerTextColor: textColor,
      borderColor,
      borderWidth: theme.borderWidth,
      borderRadius: theme.radii.control,
      cellPaddingHorizontal: 10,
      cellPaddingVertical: 8,
      marginTop: compact ? 6 : 8,
      marginBottom: compact ? 10 : 14,
    },
  };
}

/**
 * Builds the `react-native-enriched-markdown` `MarkdownStyle` mapped directly from `MobileTheme`
 * using Inkade's 16.5pt / 1.65 prose ladder and surface/paper/accent palette.
 */
export function buildEnrichedMarkdownStyle(
  theme: MobileTheme,
  options: BuildEnrichedMarkdownStyleOptions = {},
): MarkdownStyle {
  const usePaper = options.usePaperPalette ?? true;
  const compact = Boolean(options.compact);
  const textColor = usePaper ? theme.colors.paper.foreground : theme.colors.foreground;
  const mutedColor = usePaper ? theme.colors.paper.mutedForeground : theme.colors.mutedForeground;
  const blockquoteColor = resolveBlockquoteTextColor(theme, usePaper);
  const inlinePalette = resolveInlineMarkdownSpanPalette(theme);
  const borderColor = usePaper ? theme.colors.paper.border : theme.colors.borderOverlay;
  const codeBg = usePaper ? theme.colors.paper.code : theme.colors.code;
  const prose = resolveReaderProseMetrics(theme, { compact, platformOs: options.platformOs });
  const monoFont = resolvePlatformMonoFont(options.platformOs);
  const codeFontSize = Math.max(13.5, prose.fontSize - 1.5);
  const familyPatch = prose.fontFamily ? { fontFamily: prose.fontFamily } : {};

  return {
    paragraph: {
      fontSize: prose.fontSize,
      lineHeight: prose.lineHeight,
      color: textColor,
      marginTop: 0,
      marginBottom: compact ? 8 : 12,
      ...familyPatch,
    },
    ...buildHeadingStyles(prose, compact, textColor, mutedColor, familyPatch),
    ...buildBlockAndTableStyles({
      theme,
      prose,
      compact,
      textColor,
      mutedColor,
      blockquoteColor,
      borderColor,
      codeBg,
      monoFont,
      familyPatch,
    }),
    code: {
      fontFamily: monoFont,
      fontSize: codeFontSize,
      color: theme.colors.codeForeground,
      backgroundColor: inlinePalette.codeBackgroundColor ?? "transparent",
      borderColor: "transparent",
    },
    link: { color: theme.colors.actionTint, underline: true },
    linkVariants: {
      "^wikilink:": { color: inlinePalette.wikilinkColor, underline: true },
      "^blockref:": { color: inlinePalette.blockrefColor, underline: false },
      "^tag:": { color: inlinePalette.tagColor, underline: false },
    },
    strong: { color: textColor },
    em: { color: textColor },
    highlight: { color: textColor, backgroundColor: theme.colors.highlights.amber.bg },
  };
}

let cachedEnrichedComponent: NativeEnrichedMarkdownComponent | null | undefined;

function isNonReactNativeRuntime(): boolean {
  return typeof (globalThis as { readonly Bun?: unknown }).Bun !== "undefined";
}

/**
 * Safely resolves `react-native-enriched-markdown`'s `EnrichedMarkdownText` component at runtime.
 * Returns `null` in Bun unit tests or if the native Fabric module is unavailable so `NativeRichText`
 * degrades seamlessly to its pure-RN block renderer.
 */
export function resolveEnrichedMarkdownText(): NativeEnrichedMarkdownComponent | null {
  if (cachedEnrichedComponent !== undefined) {
    return cachedEnrichedComponent;
  }
  if (isNonReactNativeRuntime()) {
    cachedEnrichedComponent = null;
    return null;
  }
  try {
    // Literal synchronous require() keeps Metro bundling compatible while preventing Bun parse errors.
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const mod = require("react-native-enriched-markdown") as {
      readonly EnrichedMarkdownText?: NativeEnrichedMarkdownComponent;
    };
    if (typeof mod?.EnrichedMarkdownText === "function") {
      cachedEnrichedComponent = mod.EnrichedMarkdownText;
      return cachedEnrichedComponent;
    }
  } catch {
    // Native module unavailable in test or non-Fabric runtime; fall back cleanly.
  }
  cachedEnrichedComponent = null;
  return null;
}
