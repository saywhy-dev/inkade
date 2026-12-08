import { formatRelativeTime } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useSyncConflicts, useSyncDeadLetters, useSyncEngineState } from "@inkade/sdk/react";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { ShieldWarningIcon } from "@solar-icons/react-native/linear/shield-warning";
import React from "react";
import { Pressable, StyleSheet, Text } from "react-native";
import { flushOfflineQueueNow } from "../../api/client.ts";
import { MobileActionButton } from "../../components/MobileShellPrimitives.tsx";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { resolveSyncPhaseLabelKey } from "./settings-helpers.ts";
import {
  SettingsSectionBlock,
  SettingsTelemetryCard,
  TelemetryRow,
} from "./SettingsSectionPrimitives.tsx";

export interface SyncSettingsSectionProps {
  readonly conflictRowFocused: boolean;
  readonly onOpenConflictSheet: () => void;
  readonly onLayoutY?: ((y: number) => void) | undefined;
}

export function SyncSettingsSection({
  conflictRowFocused,
  onOpenConflictSheet,
  onLayoutY,
}: SyncSettingsSectionProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const { theme } = useMobileTheme();
  const isOnline = useAppStore((s) => s.isOnline);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const syncState = useSyncEngineState();
  const { conflicts } = useSyncConflicts();
  const { deadLetters } = useSyncDeadLetters();

  const effectivePending = syncState?.pendingCount ?? pendingMutationCount;
  const conflictCount = conflicts.length;
  const deadLetterCount = deadLetters.length;
  const hasConflicts = conflictCount > 0;
  const showTransientFocus = !hasConflicts && conflictRowFocused;

  let conflictRowBg = theme.colors.subtleSurface;
  let conflictRowBorder = theme.colors.surfaceRim;
  if (hasConflicts) {
    conflictRowBg = theme.isDark ? "rgba(251, 191, 36, 0.10)" : "rgba(217, 119, 6, 0.08)";
    conflictRowBorder = theme.isDark ? "rgba(251, 191, 36, 0.24)" : "rgba(217, 119, 6, 0.20)";
  } else if (showTransientFocus) {
    conflictRowBg = theme.colors.actionTintSubtle;
  }

  const conflictRowRadius = theme.radii.pill === 0 ? 0 : 14;
  const syncPhaseLabel = t(resolveSyncPhaseLabelKey(syncState?.phase));
  const lastSyncLabel = syncState?.lastSyncAt
    ? formatRelativeTime(syncState.lastSyncAt, { locale })
    : t("sync.neverSynced");

  return (
    <SettingsSectionBlock
      icon={<RefreshIcon size={15} color={theme.colors.statusIconForeground} />}
      title={t("mobile.settings.sync")}
      spaced
      onLayoutY={onLayoutY}
    >
      <SettingsTelemetryCard testID="settings-sync-telemetry-card">
        <TelemetryRow
          label={t("mobile.settings.networkStatusLabel")}
          value={isOnline ? t("mobile.settings.networkOnline") : t("mobile.settings.networkOffline")}
          valueColor={isOnline ? theme.colors.success : theme.colors.warning}
          statusDotColor={isOnline ? theme.colors.success : theme.colors.warning}
        />
        <TelemetryRow label={t("sync.settingsPhaseLabel")} value={syncPhaseLabel} />
        <TelemetryRow label={t("sync.metricLastSync")} value={lastSyncLabel} />
        <TelemetryRow
          label={t("mobile.settings.pendingMutationsLabel")}
          value={t("mobile.settings.pendingCount", { count: effectivePending })}
        />
        <TelemetryRow
          label={t("mobile.offline.deadLetterSectionLabel")}
          value={t("mobile.offline.deadLetterCount", { count: deadLetterCount })}
          valueColor={deadLetterCount > 0 ? theme.colors.destructive : theme.colors.foreground}
          isLast
        />
      </SettingsTelemetryCard>

      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t("mobile.settings.conflicts")}
        onPress={() => {
          void triggerSelectionHaptic(hapticsEnabled);
          onOpenConflictSheet();
        }}
        style={({ pressed }) => [
          styles.conflictRow,
          {
            backgroundColor: conflictRowBg,
            borderRadius: conflictRowRadius,
            borderWidth: StyleSheet.hairlineWidth,
            borderColor: conflictRowBorder,
            opacity: pressed ? 0.8 : 1,
          },
        ]}
      >
        <ShieldWarningIcon
          size={19}
          color={conflictCount > 0 ? theme.colors.warning : theme.colors.statusIconForeground}
        />
        <Text
          style={[
            styles.conflictRowTitle,
            { color: conflictCount > 0 ? theme.colors.warning : theme.colors.foreground },
          ]}
        >
          {t("mobile.settings.conflicts")}
        </Text>
        <Text
          style={[
            styles.conflictRowCount,
            theme.typography.tabularNums,
            { color: conflictCount > 0 ? theme.colors.warning : theme.colors.mutedForeground },
          ]}
        >
          {String(conflictCount)}
        </Text>
        <AltArrowRightIcon
          size={18}
          color={conflictCount > 0 ? theme.colors.warning : theme.colors.statusIconForeground}
        />
      </Pressable>

      <MobileActionButton
        disabled={!isOnline}
        icon={<RefreshIcon size={16} color={theme.colors.statusIconForeground} />}
        label={t("mobile.offline.syncNow")}
        onPress={() => void flushOfflineQueueNow(false)}
      />
    </SettingsSectionBlock>
  );
}

const styles = StyleSheet.create({
  conflictRow: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    gap: 10,
  },
  conflictRowTitle: { flex: 1, fontSize: 15, lineHeight: 20, fontWeight: "600" },
  conflictRowCount: { fontSize: 14, lineHeight: 18, fontWeight: "700" },
});
