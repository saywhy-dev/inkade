import type { ParsedWikilink } from "@inkade/core";
import React, { useCallback, useMemo } from "react";
import {
  Linking,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import type { TaskListItemPressEvent } from "react-native-enriched-markdown";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  buildEnrichedMarkdownStyle,
  preprocessInkadeMarkdownForEnriched,
  resolveEnrichedMarkdownText,
  resolveReaderProseMetrics,
} from "./enriched-markdown-adapter.ts";
import {
  classifyNativeMarkdownLink,
  splitMarkdownBlocks,
  type NativeMarkdownBlock,
} from "./markdown-blocks.ts";
import { resolveBlockquoteTextColor } from "./native-primitive-helpers.ts";
import { NativeInlineMarkdown } from "./NativeInlineMarkdown.tsx";

export interface NativeRichTextProps {
  readonly markdown: string;
  readonly usePaperPalette?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly selectable?: boolean | undefined;
  readonly flavor?: "github" | "commonmark" | undefined;
  readonly forceFallback?: boolean | undefined;
  readonly onOpenWikilink?: ((target: string, parsed?: ParsedWikilink) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onOpenBlockRef?: ((refId: string) => void) | undefined;
  readonly onTaskListItemPress?: ((event: TaskListItemPressEvent) => void) | undefined;
  readonly style?: StyleProp<ViewStyle> | undefined;
  readonly testID?: string | undefined;
}

function resolveHeadingTypography(
  level: 1 | 2 | 3 | 4 | 5 | 6,
  baseFontSize: number,
): { readonly fontSize: number; readonly lineHeight: number; readonly fontWeight: "600" | "700" } {
  switch (level) {
    case 1:
      return {
        fontSize: Math.round(baseFontSize * 1.58),
        lineHeight: Math.round(baseFontSize * 2.05),
        fontWeight: "700",
      };
    case 2:
      return {
        fontSize: Math.round(baseFontSize * 1.34),
        lineHeight: Math.round(baseFontSize * 1.8),
        fontWeight: "700",
      };
    case 3:
      return {
        fontSize: Math.round(baseFontSize * 1.16),
        lineHeight: Math.round(baseFontSize * 1.58),
        fontWeight: "600",
      };
    case 4:
      return {
        fontSize: Math.round(baseFontSize * 1.04),
        lineHeight: Math.round(baseFontSize * 1.45),
        fontWeight: "600",
      };
    default:
      return {
        fontSize: baseFontSize,
        lineHeight: Math.round(baseFontSize * 1.5),
        fontWeight: "600",
      };
  }
}

function renderFallbackBlock(
  block: NativeMarkdownBlock,
  index: number,
  theme: MobileTheme,
  usePaperPalette: boolean,
  compact: boolean,
  selectable: boolean,
  callbacks: {
    readonly onOpenWikilink?: ((target: string, parsed?: ParsedWikilink) => void) | undefined;
    readonly onClickTag?: ((tag: string) => void) | undefined;
    readonly onOpenLink?: ((url: string) => void) | undefined;
    readonly onOpenBlockRef?: ((refId: string) => void) | undefined;
  },
): React.ReactElement {
  const key = `blk-${index}`;
  const textColor = usePaperPalette ? theme.colors.paper.foreground : theme.colors.foreground;
  const mutedColor = usePaperPalette
    ? theme.colors.paper.mutedForeground
    : theme.colors.mutedForeground;
  const blockquoteTextColor = resolveBlockquoteTextColor(theme, usePaperPalette);
  const borderColor = usePaperPalette ? theme.colors.paper.border : theme.colors.borderOverlay;
  const codeBg = usePaperPalette ? theme.colors.paper.code : theme.colors.code;
  const prose = resolveReaderProseMetrics(theme, { compact, platformOs: Platform.OS });
  const monoFont = Platform.select({
    ios: "Menlo",
    android: "monospace",
    default: "monospace",
  });

  switch (block.kind) {
    case "heading": {
      const spec = resolveHeadingTypography(block.level, prose.fontSize);
      return (
        <View key={key} style={compact ? styles.headingBlockCompact : styles.headingBlock}>
          <NativeInlineMarkdown
            text={block.text}
            color={textColor}
            selectable={selectable}
            onOpenWikilink={callbacks.onOpenWikilink}
            onClickTag={callbacks.onClickTag}
            onOpenLink={callbacks.onOpenLink}
            onOpenBlockRef={callbacks.onOpenBlockRef}
            style={{
              fontSize: spec.fontSize,
              lineHeight: spec.lineHeight,
              fontWeight: spec.fontWeight,
            }}
          />
        </View>
      );
    }

    case "paragraph":
      return (
        <View key={key} style={styles.paragraphBlock}>
          <NativeInlineMarkdown
            text={block.text}
            color={textColor}
            selectable={selectable}
            onOpenWikilink={callbacks.onOpenWikilink}
            onClickTag={callbacks.onClickTag}
            onOpenLink={callbacks.onOpenLink}
            onOpenBlockRef={callbacks.onOpenBlockRef}
            style={{
              fontSize: prose.fontSize,
              lineHeight: prose.lineHeight,
            }}
          />
        </View>
      );

    case "blockquote":
      return (
        <View
          key={key}
          style={[
            styles.blockquote,
            {
              backgroundColor: theme.colors.muted,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <View
            pointerEvents="none"
            style={[
              styles.blockquoteAccentBar,
              { backgroundColor: theme.colors.primary },
            ]}
          />
          {block.calloutTitle ? (
            <Text
              maxFontSizeMultiplier={1.3}
              style={[styles.calloutTitle, { color: theme.colors.primary }]}
            >
              {block.calloutTitle}
            </Text>
          ) : null}
          <NativeInlineMarkdown
            text={block.text}
            color={blockquoteTextColor}
            selectable={selectable}
            onOpenWikilink={callbacks.onOpenWikilink}
            onClickTag={callbacks.onClickTag}
            onOpenLink={callbacks.onOpenLink}
            onOpenBlockRef={callbacks.onOpenBlockRef}
            style={{
              fontSize: prose.fontSize,
              lineHeight: prose.lineHeight,
            }}
          />
        </View>
      );

    case "code":
      return (
        <View
          key={key}
          style={[
            styles.codeBlock,
            {
              backgroundColor: codeBg,
              borderColor,
              borderWidth: theme.borderWidth,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          {block.language ? (
            <Text
              maxFontSizeMultiplier={1.2}
              style={[styles.codeLang, { color: mutedColor }]}
            >
              {block.language}
            </Text>
          ) : null}
          <ScrollView horizontal showsHorizontalScrollIndicator={false}>
            <Text
              selectable={selectable}
              maxFontSizeMultiplier={1.35}
              style={{
                fontFamily: monoFont,
                fontSize: Math.max(13.5, prose.fontSize - 2),
                lineHeight: Math.round(Math.max(13.5, prose.fontSize - 2) * 1.5),
                color: theme.colors.codeForeground,
              }}
            >
              {block.code}
            </Text>
          </ScrollView>
        </View>
      );

    case "list":
      return (
        <View key={key} style={styles.listBlock}>
          {block.items.map((item, itemIdx) => {
            let marker = "•";
            if (item.checked === true) {
              marker = "☑";
            } else if (item.checked === false) {
              marker = "☐";
            } else if (block.ordered) {
              marker = `${item.ordinal ?? itemIdx + 1}.`;
            }

            return (
              <View key={`${key}-${itemIdx}`} style={styles.listRow}>
                <Text
                  style={[
                    styles.listMarker,
                    {
                      color: item.checked === true ? theme.colors.primary : mutedColor,
                      fontSize: prose.fontSize,
                      lineHeight: prose.lineHeight,
                    },
                  ]}
                >
                  {marker}
                </Text>
                <View style={styles.listItemBody}>
                  <NativeInlineMarkdown
                    text={item.text}
                    color={item.checked === true ? mutedColor : textColor}
                    muted={item.checked === true}
                    selectable={selectable}
                    onOpenWikilink={callbacks.onOpenWikilink}
                    onClickTag={callbacks.onClickTag}
                    onOpenLink={callbacks.onOpenLink}
                    onOpenBlockRef={callbacks.onOpenBlockRef}
                    style={[
                      {
                        fontSize: prose.fontSize,
                        lineHeight: prose.lineHeight,
                      },
                      item.checked === true ? styles.checkedText : undefined,
                    ]}
                  />
                </View>
              </View>
            );
          })}
        </View>
      );

    case "hr":
      return (
        <View
          key={key}
          style={[
            styles.hr,
            {
              backgroundColor: borderColor,
              height: Math.max(1, theme.borderWidth),
            },
          ]}
        />
      );
  }
}

/**
 * Tier 2 Rich Text: wraps `react-native-enriched-markdown`'s native `EnrichedMarkdownText`
 * with Inkade's 16.5pt / 1.65 prose styling and safe link routing, seamlessly falling back
 * to pure React Native blocks (`splitMarkdownBlocks` + `NativeInlineMarkdown`) in Bun tests
 * or whenever the native Fabric view is unavailable.
 */
export function NativeRichText({
  markdown,
  usePaperPalette = true,
  compact = false,
  selectable = true,
  flavor = "github",
  forceFallback = false,
  onOpenWikilink,
  onClickTag,
  onOpenLink,
  onOpenBlockRef,
  onTaskListItemPress,
  style,
  testID,
}: NativeRichTextProps): React.ReactElement {
  const { theme } = useMobileTheme();

  const handleNativeLinkPress = useCallback(
    (rawUrl: string) => {
      const target = classifyNativeMarkdownLink(rawUrl);
      switch (target.kind) {
        case "wikilink":
          onOpenWikilink?.(target.target, target.parsed);
          return;
        case "blockref":
          onOpenBlockRef?.(target.refId);
          return;
        case "tag":
          onClickTag?.(target.tag);
          return;
        case "external":
          if (onOpenLink) {
            onOpenLink(target.url);
            return;
          }
          void Linking.openURL(target.url).catch(() => {
            /* Best-effort external link opening */
          });
          return;
        case "unsafe":
          return;
      }
    },
    [onClickTag, onOpenBlockRef, onOpenLink, onOpenWikilink],
  );

  const EnrichedComponent = forceFallback ? null : resolveEnrichedMarkdownText();
  const markdownStyle = useMemo(
    () =>
      buildEnrichedMarkdownStyle(theme, {
        usePaperPalette,
        compact,
        platformOs: Platform.OS,
      }),
    [compact, theme, usePaperPalette],
  );
  const processedMarkdown = useMemo(
    () => (EnrichedComponent ? preprocessInkadeMarkdownForEnriched(markdown) : ""),
    [EnrichedComponent, markdown],
  );
  const fallbackBlocks = useMemo(
    () => (EnrichedComponent ? [] : splitMarkdownBlocks(markdown)),
    [EnrichedComponent, markdown],
  );

  if (EnrichedComponent) {
    return (
      <View testID={testID} style={style}>
        <EnrichedComponent
          markdown={processedMarkdown}
          markdownStyle={markdownStyle}
          flavor={flavor}
          selectable={selectable}
          allowFontScaling
          maxFontSizeMultiplier={theme.typography.proseBody.maxFontSizeMultiplier}
          md4cFlags={{
            highlight: true,
            admonitions: true,
            strikethrough: true,
          }}
          onLinkPress={(event) => handleNativeLinkPress(event.url)}
          {...(onTaskListItemPress ? { onTaskListItemPress } : {})}
        />
      </View>
    );
  }

  return (
    <View
      testID={testID}
      style={[compact ? styles.fallbackRootCompact : styles.fallbackRoot, style]}
    >
      {fallbackBlocks.map((block, idx) =>
        renderFallbackBlock(block, idx, theme, usePaperPalette, compact, selectable, {
          onOpenWikilink,
          onClickTag,
          onOpenLink,
          onOpenBlockRef,
        }),
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  fallbackRoot: {
    gap: 10,
  },
  fallbackRootCompact: {
    gap: 6,
  },
  headingBlock: {
    marginTop: 8,
  },
  headingBlockCompact: {
    marginTop: 4,
  },
  paragraphBlock: {},
  blockquote: {
    position: "relative",
    overflow: "hidden",
    paddingLeft: 18,
    paddingRight: 12,
    paddingVertical: 10,
    gap: 4,
  },
  blockquoteAccentBar: {
    position: "absolute",
    left: 6,
    top: 8,
    bottom: 8,
    width: 3.5,
    borderRadius: 2,
  },
  calloutTitle: {
    fontSize: 14,
    lineHeight: 19,
    fontWeight: "700",
  },
  codeBlock: {
    padding: 12,
    gap: 6,
  },
  codeLang: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
    textTransform: "uppercase",
  },
  listBlock: {
    gap: 6,
  },
  listRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: 8,
  },
  listMarker: {
    minWidth: 20,
    fontWeight: "600",
  },
  listItemBody: {
    flex: 1,
  },
  checkedText: {
    textDecorationLine: "line-through",
    opacity: 0.72,
  },
  hr: {
    width: "100%",
    marginVertical: 6,
  },
});
