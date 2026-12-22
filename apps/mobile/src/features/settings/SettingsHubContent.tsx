import { formatRelativeTime } from "@inkade/core";
import {
  setInkadeLocale,
  useInkadeLocale,
  useInkadeTranslation,
  type InkadeLocale,
} from "@inkade/i18n";
import {
  useInkadeStorageBuckets,
  useSyncConflicts,
  useSyncDeadLetters,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { BookIcon } from "@solar-icons/react-native/linear/book";
import { GlobalIcon } from "@solar-icons/react-native/linear/global";
import { LayersIcon } from "@solar-icons/react-native/linear/layers";
import { PaletteIcon } from "@solar-icons/react-native/linear/palette";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import { Tuning2Icon } from "@solar-icons/react-native/linear/tuning-2";
import { useRouter } from "expo-router";
import React, { useCallback, useState } from "react";
import {
  ScrollView,
  StyleSheet,
  Text,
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
  MobileCard,
  MobileChip,
  MobileRow,
  MobileSectionHeader,
  MobileSwitch,
} from "../../components/native/index.ts";
import { formatErrorMessage } from "../../lib/errors.ts";
import { formatPrincipalDisplayName } from "../../lib/view-models.ts";
import { MOBILE_KV_KEYS } from "../../storage/keys.ts";
import { writeKvString } from "../../storage/kv.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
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
  { value: "zh-CN", labelKey: "mobile.settings.localeZhCn" },
  { value: "en-US", labelKey: "mobile.settings.localeEnUs" },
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

  const connected = connection.status === "connected" ? connection : null;
  const whoami = connected?.whoami ?? null;
  const workspaces = whoami?.workspaces ?? [];
  const activeWorkspaceId = storeActiveWorkspaceId ?? whoami?.workspaceId ?? null;
  const activeWorkspace =
    workspaces.find((item) => item.workspaceId === activeWorkspaceId) ?? workspaces[0] ?? null;
  const workspaceName = activeWorkspace?.name ?? t("nav.switchWorkspaceGroup");
  const roleLabel = activeWorkspace ? t(resolveWorkspaceRoleLabelKey(activeWorkspace.role)) : null;
  const statusLabel = t(
    isOnline ? "mobile.settings.networkOnline" : "mobile.settings.networkOffline",
  );
  const hostLabel = resolveServerHostLabel(connected?.baseUrl) || t("common.none");
  const metaParts = [roleLabel, statusLabel, hostLabel].filter(Boolean).join(" · ");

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
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={1.25}
            style={[styles.workspaceEyebrow, { color: theme.colors.mutedForeground }]}
          >
            {t("mobile.settings.currentWorkspace")}
          </Text>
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
                { backgroundColor: isOnline ? theme.colors.success : theme.colors.warning },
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

/**
 * Grouped Settings Hub rendered inside `app/settings.tsx`.
 * Every sub-flow navigates via native expo-router Stack routes (`/settings/*`).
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
  const insets = useSafeAreaInsets();
  const connection = useAppStore((s) => s.connection);
  const connected = connection.status === "connected" ? connection : null;
  const bucketsQuery = useInkadeStorageBuckets({ enabled: connected !== null });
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

  const effectivePending = syncState?.pendingCount ?? pendingMutationCount;
  const conflictCount = Math.max(conflicts.length, syncState?.conflictCount ?? 0);
  const deadLetterCount = Math.max(
    deadLetters.length,
    deadLetterMutationCount,
    syncState?.deadLetterCount ?? 0,
  );
  const protocolBlocked = Boolean(syncState?.protocolMismatchBlocked);

  let syncSummary = t("sync.neverSynced");
  let syncDotColor = theme.colors.mutedForeground;
  if (protocolBlocked) {
    syncSummary = t("mobile.settings.protocolBlockedSummary");
    syncDotColor = theme.colors.destructive;
  } else if (conflictCount > 0) {
    syncSummary = t("mobile.settings.conflictsSummary", { count: conflictCount });
    syncDotColor = theme.colors.destructive;
  } else if (deadLetterCount > 0) {
    syncSummary = t("mobile.settings.deadLettersSummary", { count: deadLetterCount });
    syncDotColor = theme.colors.destructive;
  } else if (effectivePending > 0) {
    syncSummary = t("mobile.settings.pendingSummary", { count: effectivePending });
    syncDotColor = theme.colors.warning;
  } else if (!isOnline) {
    syncSummary = t("mobile.settings.networkOffline");
    syncDotColor = theme.colors.warning;
  } else if (syncState?.lastSyncAt) {
    syncSummary = t("mobile.settings.syncedAt", {
      time: formatRelativeTime(syncState.lastSyncAt, { locale }),
    });
    syncDotColor = theme.colors.success;
  }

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

  const onSignedOut = () => router.replace("/connect");
  const handleRequestSignOut = async (): Promise<void> => {
    try {
      const outcome = await requestInteractiveMobileSignOut(onSignedOut);
      if (outcome.remoteStatus === "blocked_unsynced") {
        setBlockedUnsyncedOutcome(outcome);
      }
    } catch (error) {
      showToast({ message: formatErrorMessage(error, t), tone: "error" });
    }
  };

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

  let runtimeStorageDriverLabel = "";
  let runtimeWorkerModeLabel = "";
  let runtimeQueuesValue = "";
  let runtimeFailedValue = "";
  let runtimeHasFailedJobs = false;
  if (runtimeTopology) {
    if (runtimeTopology.blobDriver === "s3") {
      runtimeStorageDriverLabel = runtimeTopology.blobBucket
        ? t("mobile.settings.runtimeTopologyDriverS3WithBucket", {
            bucket: runtimeTopology.blobBucket,
          })
        : t("mobile.settings.runtimeTopologyDriverS3");
    } else {
      runtimeStorageDriverLabel = t("mobile.settings.runtimeTopologyDriverLocal");
    }
    runtimeWorkerModeLabel =
      runtimeTopology.workerMode === "remote"
        ? t("mobile.settings.runtimeTopologyWorkerRemote")
        : t("mobile.settings.runtimeTopologyWorkerEmbedded");
    runtimeQueuesValue = t("mobile.settings.runtimeTopologyQueuesValue", {
      count:
        runtimeTopology.pendingFtsJobs +
        runtimeTopology.pendingWorkerJobs +
        runtimeTopology.leasedWorkerJobs,
      fts: runtimeTopology.pendingFtsJobs,
      worker: runtimeTopology.pendingWorkerJobs + runtimeTopology.leasedWorkerJobs,
    });
    runtimeHasFailedJobs =
      runtimeTopology.failedFtsJobs + runtimeTopology.failedWorkerJobs > 0;
    runtimeFailedValue = t("mobile.settings.runtimeTopologyFailedValue", {
      count: runtimeTopology.failedFtsJobs + runtimeTopology.failedWorkerJobs,
      fts: runtimeTopology.failedFtsJobs,
      worker: runtimeTopology.failedWorkerJobs,
    });
  }
  const runtimeTopologyItems: readonly SettingsTelemetryItem[] | null = runtimeTopology
    ? [
        {
          label: t("mobile.settings.runtimeTopologyStorageDriver"),
          value: runtimeStorageDriverLabel,
          numberOfLines: 1,
        },
        {
          label: t("mobile.settings.runtimeTopologyWorkerMode"),
          value: runtimeWorkerModeLabel,
        },
        {
          label: t("mobile.settings.runtimeTopologyActiveQueues"),
          value: runtimeQueuesValue,
        },
        {
          label: t("mobile.settings.runtimeTopologyFailedJobs"),
          value: runtimeFailedValue,
          valueColor: runtimeHasFailedJobs ? theme.colors.destructive : undefined,
          statusDotColor: runtimeHasFailedJobs
            ? theme.colors.destructive
            : theme.colors.success,
        },
      ]
    : null;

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
        <SettingsWorkspaceBannerCard onPress={() => router.push("/settings/workspace")} />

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
              leading={<RefreshIcon size={19} color={theme.colors.actionTint} />}
              title={t("mobile.settings.syncHealth")}
              trailing={
                <SettingsHubRowTrailing summary={syncSummary} summaryDotColor={syncDotColor} />
              }
              onPress={() => router.push("/settings/sync")}
            />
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
              testID="settings-language-row"
              surface="elevated"
              inset="none"
              leading={<GlobalIcon size={19} color={theme.colors.actionTint} />}
              title={t("mobile.settings.language")}
              subtitle={t("mobile.settings.languageDescription")}
              trailing={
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
              }
            />
          </InsetGroup>
        </View>

        <View style={styles.group} testID="settings-connection-card">
          <MobileSectionHeader tone="eyebrow" title={t("mobile.settings.groupConnectionDanger")} />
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

        <View style={styles.group}>
          <MobileSectionHeader tone="eyebrow" title={t("mobile.settings.dangerZone")} />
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
          void requestInteractiveMobileSignOut(onSignedOut, { forceDiscardUnsynced: true });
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
  navRight: { flexDirection: "row", alignItems: "center", gap: 6, maxWidth: 168 },
  summaryDot: { width: 7, height: 7, borderRadius: 4, flexShrink: 0 },
  navSummary: { fontSize: 13.5, lineHeight: 19, flexShrink: 1 },
  workspaceCardInner: { flexDirection: "row", alignItems: "center", gap: 12 },
  workspaceBadge: { width: 42, height: 42, alignItems: "center", justifyContent: "center" },
  workspaceText: { flex: 1, gap: 2 },
  workspaceEyebrow: { fontSize: 12, lineHeight: 16, fontWeight: "500" },
  workspaceName: { fontSize: 16, lineHeight: 22, fontWeight: "600" },
  workspaceMetaRow: { flexDirection: "row", alignItems: "center", gap: 6 },
  workspaceMeta: { fontSize: 12.5, lineHeight: 17, flexShrink: 1 },
  languageOptions: { flexDirection: "row", alignItems: "center", gap: 6 },
  cardSection: { gap: 12 },
  diagnosticsTitle: { fontSize: 12.5, lineHeight: 17, fontWeight: "600", paddingHorizontal: 4 },
  archBlock: { gap: 3, paddingHorizontal: 4 },
  archTitle: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  archDesc: { fontSize: 12.5, lineHeight: 18 },
  dangerDesc: { fontSize: 13, lineHeight: 18 },
});
