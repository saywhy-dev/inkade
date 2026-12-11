import type { DocumentKind, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { LegendList } from "@legendapp/list/react-native";
import { CloudOffIcon } from "@solar-icons/react-native/linear/cloud-off";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import React, { useCallback, useMemo } from "react";
import { ScrollView, StyleSheet, Text, View } from "react-native";
import { MobileChip, MobileEmptyState } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import type { MobileSearchResultItem, SearchKindFilter } from "./search-helpers.ts";
import { SearchResultRow } from "./SearchResultRow.tsx";

const KIND_FILTERS: readonly {
  readonly value: SearchKindFilter;
  readonly labelKey:
    | "mobile.common.all"
    | "mobile.library.kindArticle"
    | "mobile.library.kindOutline"
    | "mobile.library.kindClip"
    | "mobile.library.viewTasks"
    | "projects.title";
}[] = [
  { value: "all", labelKey: "mobile.common.all" },
  { value: "article", labelKey: "mobile.library.kindArticle" },
  { value: "outline", labelKey: "mobile.library.kindOutline" },
  { value: "clip", labelKey: "mobile.library.kindClip" },
  { value: "task", labelKey: "mobile.library.viewTasks" },
  { value: "project", labelKey: "projects.title" },
];

export interface SearchResultsBodyProps {
  readonly trimmedQuery: string;
  readonly kindFilter: SearchKindFilter;
  readonly onChangeKindFilter: (next: SearchKindFilter) => void;
  readonly results: readonly MobileSearchResultItem[];
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly isOnline: boolean;
  readonly isSearching: boolean;
  readonly hasSyncedDocs: boolean;
  readonly errorMessage: string | null;
  readonly hapticsEnabled: boolean;
}

function SearchStatusBanners({
  isOnline,
  trimmedQuery,
  resultCount,
}: {
  readonly isOnline: boolean;
  readonly trimmedQuery: string;
  readonly resultCount: number;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <>
      {!isOnline ? (
        <View
          style={[
            styles.offlineHint,
            {
              marginHorizontal: theme.spacing.screenX,
              backgroundColor: theme.colors.warningSubtle,
              borderRadius: theme.radii.control,
            },
          ]}
        >
          <CloudOffIcon size={15} color={theme.colors.warning} />
          <Text
            numberOfLines={1}
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[
              styles.offlineHintText,
              {
                fontSize: theme.typography.caption.fontSize,
                lineHeight: theme.typography.caption.lineHeight,
                color: theme.colors.foreground,
              },
            ]}
          >
            {t("mobile.search.offlineHint")}
          </Text>
        </View>
      ) : null}

      {trimmedQuery.length > 0 && resultCount > 0 ? (
        <View style={[styles.countStrip, { paddingHorizontal: theme.spacing.screenX }]}>
          <Text
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[
              styles.countText,
              {
                fontSize: theme.typography.caption.fontSize,
                lineHeight: theme.typography.caption.lineHeight,
                color: theme.colors.mutedForeground,
              },
            ]}
          >
            {t("mobile.search.resultsCount", { count: resultCount })}
          </Text>
        </View>
      ) : null}
    </>
  );
}

export function SearchResultsBody({
  trimmedQuery,
  kindFilter,
  onChangeKindFilter,
  results,
  spaceById,
  isOnline,
  isSearching,
  hasSyncedDocs,
  errorMessage,
  hapticsEnabled,
}: SearchResultsBodyProps): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const themeExtraData = buildThemeListExtraData(theme);

  const kindLabels = useMemo<Readonly<Record<DocumentKind, string>>>(
    () => ({
      article: t("mobile.library.kindArticle"),
      outline: t("mobile.library.kindOutline"),
      clip: t("mobile.library.kindClip"),
    }),
    [t],
  );

  const renderResultRow = useCallback(
    ({ item }: { readonly item: MobileSearchResultItem }) => {
      let badgeLabel = t("mobile.library.kindArticle");
      if (item.entityType === "task") {
        badgeLabel = t("mobile.library.viewTasks");
      } else if (item.entityType === "project") {
        badgeLabel = t("projects.title");
      } else if (item.kind) {
        badgeLabel = kindLabels[item.kind];
      }
      return (
        <SearchResultRow
          item={item}
          space={item.spaceId ? spaceById.get(item.spaceId) : undefined}
          kindLabel={badgeLabel}
          locale={i18n.language}
          hapticsEnabled={hapticsEnabled}
        />
      );
    },
    [hapticsEnabled, i18n.language, kindLabels, spaceById, t],
  );

  let emptyTitle = t("mobile.search.empty");
  let emptyDescription: string | undefined;
  if (trimmedQuery.length === 0) {
    emptyTitle = t("mobile.search.title");
    emptyDescription = t("mobile.common.searchPlaceholder");
  } else if (errorMessage && results.length === 0) {
    emptyTitle = t("mobile.shell.offlineSearchError", { error: errorMessage });
  } else if (!hasSyncedDocs && !isOnline) {
    emptyTitle = t("mobile.shell.offlineSearchNoSyncedDocs");
  }

  return (
    <>
      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.chipsScroll}
        contentContainerStyle={[styles.chipsContent, { paddingHorizontal: theme.spacing.screenX }]}
      >
        {KIND_FILTERS.map((opt) => (
          <MobileChip
            key={opt.value}
            testID={`search-filter-${opt.value}`}
            label={t(opt.labelKey)}
            selected={kindFilter === opt.value}
            onPress={() => onChangeKindFilter(opt.value)}
          />
        ))}
      </ScrollView>

      <SearchStatusBanners
        isOnline={isOnline}
        trimmedQuery={trimmedQuery}
        resultCount={results.length}
      />

      <View style={styles.resultsHost}>
        {isSearching ? (
          <MobileEmptyState variant="loading" title={t("mobile.shell.offlineSearchSearching")} />
        ) : (
          <LegendList
            data={trimmedQuery.length > 0 ? results : []}
            extraData={themeExtraData}
            keyExtractor={(item) => `${item.entityType}:${item.entityId}`}
            estimatedItemSize={88}
            recycleItems
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            renderItem={renderResultRow}
            contentContainerStyle={styles.listContent}
            ListEmptyComponent={
              <MobileEmptyState
                title={emptyTitle}
                description={emptyDescription}
                icon={<MagnifierIcon size={24} color={theme.colors.mutedForeground} />}
              />
            }
          />
        )}
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  chipsScroll: { flexGrow: 0, flexShrink: 0 },
  chipsContent: { gap: 8, paddingBottom: 10, alignItems: "center" },
  offlineHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 8,
  },
  offlineHintText: { flex: 1 },
  countStrip: { paddingBottom: 6 },
  countText: { fontWeight: "600" },
  resultsHost: { flex: 1 },
  listContent: { flexGrow: 1, paddingBottom: 24 },
});
