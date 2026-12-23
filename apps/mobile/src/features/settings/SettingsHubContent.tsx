import { formatRelativeTime, SUPPORTED_LOCALES } from "@inkade/core";
import {
  setInkadeLocale,
  useInkadeLocale,
  useInkadeTranslation,
  type InkadeLocale,
} from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient } from "@inkade/sdk/react";
import {
  useInkadePreferences,
  useInkadeStorageBuckets,
  useSyncConflicts,
  useSyncDeadLetters,
  useSyncEngineState,
} from "@inkade/client-runtime";
import { useQueryClient } from "@tanstack/react-query";
import { AltArrowDownIcon } from "@solar-icons/react-native/linear/alt-arrow-down";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { AltArrowUpIcon } from "@solar-icons/react-native/linear/alt-arrow-up";
import { BookIcon } from "@solar-icons/react-native/linear/book";
import { DownloadMinimalisticIcon } from "@solar-icons/react-native/linear/download-minimalistic";
import { GlobalIcon } from "@solar-icons/react-native/linear/global";
import { LayersIcon } from "@solar-icons/react-native/linear/layers";
import { PaletteIcon } from "@solar-icons/react-native/linear/palette";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import { StarsMinimalisticIcon } from "@solar-icons/react-native/linear/stars-minimalistic";
import { Tuning2Icon } from "@solar-icons/react-native/linear/tuning-2";
import { useRouter } from "expo-router";
import React, { useCallback, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { requestInteractiveMobileSignOut, type SignOutOutcome } from "../../api/client.ts";
import { HoldConfirmButton } from "../../components/HoldConfirmButton.tsx";
import {
  ConfirmActionSheet,
  InsetGroup,
  MobileBadge,
  MobileButton,
  MobileCard,
  MobileChip,
  MobileRow,
  MobileSectionHeader,
  MobileSwitch,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { formatPrincipalDisplayName } from "../../lib/view-models.ts";
import { useOptionalLocalVaultSession } from "../../providers/MobileSdkSyncProvider.tsx";
import { useIsLocalVaultMode } from "../../shell/local-only-capability-ui.ts";
import { MOBILE_KV_KEYS } from "../../storage/keys.ts";
import { writeKvString } from "../../storage/kv.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { exportAndPersistLocalVaultZip } from "./local-vault-export-helper.ts";
import {
  resolveAccentLabelKey,
  resolveFontSizeLabelKey,
  resolveReaderFontLabelKey,
  resolveServerHostLabel,
  resolveSurfaceLabelKey,
  resolveWorkspaceRoleLabelKey,
} from "./settings-helpers.ts";
import { SettingsTelemetryList, type SettingsTelemetryItem } from "./SettingsTelemetryList.tsx";

const LANGUAGE_OPTIONS: readonly {
  readonly value: InkadeLocale;
  readonly labelKey: "mobile.settings.localeZhCn" | "mobile.settings.localeEnUs";
}[] = [
  { value: SUPPORTED_LOCALES.byKey.ZhCn, labelKey: "mobile.settings.localeZhCn" },
  { value: SUPPORTED_LOCALES.byKey.EnUs, labelKey: "mobile.settings.localeEnUs" },
];

function SettingsHubRowTrailing({
  summary,
  summaryDotColor,
}: {
  readonly summary: string;
  readonly summaryDotColor?: string | undefined;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View style={styles.navRight}>
      {summaryDotColor ? (
        <View style={[styles.summaryDot, { backgroundColor: summaryDotColor }]} />
      ) : null}
      <Text
        numberOfLines={1}
        maxFontSizeMultiplier={1.25}
        style={[styles.navSummary, { color: theme.colors.mutedForeground }]}
      >
        {summary}
      </Text>
      <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
    </View>
  );
}

function SettingsWorkspaceBannerCard({
  onPress,
}: {
  readonly onPress: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const connection = useAppStore((s) => s.connection);
  const storeActiveWorkspaceId = useAppStore((s) => s.activeWorkspaceId);
  const isOnline = useAppStore((s) => s.isOnline);

  const isLocalVaultMode = useIsLocalVaultMode();
  const connected = !isLocalVaultMode && connection.status === "connected" ? connection : null;
  const whoami = connected?.whoami ?? null;
  const workspaces = whoami?.workspaces ?? [];
  const activeWorkspaceId = storeActiveWorkspaceId ?? whoami?.workspaceId ?? null;
  const activeWorkspace =
    workspaces.find((item) => item.workspaceId === activeWorkspaceId) ?? workspaces[0] ?? null;
  const workspaceName = isLocalVaultMode
    ? t("mobile.localVault.title")
    : (activeWorkspace?.name ?? t("nav.switchWorkspaceGroup"));
  const roleLabel = activeWorkspace ? t(resolveWorkspaceRoleLabelKey(activeWorkspace.role)) : null;
  const principalLabel = connected ? formatPrincipalDisplayName(connected.whoami) : null;
  const statusLabel = isLocalVaultMode
    ? t("mobile.localVault.subtitle")
    : t(isOnline ? "mobile.settings.networkOnline" : "mobile.settings.networkOffline");
  const hostLabel = connected ? resolveServerHostLabel(connected.baseUrl) : null;
  const metaParts = isLocalVaultMode
    ? statusLabel
    : [principalLabel, roleLabel, statusLabel, hostLabel].filter(Boolean).join(" · ");
  let statusDotColor = theme.colors.warning;
  if (isLocalVaultMode) {
    statusDotColor = theme.colors.mutedForeground;
  } else if (isOnline) {
    statusDotColor = theme.colors.success;
  }

  return (
    <MobileCard
      testID="settings-workspace-header-card"
      surface="elevated"
      padding={14}
      accessibilityLabel={workspaceName}
      onPress={onPress}
    >
      <View style={styles.workspaceCardInner}>
        <View
          style={[
            styles.workspaceBadge,
            {
              backgroundColor: theme.colors.actionTintSubtle,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <LayersIcon size={20} color={theme.colors.actionTint} />
        </View>
        <View style={styles.workspaceText}>
          <View style={styles.workspaceTitleRow}>
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.25}
              style={[styles.workspaceEyebrow, { color: theme.colors.mutedForeground }]}
            >
              {isLocalVaultMode
                ? t("mobile.localVault.badge")
                : t("mobile.settings.currentWorkspace")}
            </Text>
            {isLocalVaultMode ? (
              <MobileBadge tone="default" size="sm" label={t("mobile.localVault.badge")} />
            ) : null}
          </View>
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.3}
            style={[styles.workspaceName, { color: theme.colors.foreground }]}
          >
            {workspaceName}
          </Text>
          <View style={styles.workspaceMetaRow}>
            <View
              style={[
                styles.summaryDot,
                { backgroundColor: statusDotColor },
              ]}
            />
            <Text
              numberOfLines={1}
              maxFontSizeMultiplier={1.2}
              style={[styles.workspaceMeta, { color: theme.colors.mutedForeground }]}
            >
              {metaParts}
            </Text>
          </View>
        </View>
        <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
      </View>
    </MobileCard>
  );
}

function resolveSettingsSyncSummary(input: {
  readonly isLocalVaultMode: boolean;
  readonly protocolBlocked: boolean;
  readonly conflictCount: number;
  readonly deadLetterCount: number;
  readonly effectivePending: number;
  readonly isOnline: boolean;
  readonly lastSyncAt: string | null | undefined;
  readonly locale: InkadeLocale;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
  readonly theme: ReturnType<typeof useMobileTheme>["theme"];
}): { readonly summary: string; readonly dotColor: string } {
  const { t, theme } = input;
  if (input.isLocalVaultMode) {
    return { summary: t("mobile.localVault.badge"), dotColor: theme.colors.mutedForeground };
  }
  if (input.protocolBlocked) {
    return { summary: t("mobile.settings.protocolBlockedSummary"), dotColor: theme.colors.destructive };
  }
  if (input.conflictCount > 0) {
    return {
      summary: t("mobile.settings.conflictsSummary", { count: input.conflictCount }),
      dotColor: theme.colors.destructive,
    };
  }
  if (input.deadLetterCount > 0) {
    return {
      summary: t("mobile.settings.deadLettersSummary", { count: input.deadLetterCount }),
      dotColor: theme.colors.destructive,
    };
  }
  if (input.effectivePending > 0) {
    return {
      summary: t("mobile.settings.pendingSummary", { count: input.effectivePending }),
      dotColor: theme.colors.warning,
    };
  }
  if (!input.isOnline) {
    return { summary: t("mobile.settings.networkOffline"), dotColor: theme.colors.warning };
  }
  if (input.lastSyncAt) {
    return {
      summary: t("mobile.settings.syncedAt", {
        time: formatRelativeTime(input.lastSyncAt, { locale: input.locale }),
      }),
      dotColor: theme.colors.success,
    };
  }
  return { summary: t("sync.neverSynced"), dotColor: theme.colors.mutedForeground };
}

function buildRuntimeTopologyItems(
  runtimeTopology: NonNullable<ReturnType<typeof useInkadeStorageBuckets>["data"]>["runtimeTopology"],
  t: ReturnType<typeof useInkadeTranslation>["t"],
  theme: ReturnType<typeof useMobileTheme>["theme"],
): readonly SettingsTelemetryItem[] | null {
  if (!runtimeTopology) return null;
  let driverLabel = t("mobile.settings.runtimeTopologyDriverLocal");
  if (runtimeTopology.blobDriver === "s3") {
    driverLabel = runtimeTopology.blobBucket
      ? t("mobile.settings.runtimeTopologyDriverS3WithBucket", { bucket: runtimeTopology.blobBucket })
      : t("mobile.settings.runtimeTopologyDriverS3");
  }
  const workerLabel =
    runtimeTopology.workerMode === "remote"
      ? t("mobile.settings.runtimeTopologyWorkerRemote")
      : t("mobile.settings.runtimeTopologyWorkerEmbedded");
  const failedTotal = runtimeTopology.failedFtsJobs + runtimeTopology.failedWorkerJobs;
  const hasFailed = failedTotal > 0;
  return [
    { label: t("mobile.settings.runtimeTopologyStorageDriver"), value: driverLabel, numberOfLines: 1 },
    { label: t("mobile.settings.runtimeTopologyWorkerMode"), value: workerLabel },
    {
      label: t("mobile.settings.runtimeTopologyActiveQueues"),
      value: t("mobile.settings.runtimeTopologyQueuesValue", {
        count:
          runtimeTopology.pendingFtsJobs +
          runtimeTopology.pendingWorkerJobs +
          runtimeTopology.leasedWorkerJobs,
        fts: runtimeTopology.pendingFtsJobs,
        worker: runtimeTopology.pendingWorkerJobs + runtimeTopology.leasedWorkerJobs,
      }),
    },
    {
      label: t("mobile.settings.runtimeTopologyFailedJobs"),
      value: t("mobile.settings.runtimeTopologyFailedValue", {
        count: failedTotal,
        fts: runtimeTopology.failedFtsJobs,
        worker: runtimeTopology.failedWorkerJobs,
      }),
      valueColor: hasFailed ? theme.colors.destructive : undefined,
      statusDotColor: hasFailed ? theme.colors.destructive : theme.colors.success,
    },
  ];
}

/**
 * Grouped Settings Hub rendered inside `app/settings.tsx`.
 * Order: Workspace & identity -> Appearance & reading -> Sync & backup ->
 * Preferences & shortcuts -> Connection / Sign out (with collapsible technical details).
 */
export function SettingsHubContent({
  onScrolledChange,
}: {
  readonly onScrolledChange: (scrolled: boolean) => void;
}): React.ReactElement {
  const router = useRouter();
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { theme, prefs } = useMobileTheme();
  const { width: screenWidth } = useWindowDimensions();
  const isNarrowScreen = screenWidth < 400;
  const insets = useSafeAreaInsets();
  const queryClient = useQueryClient();
  const sdkClient = useInkadeClient();
  const localVaultSession = useOptionalLocalVaultSession();
  const connection = useAppStore((s) => s.connection);
  const isLocalVaultMode = useIsLocalVaultMode();
  const connected = !isLocalVaultMode && connection.status === "connected" ? connection : null;
  const bucketsQuery = useInkadeStorageBuckets({ enabled: connected !== null });
  const preferencesQuery = useInkadePreferences({ enabled: connected !== null });
  const runtimeTopology = bucketsQuery.data?.runtimeTopology;
  const isOnline = useAppStore((s) => s.isOnline);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const setHapticsEnabled = useAppStore((s) => s.setHapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const syncState = useSyncEngineState();
  const { conflicts } = useSyncConflicts();
  const { deadLetters } = useSyncDeadLetters();
  const [blockedUnsyncedOutcome, setBlockedUnsyncedOutcome] = useState<SignOutOutcome | null>(null);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [exportingBackup, setExportingBackup] = useState(false);
  const [aiUpdating, setAiUpdating] = useState(false);

  const effectivePending = syncState?.pendingCount ?? pendingMutationCount;
  const conflictCount = Math.max(conflicts.length, syncState?.conflictCount ?? 0);
  const deadLetterCount = Math.max(
    deadLetters.length,
    deadLetterMutationCount,
    syncState?.deadLetterCount ?? 0,
  );
  const protocolBlocked = !isLocalVaultMode && Boolean(syncState?.protocolMismatchBlocked);
  const showAiShortcuts = preferencesQuery.data?.preferences.layout.showAiShortcuts ?? true;

  const { summary: syncSummary, dotColor: syncDotColor } = resolveSettingsSyncSummary({
    isLocalVaultMode,
    protocolBlocked,
    conflictCount,
    deadLetterCount,
    effectivePending,
    isOnline,
    lastSyncAt: syncState?.lastSyncAt,
    locale,
    t,
    theme,
  });

  const appearanceSummary = `${t(resolveSurfaceLabelKey(prefs.surface))} · ${t(
    resolveAccentLabelKey(prefs.accent),
  )}`;
  const readingSummary = `${t(resolveReaderFontLabelKey(prefs.readerFont))} · ${t(
    resolveFontSizeLabelKey(prefs.fontSize),
  )}`;

  const scrollPaddingBottom = insets.bottom > 0 ? insets.bottom + 28 + 16 : 48;
  const handleScroll = useCallback(
    (evt: NativeSyntheticEvent<NativeScrollEvent>): void => {
      onScrolledChange(evt.nativeEvent.contentOffset.y > 4);
    },
    [onScrolledChange],
  );
  const handleSelectLocale = (next: InkadeLocale): void => {
    if (next === locale) return;
    writeKvString(MOBILE_KV_KEYS.locale, next);
    setInkadeLocale(next);
  };

  const handleToggleAiShortcuts = async (next: boolean): Promise<void> => {
    if (!connected || aiUpdating) return;
    setAiUpdating(true);
    try {
      const saved = await sdkClient.preferences.update({ layout: { showAiShortcuts: next } });
      queryClient.setQueryData(inkadeQueryKeys.preferences(), saved);
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setAiUpdating(false);
    }
  };

  const handleExportLocalBackup = async (): Promise<void> => {
    if (!localVaultSession || exportingBackup) return;
    setExportingBackup(true);
    try {
      const exported = await exportAndPersistLocalVaultZip(localVaultSession);
      if (!exported.persisted) {
        showToast({
          message: t("mobile.settings.exportLocalBackupPersistFailed", {
            error: exported.persistError ?? t("common.unknownError"),
          }),
          tone: "error",
        });
      } else if (exported.completeness === "partial") {
        showToast({
          message: t("mobile.settings.exportLocalBackupPartial", {
            count: exported.missingBlobs.length,
          }),
          tone: "warning",
        });
      } else {
        showToast({
          message: t("mobile.settings.exportLocalBackupSuccess", {
            completeness: t("mobile.settings.exportLocalBackupCompleteLabel"),
          }),
          tone: "success",
        });
      }
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    } finally {
      setExportingBackup(false);
    }
  };

  const onSignedOut = () => router.replace("/connect");
  const runInteractiveSignOut = async (forceDiscardUnsynced = false): Promise<void> => {
    try {
      const outcome = await requestInteractiveMobileSignOut(
        onSignedOut,
        forceDiscardUnsynced ? { forceDiscardUnsynced: true } : undefined,
      );
      if (!forceDiscardUnsynced && outcome.remoteStatus === "blocked_unsynced") {
        setBlockedUnsyncedOutcome(outcome);
      }
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };
  const handleRequestSignOut = (): Promise<void> => runInteractiveSignOut(false);
  const handleConfirmForceSignOut = (): Promise<void> => runInteractiveSignOut(true);

  const connectionTelemetryItems: readonly SettingsTelemetryItem[] = [
    {
      label: t("mobile.settings.serverUrlLabel"),
      value: connected?.baseUrl ?? t("common.none"),
      numberOfLines: 1,
    },
    {
      label: t("mobile.settings.principalLabel"),
      value: formatPrincipalDisplayName(connected?.whoami, t("common.none")),
    },
    {
      label: t("settings.workspaceIdLabel"),
      value: connected?.whoami.workspaceId ?? t("common.none"),
      numberOfLines: 1,
    },
    {
      label: t("mobile.settings.visibleSpacesLabel"),
      value: String(connected?.whoami.visibleSpaces.length ?? 0),
    },
  ];

  const runtimeTopologyItems = buildRuntimeTopologyItems(runtimeTopology, t, theme);

  const unsynced = blockedUnsyncedOutcome?.unsynced;

  return (
    <>
      <ScrollView
        style={styles.scroll}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        contentContainerStyle={[
          styles.content,
          { paddingHorizontal: theme.spacing.screenX, paddingBottom: scrollPaddingBottom },
        ]}
      >
        <SettingsWorkspaceBannerCard
          onPress={() => router.push(isLocalVaultMode ? "/connect" : "/settings/workspace")}
        />

        <View style={styles.group}>
          <MobileSectionHeader tone="eyebrow" title={t("mobile.settings.groupAppearanceReading")} />
          <InsetGroup surface="elevated" padding={16}>
            <MobileRow
              testID="settings-appearance-row"
              surface="elevated"
              inset="none"
              showDivider
              leading={<PaletteIcon size={19} color={theme.colors.actionTint} />}
              title={t("mobile.settings.appearanceTheme")}
              trailing={<SettingsHubRowTrailing summary={appearanceSummary} />}
              onPress={() => router.push("/settings/appearance")}
            />
            <MobileRow
              testID="settings-reading-row"
              surface="elevated"
              inset="none"
              leading={<BookIcon size={19} color={theme.colors.actionTint} />}
              title={t("mobile.settings.readingTypography")}
              trailing={<SettingsHubRowTrailing summary={readingSummary} />}
              onPress={() => router.push("/settings/reading")}
            />
          </InsetGroup>
        </View>

        <View style={styles.group}>
          <MobileSectionHeader tone="eyebrow" title={t("mobile.settings.groupSyncHealth")} />
          <InsetGroup surface="elevated" padding={16}>
            <MobileRow
              testID="settings-sync-health-row"
              surface="elevated"
              inset="none"
              showDivider={isLocalVaultMode}
              leading={<RefreshIcon size={19} color={theme.colors.actionTint} />}
              title={t("mobile.settings.syncHealth")}
              trailing={
                <SettingsHubRowTrailing summary={syncSummary} summaryDotColor={syncDotColor} />
              }
              onPress={() => router.push("/settings/sync")}
            />
            {isLocalVaultMode ? (
              <MobileRow
                testID="settings-export-local-backup-row"
                surface="elevated"
                inset="none"
                leading={<DownloadMinimalisticIcon size={19} color={theme.colors.actionTint} />}
                title={t("mobile.settings.exportLocalBackupBtn")}
                subtitle={t("mobile.settings.exportLocalBackupDesc")}
                disabled={exportingBackup || !localVaultSession}
                onPress={() => void handleExportLocalBackup()}
              />
            ) : null}
          </InsetGroup>
        </View>

        <View style={styles.group}>
          <MobileSectionHeader tone="eyebrow" title={t("mobile.settings.groupExperience")} />
          <InsetGroup testID="settings-experience-card" surface="elevated" padding={16}>
            <MobileRow
              testID="settings-haptics-row"
              surface="elevated"
              inset="none"
              showDivider
              leading={<Tuning2Icon size={19} color={theme.colors.actionTint} />}
              title={t("mobile.settings.hapticsLabel")}
              subtitle={t("mobile.settings.hapticsDesc")}
              trailing={
                <MobileSwitch
                  testID="settings-haptics-switch"
                  accessibilityLabel={t("mobile.settings.hapticsLabel")}
                  value={hapticsEnabled}
                  onValueChange={setHapticsEnabled}
                />
              }
            />
            <MobileRow
              testID="settings-ai-shortcuts-row"
              surface="elevated"
              inset="none"
              showDivider
              leading={<StarsMinimalisticIcon size={19} color={theme.colors.actionTint} />}
              title={t("mobile.settings.aiShortcutsLabel")}
              subtitle={
                isLocalVaultMode
                  ? t("mobile.settings.aiShortcutsRequiresServer")
                  : t("mobile.settings.aiShortcutsDesc")
              }
              trailing={
                <MobileSwitch
                  testID="settings-ai-shortcuts-switch"
                  accessibilityLabel={t("mobile.settings.aiShortcutsLabel")}
                  disabled={isLocalVaultMode || aiUpdating}
                  value={showAiShortcuts}
                  onValueChange={(next) => void handleToggleAiShortcuts(next)}
                />
              }
            />
            <MobileRow
              testID="settings-language-row"
              surface="elevated"
              inset="none"
              leading={<GlobalIcon size={19} color={theme.colors.actionTint} />}
              title={t("mobile.settings.language")}
              subtitle={t("mobile.settings.languageDescription")}
              trailing={
                isNarrowScreen ? undefined : (
                  <View style={styles.languageOptions}>
                    {LANGUAGE_OPTIONS.map((option) => (
                      <MobileChip
                        key={option.value}
                        testID={`settings-language-${option.value}`}
                        label={t(option.labelKey)}
                        selected={locale === option.value}
                        onPress={() => handleSelectLocale(option.value)}
                      />
                    ))}
                  </View>
                )
              }
            />
            {isNarrowScreen ? (
              <View style={styles.languageOptionsStacked}>
                {LANGUAGE_OPTIONS.map((option) => (
                  <MobileChip
                    key={option.value}
                    testID={`settings-language-${option.value}`}
                    label={t(option.labelKey)}
                    selected={locale === option.value}
                    onPress={() => handleSelectLocale(option.value)}
                  />
                ))}
              </View>
            ) : null}
          </InsetGroup>
        </View>

        <View style={styles.group}>
          <MobileSectionHeader
            tone="eyebrow"
            title={isLocalVaultMode ? t("mobile.settings.connectSyncTitle") : t("mobile.settings.groupConnectionDanger")}
          />
          {isLocalVaultMode ? (
            <MobileCard testID="settings-local-connect-card" surface="elevated" padding={14}>
              <View style={styles.cardSection}>
                <Text
                  maxFontSizeMultiplier={1.25}
                  style={[styles.dangerDesc, { color: theme.colors.mutedForeground }]}
                >
                  {t("mobile.settings.connectSyncDesc")}
                </Text>
                <MobileButton
                  testID="settings-connect-server-btn"
                  variant="primary"
                  size="lg"
                  label={t("mobile.settings.connectSyncBtn")}
                  onPress={() => router.push("/connect")}
                />
              </View>
            </MobileCard>
          ) : (
            <MobileCard testID="settings-danger-zone" surface="elevated" padding={14}>
              <View style={styles.cardSection}>
                <Text
                  maxFontSizeMultiplier={1.25}
                  style={[styles.dangerDesc, { color: theme.colors.mutedForeground }]}
                >
                  {t("mobile.settings.dangerZoneDesc")}
                </Text>
                <HoldConfirmButton
                  icon={<ServerIcon size={16} color={theme.colors.destructive} />}
                  label={t("mobile.settings.switchServerBtn")}
                  holdingLabel={t("mobile.common.keepHolding")}
                  onConfirm={() => void handleRequestSignOut()}
                />
              </View>
            </MobileCard>
          )}
        </View>

        <View style={styles.group} testID="settings-connection-card">
          <Pressable
            testID="settings-advanced-details-toggle"
            accessibilityRole="button"
            accessibilityState={{ expanded: advancedOpen }}
            onPress={() => setAdvancedOpen((prev) => !prev)}
            style={[
              styles.advancedHeader,
              {
                backgroundColor: theme.colors.elevatedSurface,
                borderRadius: theme.radii.control,
                borderColor: theme.colors.surfaceRim,
              },
            ]}
          >
            <View style={styles.workspaceText}>
              <Text style={[styles.archTitle, { color: theme.colors.foreground }]}>
                {t("mobile.settings.advancedDetailsToggle")}
              </Text>
              <Text style={[styles.archDesc, { color: theme.colors.mutedForeground }]}>
                {t("mobile.settings.advancedDetailsSubtitle")}
              </Text>
            </View>
            {advancedOpen ? (
              <AltArrowUpIcon size={18} color={theme.colors.statusIconForeground} />
            ) : (
              <AltArrowDownIcon size={18} color={theme.colors.statusIconForeground} />
            )}
          </Pressable>

          {advancedOpen ? (
            <View testID="settings-advanced-details-content" style={styles.group}>
              <Text
                maxFontSizeMultiplier={1.25}
                style={[styles.diagnosticsTitle, { color: theme.colors.mutedForeground }]}
              >
                {t("mobile.settings.connectionDiagnostics")}
              </Text>
              <SettingsTelemetryList
                testID="settings-connection-telemetry-card"
                surface="elevated"
                items={connectionTelemetryItems}
              />
              <View style={styles.archBlock}>
                <Text
                  maxFontSizeMultiplier={1.25}
                  style={[styles.archTitle, { color: theme.colors.foreground }]}
                >
                  {t("mobile.settings.connectionArchTitle")}
                </Text>
                <Text
                  maxFontSizeMultiplier={1.25}
                  style={[styles.archDesc, { color: theme.colors.mutedForeground }]}
                >
                  {t("mobile.settings.connectionArchDesc")}
                </Text>
              </View>
              {runtimeTopologyItems ? (
                <View style={styles.group} testID="settings-runtime-topology-card">
                  <MobileSectionHeader
                    tone="eyebrow"
                    title={t("mobile.settings.runtimeTopologyTitle")}
                  />
                  <SettingsTelemetryList
                    testID="settings-runtime-topology-list"
                    surface="elevated"
                    items={runtimeTopologyItems}
                  />
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      </ScrollView>

      <ConfirmActionSheet
        visible={blockedUnsyncedOutcome !== null}
        title={t("mobile.settings.signOutBlockedUnsyncedTitle")}
        description={t("mobile.settings.signOutBlockedUnsyncedMessage", {
          pending: unsynced?.pendingCount ?? 0,
          conflicts: unsynced?.conflictCount ?? 0,
          deadLetters: unsynced?.deadLetterCount ?? 0,
          attachments: unsynced?.pendingBlobCount ?? 0,
          mergeReviews: unsynced?.mergeReviewCount ?? 0,
          errors: unsynced?.inspectionErrors ?? 0,
        })}
        confirmLabel={t("mobile.settings.signOutBlockedUnsyncedDiscard")}
        cancelLabel={t("mobile.common.cancel")}
        tone="destructive"
        testID="settings-signout-discard-confirm"
        onConfirm={() => {
          setBlockedUnsyncedOutcome(null);
          void handleConfirmForceSignOut();
        }}
        onClose={() => setBlockedUnsyncedOutcome(null)}
      />
    </>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { paddingTop: 12, gap: 20 },
  group: { gap: 8 },
  navRight: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: "50%", flexShrink: 1 },
  summaryDot: { width: 7, height: 7, borderRadius: 4, flexShrink: 0 },
  navSummary: { fontSize: 13.5, lineHeight: 19, flexShrink: 1 },
  workspaceCardInner: { flexDirection: "row", alignItems: "center", gap: 12 },
  workspaceBadge: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
  workspaceText: { flex: 1, gap: 2 },
  workspaceEyebrow: { fontSize: 12, lineHeight: 16, fontWeight: "500" },
  workspaceTitleRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  workspaceName: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  workspaceMetaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  workspaceMeta: { fontSize: 12.5, lineHeight: 17, flexShrink: 1 },
  languageOptions: { flexDirection: "row", alignItems: "center", gap: 6 },
  languageOptionsStacked: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: 8,
    paddingBottom: 12,
    paddingLeft: 31,
  },
  cardSection: { gap: 12 },
  advancedHeader: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    paddingHorizontal: 14,
    paddingVertical: 12,
    borderWidth: StyleSheet.hairlineWidth,
  },
  diagnosticsTitle: { fontSize: 12.5, lineHeight: 17, fontWeight: "600", paddingHorizontal: 4 },
  archBlock: { gap: 3, paddingHorizontal: 4 },
  archTitle: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  archDesc: { fontSize: 12.5, lineHeight: 18 },
  dangerDesc: { fontSize: 13, lineHeight: 18 },
});
