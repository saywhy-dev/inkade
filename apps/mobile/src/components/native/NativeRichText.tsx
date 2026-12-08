import type { ParsedWikilink } from "@inkade/core";
import React, { useCallback, useMemo } from "react";
import { Linking, Platform, StyleSheet, View, type StyleProp, type ViewStyle } from "react-native";
import type { TaskListItemPressEvent } from "react-native-enriched-markdown";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  buildEnrichedMarkdownStyle,
  preprocessInkadeMarkdownForEnriched,
  resolveEnrichedMarkdownText,
} from "./enriched-markdown-adapter.ts";
import { classifyNativeMarkdownLink, splitMarkdownBlocks } from "./markdown-blocks.ts";
import { renderFallbackMarkdownBlock } from "./NativeRichTextFallbackBlock.tsx";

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
          md4cFlags={{ highlight: true, admonitions: true, strikethrough: true }}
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
        renderFallbackMarkdownBlock(block, idx, theme, usePaperPalette, compact, selectable, {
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
  fallbackRoot: { gap: 10 },
  fallbackRootCompact: { gap: 6 },
});
