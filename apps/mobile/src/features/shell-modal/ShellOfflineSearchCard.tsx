import { stripLeadingDuplicateExcerptTitle } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { CloseCircleIcon } from "@solar-icons/react-native/linear/close-circle";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { router } from "expo-router";
import React from "react";
import { Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { useOfflineSearch } from "../../shell/useOfflineSearch.ts";
import { buildMobileDocumentRoutePath } from "../../shell/web-shell-bridge.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { ShellInfoCard } from "./ShellInfoCard.tsx";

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

export interface ShellOfflineSearchCardProps {
  readonly searchQuery: string;
  readonly searchFocused: boolean;
  readonly onChangeQuery: (next: string) => void;
  readonly onFocus: () => void;
  readonly onBlur: () => void;
  readonly onLayoutY: (y: number) => void;
}

function ShellOfflineHitRow({
  hit,
  untitledLabel,
}: {
  readonly hit: ReturnType<typeof useOfflineSearch>["results"][number];
  readonly untitledLabel: string;
}): React.ReactElement {
  const { theme } = useMobileTheme();
  const hitTitle = hit.title || untitledLabel;
  const hitExcerpt = hit.excerpt
    ? stripLeadingDuplicateExcerptTitle(hit.excerpt, hitTitle)
    : "";

  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => router.push(buildMobileDocumentRoutePath(hit.id))}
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
        <Text numberOfLines={1} style={[styles.searchHitTitle, { color: theme.colors.foreground }]}>
          {hitTitle}
        </Text>
        <Text style={[styles.searchHitKind, { color: theme.colors.mutedForeground }]}>
          {hit.kind}
        </Text>
      </View>
      {hitExcerpt ? (
        <Text numberOfLines={2} style={[styles.searchHitExcerpt, { color: theme.colors.mutedForeground }]}>
          {hitExcerpt}
        </Text>
      ) : null}
    </Pressable>
  );
}

export function ShellOfflineSearchCard({
  searchQuery,
  searchFocused,
  onChangeQuery,
  onFocus,
  onBlur,
  onLayoutY,
}: ShellOfflineSearchCardProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const {
    results: offlineSearchResults,
    searching: offlineSearching,
    hasSyncedDocs,
    error: offlineSearchError,
  } = useOfflineSearch(searchQuery);

  const trimmedSearch = searchQuery.trim();
  const searchStatusText = resolveSearchStatusMessage(
    offlineSearching,
    offlineSearchError,
    offlineSearchResults.length,
    hasSyncedDocs,
    t,
  );

  return (
    <ShellInfoCard title={t("mobile.shell.offlineSearchTitle")} rows={[]} onLayoutY={onLayoutY}>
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
          onChangeText={onChangeQuery}
          placeholder={t("mobile.shell.offlineSearchPlaceholder")}
          placeholderTextColor={theme.colors.mutedForeground}
          cursorColor={theme.colors.primary}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          onFocus={onFocus}
          onBlur={onBlur}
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
            onPress={() => onChangeQuery("")}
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
          {offlineSearchResults.map((hit) => (
            <ShellOfflineHitRow
              key={hit.id}
              hit={hit}
              untitledLabel={t("document.untitledPlaceholder")}
            />
          ))}
        </View>
      ) : null}
    </ShellInfoCard>
  );
}

const styles = StyleSheet.create({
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
  searchInput: { flex: 1, paddingVertical: 12, fontSize: 16, lineHeight: 22 },
  searchClearBtn: {
    minWidth: 48,
    minHeight: 48,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: 24,
  },
  searchResultsWrap: { gap: 8 },
  searchGroupLabel: { fontSize: 14, lineHeight: 20, fontWeight: "600" },
  searchHitRow: { borderWidth: 1, borderRadius: 10, minHeight: 56, padding: 12, gap: 4 },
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
