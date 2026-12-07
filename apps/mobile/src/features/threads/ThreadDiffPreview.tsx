import type { InlineTokenDiff } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useMemo } from "react";
import { Platform, ScrollView, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  buildUnifiedDiffLinesFromTokens,
  type ThreadDiffLine,
} from "./threads-helpers.ts";

export interface ThreadDiffPreviewProps {
  readonly lines?: readonly ThreadDiffLine[] | undefined;
  readonly tokens?: readonly InlineTokenDiff[] | undefined;
  readonly additions: number;
  readonly deletions: number;
  readonly title?: string | undefined;
}

/**
 * Native line-by-line unified diff preview inside a horizontally scrollable monospace code box
 * with tinted `-` deletion, `+` addition, and ` ` context strips (never gluing inline words).
 */
export function ThreadDiffPreview({
  lines,
  tokens,
  additions,
  deletions,
  title,
}: ThreadDiffPreviewProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  const resolvedLines = useMemo(() => {
    if (lines && lines.length > 0) return lines;
    if (tokens && tokens.length > 0) return buildUnifiedDiffLinesFromTokens(tokens);
    return [];
  }, [lines, tokens]);

  if (resolvedLines.length === 0) {
    return null;
  }

  const monoFont = Platform.select({
    ios: "Menlo",
    android: "monospace",
    default: "monospace",
  });

  return (
    <View
      testID="thread-diff-preview"
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.code,
          borderColor: theme.colors.border,
          borderWidth: theme.borderWidth,
          borderRadius: theme.radii.control,
        },
      ]}
    >
      <View style={[styles.header, { borderBottomColor: theme.colors.border }]}>
        <Text style={[styles.headerTitle, { color: theme.colors.foreground }]}>
          {title ?? t("mobile.threads.diffReview")}
        </Text>
        <Text style={[styles.statsText, { color: theme.colors.mutedForeground }]}>
          {t("sync.mergeDiffStats", { additions, deletions })}
        </Text>
      </View>

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        contentContainerStyle={styles.scrollContent}
      >
        <View style={styles.linesColumn}>
          {resolvedLines.map((line, index) => {
            let rowBg = "transparent";
            let prefixColor = theme.colors.mutedForeground;
            let textColor = theme.colors.codeForeground;

            if (line.kind === "delete") {
              rowBg = theme.colors.destructiveSubtle;
              prefixColor = theme.colors.destructive;
              textColor = theme.colors.destructive;
            } else if (line.kind === "insert") {
              rowBg = theme.colors.successSubtle;
              prefixColor = theme.colors.success;
              textColor = theme.colors.success;
            }

            return (
              <View
                key={`dl-${index}-${line.kind}`}
                style={[styles.diffRow, { backgroundColor: rowBg }]}
              >
                <Text
                  selectable={false}
                  style={[
                    styles.prefixText,
                    { fontFamily: monoFont, color: prefixColor },
                  ]}
                >
                  {line.prefix}
                </Text>
                <Text
                  selectable
                  maxFontSizeMultiplier={1.3}
                  style={[
                    styles.lineText,
                    {
                      fontFamily: monoFont,
                      color: textColor,
                      fontWeight: line.kind === "context" ? "400" : "600",
                    },
                  ]}
                >
                  {line.text.length > 0 ? line.text : " "}
                </Text>
              </View>
            );
          })}
        </View>
      </ScrollView>
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    overflow: "hidden",
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  headerTitle: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
  statsText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
  },
  scrollContent: {
    minWidth: "100%",
    paddingVertical: 6,
  },
  linesColumn: {
    minWidth: "100%",
  },
  diffRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingHorizontal: 10,
    paddingVertical: 2.5,
    gap: 8,
  },
  prefixText: {
    width: 12,
    fontSize: 13,
    lineHeight: 20,
    fontWeight: "700",
    textAlign: "center",
  },
  lineText: {
    fontSize: 13,
    lineHeight: 20,
  },
});
