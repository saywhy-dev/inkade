import { useInkadeTranslation } from "@inkade/i18n";
import { AddCircleIcon } from "@solar-icons/react-native/linear/add-circle";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import { router } from "expo-router";
import React from "react";
import { StyleSheet, Switch, Text, View } from "react-native";
import {
  flushOfflineQueueNow,
  getActiveMobileSyncStores,
  mobileQueryClient,
} from "../../api/client.ts";
import { useDeadLetterController } from "../../api/useDeadLetterController.ts";
import { DeadLetterQueueSection } from "../../components/DeadLetterQueueSection.tsx";
import { HoldConfirmButton } from "../../components/HoldConfirmButton.tsx";
import { MobileActionButton, type InfoRowItem } from "../../components/MobileShellPrimitives.tsx";
import { triggerOutcomeHaptic } from "../../lib/haptics.ts";
import { resolveFetchStatusTranslationKey } from "../../lib/view-models.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { ShellInfoCard } from "./ShellInfoCard.tsx";

function resolveSwitchThumbColor(enabled: boolean, isDark: boolean): string {
  if (enabled) return "#ffffff";
  if (isDark) return "#a1a1aa";
  return "#ffffff";
}

function resolveSwitchTrackOnColor(
  isDark: boolean,
  accentPreset: string,
  primary: string,
): string {
  if (isDark && accentPreset === "mono") return "#52525b";
  return primary;
}

function resolveSwitchTrackOffColor(isDark: boolean): string {
  return isDark ? "#27272a" : "#d4d4d8";
}

export function ShellSyncCard(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const isOnline = useAppStore((s) => s.isOnline);
  const fetchStatus = useAppStore((s) => s.fetchStatus);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);
  const deadLetters = useDeadLetterController(pendingMutationCount, deadLetterMutationCount);

  const effectiveFetchStatus =
    !isOnline && (fetchStatus === "fetching" || fetchStatus === "retrying" || fetchStatus === "idle")
      ? "offline_paused"
      : fetchStatus;
  const fetchStatusColors: Readonly<Record<string, string>> = {
    session_expired: theme.colors.destructive,
    revoked: theme.colors.destructive,
    offline_paused: theme.colors.warning,
  };
  const syncRows: readonly InfoRowItem[] = [
    {
      key: "network",
      label: t("mobile.settings.networkStatusLabel"),
      value: isOnline ? t("mobile.settings.networkOnline") : t("mobile.settings.networkOffline"),
      valueColor: isOnline ? theme.colors.success : theme.colors.warning,
    },
    {
      key: "fetchStatus",
      label: t("sync.popoverTitle"),
      value: t(resolveFetchStatusTranslationKey(effectiveFetchStatus)),
      valueColor: fetchStatusColors[effectiveFetchStatus] ?? theme.colors.foreground,
    },
    {
      key: "pending",
      label: t("mobile.settings.pendingMutationsLabel"),
      value: t("mobile.settings.pendingCount", { count: pendingMutationCount }),
    },
    {
      key: "dead",
      label: t("mobile.offline.deadLetterSectionLabel"),
      value: t("mobile.offline.deadLetterCount", { count: deadLetterMutationCount }),
      valueColor: deadLetterMutationCount > 0 ? theme.colors.destructive : theme.colors.foreground,
    },
  ];

  const handleClearCache = (): void => {
    mobileQueryClient.clear();
    void getActiveMobileSyncStores()
      .then(async (stores) => {
        await Promise.all([
          stores.replicaStore.selfHealReset().catch(() => undefined),
          stores.searchIndex.clear().catch(() => undefined),
        ]);
        useAppStore.getState().bumpWebRefresh();
      })
      .catch(() => undefined);
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("mobile.settings.cacheClearedToast"), tone: "success" });
  };

  return (
    <ShellInfoCard title={t("mobile.settings.syncSection")} rows={syncRows}>
      <DeadLetterQueueSection
        busyIds={deadLetters.busyIds}
        items={deadLetters.items}
        onCopyMarkdown={(item) => void deadLetters.copyMarkdown(item)}
        onDiscard={(id) => void deadLetters.discard(id)}
        onRetry={(id) => void deadLetters.retry(id)}
      />
      <View style={styles.actionsCol}>
        <MobileActionButton
          variant="primary"
          icon={<AddCircleIcon size={15} color={theme.colors.onPrimary} />}
          label={t("mobile.shell.openQuickCapture")}
          onPress={() => router.replace({ pathname: "/capture", params: { target: "daily" } })}
        />
        <MobileActionButton
          disabled={!isOnline}
          icon={<RefreshIcon size={15} color={theme.colors.foreground} />}
          label={t("mobile.settings.flushQueueBtn")}
          onPress={() => void flushOfflineQueueNow(false)}
        />
        <HoldConfirmButton
          label={t("mobile.settings.holdClearCacheBtn")}
          holdingLabel={t("mobile.common.keepHolding")}
          icon={<TrashBinMinimalisticIcon size={15} color={theme.colors.destructive} />}
          onConfirm={handleClearCache}
        />
      </View>
    </ShellInfoCard>
  );
}

export function ShellHapticsArchCard(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const setHapticsEnabled = useAppStore((s) => s.setHapticsEnabled);

  const switchThumbColor = resolveSwitchThumbColor(hapticsEnabled, theme.isDark);
  const switchTrackOnColor = resolveSwitchTrackOnColor(
    theme.isDark,
    theme.accentPreset,
    theme.colors.primary,
  );
  const switchTrackOffColor = resolveSwitchTrackOffColor(theme.isDark);

  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: theme.colors.mutedForeground }]}>
        {t("mobile.settings.hapticsSection")}
      </Text>
      <View
        style={[
          styles.card,
          {
            backgroundColor: theme.colors.card,
            borderColor: theme.colors.border,
            borderRadius: theme.radii.card,
            borderWidth: theme.borderWidth,
          },
        ]}
      >
        <View style={styles.switchRow}>
          <View style={styles.switchInfo}>
            <Text style={[styles.switchLabel, { color: theme.colors.foreground }]}>
              {t("mobile.settings.hapticsLabel")}
            </Text>
            <Text style={[styles.switchDesc, { color: theme.colors.mutedForeground }]}>
              {t("mobile.settings.hapticsDesc")}
            </Text>
          </View>
          <Switch
            value={hapticsEnabled}
            onValueChange={setHapticsEnabled}
            trackColor={{ true: switchTrackOnColor, false: switchTrackOffColor }}
            thumbColor={switchThumbColor}
            ios_backgroundColor={switchTrackOffColor}
          />
        </View>
        <View style={[styles.archDivider, { borderTopColor: theme.colors.border }]}>
          <Text style={[styles.archTitle, { color: theme.colors.foreground }]}>
            {t("mobile.shell.archTitle")}
          </Text>
          <Text style={[styles.archDesc, { color: theme.colors.mutedForeground }]}>
            {t("mobile.shell.archDesc")}
          </Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  section: { gap: 8 },
  sectionTitle: { fontSize: 14, lineHeight: 20, fontWeight: "600", paddingHorizontal: 4 },
  card: { borderRadius: 14, borderWidth: 1, padding: 16, gap: 12 },
  actionsCol: { gap: 10 },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  switchInfo: { flex: 1, gap: 4 },
  switchLabel: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  switchDesc: { fontSize: 14.5, lineHeight: 20 },
  archDivider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 4 },
  archTitle: { fontSize: 15, lineHeight: 21, fontWeight: "600" },
  archDesc: { fontSize: 14.5, lineHeight: 21 },
});
