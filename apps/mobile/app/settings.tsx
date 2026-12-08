import {
  formatRelativeTime,
  type MobileAccentPreset,
  type MobilePaperMode,
  type MobileReaderFontSize,
  type UserPreferencesPatch,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import {
  useInkadeClient as useSdkInkadeClient,
  useInkadePreferences,
  useSyncConflicts,
  useSyncDeadLetters,
  useSyncEngineState,
} from "@inkade/sdk/react";
import { AltArrowRightIcon } from "@solar-icons/react-native/linear/alt-arrow-right";
import { PaletteIcon } from "@solar-icons/react-native/linear/palette";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import { ShieldWarningIcon } from "@solar-icons/react-native/linear/shield-warning";
import { Tuning2Icon } from "@solar-icons/react-native/linear/tuning-2";
import { useMutation } from "@tanstack/react-query";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  flushOfflineQueueNow,
  mobileQueryClient,
  signOutMobileSession,
} from "../src/api/client.ts";
import { InfoRow, MobileActionButton } from "../src/components/MobileShellPrimitives.tsx";
import {
  MobileChip,
  MobileHeader,
  MobileSegmentedControl,
  resolveReaderProseMetrics,
  type MobileSegmentedOption,
} from "../src/components/native/index.ts";
import {
  SkinSwatchGraphic,
  SurfacePillSelector,
} from "../src/features/settings/AppearanceSwatches.tsx";
import { ConflictResolutionSheet } from "../src/features/settings/ConflictResolutionSheet.tsx";
import { SkinPickerSheet } from "../src/features/settings/SkinPickerSheet.tsx";
import {
  ACCENT_OPTIONS,
  buildAccentPreferencesPatch,
  buildFontSizePreferencesPatch,
  buildPaperPreferencesPatch,
  buildSkinSwatchPreviews,
  buildSurfacePreferencesPatch,
  buildUiSkinPreferencesPatch,
  FONT_SIZE_OPTIONS,
  PAPER_OPTIONS,
  resolveAccentLabelKey,
  resolveFontSizeLabelKey,
  resolvePaperLabelKey,
  resolveSkinNameKey,
  resolveSyncPhaseLabelKey,
} from "../src/features/settings/settings-helpers.ts";
import { triggerSelectionHaptic } from "../src/lib/haptics.ts";
import { formatPrincipalDisplayName } from "../src/lib/view-models.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";
import {
  DARK_ACCENTS,
  LIGHT_ACCENTS,
  type SurfacePreference,
  type UiSkinId,
} from "../src/theme/tokens.ts";

function firstParam(raw: string | string[] | undefined): string | undefined {
  return Array.isArray(raw) ? raw[0] : raw;
}

export default function NativeSettingsScreen(): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const locale = i18n.language || "en-US";
  const params = useLocalSearchParams<{
    readonly section?: string | string[];
    readonly page?: string | string[];
  }>();
  const targetSection = (
    firstParam(params.section) ??
    firstParam(params.page) ??
    ""
  )
    .trim()
    .toLowerCase();
  const highlightConflicts = targetSection === "conflicts";

  const scrollRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const [sectionOffsets, setSectionOffsets] = useState<Readonly<Record<string, number>>>({});
  const scrolledTargetRef = useRef<string | null>(null);
  const {
    theme,
    prefs,
    setSurfacePreference,
    setAccentPreset,
    setUiSkinId,
    setFontSize,
    setPaperMode,
  } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const setHapticsEnabled = useAppStore((s) => s.setHapticsEnabled);

  const [skinSheetOpen, setSkinSheetOpen] = useState(false);
  const [conflictSheetOpen, setConflictSheetOpen] = useState(false);
  const [conflictRowFocused, setConflictRowFocused] = useState(highlightConflicts);
  const [scrolled, setScrolled] = useState(false);

  useEffect(() => {
    if (!highlightConflicts) {
      setConflictRowFocused(false);
      return;
    }
    setConflictRowFocused(true);
    const timer = setTimeout(() => {
      setConflictRowFocused(false);
    }, 2200);
    return () => {
      clearTimeout(timer);
    };
  }, [highlightConflicts]);

  const isConnected = connection.status === "connected";
  const connected = isConnected ? connection : null;
  const sdkClient = useSdkInkadeClient();

  useInkadePreferences({ enabled: isConnected && isOnline });
  const syncState = useSyncEngineState();
  const { conflicts } = useSyncConflicts();
  const { deadLetters } = useSyncDeadLetters();

  const updatePrefsMutation = useMutation({
    mutationFn: (patch: UserPreferencesPatch) => sdkClient.preferences.update(patch),
    onSuccess: (record) => {
      mobileQueryClient.setQueryData(inkadeQueryKeys.preferences(), record);
    },
  });

  const persistRemotePatch = useCallback(
    (patch: UserPreferencesPatch): void => {
      if (!isConnected || !isOnline) return;
      updatePrefsMutation.mutate(patch);
    },
    [isConnected, isOnline, updatePrefsMutation],
  );

  const handleSelectSurface = useCallback(
    (surface: SurfacePreference): void => {
      setSurfacePreference(surface);
      persistRemotePatch(buildSurfacePreferencesPatch(surface));
    },
    [persistRemotePatch, setSurfacePreference],
  );

  const handleSelectAccent = useCallback(
    (accent: MobileAccentPreset): void => {
      setAccentPreset(accent);
      persistRemotePatch(buildAccentPreferencesPatch(accent));
    },
    [persistRemotePatch, setAccentPreset],
  );

  const handleSelectSkin = useCallback(
    (skinId: UiSkinId): void => {
      setUiSkinId(skinId);
      persistRemotePatch(buildUiSkinPreferencesPatch(skinId));
    },
    [persistRemotePatch, setUiSkinId],
  );

  const handleSelectFontSize = useCallback(
    (size: MobileReaderFontSize): void => {
      setFontSize(size);
      persistRemotePatch(buildFontSizePreferencesPatch(size));
    },
    [persistRemotePatch, setFontSize],
  );

  const handleSelectPaper = useCallback(
    (paper: MobilePaperMode): void => {
      setPaperMode(paper);
      persistRemotePatch(buildPaperPreferencesPatch(paper));
    },
    [persistRemotePatch, setPaperMode],
  );

  const fontSizeOptions = useMemo<readonly MobileSegmentedOption<MobileReaderFontSize>[]>(
    () =>
      FONT_SIZE_OPTIONS.map((size) => ({
        value: size,
        label: t(resolveFontSizeLabelKey(size)),
      })),
    [t],
  );

  const paperOptions = useMemo<readonly MobileSegmentedOption<MobilePaperMode>[]>(
    () =>
      PAPER_OPTIONS.map((mode) => ({
        value: mode,
        label: t(resolvePaperLabelKey(mode)),
      })),
    [t],
  );

  const accentPaletteMap = theme.isDark ? DARK_ACCENTS : LIGHT_ACCENTS;
  const skinPreviews = useMemo(() => buildSkinSwatchPreviews(theme.isDark), [theme.isDark]);
  const activeSkinSwatch = useMemo(
    () => skinPreviews.find((s) => s.id === prefs.uiSkinId) ?? skinPreviews[0],
    [prefs.uiSkinId, skinPreviews],
  );
  const proseMetrics = resolveReaderProseMetrics(theme);
  const effectivePending = syncState?.pendingCount ?? pendingMutationCount;
  const conflictCount = conflicts.length;
  const deadLetterCount = deadLetters.length;
  const hasConflicts = conflictCount > 0;
  const showTransientConflictFocus = !hasConflicts && conflictRowFocused;
  let conflictRowBackgroundColor = theme.colors.subtleSurface;
  if (hasConflicts) {
    conflictRowBackgroundColor = theme.colors.warningSubtle;
  } else if (showTransientConflictFocus) {
    conflictRowBackgroundColor = theme.colors.actionTintSubtle;
  }
  const syncPhaseLabel = t(resolveSyncPhaseLabelKey(syncState?.phase));
  const lastSyncLabel = syncState?.lastSyncAt
    ? formatRelativeTime(syncState.lastSyncAt, { locale })
    : t("sync.neverSynced");

  useEffect(() => {
    if (!targetSection) return;
    const anchorKey = targetSection === "conflicts" ? "sync" : targetSection;
    const targetY = sectionOffsets[anchorKey];
    if (targetY === undefined || scrolledTargetRef.current === targetSection) return;
    scrolledTargetRef.current = targetSection;
    scrollRef.current?.scrollTo({ y: Math.max(0, targetY - 10), animated: true });
  }, [sectionOffsets, targetSection]);

  const recordSectionY = useCallback((sectionKey: string, y: number): void => {
    setSectionOffsets((prev) => (prev[sectionKey] === y ? prev : { ...prev, [sectionKey]: y }));
  }, []);

  const handleScroll = useCallback((evt: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const nextScrolled = evt.nativeEvent.contentOffset.y > 4;
    setScrolled((prev) => (prev === nextScrolled ? prev : nextScrolled));
  }, []);

  const handleBack = (): void => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/daily");
    }
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.canvas }]}>
      <MobileHeader
        variant="detail"
        title={t("mobile.settings.title")}
        onBack={handleBack}
        bordered={scrolled}
      />

      <ScrollView
        ref={scrollRef}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        contentContainerStyle={[
          styles.scrollContent,
          {
            paddingHorizontal: theme.spacing.screenX,
            paddingBottom: 28,
          },
        ]}
      >
        <View
          style={styles.section}
          onLayout={(evt) => recordSectionY("appearance", evt.nativeEvent.layout.y)}
        >
          <Text style={[styles.sectionTitle, { color: theme.colors.mutedForeground }]}>
            {t("mobile.settings.appearance")}
          </Text>

          <View style={styles.sectionBody}>
            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
                {t("mobile.settings.surface")}
              </Text>
              <SurfacePillSelector value={prefs.surface} onChange={handleSelectSurface} />
            </View>

            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
                {t("mobile.settings.accent")}
              </Text>
              <View style={styles.chipWrap}>
                {ACCENT_OPTIONS.map((accent) => (
                  <MobileChip
                    key={accent}
                    dotColor={accentPaletteMap[accent].primary}
                    label={t(resolveAccentLabelKey(accent))}
                    selected={prefs.accent === accent}
                    onPress={() => handleSelectAccent(accent)}
                  />
                ))}
              </View>
            </View>

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("mobile.settings.skin")}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                setSkinSheetOpen(true);
              }}
              style={({ pressed }) => [
                styles.linkRow,
                pressed ? { opacity: 0.72 } : undefined,
              ]}
            >
              <View style={styles.linkRowLeft}>
                {activeSkinSwatch ? (
                  <SkinSwatchGraphic swatch={activeSkinSwatch} compact />
                ) : (
                  <PaletteIcon size={19} color={theme.colors.actionTint} />
                )}
                <View style={styles.skinLinkText}>
                  <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
                    {t("mobile.settings.skin")}
                  </Text>
                  <Text style={[styles.linkRowValue, { color: theme.colors.mutedForeground }]}>
                    {t(resolveSkinNameKey(prefs.uiSkinId))}
                  </Text>
                </View>
              </View>
              <View style={styles.linkRowRight}>
                <AltArrowRightIcon size={18} color={theme.colors.statusIconForeground} />
              </View>
            </Pressable>

            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
                {t("mobile.settings.fontSize")}
              </Text>
              <MobileSegmentedControl
                variant="pill"
                options={fontSizeOptions}
                value={prefs.fontSize}
                onChange={handleSelectFontSize}
                accessibilityLabel={t("mobile.settings.fontSize")}
              />

              <View
                style={[
                  styles.previewBox,
                  {
                    backgroundColor:
                      theme.paperMode === "sepia"
                        ? theme.colors.paper.background
                        : theme.colors.subtleSurface,
                    borderRadius: theme.radii.control,
                  },
                ]}
              >
                <Text
                  style={{
                    fontSize: proseMetrics.fontSize,
                    lineHeight: proseMetrics.lineHeight,
                    color: theme.colors.paper.foreground,
                    ...(proseMetrics.fontFamily ? { fontFamily: proseMetrics.fontFamily } : {}),
                  }}
                >
                  {t("settings.paperPreviewSample")}
                </Text>
              </View>
            </View>

            <View style={styles.fieldGroup}>
              <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
                {t("mobile.settings.paper")}
              </Text>
              <MobileSegmentedControl
                variant="pill"
                options={paperOptions}
                value={prefs.paper}
                onChange={handleSelectPaper}
                accessibilityLabel={t("mobile.settings.paper")}
              />
            </View>
          </View>
        </View>

        <View
          style={[
            styles.section,
            styles.sectionSpaced,
            { borderTopColor: theme.colors.hairline },
          ]}
          onLayout={(evt) => recordSectionY("haptics", evt.nativeEvent.layout.y)}
        >
          <Text style={[styles.sectionTitle, { color: theme.colors.mutedForeground }]}>
            {t("mobile.settings.hapticsSection")}
          </Text>

          <View style={styles.sectionBody}>
            <View style={styles.switchRow}>
              <View style={styles.switchInfo}>
                <Text style={[styles.fieldTitle, { color: theme.colors.foreground }]}>
                  {t("mobile.settings.hapticsLabel")}
                </Text>
                <Text style={[styles.switchDesc, { color: theme.colors.mutedForeground }]}>
                  {t("mobile.settings.hapticsDesc")}
                </Text>
              </View>
              <Switch
                value={hapticsEnabled}
                onValueChange={setHapticsEnabled}
                thumbColor={theme.isDark ? "#f4f4f5" : "#ffffff"}
                ios_backgroundColor={theme.isDark ? "#2c2f36" : "#d4d7de"}
                trackColor={{
                  true: theme.colors.actionTint,
                  false: theme.isDark ? "#2c2f36" : "#d4d7de",
                }}
              />
            </View>
          </View>
        </View>

        <View
          style={[
            styles.section,
            styles.sectionSpaced,
            { borderTopColor: theme.colors.hairline },
          ]}
          onLayout={(evt) => recordSectionY("sync", evt.nativeEvent.layout.y)}
        >
          <Text style={[styles.sectionTitle, { color: theme.colors.mutedForeground }]}>
            {t("mobile.settings.sync")}
          </Text>

          <View style={styles.sectionBody}>
            <InfoRow
              label={t("mobile.settings.networkStatusLabel")}
              value={isOnline ? t("mobile.settings.networkOnline") : t("mobile.settings.networkOffline")}
              valueColor={isOnline ? theme.colors.success : theme.colors.warning}
            />
            <InfoRow label={t("sync.settingsPhaseLabel")} value={syncPhaseLabel} />
            <InfoRow label={t("sync.metricLastSync")} value={lastSyncLabel} />
            <InfoRow
              label={t("mobile.settings.pendingMutationsLabel")}
              value={t("mobile.settings.pendingCount", { count: effectivePending })}
            />
            <InfoRow
              label={t("mobile.offline.deadLetterSectionLabel")}
              value={t("mobile.offline.deadLetterCount", { count: deadLetterCount })}
              valueColor={deadLetterCount > 0 ? theme.colors.destructive : theme.colors.foreground}
              isLast
            />

            <Pressable
              accessibilityRole="button"
              accessibilityLabel={t("mobile.settings.conflicts")}
              onPress={() => {
                void triggerSelectionHaptic(hapticsEnabled);
                setConflictSheetOpen(true);
              }}
              style={({ pressed }) => [
                styles.conflictRow,
                {
                  backgroundColor: conflictRowBackgroundColor,
                  borderRadius: theme.radii.control,
                  opacity: pressed ? 0.8 : 1,
                },
              ]}
            >
              <ShieldWarningIcon
                size={19}
                color={
                  conflictCount > 0 ? theme.colors.warning : theme.colors.statusIconForeground
                }
              />
              <Text
                style={[
                  styles.conflictRowTitle,
                  {
                    color: conflictCount > 0 ? theme.colors.warning : theme.colors.foreground,
                  },
                ]}
              >
                {t("mobile.settings.conflicts")}
              </Text>
              <Text
                style={[
                  styles.conflictRowCount,
                  theme.typography.tabularNums,
                  {
                    color: conflictCount > 0 ? theme.colors.warning : theme.colors.mutedForeground,
                  },
                ]}
              >
                {String(conflictCount)}
              </Text>
              <AltArrowRightIcon
                size={18}
                color={
                  conflictCount > 0 ? theme.colors.warning : theme.colors.statusIconForeground
                }
              />
            </Pressable>

            <MobileActionButton
              disabled={!isOnline}
              icon={<RefreshIcon size={16} color={theme.colors.statusIconForeground} />}
              label={t("mobile.offline.syncNow")}
              onPress={() => void flushOfflineQueueNow(false)}
            />
          </View>
        </View>

        <View
          style={[
            styles.section,
            styles.sectionSpaced,
            { borderTopColor: theme.colors.hairline },
          ]}
          onLayout={(evt) => recordSectionY("connection", evt.nativeEvent.layout.y)}
        >
          <Text style={[styles.sectionTitle, { color: theme.colors.mutedForeground }]}>
            {t("mobile.settings.connection")}
          </Text>

          <View style={styles.sectionBody}>
            <InfoRow
              label={t("mobile.settings.serverUrlLabel")}
              value={connected?.baseUrl ?? t("common.none")}
              numberOfLines={1}
            />
            <InfoRow
              label={t("mobile.settings.principalLabel")}
              value={formatPrincipalDisplayName(connected?.whoami, t("common.none"))}
            />
            <InfoRow
              label={t("settings.workspaceIdLabel")}
              value={connected?.whoami.workspaceId ?? t("common.none")}
              numberOfLines={1}
            />
            <InfoRow
              label={t("mobile.settings.visibleSpacesLabel")}
              value={String(connected?.whoami.visibleSpaces.length ?? 0)}
              isLast
            />

            <MobileActionButton
              icon={<Tuning2Icon size={16} color={theme.colors.statusIconForeground} />}
              label={t("mobile.shell.title")}
              onPress={() => router.push("/shell")}
            />

            <MobileActionButton
              icon={<ServerIcon size={16} color={theme.colors.statusIconForeground} />}
              label={t("mobile.settings.switchServerBtn")}
              onPress={() => void signOutMobileSession()}
            />
          </View>
        </View>
      </ScrollView>

      {insets.bottom > 0 ? (
        <View style={{ height: insets.bottom, backgroundColor: theme.colors.canvas }} />
      ) : null}

      <SkinPickerSheet
        visible={skinSheetOpen}
        selectedSkinId={prefs.uiSkinId}
        onSelectSkin={handleSelectSkin}
        onClose={() => setSkinSheetOpen(false)}
      />

      <ConflictResolutionSheet
        visible={conflictSheetOpen}
        onClose={() => setConflictSheetOpen(false)}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  scrollContent: {
    paddingTop: 12,
  },
  section: {
    gap: 14,
  },
  sectionSpaced: {
    marginTop: 28,
    paddingTop: 20,
    borderTopWidth: StyleSheet.hairlineWidth,
  },
  sectionTitle: {
    fontSize: 13.5,
    lineHeight: 18,
    fontWeight: "700",
    letterSpacing: 0.5,
    textTransform: "uppercase",
  },
  sectionBody: {
    gap: 18,
  },
  fieldGroup: {
    gap: 10,
  },
  fieldTitle: {
    fontSize: 14.5,
    lineHeight: 20,
    fontWeight: "500",
  },
  chipWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
  linkRow: {
    minHeight: 54,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  },
  linkRowLeft: {
    flex: 1,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
  },
  skinLinkText: {
    flex: 1,
    gap: 2,
  },
  linkRowRight: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
  },
  linkRowValue: {
    fontSize: 14.5,
    lineHeight: 19,
    fontWeight: "500",
  },
  previewBox: {
    padding: 14,
  },
  conflictRow: {
    minHeight: 50,
    flexDirection: "row",
    alignItems: "center",
    paddingHorizontal: 12,
    gap: 10,
  },
  conflictRowTitle: {
    flex: 1,
    fontSize: 15,
    lineHeight: 20,
    fontWeight: "600",
  },
  conflictRowCount: {
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "700",
  },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  switchInfo: {
    flex: 1,
    gap: 3,
  },
  switchDesc: {
    fontSize: 13,
    lineHeight: 18,
  },
});
