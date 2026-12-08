import {
  formatRelativeTime,
  type DocumentKind,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeDocuments, useInkadeSpaces } from "@inkade/sdk/react";
import { LegendList } from "@legendapp/list/react-native";
import { CloudOffIcon } from "@solar-icons/react-native/linear/cloud-off";
import { MagnifierIcon } from "@solar-icons/react-native/linear/magnifier";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
  MobileChip,
  MobileEmptyState,
  MobileRow,
  NativeInlineMarkdown,
  type MobileRowMetaItem,
} from "../src/components/native/index.ts";
import {
  mergeSearchResults,
  parseSearchQueryParam,
  type MobileSearchResultItem,
  type SearchKindFilter,
} from "../src/features/search/search-helpers.ts";
import { SearchBarHeader } from "../src/features/search/SearchBarHeader.tsx";
import { triggerSelectionHaptic } from "../src/lib/haptics.ts";
import { selectActiveSpaces } from "../src/lib/view-models.ts";
import { useKeyboardInset } from "../src/shell/useKeyboardInset.ts";
import { useOfflineSearch } from "../src/shell/useOfflineSearch.ts";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";
import { buildThemeListExtraData, resolveSpaceColor } from "../src/theme/tokens.ts";

interface SearchResultRowProps {
  readonly item: MobileSearchResultItem;
  readonly space: Space | undefined;
  readonly kindLabel: string;
  readonly locale: string;
  readonly hapticsEnabled: boolean;
}

function SearchResultRow({
  item,
  space,
  kindLabel,
  locale,
  hapticsEnabled,
}: SearchResultRowProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const displayTitle = item.title || t("document.untitledPlaceholder");

  const meta: MobileRowMetaItem[] = [];
  if (space) {
    meta.push({
      key: "space",
      label: space.name,
      icon: (
        <View
          style={[
            styles.spaceDot,
            { backgroundColor: resolveSpaceColor(space.color) },
          ]}
        />
      ),
    });
  }
  meta.push({
    key: "kind",
    label: kindLabel,
  });
  if (item.updatedAt) {
    meta.push({
      key: "time",
      label: formatRelativeTime(item.updatedAt, { locale }),
    });
  }

  return (
    <MobileRow
      testID={`search-result-${item.id}`}
      density="card"
      title={displayTitle}
      subtitle={
        item.snippetMarkdown ? (
          <NativeInlineMarkdown
            text={item.snippetMarkdown}
            variant="secondary"
            numberOfLines={2}
            color={theme.colors.mutedForeground}
          />
        ) : undefined
      }
      meta={meta.slice(0, 3)}
      onPress={() => {
        void triggerSelectionHaptic(hapticsEnabled);
        router.push(`/doc/${item.id}`);
      }}
    />
  );
}

const KIND_FILTERS: readonly {
  readonly value: SearchKindFilter;
  readonly labelKey:
    | "mobile.common.all"
    | "mobile.library.kindArticle"
    | "mobile.library.kindOutline"
    | "mobile.library.kindClip";
}[] = [
  { value: "all", labelKey: "mobile.common.all" },
  { value: "article", labelKey: "mobile.library.kindArticle" },
  { value: "outline", labelKey: "mobile.library.kindOutline" },
  { value: "clip", labelKey: "mobile.library.kindClip" },
];

export default function MobileSearchScreen(): React.ReactElement {
  const { t, i18n } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const params = useLocalSearchParams<{ q?: string | string[] }>();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);

  const initialQuery = parseSearchQueryParam(params.q);
  const [query, setQuery] = useState(initialQuery);
  const lastParamQueryRef = useRef(initialQuery);
  const [kindFilter, setKindFilter] = useState<SearchKindFilter>("all");
  const inputRef = useRef<React.ComponentRef<typeof TextInput> | null>(null);

  useEffect(() => {
    const nextParamQuery = parseSearchQueryParam(params.q);
    if (nextParamQuery !== lastParamQueryRef.current) {
      lastParamQueryRef.current = nextParamQuery;
      if (nextParamQuery) {
        setQuery(nextParamQuery);
      }
    }
  }, [params.q]);

  const trimmedQuery = query.trim();

  // 0ms local SQLite FTS5 search
  const offlineSearch = useOfflineSearch(trimmedQuery, 30);

  // Blended live server search when online
  const remoteSearchQuery = useInkadeDocuments(
    {
      q: trimmedQuery,
      ...(kindFilter !== "all" ? { kind: kindFilter } : {}),
      limit: 30,
    },
    { enabled: isConnected && isOnline && trimmedQuery.length > 0 },
  );

  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const spaceById = useMemo(() => {
    const active = selectActiveSpaces(spacesQuery.data ?? []);
    return new Map<SpaceId, Space>(active.map((sp) => [sp.id, sp]));
  }, [spacesQuery.data]);

  const kindLabels = useMemo<Readonly<Record<DocumentKind, string>>>(
    () => ({
      article: t("mobile.library.kindArticle"),
      outline: t("mobile.library.kindOutline"),
      clip: t("mobile.library.kindClip"),
    }),
    [t],
  );

  const results = useMemo(
    () =>
      mergeSearchResults({
        localHits: offlineSearch.results,
        remoteDocs: isOnline ? (remoteSearchQuery.data ?? []) : [],
        query: trimmedQuery,
        kindFilter,
      }),
    [isOnline, kindFilter, offlineSearch.results, remoteSearchQuery.data, trimmedQuery],
  );

  const handleClose = useCallback(() => {
    if (router.canGoBack()) {
      router.back();
    } else {
      router.replace("/(tabs)/library");
    }
  }, []);

  const handleClear = useCallback(() => {
    void triggerSelectionHaptic(hapticsEnabled);
    setQuery("");
    inputRef.current?.focus();
  }, [hapticsEnabled]);

  const themeExtraData = buildThemeListExtraData(theme);

  const renderResultRow = useCallback(
    ({ item }: { readonly item: MobileSearchResultItem }) => (
      <SearchResultRow
        item={item}
        space={item.spaceId ? spaceById.get(item.spaceId) : undefined}
        kindLabel={kindLabels[item.kind]}
        locale={i18n.language}
        hapticsEnabled={hapticsEnabled}
      />
    ),
    [hapticsEnabled, i18n.language, kindLabels, spaceById],
  );

  const isSearching =
    trimmedQuery.length > 0 &&
    results.length === 0 &&
    (offlineSearch.searching || (isOnline && remoteSearchQuery.isPending));

  let emptyTitle = t("mobile.search.empty");
  let emptyDescription: string | undefined;
  if (trimmedQuery.length === 0) {
    emptyTitle = t("mobile.search.title");
    emptyDescription = t("mobile.common.searchPlaceholder");
  } else if (offlineSearch.error && results.length === 0) {
    emptyTitle = t("mobile.shell.offlineSearchError", { error: offlineSearch.error });
  } else if (!offlineSearch.hasSyncedDocs && !isOnline) {
    emptyTitle = t("mobile.shell.offlineSearchNoSyncedDocs");
  }

  return (
    <KeyboardAvoidingView
      behavior={Platform.OS === "ios" ? "padding" : undefined}
      style={[
        styles.container,
        {
          backgroundColor: theme.colors.ground,
          paddingTop: Math.max(insets.top + 6, 12),
          paddingBottom: keyboardInset,
        },
      ]}
    >
      <SearchBarHeader
        query={query}
        onChangeQuery={setQuery}
        onClear={handleClear}
        onClose={handleClose}
        inputRef={inputRef}
      />

      <ScrollView
        horizontal
        showsHorizontalScrollIndicator={false}
        style={styles.chipsScroll}
        contentContainerStyle={[
          styles.chipsContent,
          { paddingHorizontal: theme.spacing.screenX },
        ]}
      >
        {KIND_FILTERS.map((opt) => (
          <MobileChip
            key={opt.value}
            testID={`search-filter-${opt.value}`}
            label={t(opt.labelKey)}
            selected={kindFilter === opt.value}
            onPress={() => setKindFilter(opt.value)}
          />
        ))}
      </ScrollView>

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
            style={{
              flex: 1,
              fontSize: theme.typography.caption.fontSize,
              lineHeight: theme.typography.caption.lineHeight,
              color: theme.colors.foreground,
            }}
          >
            {t("mobile.search.offlineHint")}
          </Text>
        </View>
      ) : null}

      {trimmedQuery.length > 0 && results.length > 0 ? (
        <View
          style={[
            styles.countStrip,
            { paddingHorizontal: theme.spacing.screenX },
          ]}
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
            {t("mobile.search.resultsCount", { count: results.length })}
          </Text>
        </View>
      ) : null}

      <View style={styles.resultsHost}>
        {isSearching ? (
          <MobileEmptyState
            variant="loading"
            title={t("mobile.shell.offlineSearchSearching")}
          />
        ) : (
          <LegendList
            data={trimmedQuery.length > 0 ? results : []}
            extraData={themeExtraData}
            keyExtractor={(item) => item.id}
            estimatedItemSize={88}
            recycleItems
            keyboardDismissMode="on-drag"
            keyboardShouldPersistTaps="handled"
            renderItem={renderResultRow}
            contentContainerStyle={{
              flexGrow: 1,
              paddingBottom: 24,
            }}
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

      {keyboardInset === 0 && insets.bottom > 0 ? (
        <View
          testID="search-bottom-safe-shield"
          style={{ height: insets.bottom, backgroundColor: theme.colors.ground }}
        />
      ) : null}
    </KeyboardAvoidingView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  chipsScroll: {
    flexGrow: 0,
    flexShrink: 0,
  },
  chipsContent: {
    gap: 8,
    paddingBottom: 10,
    alignItems: "center",
  },
  offlineHint: {
    flexDirection: "row",
    alignItems: "center",
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 8,
    marginBottom: 8,
  },
  countStrip: {
    paddingBottom: 6,
  },
  resultsHost: {
    flex: 1,
  },
  spaceDot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
  },
});
