import type { InlineTokenDiff } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { Platform, StyleSheet, Text, View } from "react-native";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";

export interface ThreadDiffPreviewProps {
  readonly tokens: readonly InlineTokenDiff[];
  readonly additions: number;
  readonly deletions: number;
  readonly title?: string | undefined;
}

/**
 * Native color-coded diff preview rendering `@inkade/core` `computeLineAwareDiffTokens`
 * with semantic green insertions and red strikethrough deletions.
 */
export function ThreadDiffPreview({
  tokens,
  additions,
  deletions,
  title,
}: ThreadDiffPreviewProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (tokens.length === 0) {
    return null;
  }

  const monoFont = Platform.select({
    ios: "Menlo",
    android: "monospace",
    default: "monospace",
  });

  return (
    <View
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

      <Text
        selectable
        maxFontSizeMultiplier={1.35}
        style={[
          styles.diffBody,
          {
            fontFamily: monoFont,
            color: theme.colors.codeForeground,
          },
        ]}
      >
        {tokens.map((tok, index) => {
          const key = `dt-${index}`;
          if (tok.kind === "insert") {
            return (
              <Text
                key={key}
                style={{
                  backgroundColor: theme.colors.successSubtle,
                  color: theme.colors.success,
                  fontWeight: "600",
                }}
              >
                {tok.text}
              </Text>
            );
          }
          if (tok.kind === "delete") {
            return (
              <Text
                key={key}
                style={[
                  styles.deletedToken,
                  {
                    backgroundColor: theme.colors.destructiveSubtle,
                    color: theme.colors.destructive,
                  },
                ]}
              >
                {tok.text}
              </Text>
            );
          }
          return <React.Fragment key={key}>{tok.text}</React.Fragment>;
        })}
      </Text>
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
  diffBody: {
    padding: 12,
    fontSize: 13.5,
    lineHeight: 21,
  },
  deletedToken: {
    textDecorationLine: "line-through",
  },
});
