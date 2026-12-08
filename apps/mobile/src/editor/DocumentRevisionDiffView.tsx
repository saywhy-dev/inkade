import type { RevisionDiffResult } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { UndoLeftRoundIcon } from "@solar-icons/react-native/linear/undo-left-round";
import React, { useMemo } from "react";
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from "react-native";
import { triggerSelectionHaptic } from "../lib/haptics.ts";
import { useAppStore } from "../store/app-store.ts";
import { useMobileTheme } from "../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../theme/tokens.ts";

const MAX_DIFF_PREVIEW_LINES = 60;

export interface DocumentRevisionDiffViewProps {
  readonly diff: RevisionDiffResult | null;
  readonly isOutline: boolean;
  readonly isLoading: boolean;
  readonly isRestoring: boolean;
  readonly onRestore: () => void;
}

function resolveDiffLineStyle(
  line: string,
  theme: MobileTheme,
): { readonly bg: string; readonly color: string } {
  if (line.startsWith("+")) {
    return { bg: theme.colors.highlights.emerald.bg, color: theme.colors.success };
  }
  if (line.startsWith("-")) {
    return { bg: theme.colors.highlights.rose.bg, color: theme.colors.destructive };
  }
  return { bg: "transparent", color: theme.colors.mutedForeground };
}

function RevisionDiffBody({
  diff,
  previewLines,
  isLoading,
}: {
  readonly diff: RevisionDiffResult | null;
  readonly previewLines: readonly string[];
  readonly isLoading: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  if (isLoading && !diff) {
    return (
      <View style={styles.diffLoading}>
        <ActivityIndicator size="small" color={theme.colors.actionTint} />
      </View>
    );
  }

  if (!diff || previewLines.length === 0) {
    return (
      <View style={styles.noChangesWrap}>
        <Text style={[styles.noChangesTitle, { color: theme.colors.foreground }]}>
          {t("diff.noChangesTitle")}
        </Text>
        <Text style={[styles.noChangesDesc, { color: theme.colors.mutedForeground }]}>
          {t("diff.noChangesDesc")}
        </Text>
      </View>
    );
  }

  return (
    <>
      <Text
        maxFontSizeMultiplier={1.2}
        style={[
          styles.diffStats,
          theme.typography.tabularNums,
          { color: theme.colors.mutedForeground },
        ]}
      >
        {t("sync.mergeDiffStats", {
          additions: diff.additions,
          deletions: diff.deletions,
        })}
      </Text>
      <View style={styles.diffLinesWrap}>
        {previewLines.map((line, idx) => {
          const tone = resolveDiffLineStyle(line, theme);
          return (
            <Text
              key={`${idx}-${line.slice(0, 12)}`}
              numberOfLines={2}
              maxFontSizeMultiplier={1.15}
              style={[styles.diffLine, { backgroundColor: tone.bg, color: tone.color }]}
            >
              {line}
            </Text>
          );
        })}
      </View>
    </>
  );
}

/**
 * Compact inline diff card inside `DocumentRevisionsSheet` showing additions/deletions,
 * line-level Myers hunks, and the one-tap Restore button.
 */
export function DocumentRevisionDiffView({
  diff,
  isOutline,
  isLoading,
  isRestoring,
  onRestore,
}: DocumentRevisionDiffViewProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const previewLines = useMemo(() => {
    if (!diff) return [];
    const lines: string[] = [];
    for (const hunk of diff.hunks) {
      for (const line of hunk.lines) {
        lines.push(line);
        if (lines.length >= MAX_DIFF_PREVIEW_LINES) return lines;
      }
    }
    return lines;
  }, [diff]);

  return (
    <View
      testID="doc-revision-diff-preview"
      style={[
        styles.diffCard,
        {
          backgroundColor: theme.colors.subtleSurface,
          borderColor: theme.colors.surfaceRim,
          borderRadius: theme.radii.card,
        },
      ]}
    >
      {isOutline ? (
        <Text
          maxFontSizeMultiplier={1.2}
          style={[styles.outlineNote, { color: theme.colors.mutedForeground }]}
        >
          {t("diff.outlineSnapshotDiffNote")}
        </Text>
      ) : null}

      <RevisionDiffBody diff={diff} previewLines={previewLines} isLoading={isLoading} />

      <Pressable
        testID="doc-revision-restore-btn"
        accessibilityRole="button"
        accessibilityLabel={t("diff.restoreVersion")}
        disabled={isRestoring}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onRestore();
        }}
        style={({ pressed }) => [
          styles.restoreBtn,
          {
            borderRadius: theme.radii.control,
            backgroundColor: theme.colors.actionTint,
            opacity: isRestoring || pressed ? 0.78 : 1,
          },
        ]}
      >
        <UndoLeftRoundIcon size={16} color={theme.colors.actionTintOnSolid} />
        <Text
          numberOfLines={1}
          maxFontSizeMultiplier={1.2}
          style={[styles.restoreBtnLabel, { color: theme.colors.actionTintOnSolid }]}
        >
          {t("diff.restoreVersion")}
        </Text>
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  diffCard: { padding: 12, borderWidth: StyleSheet.hairlineWidth, gap: 10 },
  outlineNote: { fontSize: 12.5, lineHeight: 17 },
  diffLoading: { paddingVertical: 14, alignItems: "center" },
  diffStats: { fontSize: 12.5, lineHeight: 17, fontWeight: "600" },
  diffLinesWrap: { gap: 2 },
  diffLine: { fontSize: 12, lineHeight: 17, paddingHorizontal: 6, paddingVertical: 1, borderRadius: 4 },
  noChangesWrap: { gap: 2 },
  noChangesTitle: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  noChangesDesc: { fontSize: 12.5, lineHeight: 17 },
  restoreBtn: {
    minHeight: 42,
    paddingHorizontal: 14,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 6,
  },
  restoreBtnLabel: { fontSize: 14, lineHeight: 19, fontWeight: "600" },
});
