import type { Space, SpaceId } from "@inkade/core";
import { useInkadeDocuments, useInkadeSpaces } from "@inkade/sdk/react";
import { router, useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileScreen } from "../src/components/native/index.ts";
import {
  clearRecentSearches,
  loadRecentSearches,
  recordRecentSearch,
} from "../src/features/search/recent-searches.ts";
import {
  parseSearchQueryParam,
  type SearchKindFilter,
} from "../src/features/search/search-helpers.ts";
import { SearchBarHeader, type SearchInputRefProp } from "../src/features/search/SearchBarHeader.tsx";
import { SearchResultsBody } from "../src/features/search/SearchResultsBody.tsx";
import { useMobileUnifiedSearch } from "../src/features/search/useMobileUnifiedSearch.ts";
import { triggerSelectionHaptic } from "../src/lib/haptics.ts";
import { selectActiveSpaces } from "../src/lib/view-models.ts";
import { useKeyboardInset } from "../src/shell/useKeyboardInset.ts";
import { useRequireMobileConnection } from "../src/shell/useRequireMobileConnection.tsx";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

export default function MobileSearchScreen(): React.ReactElement {
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const params = useLocalSearchParams<{ q?: string | string[] }>();
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const connectionGate = useRequireMobileConnection();

  const initialQuery = parseSearchQueryParam(params.q);
  const [query, setQuery] = useState(initialQuery);
  const lastParamQueryRef = useRef(initialQuery);
  const [kindFilter, setKindFilter] = useState<SearchKindFilter>("all");
  const [recentSearches, setRecentSearches] = useState<readonly string[]>(() =>
    loadRecentSearches(),
  );
  type SearchInputHandle = NonNullable<SearchInputRefProp> extends React.Ref<infer T> ? T : never;
  const inputRef = useRef<SearchInputHandle | null>(null);

  useEffect(() => {
    const nextParamQuery = parseSearchQueryParam(params.q);
    if (nextParamQuery !== lastParamQueryRef.current) {
      lastParamQueryRef.current = nextParamQuery;
      if (nextParamQuery) setQuery(nextParamQuery);
    }
  }, [params.q]);

  const trimmedQuery = query.trim();
  const { results, isSearching, hasSyncedDocs, errorMessage } = useMobileUnifiedSearch({
    query: trimmedQuery,
    kindFilter,
    isConnected,
    isOnline,
  });

  const recentDocumentsQuery = useInkadeDocuments({ limit: 40 }, { enabled: isConnected });
  const recentDocuments = recentDocumentsQuery.data ?? [];

  const spacesQuery = useInkadeSpaces({ enabled: isConnected });
  const spaceById = useMemo(() => {
    const active = selectActiveSpaces(spacesQuery.data ?? []);
    return new Map<SpaceId, Space>(active.map((sp) => [sp.id, sp]));
  }, [spacesQuery.data]);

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

  const handleRecordQuery = useCallback((raw: string) => {
    if (!raw.trim()) return;
    setRecentSearches(recordRecentSearch(raw));
  }, []);

  const handleSubmit = useCallback(() => {
    handleRecordQuery(query);
  }, [handleRecordQuery, query]);

  const handleSelectRecentQuery = useCallback(
    (nextQuery: string) => {
      void triggerSelectionHaptic(hapticsEnabled);
      setQuery(nextQuery);
      inputRef.current?.focus();
    },
    [hapticsEnabled],
  );

  const handleClearRecentSearches = useCallback(() => {
    void triggerSelectionHaptic(hapticsEnabled);
    clearRecentSearches();
    setRecentSearches([]);
  }, [hapticsEnabled]);

  if (connectionGate) return connectionGate;

  return (
    <MobileScreen surface="canvas" testID="search-screen">
      <KeyboardAvoidingView
        behavior={Platform.OS === "ios" ? "padding" : undefined}
        style={[
          styles.container,
          {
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
          onSubmit={handleSubmit}
          inputRef={inputRef}
        />

        <SearchResultsBody
          trimmedQuery={trimmedQuery}
          kindFilter={kindFilter}
          onChangeKindFilter={setKindFilter}
          results={results}
          spaceById={spaceById}
          isOnline={isOnline}
          isSearching={isSearching}
          hasSyncedDocs={hasSyncedDocs}
          errorMessage={errorMessage}
          hapticsEnabled={hapticsEnabled}
          recentSearches={recentSearches}
          recentDocuments={recentDocuments}
          onSelectRecentQuery={handleSelectRecentQuery}
          onClearRecentSearches={handleClearRecentSearches}
          onRecordQuery={handleRecordQuery}
        />

        {keyboardInset === 0 && insets.bottom > 0 ? (
          <View
            testID="search-bottom-safe-shield"
            style={{ height: insets.bottom, backgroundColor: theme.colors.canvas }}
          />
        ) : null}
      </KeyboardAvoidingView>
    </MobileScreen>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
});
