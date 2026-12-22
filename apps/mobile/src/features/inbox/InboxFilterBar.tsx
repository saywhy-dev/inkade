import { useInkadeTranslation } from "@inkade/i18n";
import { DangerTriangleIcon } from "@solar-icons/react-native/linear/danger-triangle";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import React, { useMemo } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import {
  MobileFilterBar,
  resolveCompactHitSlop,
  resolveMobileTouchTarget,
  type MobileFilterOption,
  type MobileSegmentedOption,
} from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import type { MobileInboxSegment } from "./inbox-helpers.ts";

export interface InboxFilterBarProps {
  readonly segmentOptions: readonly MobileSegmentedOption<MobileInboxSegment>[];
  readonly segment: MobileInboxSegment;
  readonly onSelectSegment: (next: MobileInboxSegment) => void;
  readonly syncIssueCount?: number | undefined;
  readonly onPressSyncHealth?: (() => void) | undefined;
}

/**
 * Three-segment filter bar for Inbox (Capture / Pending / Later) with an inline system
 * count chip when sync issues exist, and a quiet secondary sync-status icon otherwise.
 */
export function InboxFilterBar({
  segmentOptions,
  segment,
  onSelectSegment,
  syncIssueCount = 0,
  onPressSyncHealth,
}: InboxFilterBarProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const iconHitSlop = resolveCompactHitSlop(34, resolveMobileTouchTarget(theme), 6);

  const filterOptions = useMemo<readonly MobileFilterOption<MobileInboxSegment>[]>(
    () =>
      segmentOptions.map((option) => ({
        key: option.value,
        label: option.label,
        count: option.count,
        testID: option.testID,
      })),
    [segmentOptions],
  );

  return (
    <View style={styles.root}>
      <View style={styles.row}>
        <View style={styles.filterSlot}>
          <MobileFilterBar
            testID="inbox-segmented-control"
            options={filterOptions}
            selectedKey={segment}
            allKey="clips"
            onSelect={(next) => {
              if (next) onSelectSegment(next);
              else onSelectSegment("clips");
            }}
          />
        </View>
        {onPressSyncHealth ? (
          <View style={[styles.syncSlot, { paddingRight: theme.spacing.screenX }]}>
            {syncIssueCount > 0 ? (
              <Pressable
                testID="inbox-system-issues-btn"
                accessibilityRole="button"
                accessibilityLabel={t("mobile.inbox.systemIssuesCount", { count: syncIssueCount })}
                hitSlop={iconHitSlop}
                onPress={() => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  onPressSyncHealth();
                }}
                style={({ pressed }) => [
                  styles.issuePill,
                  {
                    backgroundColor: theme.colors.destructiveSubtle,
                    borderColor: theme.colors.surfaceRim,
                    borderRadius: theme.radii.pill,
                    opacity: pressed ? 0.78 : 1,
                  },
                ]}
              >
                <DangerTriangleIcon size={13} color={theme.colors.destructive} />
                <Text
                  numberOfLines={1}
                  maxFontSizeMultiplier={1.15}
                  style={[styles.issueText, theme.typography.tabularNums, { color: theme.colors.destructive }]}
                >
                  {t("mobile.inbox.systemIssuesCount", { count: syncIssueCount })}
                </Text>
              </Pressable>
            ) : (
              <Pressable
                testID="inbox-sync-more-btn"
                accessibilityRole="button"
                accessibilityLabel={t("mobile.inbox.syncStatusEntry")}
                hitSlop={iconHitSlop}
                onPress={() => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  onPressSyncHealth();
                }}
                style={({ pressed }) => [
                  styles.syncIconBtn,
                  {
                    borderRadius: 17,
                    opacity: pressed ? 0.7 : 0.78,
                  },
                ]}
              >
                <RefreshIcon size={16} color={theme.colors.statusIconForeground} />
              </Pressable>
            )}
          </View>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { paddingBottom: 8 },
  row: { flexDirection: "row", alignItems: "center", gap: 4 },
  filterSlot: { flex: 1, minWidth: 0 },
  syncSlot: { flexShrink: 0 },
  issuePill: {
    minHeight: 30,
    paddingHorizontal: 10,
    flexDirection: "row",
    alignItems: "center",
    gap: 4,
    borderWidth: StyleSheet.hairlineWidth,
  },
  issueText: { fontSize: 12, lineHeight: 16, fontWeight: "600" },
  syncIconBtn: {
    width: 34,
    height: 34,
    alignItems: "center",
    justifyContent: "center",
  },
});
