import { formatRelativeTime, type AdeThreadBinding } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { NativeInlineMarkdown } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  buildThreadDiffViewModel,
  hasPendingActionableApproval,
  resolveThreadStatusLabelKey,
  stripDiffCodeFences,
} from "./threads-helpers.ts";

export interface ThreadBindingCardProps {
  readonly item: AdeThreadBinding;
  readonly onSelect: (binding: AdeThreadBinding) => void;
}

/**
 * Self-subscribed theme card for `<LegendList recycleItems>` so toggling surface,
 * accent, or UI skin immediately repaints every mounted recycled Thread row.
 */
export function ThreadBindingCard({
  item,
  onSelect,
}: ThreadBindingCardProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const tone = theme.colors.ade[item.status];
  const statusLabel = t(resolveThreadStatusLabelKey(item.status));
  const hasDiff = buildThreadDiffViewModel(item) !== null;
  const pendingApproval = hasPendingActionableApproval(item);
  const showAccentStrip = item.unreadResult || pendingApproval;
  const accentStripColor = pendingApproval ? theme.colors.warning : theme.colors.primary;
  const syncedAgo = formatRelativeTime(item.lastSyncedAt, { locale });

  let previewSummary = "";
  if (item.lastSummary) {
    previewSummary = hasDiff
      ? stripDiffCodeFences(item.lastSummary)
      : item.lastSummary.trim();
  }

  const handleOpen = (): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    onSelect(item);
  };

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={item.title}
      onPress={handleOpen}
      style={({ pressed }) => [
        styles.card,
        {
          backgroundColor: theme.colors.card,
          borderColor: theme.colors.border,
          borderWidth: theme.borderWidth,
          borderRadius: theme.radii.card,
          opacity: pressed ? 0.85 : 1,
        },
      ]}
    >
      {showAccentStrip ? (
        <View
          pointerEvents="none"
          style={[styles.accentStrip, { backgroundColor: accentStripColor }]}
        />
      ) : null}

      <View style={[styles.cardBody, showAccentStrip ? styles.cardBodyWithStrip : undefined]}>
        <View style={styles.cardTopRow}>
          <View
            style={[
              styles.statusPill,
              {
                backgroundColor: tone.bg,
                borderRadius: theme.radii.pill,
              },
            ]}
          >
            <View style={[styles.statusDot, { backgroundColor: tone.dot }]} />
            <Text style={[styles.statusPillText, { color: tone.text }]}>{statusLabel}</Text>
          </View>

          <Text style={[styles.timeText, { color: theme.colors.mutedForeground }]}>
            {syncedAgo}
          </Text>
        </View>

        <Text
          numberOfLines={2}
          maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
          style={[
            styles.cardTitle,
            {
              color: theme.colors.foreground,
              fontSize: theme.typography.rowTitle.fontSize,
              lineHeight: theme.typography.rowTitle.lineHeight,
              fontWeight: theme.typography.rowTitle.fontWeight,
            },
          ]}
        >
          {item.title}
        </Text>

        {previewSummary.length > 0 ? (
          <NativeInlineMarkdown
            text={previewSummary}
            variant="secondary"
            numberOfLines={2}
            color={theme.colors.mutedForeground}
          />
        ) : null}

        <View style={styles.cardFooter}>
          <View
            style={[
              styles.docPill,
              {
                backgroundColor: theme.colors.muted,
                borderRadius: theme.radii.pill,
              },
            ]}
          >
            <DocumentTextIcon size={14} color={theme.colors.mutedForeground} />
            <Text
              numberOfLines={1}
              style={[styles.docPillText, { color: theme.colors.foreground }]}
            >
              {item.documentTitle || item.documentId}
            </Text>
          </View>

          {hasDiff || pendingApproval ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("mobile.threads.diffReview")}
              onPress={handleOpen}
              style={({ pressed }) => [
                styles.diffBadgeCta,
                {
                  backgroundColor: pendingApproval
                    ? theme.colors.warningSubtle
                    : theme.colors.subtle,
                  borderColor: pendingApproval ? theme.colors.warning : theme.colors.border,
                  borderWidth: theme.borderWidth,
                  borderRadius: theme.radii.pill,
                  opacity: pressed ? 0.78 : 1,
                },
              ]}
            >
              <Text
                style={[
                  styles.diffBadgeText,
                  {
                    color: pendingApproval ? theme.colors.warning : theme.colors.subtleText,
                  },
                ]}
              >
                {t("mobile.threads.diffReview")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: {
    position: "relative",
    overflow: "hidden",
    marginBottom: 12,
  },
  accentStrip: {
    position: "absolute",
    left: 6,
    top: 12,
    bottom: 12,
    width: 3.5,
    borderRadius: 2,
  },
  cardBody: {
    padding: 14,
    gap: 10,
  },
  cardBodyWithStrip: {
    paddingLeft: 18,
  },
  cardTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  statusDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  statusPillText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
  },
  timeText: {
    fontSize: 13,
    lineHeight: 17,
  },
  cardTitle: {
    letterSpacing: -0.1,
  },
  cardFooter: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
    marginTop: 2,
  },
  docPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexShrink: 1,
  },
  docPillText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "500",
    flexShrink: 1,
  },
  diffBadgeCta: {
    minHeight: 48,
    paddingHorizontal: 14,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  diffBadgeText: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "600",
  },
});
