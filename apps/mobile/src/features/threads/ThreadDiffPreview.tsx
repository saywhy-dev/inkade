import type { InlineTokenDiff } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useMemo } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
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
 * Native line-by-line unified diff preview with soft-wrapping monospace code rows
 * beside a fixed 22dp `-` / `+` / ` ` gutter column so 100% of every changed line
 * stays visible before approving (never hard-clipping trailing syntax).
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

  const containerRadius = theme.radii.pill === 0 ? 0 : 14;
  const deleteRowBg = theme.isDark
    ? "rgba(248, 113, 113, 0.12)"
    : "rgba(220, 38, 38, 0.075)";
  const insertRowBg = theme.isDark
    ? "rgba(52, 211, 153, 0.12)"
    : "rgba(5, 150, 105, 0.085)";

  return (
    <View
      testID="thread-diff-preview"
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.subtleSurface,
          borderRadius: containerRadius,
          borderWidth: StyleSheet.hairlineWidth,
          borderColor: theme.colors.surfaceRim,
        },
      ]}
    >
      <View style={[styles.header, { borderBottomColor: theme.colors.hairline }]}>
        <Text style={[styles.headerTitle, { color: theme.colors.foreground }]}>
          {title ?? t("mobile.threads.diffReview")}
        </Text>
        <View
          style={styles.statsGroup}
          accessibilityLabel={t("sync.mergeDiffStats", { additions, deletions })}
        >
          <Text
            maxFontSizeMultiplier={1.2}
            style={[
              styles.statsText,
              theme.typography.tabularNums,
              { color: theme.colors.success },
            ]}
          >
            {`+${additions}`}
          </Text>
          <Text
            maxFontSizeMultiplier={1.2}
            style={[
              styles.statsText,
              theme.typography.tabularNums,
              { color: theme.colors.destructive },
            ]}
          >
            {`-${deletions}`}
          </Text>
        </View>
      </View>

      <View style={styles.linesColumn}>
        {resolvedLines.map((line, index) => {
          let rowBg = "transparent";
          let gutterBorderColor = "transparent";
          let prefixColor = theme.colors.mutedForeground;
          const textColor =
            line.kind === "context"
              ? theme.colors.mutedForeground
              : theme.colors.foreground;

          if (line.kind === "delete") {
            rowBg = deleteRowBg;
            gutterBorderColor = theme.colors.destructive;
            prefixColor = theme.colors.destructive;
          } else if (line.kind === "insert") {
            rowBg = insertRowBg;
            gutterBorderColor = theme.colors.success;
            prefixColor = theme.colors.success;
          }

          return (
            <View
              key={`dl-${index}-${line.kind}`}
              style={[
                styles.diffRow,
                {
                  backgroundColor: rowBg,
                  borderLeftColor: gutterBorderColor,
                },
              ]}
            >
              <View style={styles.gutterCol}>
                <Text
                  selectable={false}
                  style={[
                    styles.prefixText,
                    { fontFamily: monoFont, color: prefixColor },
                  ]}
                >
                  {line.prefix}
                </Text>
              </View>
              <Text
                selectable
                maxFontSizeMultiplier={1.3}
                style={[
                  styles.lineText,
                  {
                    fontFamily: monoFont,
                    color: textColor,
                    fontWeight: "400",
                  },
                ]}
              >
                {line.text.length > 0 ? line.text : " "}
              </Text>
            </View>
          );
        })}
      </View>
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
  statsGroup: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  statsText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
  },
  linesColumn: {
    paddingVertical: 6,
  },
  diffRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    borderLeftWidth: 2.5,
    paddingLeft: 4,
    paddingRight: 10,
    paddingVertical: 3,
    gap: 4,
  },
  gutterCol: {
    width: 20,
    flexShrink: 0,
    alignItems: "center",
  },
  prefixText: {
    fontSize: 12.5,
    lineHeight: 19,
    fontWeight: "600",
    textAlign: "center",
  },
  lineText: {
    flex: 1,
    flexShrink: 1,
    fontSize: 12.5,
    lineHeight: 19,
  },
});
