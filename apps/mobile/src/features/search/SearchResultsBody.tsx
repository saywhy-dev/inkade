import type { DocumentKind, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { LegendList } from "@legendapp/list/react-native";
import { CloudOffIcon } from "@solar-icons/react-native/linear/cloud-off";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import React, { useCallback, useMemo } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { MobileChip, MobileEmptyState } from "../../components/native/index.ts";
import { useMobileTheme } from "../../theme/ThemeProvider.tsx";
import { buildThemeListExtraData } from "../../theme/tokens.ts";
import {
  groupRecentDocumentsByRecency,
  type RecentDocumentGroups,
} from "./recent-searches.ts";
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
  readonly recentSearches: readonly string[];
  readonly recentDocuments: readonly DocumentSummary[];
  readonly onSelectRecentQuery: (query: string) => void;
  readonly onClearRecentSearches: () => void;
  readonly onRecordQuery: (query: string) => void;
}

function recentDocumentToResultItem(doc: DocumentSummary): MobileSearchResultItem {
  return {
    entityType: "document",
    entityId: doc.id,
    id: doc.id,
    documentId: doc.id,
    projectId: null,
    title: doc.title,
    kind: doc.kind,
    excerpt: doc.excerpt,
    snippetMarkdown: doc.excerpt,
    spaceId: doc.spaceId,
    tags: doc.tags,
    updatedAt: doc.updatedAt,
    source: "remote",
    score: 0,
  };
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

function RecentQueriesSection({
  recentSearches,
  onSelectRecentQuery,
  onClearRecentSearches,
}: {
  readonly recentSearches: readonly string[];
  readonly onSelectRecentQuery: (query: string) => void;
  readonly onClearRecentSearches: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();

  return (
    <View
      testID="search-recent-queries"
      style={[styles.recentsSection, { paddingHorizontal: theme.spacing.screenX }]}
    >
      <View style={styles.sectionHeaderRow}>
        <Text
          maxFontSizeMultiplier={theme.typography.sectionTitle.maxFontSizeMultiplier}
          style={[
            styles.sectionTitle,
            {
              fontSize: theme.typography.sectionTitle.fontSize,
              lineHeight: theme.typography.sectionTitle.lineHeight,
              fontWeight: theme.typography.sectionTitle.fontWeight,
              color: theme.colors.foreground,
            },
          ]}
        >
          {t("mobile.search.recentSearchesTitle")}
        </Text>
        <Pressable
          testID="search-recent-clear-btn"
          accessibilityRole="button"
          accessibilityLabel={t("mobile.search.clearRecentSearches")}
          onPress={onClearRecentSearches}
          hitSlop={8}
        >
          <Text
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={{
              fontSize: theme.typography.caption.fontSize,
              lineHeight: theme.typography.caption.lineHeight,
              fontWeight: "600",
              color: theme.colors.mutedForeground,
            }}
          >
            {t("mobile.search.clearRecentSearches")}
          </Text>
        </Pressable>
      </View>
      <View style={styles.recentChipsWrap}>
        {recentSearches.map((query, index) => (
          <MobileChip
            key={query}
            testID={`search-recent-query-${index}`}
            label={query}
            onPress={() => onSelectRecentQuery(query)}
          />
        ))}
      </View>
    </View>
  );
}

function RecentDocumentsSection({
  groups,
  kindLabels,
  spaceById,
  locale,
  hapticsEnabled,
}: {
  readonly groups: RecentDocumentGroups;
  readonly kindLabels: Readonly<Record<DocumentKind, string>>;
  readonly spaceById: ReadonlyMap<SpaceId, Space>;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const sections = [
    { key: "today", title: t("mobile.search.recentToday"), docs: groups.today },
    { key: "thisWeek", title: t("mobile.search.recentThisWeek"), docs: groups.thisWeek },
    { key: "earlier", title: t("mobile.search.recentEarlier"), docs: groups.earlier },
  ].filter((section) => section.docs.length > 0);

  return (
    <View
      testID="search-recent-docs"
      style={[styles.recentsSection, { paddingHorizontal: theme.spacing.screenX }]}
    >
      <Text
        maxFontSizeMultiplier={theme.typography.sectionTitle.maxFontSizeMultiplier}
        style={[
          styles.sectionTitle,
          {
            fontSize: theme.typography.sectionTitle.fontSize,
            lineHeight: theme.typography.sectionTitle.lineHeight,
            fontWeight: theme.typography.sectionTitle.fontWeight,
            color: theme.colors.foreground,
          },
        ]}
      >
        {t("mobile.search.recentDocsTitle")}
      </Text>
      {sections.map((section) => (
        <View
          key={section.key}
          testID={`search-recent-docs-${section.key}`}
          style={styles.recentsGroup}
        >
          <Text
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={[
              styles.groupTitle,
              {
                fontSize: theme.typography.caption.fontSize,
                lineHeight: theme.typography.caption.lineHeight,
                color: theme.colors.mutedForeground,
              },
            ]}
          >
            {section.title}
          </Text>
          {section.docs.map((doc) => (
            <SearchResultRow
              key={doc.id}
              testID={`search-recent-doc-${doc.id}`}
              item={recentDocumentToResultItem(doc)}
              space={spaceById.get(doc.spaceId)}
              kindLabel={kindLabels[doc.kind]}
              locale={locale}
              hapticsEnabled={hapticsEnabled}
            />
          ))}
        </View>
      ))}
    </View>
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
  recentSearches,
  recentDocuments,
  onSelectRecentQuery,
  onClearRecentSearches,
  onRecordQuery,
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

  const recentGroups = useMemo(
    () => groupRecentDocumentsByRecency(recentDocuments, new Date(), kindFilter),
    [kindFilter, recentDocuments],
  );
  const hasRecentDocs =
    recentGroups.today.length > 0 ||
    recentGroups.thisWeek.length > 0 ||
    recentGroups.earlier.length > 0;
  const showZeroQueryRecents = trimmedQuery.length === 0;
  const hasAnyRecents = recentSearches.length > 0 || hasRecentDocs;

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
          onOpen={() => onRecordQuery(trimmedQuery)}
        />
      );
    },
    [hapticsEnabled, i18n.language, kindLabels, onRecordQuery, spaceById, t, trimmedQuery],
  );

  let emptyTitle = t("mobile.search.empty");
  let emptyDescription: string | undefined;
  if (errorMessage && results.length === 0) {
    emptyTitle = t("mobile.shell.offlineSearchError", { error: errorMessage });
  } else if (!hasSyncedDocs && !isOnline) {
    emptyTitle = t("mobile.shell.offlineSearchNoSyncedDocs");
  }

  let bodyContent: React.ReactElement;
  if (showZeroQueryRecents) {
    if (hasAnyRecents) {
      bodyContent = (
        <ScrollView
          testID="search-recents-scroll"
          keyboardDismissMode="on-drag"
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.recentsContent}
        >
          {recentSearches.length > 0 ? (
            <RecentQueriesSection
              recentSearches={recentSearches}
              onSelectRecentQuery={onSelectRecentQuery}
              onClearRecentSearches={onClearRecentSearches}
            />
          ) : null}
          {hasRecentDocs ? (
            <RecentDocumentsSection
              groups={recentGroups}
              kindLabels={kindLabels}
              spaceById={spaceById}
              locale={i18n.language}
              hapticsEnabled={hapticsEnabled}
            />
          ) : null}
        </ScrollView>
      );
    } else {
      bodyContent = (
        <MobileEmptyState
          testID="search-recents-empty"
          title={t("mobile.search.title")}
          description={t("mobile.search.recentEmpty")}
          icon={<MagnifierIcon size={24} color={theme.colors.mutedForeground} />}
        />
      );
    }
  } else if (isSearching) {
    bodyContent = (
      <MobileEmptyState variant="loading" title={t("mobile.shell.offlineSearchSearching")} />
    );
  } else {
    bodyContent = (
      <LegendList
        data={results}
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
    );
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

      <View style={styles.resultsHost}>{bodyContent}</View>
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
  recentsContent: { gap: 18, paddingBottom: 24 },
  recentsSection: { gap: 8 },
  recentsGroup: { gap: 6 },
  sectionHeaderRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 12,
  },
  sectionTitle: {},
  groupTitle: {
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 0.4,
  },
  recentChipsWrap: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: 8,
  },
});
