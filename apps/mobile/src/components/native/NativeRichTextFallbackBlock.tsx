import type { ParsedWikilink } from "@inkade/core";
import React from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import type { MobileTheme } from "../../theme/tokens.ts";
import { resolveReaderProseMetrics, type ReaderProseMetrics } from "./enriched-markdown-adapter.ts";
import type { NativeMarkdownBlock } from "./markdown-blocks.ts";
import { resolveBlockquoteTextColor } from "./native-primitive-helpers.ts";
import { NativeInlineMarkdown } from "./NativeInlineMarkdown.tsx";

export interface FallbackInlineCallbacks {
  readonly onOpenWikilink?: ((target: string, parsed?: ParsedWikilink) => void) | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
  readonly onOpenLink?: ((url: string) => void) | undefined;
  readonly onOpenBlockRef?: ((refId: string) => void) | undefined;
}

function resolveHeadingTypography(
  level: 1 | 2 | 3 | 4 | 5 | 6,
  baseFontSize: number,
): { readonly fontSize: number; readonly lineHeight: number; readonly fontWeight: "600" | "700" } {
  switch (level) {
    case 1:
      return { fontSize: Math.round(baseFontSize * 1.58), lineHeight: Math.round(baseFontSize * 2.05), fontWeight: "700" };
    case 2:
      return { fontSize: Math.round(baseFontSize * 1.34), lineHeight: Math.round(baseFontSize * 1.8), fontWeight: "700" };
    case 3:
      return { fontSize: Math.round(baseFontSize * 1.16), lineHeight: Math.round(baseFontSize * 1.58), fontWeight: "600" };
    case 4:
      return { fontSize: Math.round(baseFontSize * 1.04), lineHeight: Math.round(baseFontSize * 1.45), fontWeight: "600" };
    default:
      return { fontSize: baseFontSize, lineHeight: Math.round(baseFontSize * 1.5), fontWeight: "600" };
  }
}

const MONO_FONT = Platform.select({ ios: "Menlo", android: "monospace", default: "monospace" });

function FallbackListBlock({
  block,
  keyPrefix,
  theme,
  prose,
  textColor,
  mutedColor,
  selectable,
  callbacks,
}: {
  readonly block: Extract<NativeMarkdownBlock, { readonly kind: "list" }>;
  readonly keyPrefix: string;
  readonly theme: MobileTheme;
  readonly prose: ReaderProseMetrics;
  readonly textColor: string;
  readonly mutedColor: string;
  readonly selectable: boolean;
  readonly callbacks: FallbackInlineCallbacks;
}): React.ReactElement {
  return (
    <View style={styles.listBlock}>
      {block.items.map((item, itemIdx) => {
        let marker = "•";
        if (item.checked === true) marker = "☑";
        else if (item.checked === false) marker = "☐";
        else if (block.ordered) marker = `${item.ordinal ?? itemIdx + 1}.`;

        return (
          <View key={`${keyPrefix}-${itemIdx}`} style={styles.listRow}>
            <Text
              style={[
                styles.listMarker,
                {
                  color: item.checked === true ? theme.colors.actionTint : mutedColor,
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
                  { fontSize: prose.fontSize, lineHeight: prose.lineHeight },
                  item.checked === true ? styles.checkedText : undefined,
                ]}
              />
            </View>
          </View>
        );
      })}
    </View>
  );
}

function FallbackBlockquoteBlock({
  block,
  theme,
  prose,
  blockquoteTextColor,
  selectable,
  callbacks,
}: {
  readonly block: Extract<NativeMarkdownBlock, { readonly kind: "blockquote" }>;
  readonly theme: MobileTheme;
  readonly prose: ReaderProseMetrics;
  readonly blockquoteTextColor: string;
  readonly selectable: boolean;
  readonly callbacks: FallbackInlineCallbacks;
}): React.ReactElement {
  return (
    <View
      style={[
        styles.blockquote,
        {
          backgroundColor: theme.colors.muted,
          borderColor: theme.colors.surfaceRim,
          borderWidth: StyleSheet.hairlineWidth,
          borderRadius: theme.radii.control,
        },
      ]}
    >
      {block.calloutTitle ? (
        <Text maxFontSizeMultiplier={1.3} style={[styles.calloutTitle, { color: theme.colors.actionTint }]}>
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
        style={{ fontSize: prose.fontSize, lineHeight: prose.lineHeight }}
      />
    </View>
  );
}

function FallbackCodeBlock({
  block,
  theme,
  prose,
  codeBg,
  borderColor,
  mutedColor,
  selectable,
}: {
  readonly block: Extract<NativeMarkdownBlock, { readonly kind: "code" }>;
  readonly theme: MobileTheme;
  readonly prose: ReaderProseMetrics;
  readonly codeBg: string;
  readonly borderColor: string;
  readonly mutedColor: string;
  readonly selectable: boolean;
}): React.ReactElement {
  return (
    <View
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
        <Text maxFontSizeMultiplier={1.2} style={[styles.codeLang, { color: mutedColor }]}>
          {block.language}
        </Text>
      ) : null}
      <ScrollView horizontal showsHorizontalScrollIndicator={false}>
        <Text
          selectable={selectable}
          maxFontSizeMultiplier={1.35}
          style={{
            fontFamily: MONO_FONT,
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
}

export function renderFallbackMarkdownBlock(
  block: NativeMarkdownBlock,
  index: number,
  theme: MobileTheme,
  usePaperPalette: boolean,
  compact: boolean,
  selectable: boolean,
  callbacks: FallbackInlineCallbacks,
): React.ReactElement {
  const key = `blk-${index}`;
  const textColor = usePaperPalette ? theme.colors.paper.foreground : theme.colors.foreground;
  const mutedColor = usePaperPalette ? theme.colors.paper.mutedForeground : theme.colors.mutedForeground;
  const blockquoteTextColor = resolveBlockquoteTextColor(theme, usePaperPalette);
  const borderColor = usePaperPalette ? theme.colors.paper.border : theme.colors.borderOverlay;
  const codeBg = usePaperPalette ? theme.colors.paper.code : theme.colors.code;
  const prose = resolveReaderProseMetrics(theme, { compact, platformOs: Platform.OS });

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
            style={{ fontSize: spec.fontSize, lineHeight: spec.lineHeight, fontWeight: spec.fontWeight }}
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
            style={{ fontSize: prose.fontSize, lineHeight: prose.lineHeight }}
          />
        </View>
      );
    case "blockquote":
      return (
        <FallbackBlockquoteBlock
          key={key}
          block={block}
          theme={theme}
          prose={prose}
          blockquoteTextColor={blockquoteTextColor}
          selectable={selectable}
          callbacks={callbacks}
        />
      );
    case "code":
      return (
        <FallbackCodeBlock
          key={key}
          block={block}
          theme={theme}
          prose={prose}
          codeBg={codeBg}
          borderColor={borderColor}
          mutedColor={mutedColor}
          selectable={selectable}
        />
      );
    case "list":
      return (
        <FallbackListBlock
          key={key}
          block={block}
          keyPrefix={key}
          theme={theme}
          prose={prose}
          textColor={textColor}
          mutedColor={mutedColor}
          selectable={selectable}
          callbacks={callbacks}
        />
      );
    case "hr":
      return (
        <View
          key={key}
          style={[styles.hr, { backgroundColor: borderColor, height: Math.max(1, theme.borderWidth) }]}
        />
      );
  }
}

const styles = StyleSheet.create({
  headingBlock: { marginTop: 8 },
  headingBlockCompact: { marginTop: 4 },
  paragraphBlock: {},
  blockquote: {
    position: "relative",
    overflow: "hidden",
    paddingHorizontal: 14,
    paddingVertical: 10,
    gap: 4,
  },
  calloutTitle: { fontSize: 14, lineHeight: 19, fontWeight: "700" },
  codeBlock: { padding: 12, gap: 6 },
  codeLang: { fontSize: 13, lineHeight: 17, fontWeight: "600", textTransform: "uppercase" },
  listBlock: { gap: 6 },
  listRow: { flexDirection: "row", alignItems: "flex-start", gap: 8 },
  listMarker: { minWidth: 20, fontWeight: "600" },
  listItemBody: { flex: 1 },
  checkedText: { textDecorationLine: "line-through", opacity: 0.72 },
  hr: { width: "100%", marginVertical: 6 },
});
