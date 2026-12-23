import { useInkadeTranslation } from "@inkade/i18n";
import { asSpaceId, type DocumentSummary, type Space, type SpaceId } from "@inkade/core";
import { useInkadeDocuments, useInkadeSpaces } from "@inkade/sdk/react";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { MobileScreen } from "../src/components/native/index.ts";
import {
  clearRecentSearches,
  loadRecentSearches,
  recordRecentSearch,
} from "../src/features/search/recent-searches.ts";
import { parseSearchQueryParam, type SearchKindFilter } from "../src/features/search/search-helpers.ts";
import { SearchBarHeader, type SearchInputRefProp } from "../src/features/search/SearchBarHeader.tsx";
import { SearchResultsBody } from "../src/features/search/SearchResultsBody.tsx";
import { useMobileUnifiedSearch } from "../src/features/search/useMobileUnifiedSearch.ts";
import { triggerSelectionHaptic } from "../src/lib/haptics.ts";
import { selectActiveSpaces } from "../src/lib/view-models.ts";
import { useLocalSearchParams } from "expo-router";
import { useMobileBackAction } from "../src/navigation/mobile-navigation.ts";
import { useOptionalLocalVaultSession } from "../src/providers/MobileSdkSyncProvider.tsx";
import { useLocalVaultSearchData } from "../src/shell/local-vault-queries.ts";
import { isMobileWorkspaceQueryEnabled } from "../src/shell/mobile-session-mode.ts";
import { useKeyboardInset } from "../src/shell/useKeyboardInset.ts";
import { useRequireMobileConnection } from "../src/shell/useRequireMobileConnection.tsx";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

const EMPTY_SPACES: readonly Space[] = [];
const EMPTY_DOCS: readonly DocumentSummary[] = [];

export default function MobileSearchScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const params = useLocalSearchParams<{ q?: string | string[]; spaceId?: string | string[]; tag?: string | string[] }>();
  const isLocalOnly = useAppStore((s) => s.sessionMode === "local_only");
  const isConnected = useAppStore((s) => s.connection.status === "connected");
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
  const remoteEnabled = !isLocalOnly && isConnected;
  const localVaultSession = useOptionalLocalVaultSession();
  const isOnline = useAppStore((s) => s.isOnline);
  const hapticsEnabled = useAppStore((s) => s.hapticsEnabled);
  const connectionGate = useRequireMobileConnection();

  const initialQuery = parseSearchQueryParam(params.q);
  const initialSpaceParam = parseSearchQueryParam(params.spaceId);
  const initialTagParam = parseSearchQueryParam(params.tag).replace(/^#+/, "");
  const [query, setQuery] = useState(initialQuery);
  const lastParamQueryRef = useRef(initialQuery);
  const [kindFilter, setKindFilter] = useState<SearchKindFilter>("all");
  const [selectedSpaceId, setSelectedSpaceId] = useState<SpaceId | null>(() => (initialSpaceParam ? asSpaceId(initialSpaceParam) : null));
  const [selectedTag, setSelectedTag] = useState<string | undefined>(() => initialTagParam || undefined);
  const [pinnedOnly, setPinnedOnly] = useState(false);
  const lastParamSpaceRef = useRef(initialSpaceParam);
  const lastParamTagRef = useRef(initialTagParam);
  const [recentSearches, setRecentSearches] = useState<readonly string[]>(() => loadRecentSearches());
  type SearchInputHandle = NonNullable<SearchInputRefProp> extends React.Ref<infer T> ? T : never;
  const inputRef = useRef<SearchInputHandle | null>(null);

  useEffect(() => {
    const nextParamQuery = parseSearchQueryParam(params.q);
    if (nextParamQuery !== lastParamQueryRef.current) {
      lastParamQueryRef.current = nextParamQuery;
      if (nextParamQuery) setQuery(nextParamQuery);
    }
    const nextSpace = parseSearchQueryParam(params.spaceId);
    if (nextSpace !== lastParamSpaceRef.current) {
      lastParamSpaceRef.current = nextSpace;
      setSelectedSpaceId(nextSpace ? asSpaceId(nextSpace) : null);
    }
    const nextTag = parseSearchQueryParam(params.tag).replace(/^#+/, "");
    if (nextTag !== lastParamTagRef.current) {
      lastParamTagRef.current = nextTag;
      setSelectedTag(nextTag || undefined);
    }
  }, [params.q, params.spaceId, params.tag]);

  const trimmedQuery = query.trim();
  const localData = useLocalVaultSearchData(localVaultSession, {
    enabled: isLocalOnly && isQueryEnabled,
    query: trimmedQuery,
    kindFilter,
    spaceId: selectedSpaceId,
    tag: selectedTag,
    pinnedOnly,
  });
  const recentDocumentsQuery = useInkadeDocuments({ limit: 40 }, { enabled: remoteEnabled });
  const recentDocuments = isLocalOnly ? localData.recentDocuments : (recentDocumentsQuery.data ?? EMPTY_DOCS);
  const pinnedDocsQuery = useInkadeDocuments({ pinnedOnly: true, limit: 200 }, { enabled: remoteEnabled && pinnedOnly });
  const pinnedDocIds = useMemo(() => {
    const ids = new Set<string>();
    for (const d of pinnedDocsQuery.data ?? EMPTY_DOCS) ids.add(d.id);
    for (const d of recentDocuments) if (d.pinned) ids.add(d.id);
    return ids;
  }, [pinnedDocsQuery.data, recentDocuments]);
  const remoteSearch = useMobileUnifiedSearch({
    query: isLocalOnly ? "" : trimmedQuery,
    kindFilter,
    spaceId: selectedSpaceId,
    tag: selectedTag,
    pinnedOnly,
    pinnedDocIds,
    isConnected: remoteEnabled,
    isOnline: remoteEnabled && isOnline,
  });
  const { results, isSearching, hasSyncedDocs, errorMessage } = isLocalOnly ? localData : remoteSearch;

  const spacesQuery = useInkadeSpaces({ enabled: remoteEnabled });
  const fallbackVisibleSpaces = useAppStore((s) =>
    s.connection.status === "connected" ? s.connection.whoami.visibleSpaces : EMPTY_SPACES,
  );
  const activeSpaces = useMemo(() => {
    if (isLocalOnly) return selectActiveSpaces(localData.spaces);
    const remoteSpaces = spacesQuery.data ?? [];
    return selectActiveSpaces(remoteSpaces.length > 0 ? remoteSpaces : fallbackVisibleSpaces);
  }, [fallbackVisibleSpaces, isLocalOnly, localData.spaces, spacesQuery.data]);
  const spaceById = useMemo(
    () => new Map<SpaceId, Space>(activeSpaces.map((sp) => [sp.id, sp])),
    [activeSpaces],
  );

  const handleClose = useMobileBackAction("/(tabs)/library");
  const handleClear = useCallback(() => { void triggerSelectionHaptic(hapticsEnabled); setQuery(""); inputRef.current?.focus(); }, [hapticsEnabled]);
  const handleRecordQuery = useCallback((raw: string) => { if (!raw.trim()) return; setRecentSearches(recordRecentSearch(raw)); }, []);
  const handleSubmit = useCallback(() => { handleRecordQuery(query); }, [handleRecordQuery, query]);
  const handleSelectRecentQuery = useCallback((nextQuery: string) => { void triggerSelectionHaptic(hapticsEnabled); setQuery(nextQuery); inputRef.current?.focus(); }, [hapticsEnabled]);
  const handleClearRecentSearches = useCallback(() => { void triggerSelectionHaptic(hapticsEnabled); clearRecentSearches(); setRecentSearches([]); }, [hapticsEnabled]);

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
        {isLocalOnly ? (
          <Text
            testID="search-local-only-scope-banner"
            maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier}
            style={{
              color: theme.colors.mutedForeground,
              fontSize: theme.typography.caption.fontSize,
              lineHeight: theme.typography.caption.lineHeight,
              paddingHorizontal: 18,
              paddingBottom: 4,
            }}
          >
            {t("mobile.search.localOnlyHint")}
          </Text>
        ) : null}

        <SearchResultsBody
          trimmedQuery={trimmedQuery}
          kindFilter={kindFilter}
          onChangeKindFilter={setKindFilter}
          spaces={activeSpaces}
          selectedSpaceId={selectedSpaceId}
          onChangeSpaceId={setSelectedSpaceId}
          selectedTag={selectedTag}
          onClearTag={() => setSelectedTag(undefined)}
          pinnedOnly={pinnedOnly}
          onTogglePinnedOnly={() => setPinnedOnly((prev) => !prev)}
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
