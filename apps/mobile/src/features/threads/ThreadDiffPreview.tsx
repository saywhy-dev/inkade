import { computeRevisionDiff, type InlineTokenDiff } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React, { useMemo } from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  buildUnifiedDiffLines,
  buildUnifiedDiffLinesFromTokens,
  type ThreadDiffLine,
} from "./threads-helpers.ts";

export interface ThreadDiffPreviewProps {
  readonly lines?: readonly ThreadDiffLine[] | undefined;
  readonly tokens?: readonly InlineTokenDiff[] | undefined;
  readonly oldText?: string | undefined;
  readonly newText?: string | undefined;
  readonly additions: number;
  readonly deletions: number;
  readonly title?: string | undefined;
}

const MONO_FONT = Platform.select({
  ios: "Menlo",
  android: "monospace",
  default: "monospace",
});

function ThreadDiffLineRow({
  line,
  deleteRowBg,
  insertRowBg,
}: {
  readonly line: ThreadDiffLine;
  readonly deleteRowBg: string;
  readonly insertRowBg: string;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  let rowBg = "transparent";
  let prefixColor = theme.colors.mutedForeground;
  const textColor =
    line.kind === "context" ? theme.colors.mutedForeground : theme.colors.foreground;

  if (line.kind === "delete") {
    rowBg = deleteRowBg;
    prefixColor = theme.colors.destructive;
  } else if (line.kind === "insert") {
    rowBg = insertRowBg;
    prefixColor = theme.colors.success;
  }

  return (
    <View style={[styles.diffRow, { backgroundColor: rowBg }]}>
      <View style={styles.gutterCol}>
        <Text
          selectable={false}
          style={[styles.prefixText, { fontFamily: MONO_FONT, color: prefixColor }]}
        >
          {line.prefix}
        </Text>
      </View>
      <Text
        selectable
        maxFontSizeMultiplier={1.3}
        style={[styles.lineText, { fontFamily: MONO_FONT, color: textColor, fontWeight: "400" }]}
      >
        {line.text.length > 0 ? line.text : " "}
      </Text>
    </View>
  );
}

/**
 * Native line-by-line unified diff preview powered by `@inkade/core`'s `computeRevisionDiff`,
 * with soft-wrapping monospace code rows beside a fixed 20dp `-` / `+` / ` ` gutter column.
 */
export function ThreadDiffPreview({
  lines,
  tokens,
  oldText,
  newText,
  additions,
  deletions,
  title,
}: ThreadDiffPreviewProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  const resolved = useMemo(() => {
    if (lines && lines.length > 0) return { lines, additions, deletions };
    if (oldText !== undefined && newText !== undefined) {
      const diff = computeRevisionDiff(oldText, newText, { context: 1_000_000 });
      return {
        lines: buildUnifiedDiffLines(oldText, newText),
        additions: additions || diff.additions,
        deletions: deletions || diff.deletions,
      };
    }
    if (tokens && tokens.length > 0) {
      return { lines: buildUnifiedDiffLinesFromTokens(tokens), additions, deletions };
    }
    return { lines: [] as readonly ThreadDiffLine[], additions, deletions };
  }, [additions, deletions, lines, newText, oldText, tokens]);

  if (resolved.lines.length === 0) return null;

  const containerRadius = theme.radii.pill === 0 ? 0 : 14;
  const deleteRowBg = theme.isDark ? "rgba(248, 113, 113, 0.12)" : "rgba(220, 38, 38, 0.075)";
  const insertRowBg = theme.isDark ? "rgba(52, 211, 153, 0.12)" : "rgba(5, 150, 105, 0.085)";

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
          accessibilityLabel={t("sync.mergeDiffStats", {
            additions: resolved.additions,
            deletions: resolved.deletions,
          })}
        >
          <Text
            maxFontSizeMultiplier={1.2}
            style={[styles.statsText, theme.typography.tabularNums, { color: theme.colors.success }]}
          >
            {`+${resolved.additions}`}
          </Text>
          <Text
            maxFontSizeMultiplier={1.2}
            style={[styles.statsText, theme.typography.tabularNums, { color: theme.colors.destructive }]}
          >
            {`-${resolved.deletions}`}
          </Text>
        </View>
      </View>

      <View style={styles.linesColumn}>
        {resolved.lines.map((line, index) => (
          <ThreadDiffLineRow
            key={`dl-${index}-${line.kind}`}
            line={line}
            deleteRowBg={deleteRowBg}
            insertRowBg={insertRowBg}
          />
        ))}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { overflow: "hidden", flexShrink: 0 },
  header: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: StyleSheet.hairlineWidth,
    gap: 8,
  },
  headerTitle: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  statsGroup: { flexDirection: "row", alignItems: "center", gap: 8 },
  statsText: { fontSize: 13, lineHeight: 17, fontWeight: "600" },
  linesColumn: { paddingTop: 6, paddingBottom: 14 },
  diffRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingLeft: 6,
    paddingRight: 10,
    paddingVertical: 3,
    gap: 4,
  },
  gutterCol: { width: 20, flexShrink: 0, alignItems: "center" },
  prefixText: { fontSize: 12.5, lineHeight: 19, fontWeight: "600", textAlign: "center" },
  lineText: { flex: 1, flexShrink: 1, fontSize: 12.5, lineHeight: 19 },
});
