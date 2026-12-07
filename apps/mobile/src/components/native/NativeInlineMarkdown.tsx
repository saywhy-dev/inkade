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

export type NativeInlineMarkdownVariant = "prose" | "row" | "secondary" | "caption";

export interface NativeInlineMarkdownProps {
  readonly text: string;
  readonly variant?: NativeInlineMarkdownVariant | undefined;
  readonly color?: string | undefined;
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
  readonly theme: MobileTheme;
  readonly codeFontSize: number;
  readonly monoFont: string;
  readonly onOpenWikilink?: ((target: string, parsed: ParsedWikilink) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onOpenBlockRef?: ((refId: string) => void) | undefined;
  readonly onPressCitation?: ((index: number) => void) | undefined;
}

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
            style={{ backgroundColor: ctx.theme.colors.highlights.amber.bg }}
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
              backgroundColor: ctx.theme.colors.code,
              color: ctx.theme.colors.codeForeground,
            }}
          >
            {` ${node.value} `}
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
                color: ctx.theme.colors.subtleText,
                backgroundColor: ctx.theme.colors.subtle,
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
                color: ctx.theme.colors.subtleText,
                backgroundColor: ctx.theme.colors.subtle,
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
                color: ctx.theme.colors.info,
                backgroundColor: ctx.theme.colors.infoSubtle,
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
            style={[styles.link, { color: ctx.theme.colors.primary }]}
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
            style={[styles.citation, { color: ctx.theme.colors.info }]}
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
    theme,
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
          color: color ?? theme.colors.foreground,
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
    fontWeight: "500",
    textDecorationLine: "underline",
  },
  tag: {
    fontWeight: "500",
  },
  blockref: {
    fontWeight: "500",
  },
  link: {
    textDecorationLine: "underline",
  },
  citation: {
    fontWeight: "600",
  },
});
