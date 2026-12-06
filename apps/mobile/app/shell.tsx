import { useInkadeTranslation } from "@inkade/i18n";
import { router } from "expo-router";
import { AddCircleIcon } from "@solar-icons/react-native/linear/add-circle";
import { RefreshIcon } from "@solar-icons/react-native/linear/refresh";
import { ServerIcon } from "@solar-icons/react-native/linear/server";
import { TrashBinMinimalisticIcon } from "@solar-icons/react-native/linear/trash-bin-minimalistic";
import React, { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Switch, Text, TextInput, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  flushOfflineQueueNow,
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
import { useOfflineSearch } from "../src/shell/useOfflineSearch.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

function InfoCard({
  title,
  rows,
  children,
}: {
  readonly title: string;
  readonly rows: readonly InfoRowItem[];
  readonly children: React.ReactNode;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  return (
    <View style={styles.section}>
      <Text style={[styles.sectionTitle, { color: theme.colors.mutedForeground }]}>{title}</Text>
      <View
        style={[
          styles.card,
          { backgroundColor: theme.colors.card, borderColor: theme.colors.border },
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

export default function NativeShellModalScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();

  const connection = useAppStore((s) => s.connection);
  const isOnline = useAppStore((s) => s.isOnline);
  const fetchStatus = useAppStore((s) => s.fetchStatus);
  const pendingMutationCount = useAppStore((s) => s.pendingMutationCount);
  const deadLetterMutationCount = useAppStore((s) => s.deadLetterMutationCount);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const setHapticsEnabled = useAppStore((s) => s.setHapticsEnabled);
  const showToast = useAppStore((s) => s.showToast);

  const [searchQuery, setSearchQuery] = useState("");
  const { results: offlineSearchResults } = useOfflineSearch(searchQuery);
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

  const fetchStatusColors: Readonly<Record<string, string>> = {
    session_expired: theme.colors.destructive,
    revoked: theme.colors.destructive,
    offline_paused: theme.colors.warning,
  };
  const fetchStatusColor = fetchStatusColors[fetchStatus] ?? theme.colors.foreground;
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
      value: t(resolveFetchStatusTranslationKey(fetchStatus)),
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

  const handleClearCache = (): void => {
    mobileQueryClient.clear();
    void triggerOutcomeHaptic(hapticsEnabled, "success");
    showToast({ message: t("mobile.settings.cacheClearedToast"), tone: "success" });
  };

  return (
    <View style={[styles.container, { backgroundColor: theme.colors.ground }]}>
      <MobileModalHeader
        title={t("mobile.shell.title")}
        subtitle={t("mobile.shell.subtitle")}
        onClose={() => router.back()}
      />

      <ScrollView
        contentContainerStyle={[
          styles.content,
          { paddingBottom: Math.max(insets.bottom, 20) + 24 },
        ]}
      >
        <InfoCard title={t("mobile.settings.connectionSection")} rows={connectionRows}>
          <MobileActionButton
            icon={<ServerIcon size={15} color={theme.colors.foreground} />}
            label={t("mobile.settings.switchServerBtn")}
            onPress={() => void signOutMobileSession()}
          />
        </InfoCard>

        <InfoCard title={t("command.footerTitle")} rows={[]}>
          <TextInput
            value={searchQuery}
            onChangeText={setSearchQuery}
            placeholder={t("command.placeholder")}
            placeholderTextColor={theme.colors.mutedForeground}
            autoCapitalize="none"
            autoCorrect={false}
            style={[
              styles.searchInput,
              {
                color: theme.colors.foreground,
                backgroundColor: theme.colors.background,
                borderColor: theme.colors.border,
              },
            ]}
          />
          {trimmedSearch.length > 0 ? (
            <View style={styles.searchResultsWrap}>
              <Text style={[styles.searchGroupLabel, { color: theme.colors.mutedForeground }]}>
                {offlineSearchResults.length > 0
                  ? t("command.groupSearchResults")
                  : t("command.noResultsTitle")}
              </Text>
              {offlineSearchResults.map((hit) => (
                <Pressable
                  key={hit.id}
                  accessibilityRole="button"
                  onPress={() => {
                    useAppStore.getState().requestWebNavigation(`/documents/${hit.id}`);
                    router.replace("/web");
                  }}
                  style={[
                    styles.searchHitRow,
                    {
                      backgroundColor: theme.colors.background,
                      borderColor: theme.colors.border,
                    },
                  ]}
                >
                  <View style={styles.searchHitHeader}>
                    <Text
                      numberOfLines={1}
                      style={[styles.searchHitTitle, { color: theme.colors.foreground }]}
                    >
                      {hit.title || t("document.untitledPlaceholder")}
                    </Text>
                    <Text style={[styles.searchHitKind, { color: theme.colors.mutedForeground }]}>
                      {hit.kind}
                    </Text>
                  </View>
                  {hit.excerpt ? (
                    <Text
                      numberOfLines={2}
                      style={[styles.searchHitExcerpt, { color: theme.colors.mutedForeground }]}
                    >
                      {hit.excerpt}
                    </Text>
                  ) : null}
                </Pressable>
              ))}
            </View>
          ) : null}
        </InfoCard>

        <InfoCard title={t("mobile.settings.syncSection")} rows={syncRows}>
          <DeadLetterQueueSection
            busyId={deadLetters.busyId}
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
              { backgroundColor: theme.colors.card, borderColor: theme.colors.border },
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
                trackColor={{ true: theme.colors.primary, false: theme.colors.input }}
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
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  content: { padding: 16, gap: 20 },
  section: { gap: 8 },
  sectionTitle: { fontSize: 12.5, fontWeight: "600", paddingHorizontal: 4 },
  card: {
    borderRadius: 8,
    borderWidth: 1,
    padding: 14,
    gap: 12,
  },
  actionsCol: { gap: 8 },
  switchRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  switchInfo: { flex: 1, gap: 3 },
  switchLabel: { fontSize: 14, fontWeight: "600" },
  switchDesc: { fontSize: 12.5, lineHeight: 17 },
  archDivider: { borderTopWidth: StyleSheet.hairlineWidth, paddingTop: 12, gap: 4 },
  archTitle: { fontSize: 13, fontWeight: "600" },
  archDesc: { fontSize: 12.5, lineHeight: 18 },
  searchInput: {
    borderWidth: 1,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 8,
    fontSize: 14,
  },
  searchResultsWrap: { gap: 8 },
  searchGroupLabel: { fontSize: 12, fontWeight: "600" },
  searchHitRow: {
    borderWidth: 1,
    borderRadius: 6,
    padding: 10,
    gap: 4,
  },
  searchHitHeader: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 8,
  },
  searchHitTitle: { flex: 1, fontSize: 13.5, fontWeight: "600" },
  searchHitKind: { fontSize: 11.5 },
  searchHitExcerpt: { fontSize: 12, lineHeight: 16 },
});
