import { formatRelativeTime } from "@inkade/core";
import {
  setInkadeLocale,
  useInkadeLocale,
  useInkadeTranslation,
  type InkadeLocale,
} from "@inkade/i18n";
import {
  useSyncConflicts,
  useSyncDeadLetters,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { BookIcon } from "@solar-icons/react-native/linear/book";
import { GlobalIcon } from "@solar-icons/react-native/linear/global";
import { PaletteIcon } from "@solar-icons/react-native/linear/palette";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import { Tuning2Icon } from "@solar-icons/react-native/linear/tuning-2";
import React, { useCallback } from "react";
import {
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { requestInteractiveMobileSignOut } from "../../api/client.ts";
import { HoldConfirmButton } from "../../components/HoldConfirmButton.tsx";
import { MobileChip } from "../../components/native/index.ts";
import { triggerSelectionHaptic } from "../../lib/haptics.ts";
import { formatPrincipalDisplayName } from "../../lib/view-models.ts";
import { writeKvString } from "../../storage/kv.ts";
import { MOBILE_KV_KEYS } from "../../storage/keys.ts";
import { useAppStore } from "../../store/app-store.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import {
  resolveFontSizeLabelKey,
  resolveReaderFontLabelKey,
  resolveSkinNameKey,
  resolveSurfaceLabelKey,
  type SettingsHubSheetTarget,
} from "./settings-helpers.ts";
import {
  SettingsGroupCard,
  SettingsGroupHeading,
  SettingsInlineRow,
  SettingsNavRow,
  SettingsTelemetryCard,
  SettingsWorkspaceHeaderCard,
  TelemetryRow,
} from "./SettingsHubPrimitives.tsx";

const LANGUAGE_OPTIONS: readonly {
  readonly value: InkadeLocale;
  readonly labelKey: "mobile.settings.localeZhCn" | "mobile.settings.localeEnUs";
}[] = [
  { value: "zh-CN", labelKey: "mobile.settings.localeZhCn" },
  { value: "en-US", labelKey: "mobile.settings.localeEnUs" },
];

/** Off-state switch colors that stay legible on the 4-step dark surfaces and on light groupedCanvas. */
function resolveHapticsOffThumbColor(isDark: boolean): string {
  return isDark ? "#A1A1AA" : "#FFFFFF";
}

function resolveHapticsOffTrackColor(isDark: boolean): string {
  return isDark ? "#333742" : "#D4D7DE";
}

export function SettingsHubContent({
  onOpenSheet,
  onScrolledChange,
}: {
  readonly onOpenSheet: (target: SettingsHubSheetTarget) => void;
  readonly onScrolledChange: (scrolled: boolean) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const { theme, prefs } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const setHapticsEnabled = useAppStore((s) => s.setHapticsEnabled);

  const syncState = useSyncEngineState();
  const { conflicts } = useSyncConflicts();
  const { deadLetters } = useSyncDeadLetters();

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
    resolveSkinNameKey(prefs.uiSkinId),
  )}`;
  const readingSummary = `${t(resolveReaderFontLabelKey(prefs.readerFont))} · ${t(
    resolveFontSizeLabelKey(prefs.fontSize),
  )}`;

  const connected = connection.status === "connected" ? connection : null;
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

  return (
    <ScrollView
      style={styles.scroll}
      onScroll={handleScroll}
      scrollEventThrottle={16}
      contentContainerStyle={[
        styles.content,
        { paddingHorizontal: theme.spacing.screenX, paddingBottom: scrollPaddingBottom },
      ]}
    >
      <SettingsWorkspaceHeaderCard onPress={() => onOpenSheet("workspace")} />

      <View style={styles.group}>
        <SettingsGroupHeading title={t("mobile.settings.groupAppearanceReading")} />
        <SettingsGroupCard>
          <SettingsNavRow
            testID="settings-appearance-row"
            leading={<PaletteIcon size={19} color={theme.colors.actionTint} />}
            title={t("mobile.settings.appearanceTheme")}
            summary={appearanceSummary}
            onPress={() => onOpenSheet("appearance")}
          />
          <SettingsNavRow
            testID="settings-reading-row"
            showDivider
            leading={<BookIcon size={19} color={theme.colors.actionTint} />}
            title={t("mobile.settings.readingTypography")}
            summary={readingSummary}
            onPress={() => onOpenSheet("reading")}
          />
        </SettingsGroupCard>
      </View>

      <View style={styles.group}>
        <SettingsGroupHeading title={t("mobile.settings.groupSyncHealth")} />
        <SettingsGroupCard>
          <SettingsNavRow
            testID="settings-sync-health-row"
            leading={<RefreshIcon size={19} color={theme.colors.actionTint} />}
            title={t("mobile.settings.syncHealth")}
            summary={syncSummary}
            summaryDotColor={syncDotColor}
            onPress={() => onOpenSheet("sync")}
          />
        </SettingsGroupCard>
      </View>

      <View style={styles.group}>
        <SettingsGroupHeading title={t("mobile.settings.groupExperience")} />
        <SettingsGroupCard testID="settings-experience-card">
          <SettingsInlineRow
            testID="settings-haptics-row"
            leading={<Tuning2Icon size={19} color={theme.colors.actionTint} />}
            title={t("mobile.settings.hapticsLabel")}
            description={t("mobile.settings.hapticsDesc")}
            trailing={
              <Switch
                testID="settings-haptics-switch"
                value={hapticsEnabled}
                onValueChange={(next) => {
                  void triggerSelectionHaptic(hapticsEnabled);
                  setHapticsEnabled(next);
                }}
                thumbColor={
                  hapticsEnabled
                    ? theme.colors.actionTintOnSolid
                    : resolveHapticsOffThumbColor(theme.isDark)
                }
                ios_backgroundColor={resolveHapticsOffTrackColor(theme.isDark)}
                trackColor={{
                  false: resolveHapticsOffTrackColor(theme.isDark),
                  true: theme.colors.actionTint,
                }}
              />
            }
          />
          <SettingsInlineRow
            testID="settings-language-row"
            showDivider
            leading={<GlobalIcon size={19} color={theme.colors.actionTint} />}
            title={t("mobile.settings.language")}
            description={t("mobile.settings.languageDescription")}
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
        </SettingsGroupCard>
      </View>

      <View style={styles.group}>
        <SettingsGroupHeading title={t("mobile.settings.groupConnectionDanger")} />
        <SettingsGroupCard testID="settings-connection-card">
          <View style={styles.cardSection}>
            <Text
              maxFontSizeMultiplier={1.25}
              style={[styles.cardSectionTitle, { color: theme.colors.foreground }]}
            >
              {t("mobile.settings.connectionDiagnostics")}
            </Text>
            <SettingsTelemetryCard testID="settings-connection-telemetry-card">
              <TelemetryRow
                label={t("mobile.settings.serverUrlLabel")}
                value={connected?.baseUrl ?? t("common.none")}
                numberOfLines={1}
              />
              <TelemetryRow
                label={t("mobile.settings.principalLabel")}
                value={formatPrincipalDisplayName(connected?.whoami, t("common.none"))}
              />
              <TelemetryRow
                label={t("settings.workspaceIdLabel")}
                value={connected?.whoami.workspaceId ?? t("common.none")}
                numberOfLines={1}
              />
              <TelemetryRow
                label={t("mobile.settings.visibleSpacesLabel")}
                value={String(connected?.whoami.visibleSpaces.length ?? 0)}
                isLast
              />
            </SettingsTelemetryCard>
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
        </SettingsGroupCard>
      </View>

      <View style={styles.group}>
        <SettingsGroupHeading title={t("mobile.settings.dangerZone")} />
        <SettingsGroupCard testID="settings-danger-zone">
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
              onConfirm={() => void requestInteractiveMobileSignOut()}
            />
          </View>
        </SettingsGroupCard>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: { flex: 1 },
  content: { paddingTop: 12, gap: 20 },
  group: { gap: 8 },
  languageOptions: { flexDirection: "row", alignItems: "center", gap: 6 },
  cardSection: { padding: 14, gap: 12 },
  cardSectionTitle: { fontSize: 15, lineHeight: 20, fontWeight: "600" },
  archBlock: { gap: 3 },
  archTitle: { fontSize: 13.5, lineHeight: 18, fontWeight: "600" },
  archDesc: { fontSize: 12.5, lineHeight: 18 },
  dangerDesc: { fontSize: 13, lineHeight: 18 },
});
