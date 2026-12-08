import {
  formatHostDisplayName,
  formatRelativeTime,
  type AdeThreadBinding,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon } from "@solar-icons/react-native/linear/check-circle";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  NativeInlineMarkdown,
  resolveRowUnreadDotLayout,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  buildThreadDiffViewModel,
  buildThreadRowMetadataLine,
  hasPendingActionableApproval,
  resolveThreadStatusBadgeKind,
  resolveThreadStatusLabelKey,
  resolveThreadTitleHierarchy,
  stripDiffCodeFences,
  type ThreadStatusBadgeKind,
} from "./threads-helpers.ts";

export interface ThreadBindingCardProps {
  readonly item: AdeThreadBinding;
  readonly spaceTitle?: string | undefined;
  readonly onSelect: (binding: AdeThreadBinding) => void;
}

function renderStatusGlyph(
  badgeKind: ThreadStatusBadgeKind,
  theme: MobileTheme,
): React.ReactElement | null {
  if (badgeKind === "running") {
    return <RefreshIcon size={15} color={theme.colors.actionTint} />;
  }
  if (badgeKind === "completed") {
    return <CheckCircleIcon size={16} color={theme.colors.statusIconForeground} />;
  }
  if (badgeKind === "failed") {
    return <CloseCircleIcon size={16} color={theme.colors.destructive} />;
  }
  return null;
}

/**
 * Style 1 borderless, edge-to-edge Thread row on pure `canvas` separated by inset `hairline`.
 * Self-subscribes to theme context so `<LegendList recycleItems>` immediately repaints every
 * mounted row when switching surface, accent, or UI skin.
 */
export function ThreadBindingCard({
  item,
  spaceTitle,
  onSelect,
}: ThreadBindingCardProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const statusLabel = t(resolveThreadStatusLabelKey(item.status));
  const diffModel = buildThreadDiffViewModel(item);
  const hasDiff = diffModel !== null;
  const pendingApproval = hasPendingActionableApproval(item);
  const badgeKind = resolveThreadStatusBadgeKind(item);
  const titleHierarchy = resolveThreadTitleHierarchy(item);
  const hostDisplayName = formatHostDisplayName(item.adeKind);
  const syncedAgo = formatRelativeTime(item.lastSyncedAt, { locale });
  const showGutterDot =
    pendingApproval || badgeKind === "waiting_approval" || item.unreadResult;
  const showActionRow = hasDiff || pendingApproval;
  const titleColor =
    titleHierarchy.tone === "foreground"
      ? theme.colors.foreground
      : theme.colors.recessedForeground;

  const metadataLine = buildThreadRowMetadataLine({
    hostDisplayName,
    statusLabel,
    badgeKind,
    documentLabel: item.documentTitle || item.documentId,
    spaceTitle,
  });

  let previewSummary = "";
  if (item.lastSummary) {
    previewSummary = hasDiff
      ? stripDiffCodeFences(item.lastSummary)
      : item.lastSummary.trim();
  }

  let actionMetaText = "";
  if (!diffModel) {
    if (item.pendingApproval?.action) {
      actionMetaText = item.pendingApproval.action;
    } else if (pendingApproval) {
      actionMetaText = t("mobile.threads.scopeApprovalGated");
    }
  }

  const handleOpen = (): void => {
    void triggerSelectionHaptic(hapticsEnabled);
    onSelect(item);
  };

  const statusGlyph = renderStatusGlyph(badgeKind, theme);
  const unreadDotLayout = resolveRowUnreadDotLayout();
  const isAttentionHost =
    pendingApproval || badgeKind === "waiting_approval" || badgeKind === "running";
  const agentBadgeRadius = theme.radii.pill === 0 ? 0 : 6;
  const agentIconColor = isAttentionHost
    ? theme.colors.actionTint
    : theme.colors.statusIconForeground;

  return (
    <View style={[styles.wrapper, { backgroundColor: theme.colors.canvas }]}>
      <Pressable
        testID={`thread-card-${item.id}`}
        accessibilityRole="button"
        accessibilityLabel={item.title}
        onPress={handleOpen}
        style={({ pressed }) => [
          styles.row,
          {
            paddingHorizontal: theme.spacing.screenX,
            backgroundColor: pressed
              ? theme.colors.subtleSurface
              : theme.colors.canvas,
          },
        ]}
      >
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[
            styles.agentBadge,
            {
              borderRadius: agentBadgeRadius,
              backgroundColor: theme.colors.subtleSurface,
              borderColor: theme.colors.surfaceRim,
            },
          ]}
        >
          <StarsMinimalisticIcon size={12} color={agentIconColor} />
        </View>

        <View style={styles.bodyCol}>
          <View style={styles.headerRow}>
            <Text
              numberOfLines={2}
              maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
              style={[
                styles.rowTitle,
                {
                  color: titleColor,
                  fontSize: theme.typography.rowTitle.fontSize,
                  lineHeight: theme.typography.rowTitle.lineHeight,
                  fontWeight: titleHierarchy.fontWeight,
                },
              ]}
            >
              {item.title}
            </Text>

            <View style={styles.headerRight}>
              {statusGlyph}
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                style={[
                  styles.timeText,
                  theme.typography.tabularNums,
                  { color: theme.colors.mutedForeground },
                ]}
              >
                {syncedAgo}
              </Text>
            </View>
          </View>

          {metadataLine.length > 0 ? (
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={theme.typography.bodySecondary.maxFontSizeMultiplier}
              style={[
                styles.metaLine,
                { color: theme.colors.mutedForeground },
              ]}
            >
              {metadataLine}
            </Text>
          ) : null}

          {previewSummary.length > 0 ? (
            <NativeInlineMarkdown
              text={previewSummary}
              variant="secondary"
              numberOfLines={1}
              color={theme.colors.mutedForeground}
            />
          ) : null}

          {showActionRow ? (
            <View style={styles.actionRow}>
              {diffModel ? (
                <View
                  style={styles.diffStatsRow}
                  accessibilityLabel={t("sync.mergeDiffStats", {
                    additions: diffModel.additions,
                    deletions: diffModel.deletions,
                  })}
                >
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                    style={[
                      styles.diffStatValue,
                      theme.typography.tabularNums,
                      { color: theme.colors.success },
                    ]}
                  >
                    {`+${diffModel.additions}`}
                  </Text>
                  <Text
                    numberOfLines={1}
                    maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                    style={[
                      styles.diffStatValue,
                      theme.typography.tabularNums,
                      { color: theme.colors.destructive },
                    ]}
                  >
                    {`-${diffModel.deletions}`}
                  </Text>
                </View>
              ) : (
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
                  style={[
                    styles.actionMetaText,
                    theme.typography.tabularNums,
                    { color: theme.colors.mutedForeground },
                  ]}
                >
                  {actionMetaText}
                </Text>
              )}

              <Pressable
                testID={`thread-review-diff-${item.id}`}
                accessibilityRole="button"
                accessibilityLabel={t("mobile.threads.diffReview")}
                hitSlop={8}
                onPress={handleOpen}
                style={({ pressed }) => [
                  styles.reviewActionBtn,
                  { opacity: pressed ? 0.6 : 1 },
                ]}
              >
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.2}
                  style={[
                    styles.reviewActionLabel,
                    { color: theme.colors.actionTint },
                  ]}
                >
                  {t("mobile.threads.diffReview")}
                </Text>
              </Pressable>
            </View>
          ) : null}
        </View>
      </Pressable>

      {showGutterDot ? (
        <View
          pointerEvents="none"
          testID={`thread-unread-dot-${item.id}`}
          style={[
            styles.gutterDot,
            {
              left: unreadDotLayout.left,
              width: unreadDotLayout.size,
              height: unreadDotLayout.size,
              borderRadius: unreadDotLayout.borderRadius,
              backgroundColor: theme.colors.actionTint,
            },
          ]}
        />
      ) : null}

      <View
        style={[
          styles.hairline,
          {
            marginHorizontal: theme.spacing.screenX,
            backgroundColor: theme.colors.hairline,
            opacity: theme.isDark ? 0.85 : 0.72,
          },
        ]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  wrapper: {
    width: "100%",
    position: "relative",
  },
  row: {
    flexDirection: "row",
    alignItems: "flex-start",
    paddingVertical: 14,
    gap: 10,
  },
  agentBadge: {
    width: 20,
    height: 20,
    marginTop: 1,
    borderWidth: StyleSheet.hairlineWidth,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  bodyCol: {
    flex: 1,
    gap: 4,
  },
  gutterDot: {
    position: "absolute",
    top: 22,
  },
  headerRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: 10,
  },
  rowTitle: {
    flex: 1,
    letterSpacing: -0.1,
  },
  headerRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    paddingTop: 2,
    flexShrink: 0,
  },
  timeText: {
    fontSize: 13,
    lineHeight: 18,
  },
  metaLine: {
    fontSize: 14,
    lineHeight: 20,
  },
  actionRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
    marginTop: 2,
  },
  actionMetaText: {
    flex: 1,
    fontSize: 13,
    lineHeight: 18,
  },
  diffStatsRow: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
  },
  diffStatValue: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
  reviewActionBtn: {
    minHeight: 36,
    alignItems: "flex-end",
    justifyContent: "center",
    paddingLeft: 8,
    flexShrink: 0,
  },
  reviewActionLabel: {
    fontSize: 14.5,
    lineHeight: 20,
    fontWeight: "600",
  },
  hairline: {
    height: StyleSheet.hairlineWidth,
  },
});
