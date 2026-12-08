import {
  formatHostDisplayName,
  formatRelativeTime,
  getHostBadgeTone,
  getHostInitials,
  type AdeThreadBinding,
  type HostBadgeTone,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CheckCircleIcon as BoldCheckCircleIcon } from "@solar-icons/react-native/bold/check-circle";
import { CloseCircleIcon as BoldCloseCircleIcon } from "@solar-icons/react-native/bold/close-circle";
import { DangerCircleIcon as BoldDangerCircleIcon } from "@solar-icons/react-native/bold/danger-circle";
import { DocumentTextIcon } from "@solar-icons/react-native/linear/document-text";
import React from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { NativeInlineMarkdown } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileTheme } from "../../theme/tokens.ts";
import {
  buildThreadDiffViewModel,
  hasPendingActionableApproval,
  resolveThreadStatusBadgeKind,
  resolveThreadStatusLabelKey,
  resolveThreadTitleHierarchy,
  stripDiffCodeFences,
  type ThreadStatusBadgeKind,
} from "./threads-helpers.ts";

export interface ThreadBindingCardProps {
  readonly item: AdeThreadBinding;
  readonly onSelect: (binding: AdeThreadBinding) => void;
}

interface HostAvatarColors {
  readonly bg: string;
  readonly fg: string;
  readonly border: string;
}

const HOST_AVATAR_LIGHT: Readonly<Record<Exclude<HostBadgeTone, "slate">, HostAvatarColors>> = {
  amber: { bg: "rgba(217, 119, 6, 0.12)", fg: "#b45309", border: "rgba(217, 119, 6, 0.28)" },
  blue: { bg: "rgba(37, 99, 235, 0.1)", fg: "#1d4ed8", border: "rgba(37, 99, 235, 0.26)" },
  emerald: { bg: "rgba(5, 150, 105, 0.1)", fg: "#047857", border: "rgba(5, 150, 105, 0.26)" },
  violet: { bg: "rgba(124, 58, 237, 0.1)", fg: "#6d28d9", border: "rgba(124, 58, 237, 0.26)" },
  rose: { bg: "rgba(225, 29, 72, 0.1)", fg: "#be123c", border: "rgba(225, 29, 72, 0.26)" },
};

const HOST_AVATAR_DARK: Readonly<Record<Exclude<HostBadgeTone, "slate">, HostAvatarColors>> = {
  amber: { bg: "rgba(251, 191, 36, 0.18)", fg: "#fde68a", border: "rgba(251, 191, 36, 0.34)" },
  blue: { bg: "rgba(96, 165, 250, 0.18)", fg: "#93c5fd", border: "rgba(96, 165, 250, 0.34)" },
  emerald: { bg: "rgba(52, 211, 153, 0.18)", fg: "#6ee7b7", border: "rgba(52, 211, 153, 0.34)" },
  violet: { bg: "rgba(167, 139, 250, 0.18)", fg: "#c4b5fd", border: "rgba(167, 139, 250, 0.34)" },
  rose: { bg: "rgba(251, 113, 133, 0.18)", fg: "#fda4af", border: "rgba(251, 113, 133, 0.34)" },
};

function resolveHostAvatarColors(
  theme: MobileTheme,
  tone: HostBadgeTone,
): HostAvatarColors {
  if (tone === "slate") {
    return {
      bg: theme.colors.muted,
      fg: theme.colors.recessedForeground,
      border: theme.colors.border,
    };
  }
  return theme.isDark ? HOST_AVATAR_DARK[tone] : HOST_AVATAR_LIGHT[tone];
}

function renderStatusMicroBadge(
  badgeKind: ThreadStatusBadgeKind,
  theme: MobileTheme,
  fallbackDotColor: string,
): React.ReactElement {
  if (badgeKind === "waiting_approval") {
    return (
      <View
        style={[
          styles.avatarMicroBadge,
          { backgroundColor: theme.colors.card, borderColor: theme.colors.card },
        ]}
      >
        <BoldDangerCircleIcon size={11} color={theme.colors.warning} />
      </View>
    );
  }
  if (badgeKind === "running") {
    return (
      <View
        style={[
          styles.avatarMicroBadge,
          { backgroundColor: theme.colors.info, borderColor: theme.colors.card },
        ]}
      >
        <View style={styles.runningPulseCore} />
      </View>
    );
  }
  if (badgeKind === "completed") {
    return (
      <View
        style={[
          styles.avatarMicroBadge,
          { backgroundColor: theme.colors.card, borderColor: theme.colors.card },
        ]}
      >
        <BoldCheckCircleIcon size={11} color={theme.colors.success} />
      </View>
    );
  }
  if (badgeKind === "failed") {
    return (
      <View
        style={[
          styles.avatarMicroBadge,
          { backgroundColor: theme.colors.card, borderColor: theme.colors.card },
        ]}
      >
        <BoldCloseCircleIcon size={11} color={theme.colors.destructive} />
      </View>
    );
  }
  return (
    <View
      style={[
        styles.avatarMicroBadge,
        { backgroundColor: theme.colors.card, borderColor: theme.colors.card },
      ]}
    >
      <View style={[styles.neutralBadgeDot, { backgroundColor: fallbackDotColor }]} />
    </View>
  );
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
  const badgeKind = resolveThreadStatusBadgeKind(item);
  const titleHierarchy = resolveThreadTitleHierarchy(item);
  const hostInitials = getHostInitials(item.adeKind);
  const hostDisplayName = formatHostDisplayName(item.adeKind);
  const hostAvatarColors = resolveHostAvatarColors(theme, getHostBadgeTone(item.adeKind));
  const showAccentStrip = item.unreadResult || pendingApproval;
  const accentStripColor = pendingApproval ? theme.colors.warning : theme.colors.primary;
  const syncedAgo = formatRelativeTime(item.lastSyncedAt, { locale });
  const titleColor =
    titleHierarchy.tone === "foreground"
      ? theme.colors.foreground
      : theme.colors.recessedForeground;
  const avatarRadius = theme.radii.pill === 0 ? 0 : 10;
  const diffBadgeRadius = theme.radii.pill === 0 ? 0 : 10;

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

      <View style={styles.cardBody}>
        <View style={styles.cardTopRow}>
          <View style={styles.topLeftGroup}>
            <View
              testID={`thread-host-avatar-${item.id}`}
              style={[
                styles.hostAvatar,
                {
                  backgroundColor: hostAvatarColors.bg,
                  borderColor: hostAvatarColors.border,
                  borderWidth: theme.borderWidth,
                  borderRadius: avatarRadius,
                },
              ]}
            >
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.1}
                style={[styles.hostAvatarInitials, { color: hostAvatarColors.fg }]}
              >
                {hostInitials}
              </Text>
              {renderStatusMicroBadge(badgeKind, theme, tone.dot)}
            </View>

            <View style={styles.hostStatusCluster}>
              <Text
                numberOfLines={1}
                maxFontSizeMultiplier={1.15}
                style={[styles.hostNameText, { color: theme.colors.mutedForeground }]}
              >
                {hostDisplayName}
              </Text>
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
            </View>
          </View>

          <Text
            style={[
              styles.timeText,
              theme.typography.tabularNums,
              { color: theme.colors.mutedForeground },
            ]}
          >
            {syncedAgo}
          </Text>
        </View>

        <Text
          numberOfLines={2}
          maxFontSizeMultiplier={theme.typography.rowTitle.maxFontSizeMultiplier}
          style={[
            styles.cardTitle,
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
              hitSlop={6}
              onPress={handleOpen}
              style={({ pressed }) => [
                styles.diffBadgeCta,
                {
                  backgroundColor: pendingApproval
                    ? theme.colors.warningSubtle
                    : theme.colors.subtle,
                  borderColor: pendingApproval ? theme.colors.warning : theme.colors.border,
                  borderWidth: theme.borderWidth,
                  borderRadius: diffBadgeRadius,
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
    left: 5,
    top: 12,
    bottom: 12,
    width: 3,
    borderRadius: 2,
  },
  cardBody: {
    paddingTop: 14,
    paddingRight: 14,
    paddingBottom: 14,
    paddingLeft: 16,
    gap: 10,
  },
  cardTopRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  topLeftGroup: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    minWidth: 0,
  },
  hostAvatar: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
    position: "relative",
    flexShrink: 0,
  },
  hostAvatarInitials: {
    fontSize: 13,
    lineHeight: 16,
    fontWeight: "700",
    letterSpacing: 0.3,
  },
  avatarMicroBadge: {
    position: "absolute",
    right: -4,
    bottom: -4,
    width: 15,
    height: 15,
    borderRadius: 8,
    borderWidth: 2,
    alignItems: "center",
    justifyContent: "center",
  },
  runningPulseCore: {
    width: 5,
    height: 5,
    borderRadius: 2.5,
    backgroundColor: "#ffffff",
  },
  neutralBadgeDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
  hostStatusCluster: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minWidth: 0,
    flexWrap: "wrap",
  },
  hostNameText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
    flexShrink: 1,
  },
  statusPill: {
    flexDirection: "row",
    alignItems: "center",
    gap: 5,
    paddingHorizontal: 8,
    paddingVertical: 3,
  },
  statusDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  statusPillText: {
    fontSize: 13,
    lineHeight: 17,
    fontWeight: "600",
  },
  timeText: {
    fontSize: 13,
    lineHeight: 17,
    flexShrink: 0,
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
    minHeight: 38,
    paddingHorizontal: 12,
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
  },
  diffBadgeText: {
    fontSize: 13,
    lineHeight: 18,
    fontWeight: "600",
  },
});
