import type { ParsedWikilink } from "@inkade/core";
import React, { useMemo } from "react";
import {
  Linking,
  Platform,
  StyleSheet,
  Text,
  type StyleProp,
  type TextStyle,
} from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  parseNativeInlineMarkdown,
  type NativeInlineNode,
} from "./markdown-blocks.ts";
import {
  resolveInlineMarkdownSpanPalette,
  type InlineMarkdownSpanPalette,
} from "./native-primitive-helpers.ts";

export type NativeInlineMarkdownVariant = "prose" | "row" | "secondary" | "caption";

export interface NativeInlineMarkdownProps {
  readonly text: string;
  readonly variant?: NativeInlineMarkdownVariant | undefined;
  readonly color?: string | undefined;
  readonly muted?: boolean | undefined;
  readonly numberOfLines?: number | undefined;
  readonly selectable?: boolean | undefined;
  readonly allowCitations?: boolean | undefined;
  readonly style?: StyleProp<TextStyle> | undefined;
  readonly onOpenWikilink?: ((target: string, parsed: ParsedWikilink) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onOpenBlockRef?: ((refId: string) => void) | undefined;
  readonly onPressCitation?: ((index: number) => void) | undefined;
  readonly testID?: string | undefined;
}

interface InlineVariantSpec {
  readonly fontSize: number;
  readonly lineHeight: number;
  readonly maxFontSizeMultiplier: number;
}

function resolveVariantSpec(
  theme: MobileTheme,
  variant: NativeInlineMarkdownVariant,
): InlineVariantSpec {
  switch (variant) {
    case "row":
      return theme.typography.rowTitle;
    case "secondary":
      return theme.typography.bodySecondary;
    case "caption":
      return theme.typography.caption;
    default:
      return theme.typography.proseBody;
  }
}

interface RenderNodeContext {
  readonly palette: InlineMarkdownSpanPalette;
  readonly codeFontSize: number;
  readonly monoFont: string;
  readonly onOpenWikilink?: ((target: string, parsed: ParsedWikilink) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onOpenBlockRef?: ((refId: string) => void) | undefined;
  readonly onPressCitation?: ((index: number) => void) | undefined;
}

const HAIR_SPACE = "\u2009";

function renderInlineNodes(
  nodes: readonly NativeInlineNode[],
  ctx: RenderNodeContext,
  keyPrefix: string,
): React.ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${keyPrefix}-${index}`;
    switch (node.kind) {
      case "text":
        return <React.Fragment key={key}>{node.value}</React.Fragment>;

      case "bold":
        return (
          <Text key={key} style={styles.bold}>
            {renderInlineNodes(node.children, ctx, key)}
          </Text>
        );

      case "italic":
        return (
          <Text key={key} style={styles.italic}>
            {renderInlineNodes(node.children, ctx, key)}
          </Text>
        );

      case "strike":
        return (
          <Text key={key} style={styles.strike}>
            {renderInlineNodes(node.children, ctx, key)}
          </Text>
        );

      case "highlight":
        return (
          <Text
            key={key}
            style={
              ctx.palette.highlightBackgroundColor
                ? { backgroundColor: ctx.palette.highlightBackgroundColor }
                : { color: ctx.palette.baseColor }
            }
          >
            {renderInlineNodes(node.children, ctx, key)}
          </Text>
        );

      case "code":
        return (
          <Text
            key={key}
            style={{
              fontFamily: ctx.monoFont,
              fontSize: ctx.codeFontSize,
              color: ctx.palette.codeColor,
              ...(ctx.palette.codeBackgroundColor
                ? { backgroundColor: ctx.palette.codeBackgroundColor }
                : {}),
            }}
          >
            {`${HAIR_SPACE}${node.value}${HAIR_SPACE}`}
          </Text>
        );

      case "wikilink": {
        const label = node.parsed.alias ?? node.parsed.target;
        return (
          <Text
            key={key}
            accessibilityRole="link"
            onPress={
              ctx.onOpenWikilink
                ? () => ctx.onOpenWikilink?.(node.parsed.target, node.parsed)
                : undefined
            }
            style={[
              styles.wikilink,
              {
                color: ctx.palette.wikilinkColor,
                ...(ctx.palette.wikilinkUnderline
                  ? { textDecorationLine: "underline" as const }
                  : {}),
              },
            ]}
          >
            {label}
          </Text>
        );
      }

      case "tag":
        return (
          <Text
            key={key}
            accessibilityRole={ctx.onClickTag ? "button" : undefined}
            onPress={ctx.onClickTag ? () => ctx.onClickTag?.(node.tag) : undefined}
            style={[
              styles.tag,
              {
                color: ctx.palette.tagColor,
              },
            ]}
          >
            {`#${node.tag}`}
          </Text>
        );

      case "blockref":
        return (
          <Text
            key={key}
            accessibilityRole={ctx.onOpenBlockRef ? "link" : undefined}
            onPress={ctx.onOpenBlockRef ? () => ctx.onOpenBlockRef?.(node.refId) : undefined}
            style={[
              styles.blockref,
              {
                color: ctx.palette.blockrefColor,
              },
            ]}
          >
            {`((${node.refId}))`}
          </Text>
        );

      case "link": {
        if (!node.safe) {
          return <React.Fragment key={key}>{node.label || node.url}</React.Fragment>;
        }
        const handleOpenLink = () => {
          if (ctx.onOpenLink) {
            ctx.onOpenLink(node.url);
            return;
          }
          void Linking.openURL(node.url).catch(() => {
            /* Best-effort external URL open on native */
          });
        };
        return (
          <Text
            key={key}
            accessibilityRole="link"
            onPress={handleOpenLink}
            style={[
              ctx.palette.linkUnderline ? styles.link : undefined,
              { color: ctx.palette.linkColor },
            ]}
          >
            {node.label || node.url}
          </Text>
        );
      }

      case "citation":
        return (
          <Text
            key={key}
            accessibilityRole={ctx.onPressCitation ? "button" : undefined}
            onPress={ctx.onPressCitation ? () => ctx.onPressCitation?.(node.index) : undefined}
            style={[styles.citation, { color: ctx.palette.citationColor }]}
          >
            {`[${node.index}]`}
          </Text>
        );
    }
  });
}

/**
 * Tier 1 Rich Text: zero-WebView pure React Native `<Text>` inline markdown renderer
 * powered by `@inkade/core`'s `tokenizeInlineMarkdown`.
 */
export function NativeInlineMarkdown({
  text,
  variant = "prose",
  color,
  muted = false,
  numberOfLines,
  selectable = false,
  allowCitations = true,
  style,
  onOpenWikilink,
  onClickTag,
  onOpenLink,
  onOpenBlockRef,
  onPressCitation,
  testID,
}: NativeInlineMarkdownProps): React.ReactElement {
  const { theme } = useMobileTheme();
  const spec = resolveVariantSpec(theme, variant);
  const palette = resolveInlineMarkdownSpanPalette(theme, {
    muted,
    baseColor: color,
  });
  const nodes = useMemo(
    () => parseNativeInlineMarkdown(text, { allowCitations }),
    [allowCitations, text],
  );
  const monoFont = Platform.select({
    ios: "Menlo",
    android: "monospace",
    default: "monospace",
  });

  const ctx: RenderNodeContext = {
    palette,
    codeFontSize: Math.max(13, spec.fontSize - 1.5),
    monoFont,
    onOpenWikilink,
    onClickTag,
    onOpenLink,
    onOpenBlockRef,
    onPressCitation,
  };

  return (
    <Text
      testID={testID}
      numberOfLines={numberOfLines}
      selectable={selectable}
      maxFontSizeMultiplier={spec.maxFontSizeMultiplier}
      style={[
        {
          fontSize: spec.fontSize,
          lineHeight: spec.lineHeight,
          color: palette.baseColor,
        },
        style,
      ]}
    >
      {renderInlineNodes(nodes, ctx, "n")}
    </Text>
  );
}

const styles = StyleSheet.create({
  bold: {
    fontWeight: "700",
  },
  italic: {
    fontStyle: "italic",
  },
  strike: {
    textDecorationLine: "line-through",
    opacity: 0.72,
  },
  wikilink: {
    fontWeight: "600",
  },
  tag: {
    fontWeight: "600",
  },
  blockref: {
    fontWeight: "600",
  },
  link: {
    textDecorationLine: "underline",
  },
  citation: {
    fontWeight: "600",
  },
});
