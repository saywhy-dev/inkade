import { stripLeadingDuplicateExcerptTitle } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { router } from "expo-router";
import { AddCircleIcon } from "@solar-icons/react-native/linear/add-circle";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useEffect, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  flushOfflineQueueNow,
  getActiveMobileSyncStores,
  mobileQueryClient,
  signOutMobileSession,
} from "../src/api/client.ts";
import { useDeadLetterController } from "../src/api/useDeadLetterController.ts";
import { DeadLetterQueueSection } from "../src/components/DeadLetterQueueSection.tsx";
import { HoldConfirmButton } from "../src/components/HoldConfirmButton.tsx";
import {
  InfoRow,
  MobileActionButton,
  MobileModalHeader,
  type InfoRowItem,
} from "../src/components/MobileShellPrimitives.tsx";
import { triggerOutcomeHaptic } from "../src/lib/haptics.ts";
import {
  formatPrincipalDisplayName,
  resolveFetchStatusTranslationKey,
} from "../src/lib/view-models.ts";
import { useKeyboardInset } from "../src/shell/useKeyboardInset.ts";
import { useOfflineSearch } from "../src/shell/useOfflineSearch.ts";
import { buildMobileDocumentRoutePath } from "../src/shell/web-shell-bridge.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

function InfoCard({
  title,
  rows,
  children,
  onLayoutY,
}: {
  readonly title: string;
  readonly rows: readonly InfoRowItem[];
  readonly children: React.ReactNode;
  readonly onLayoutY?: ((y: number) => void) | undefined;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View
      style={styles.section}
      onLayout={
        onLayoutY
          ? (event) => {
              onLayoutY(event.nativeEvent.layout.y);
            }
          : undefined
      }
    >
      <Text style={[styles.sectionTitle, { color: theme.colors.mutedForeground }]}>{title}</Text>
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
        {rows.map((row, index) => (
          <InfoRow
            key={row.key}
            label={row.label}
            value={row.value}
            valueColor={row.valueColor}
            numberOfLines={row.numberOfLines}
            isLast={index === rows.length - 1}
          />
        ))}
        {children}
      </View>
    </View>
  );
}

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

function resolveSearchStatusMessage(
  searching: boolean,
  error: string | null,
  resultCount: number,
  hasSyncedDocs: boolean,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  if (searching) return t("mobile.shell.offlineSearchSearching");
  if (error) return t("mobile.shell.offlineSearchError", { error });
  if (resultCount > 0) return t("command.groupSearchResults");
  if (!hasSyncedDocs) return t("mobile.shell.offlineSearchNoSyncedDocs");
  return t("mobile.shell.offlineSearchNoHits");
}

export default function NativeShellModalScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();

  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const fetchStatus = useAppStore((s) => s.fetchStatus);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const setHapticsEnabled = useAppStore((s) => s.setHapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [searchQuery, setSearchQuery] = useState("");
  const [searchFocused, setSearchFocused] = useState(false);
  const scrollViewRef = useRef<React.ComponentRef<typeof ScrollView> | null>(null);
  const searchCardYRef = useRef(0);

  useEffect(() => {
    if (searchFocused && keyboardInset > 0) {
      scrollViewRef.current?.scrollTo({
        y: Math.max(0, searchCardYRef.current - 12),
        animated: true,
      });
    }
  }, [keyboardInset, searchFocused]);
  const {
    results: offlineSearchResults,
    searching: offlineSearching,
    hasSyncedDocs,
    error: offlineSearchError,
  } = useOfflineSearch(searchQuery);
  const deadLetters = useDeadLetterController(pendingMutationCount, deadLetterMutationCount);
  const connected = connection.status === "connected" ? connection : null;
  const whoami = connected?.whoami;
  const trimmedSearch = searchQuery.trim();

  const connectionRows: readonly InfoRowItem[] = [
    {
      key: "server",
      label: t("mobile.settings.serverUrlLabel"),
      value: connected?.baseUrl ?? t("common.none"),
      numberOfLines: 1,
    },
    {
      key: "principal",
      label: t("mobile.settings.principalLabel"),
      value: formatPrincipalDisplayName(whoami, t("common.none")),
    },
    {
      key: "permission",
      label: t("mobile.settings.permissionLabel"),
      value: whoami?.scope.permission ?? t("common.none"),
    },
    {
      key: "spaces",
      label: t("mobile.settings.visibleSpacesLabel"),
      value: String(whoami?.visibleSpaces.length ?? 0),
    },
  ];

  const effectiveFetchStatus =
    !isOnline && (fetchStatus === "fetching" || fetchStatus === "retrying" || fetchStatus === "idle")
      ? "offline_paused"
      : fetchStatus;
  const fetchStatusColors: Readonly<Record<string, string>> = {
    session_expired: theme.colors.destructive,
    revoked: theme.colors.destructive,
    offline_paused: theme.colors.warning,
  };
  const fetchStatusColor = fetchStatusColors[effectiveFetchStatus] ?? theme.colors.foreground;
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
      valueColor: fetchStatusColor,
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
      valueColor:
        deadLetterMutationCount > 0 ? theme.colors.destructive : theme.colors.foreground,
    },
  ];

  const switchThumbColor = resolveSwitchThumbColor(hapticsEnabled, theme.isDark);
  const switchTrackOnColor = resolveSwitchTrackOnColor(
    theme.isDark,
    theme.accentPreset,
    theme.colors.primary,
  );
  const switchTrackOffColor = resolveSwitchTrackOffColor(theme.isDark);
  const searchStatusText = resolveSearchStatusMessage(
    offlineSearching,
    offlineSearchError,
    offlineSearchResults.length,
    hasSyncedDocs,
    t,
  );

  const dismissShell = (): void => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/daily");
    }
  };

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
    <KeyboardAvoidingView
      style={[
        styles.container,
        { backgroundColor: theme.colors.ground, paddingBottom: keyboardInset },
      ]}
      behavior={Platform.OS === "ios" ? "padding" : undefined}
    >
      <MobileModalHeader
        title={t("mobile.shell.title")}
        subtitle={t("mobile.shell.subtitle")}
        onClose={dismissShell}
      />

      <ScrollView
        ref={scrollViewRef}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[
          styles.content,
          { paddingBottom: keyboardInset > 0 ? 20 : Math.max(insets.bottom, 20) + 24 },
        ]}
      >
        <InfoCard title={t("mobile.settings.connectionSection")} rows={connectionRows}>
          <MobileActionButton
            icon={<ServerIcon size={15} color={theme.colors.foreground} />}
            label={t("mobile.settings.switchServerBtn")}
            onPress={() => void signOutMobileSession()}
          />
        </InfoCard>

        <InfoCard
          title={t("mobile.shell.offlineSearchTitle")}
          rows={[]}
          onLayoutY={(y) => {
            searchCardYRef.current = y;
          }}
        >
          <View
            style={[
              styles.searchInputRow,
              {
                backgroundColor: theme.colors.background,
                borderColor: searchFocused ? theme.colors.primary : theme.colors.input,
                borderRadius: theme.radii.control,
              },
            ]}
          >
            <MagnifierIcon size={18} color={theme.colors.mutedForeground} />
            <TextInput
              value={searchQuery}
              onChangeText={setSearchQuery}
              placeholder={t("mobile.shell.offlineSearchPlaceholder")}
              placeholderTextColor={theme.colors.mutedForeground}
              cursorColor={theme.colors.primary}
              autoCapitalize="none"
              autoCorrect={false}
              returnKeyType="search"
              onFocus={() => {
                setSearchFocused(true);
                scrollViewRef.current?.scrollTo({
                  y: Math.max(0, searchCardYRef.current - 12),
                  animated: true,
                });
              }}
              onBlur={() => setSearchFocused(false)}
              style={[
                styles.searchInput,
                {
                  color: theme.colors.foreground,
                  fontSize: theme.typography.rowTitle.fontSize,
                  lineHeight: theme.typography.rowTitle.lineHeight,
                },
              ]}
            />
            {searchQuery.length > 0 ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={t("mobile.shell.clearSearchAria")}
                onPress={() => setSearchQuery("")}
                style={styles.searchClearBtn}
              >
                <CloseCircleIcon size={18} color={theme.colors.mutedForeground} />
              </Pressable>
            ) : null}
          </View>
          {trimmedSearch.length > 0 ? (
            <View style={styles.searchResultsWrap}>
              <Text
                style={[
                  styles.searchGroupLabel,
                  {
                    color: offlineSearchError
                      ? theme.colors.destructive
                      : theme.colors.mutedForeground,
                  },
                ]}
              >
                {searchStatusText}
              </Text>
              {offlineSearchResults.map((hit) => {
                const hitTitle = hit.title || t("document.untitledPlaceholder");
                const hitExcerpt = hit.excerpt
                  ? stripLeadingDuplicateExcerptTitle(hit.excerpt, hitTitle)
                  : "";
                return (
                <Pressable
                  key={hit.id}
                  accessibilityRole="button"
                  onPress={() => {
                    router.push(buildMobileDocumentRoutePath(hit.id));
                  }}
                  style={[
                    styles.searchHitRow,
                    {
                      backgroundColor: theme.colors.background,
                      borderColor: theme.colors.input,
                      borderRadius: theme.radii.control,
                    },
                  ]}
                >
                  <View style={styles.searchHitHeader}>
                    <Text
                      numberOfLines={1}
                      style={[styles.searchHitTitle, { color: theme.colors.foreground }]}
                    >
                      {hitTitle}
                    </Text>
                    <Text style={[styles.searchHitKind, { color: theme.colors.mutedForeground }]}>
                      {hit.kind}
                    </Text>
                  </View>
                  {hitExcerpt ? (
                    <Text
                      numberOfLines={2}
                      style={[styles.searchHitExcerpt, { color: theme.colors.mutedForeground }]}
                    >
                      {hitExcerpt}
                    </Text>
                  ) : null}
                </Pressable>
                );
              })}
            </View>
          ) : null}
        </InfoCard>

        <InfoCard title={t("mobile.settings.syncSection")} rows={syncRows}>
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
        </InfoCard>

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
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 20 },
  section: { gap: 8 },
  sectionTitle: { fontSize: 14, lineHeight: 20, fontWeight: "600", paddingHorizontal: 4 },
  card: {
    borderRadius: 14,
    borderWidth: 1,
    padding: 16,
    gap: 12,
  },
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
  searchInputRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 48,
    paddingLeft: 12,
    paddingRight: 2,
  },
  searchInput: {
    flex: 1,
    paddingVertical: 12,
    fontSize: 16,
    lineHeight: 22,
  },
  searchClearBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
  },
  searchResultsWrap: { gap: 8 },
  searchGroupLabel: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  searchHitRow: {
    borderWidth: 1,
    borderRadius: 10,
    minHeight: 56,
    padding: 12,
    gap: 4,
  },
  searchHitHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  searchHitTitle: { flex: 1, fontSize: 16, lineHeight: 22, fontWeight: "600" },
  searchHitKind: { fontSize: 14, lineHeight: 20 },
  searchHitExcerpt: { fontSize: 14.5, lineHeight: 20 },
});
