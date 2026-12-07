import {
  INKADE_BLOCK_REF_REGEX,
  INKADE_WIKILINK_REGEX,
  mapMarkdownOutsideCode,
  parseWikilinkInner,
} from "@inkade/core";
import type React from "react";
import type { EnrichedMarkdownTextProps, MarkdownStyle } from "react-native-enriched-markdown";
import type { MobileTheme } from "../../theme/tokens.ts";

export type NativeEnrichedMarkdownComponent = React.ComponentType<EnrichedMarkdownTextProps>;

export interface ReaderProseMetrics {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly fontFamily?: string | undefined;
}

export function resolveReaderProseMetrics(theme: MobileTheme): ReaderProseMetrics {
  let fontSize: number = theme.typography.proseBody.fontSize;
  if (theme.fontSize === "sm") {
    fontSize = 15.5;
  } else if (theme.fontSize === "lg") {
    fontSize = 18.5;
  }

  const lineHeight = Math.round(fontSize * 1.65);
  let fontFamily: string | undefined;
  if (theme.readerFont === "serif") {
    fontFamily = "Georgia";
  } else if (theme.readerFont === "mono") {
    fontFamily = "Menlo";
  }

  return {
    fontSize,
    lineHeight,
    ...(fontFamily ? { fontFamily } : {}),
  };
}

/**
 * Converts Inkade `[[Target|Alias]]` wikilinks and `((refId))` block references outside code spans
 * into markdown links (`wikilink:` / `blockref:` schemes) so `EnrichedMarkdownText` renders them
 * as interactive links routed through `onLinkPress`.
 */
export function preprocessInkadeMarkdownForEnriched(markdown: string): string {
  if (!markdown.includes("[[") && !markdown.includes("((")) {
    return markdown;
  }
  return mapMarkdownOutsideCode(markdown, (chunk) => {
    const withWikilinks = chunk.replace(INKADE_WIKILINK_REGEX, (full, rawInner: string) => {
      const parsed = parseWikilinkInner(rawInner);
      if (!parsed) return full;
      const label = (parsed.alias ?? parsed.target).replace(/[\[\]]/g, "\\$&");
      return `[${label}](wikilink:${encodeURIComponent(rawInner.trim())})`;
    });
    return withWikilinks.replace(INKADE_BLOCK_REF_REGEX, (full, rawRef: string) => {
      const refId = rawRef.trim();
      if (!refId) return full;
      return `[${refId}](blockref:${encodeURIComponent(refId)})`;
    });
  });
}

/**
 * Builds the `react-native-enriched-markdown` `MarkdownStyle` mapped directly from `MobileTheme`
 * using Inkade's 16.5pt / 1.65 prose ladder and surface/paper/accent palette.
 */
export function buildEnrichedMarkdownStyle(
  theme: MobileTheme,
  options: { readonly usePaperPalette?: boolean | undefined } = {},
): MarkdownStyle {
  const usePaper = options.usePaperPalette ?? true;
  const textColor = usePaper ? theme.colors.paper.foreground : theme.colors.foreground;
  const mutedColor = usePaper ? theme.colors.paper.mutedForeground : theme.colors.mutedForeground;
  const borderColor = usePaper ? theme.colors.paper.border : theme.colors.border;
  const codeBg = usePaper ? theme.colors.paper.code : theme.colors.code;
  const prose = resolveReaderProseMetrics(theme);
  const codeFontSize = Math.max(13.5, prose.fontSize - 1.5);
  const blockCodeFontSize = Math.max(13.5, prose.fontSize - 2);
  const familyPatch = prose.fontFamily ? { fontFamily: prose.fontFamily } : {};

  return {
    paragraph: {
      fontSize: prose.fontSize,
      lineHeight: prose.lineHeight,
      color: textColor,
      marginTop: 0,
      marginBottom: 12,
      ...familyPatch,
    },
    h1: {
      fontSize: Math.round(prose.fontSize * 1.58),
      lineHeight: Math.round(prose.fontSize * 2.05),
      fontWeight: "700",
      color: textColor,
      marginTop: 22,
      marginBottom: 10,
      ...familyPatch,
    },
    h2: {
      fontSize: Math.round(prose.fontSize * 1.34),
      lineHeight: Math.round(prose.fontSize * 1.8),
      fontWeight: "700",
      color: textColor,
      marginTop: 20,
      marginBottom: 8,
      ...familyPatch,
    },
    h3: {
      fontSize: Math.round(prose.fontSize * 1.16),
      lineHeight: Math.round(prose.fontSize * 1.58),
      fontWeight: "600",
      color: textColor,
      marginTop: 16,
      marginBottom: 6,
      ...familyPatch,
    },
    h4: {
      fontSize: Math.round(prose.fontSize * 1.04),
      lineHeight: Math.round(prose.fontSize * 1.45),
      fontWeight: "600",
      color: textColor,
      marginTop: 14,
      marginBottom: 6,
      ...familyPatch,
    },
    h5: {
      fontSize: prose.fontSize,
      lineHeight: prose.lineHeight,
      fontWeight: "600",
      color: mutedColor,
      marginTop: 12,
      marginBottom: 4,
      ...familyPatch,
    },
    h6: {
      fontSize: Math.max(14, prose.fontSize - 1),
      lineHeight: Math.round(Math.max(14, prose.fontSize - 1) * 1.45),
      fontWeight: "600",
      color: mutedColor,
      marginTop: 10,
      marginBottom: 4,
      ...familyPatch,
    },
    blockquote: {
      fontSize: prose.fontSize,
      lineHeight: prose.lineHeight,
      color: mutedColor,
      borderColor: theme.colors.primary,
      borderWidth: 3,
      gapWidth: 12,
      backgroundColor: theme.colors.muted,
      borderRadius: theme.radii.control,
      padding: 12,
      marginTop: 8,
      marginBottom: 12,
      ...familyPatch,
    },
    list: {
      fontSize: prose.fontSize,
      lineHeight: prose.lineHeight,
      color: textColor,
      bulletColor: mutedColor,
      markerColor: mutedColor,
      itemSpacing: 6,
      marginTop: 4,
      marginBottom: 12,
      ...familyPatch,
    },
    code: {
      fontSize: codeFontSize,
      color: theme.colors.codeForeground,
      backgroundColor: codeBg,
      borderColor,
    },
    codeBlock: {
      fontSize: blockCodeFontSize,
      lineHeight: Math.round(blockCodeFontSize * 1.5),
      color: theme.colors.codeForeground,
      backgroundColor: codeBg,
      borderColor,
      borderWidth: theme.borderWidth,
      borderRadius: theme.radii.control,
      padding: 12,
      marginTop: 8,
      marginBottom: 14,
    },
    link: {
      color: theme.colors.primary,
      underline: true,
    },
    linkVariants: {
      "^wikilink:": {
        color: theme.colors.subtleText,
        backgroundColor: theme.colors.subtle,
        underline: false,
      },
      "^blockref:": {
        color: theme.colors.info,
        backgroundColor: theme.colors.infoSubtle,
        underline: false,
      },
    },
    strong: {
      color: textColor,
    },
    em: {
      color: textColor,
    },
    highlight: {
      color: textColor,
      backgroundColor: theme.colors.highlights.amber.bg,
    },
    thematicBreak: {
      color: borderColor,
      height: Math.max(1, theme.borderWidth),
      marginTop: 16,
      marginBottom: 16,
    },
    taskList: {
      checkedColor: theme.colors.primary,
      borderColor: theme.colors.input,
      checkmarkColor: theme.colors.onPrimary,
      checkedTextColor: mutedColor,
      checkedStrikethrough: true,
      checkboxSize: 18,
      checkboxBorderRadius: Math.min(5, theme.radii.control),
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
      marginTop: 8,
      marginBottom: 14,
    },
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
