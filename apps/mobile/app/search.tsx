import { asSpaceId, CORE_ENTITY_TYPES, mergeUnifiedSearchHits, type DocumentSummary, type Space, type SpaceId, type UnifiedSearchHitInput } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useLocalSearchParams } from "expo-router";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { KeyboardAvoidingView, Platform, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { getActiveMobileSyncStores } from "../src/api/client.ts";
import { MobileScreen } from "../src/components/native/index.ts";
import {
  clearRecentSearches,
  loadRecentSearches,
  recordRecentSearch,
} from "../src/features/search/recent-searches.ts";
import {
  parseSearchQueryParam,
  resolveSearchFilterTarget,
  toMobileSearchResultItem,
  type MobileSearchResultItem,
  type SearchKindFilter,
} from "../src/features/search/search-helpers.ts";
import { SearchBarHeader, type SearchInputRefProp } from "../src/features/search/SearchBarHeader.tsx";
import { SearchResultsBody } from "../src/features/search/SearchResultsBody.tsx";
import { formatErrorMessage } from "../src/lib/errors.ts";
import { triggerSelectionHaptic } from "../src/lib/haptics.ts";
import { selectActiveSpaces } from "../src/lib/view-models.ts";
import { useMobileBackAction } from "../src/navigation/mobile-navigation.ts";
import {
  useMobileWorkspaceDataAdapter,
  useWorkspaceAdapterValue,
} from "../src/providers/workspace-data-adapter-context.ts";
import { useIsLocalVaultMode } from "../src/shell/local-only-capability-ui.ts";
import { isMobileWorkspaceQueryEnabled } from "../src/shell/mobile-session-mode.ts";
import { useKeyboardInset } from "../src/shell/useKeyboardInset.ts";
import { useRequireMobileConnection } from "../src/shell/useRequireMobileConnection.tsx";
import { useAppStore } from "../src/store/app-store.ts";
import { useMobileTheme } from "../src/theme/ThemeProvider.tsx";

const EMPTY_SPACES: readonly Space[] = [];
const EMPTY_DOCS: readonly DocumentSummary[] = [];
const EMPTY_SEARCH_DATA: { readonly items: readonly MobileSearchResultItem[]; readonly hasOtherEntities: boolean } = { items: [], hasOtherEntities: false };

export default function MobileSearchScreen(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { theme } = useMobileTheme();
  const insets = useSafeAreaInsets();
  const keyboardInset = useKeyboardInset();
  const params = useLocalSearchParams<{ q?: string | string[]; spaceId?: string | string[]; tag?: string | string[] }>();
  const adapter = useMobileWorkspaceDataAdapter();
  const isLocalVaultMode = useIsLocalVaultMode();
  const isQueryEnabled = useAppStore(isMobileWorkspaceQueryEnabled);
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
  const filterTarget = resolveSearchFilterTarget(kindFilter);
  const recentDocumentsQuery = useWorkspaceAdapterValue(adapter, isQueryEnabled, (a) => a.documents.list({ limit: 40 }), EMPTY_DOCS, "search-recent-docs");
  const spacesQuery = useWorkspaceAdapterValue(adapter, isQueryEnabled, (a) => a.spaces.list({ includeArchived: false }), EMPTY_SPACES, "search-spaces");
  const searchKey = JSON.stringify([trimmedQuery, kindFilter, selectedSpaceId, selectedTag, pinnedOnly]);
  const searchQuery = useWorkspaceAdapterValue(
    adapter,
    isQueryEnabled && trimmedQuery.length > 0,
    async (a) => {
      const kind = filterTarget.kind ?? "all";
      const baseHits = await a.searchEnriched({
        query: trimmedQuery,
        ...(filterTarget.entityType ? { entityType: filterTarget.entityType } : {}),
        kind,
        ...(selectedSpaceId ? { spaceId: selectedSpaceId } : {}),
        ...(selectedTag ? { tag: selectedTag } : {}),
        ...(pinnedOnly ? { pinnedOnly: true } : {}),
        limit: 30,
      });
      let merged = baseHits;
      if (a.mode === "connected" && !pinnedOnly && (!filterTarget.entityType || filterTarget.entityType === CORE_ENTITY_TYPES.byKey.Document)) {
        const stores = await getActiveMobileSyncStores();
        const fts = await stores.searchIndex.searchEnriched(trimmedQuery, {
          limit: 30,
          ...(selectedSpaceId ? { spaceIds: [selectedSpaceId] } : {}),
          ...(kind !== "all" ? { kind } : {}),
          ...(selectedTag ? { tag: selectedTag } : {}),
        });
        if (fts.length > 0) {
          const localHits: UnifiedSearchHitInput[] = fts.map((h) => ({ entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: h.id, id: h.id, documentId: h.id, title: h.title, kind: h.kind, excerpt: h.excerpt, spaceId: h.spaceId, tags: h.tags, updatedAt: h.updatedAt, score: h.score }));
          const remoteHits: UnifiedSearchHitInput[] = baseHits.map((h) => ({ entityType: h.entityType, entityId: h.entityId, id: h.id, documentId: h.documentId, projectId: h.projectId, nodeId: h.nodeId, title: h.title, kind: h.kind, excerpt: h.excerpt, spaceId: h.spaceId, tags: h.tags, updatedAt: h.updatedAt, score: h.score }));
          merged = mergeUnifiedSearchHits({ localHits, remoteHits, query: trimmedQuery, entityTypeFilter: filterTarget.entityType ?? "all", kindFilter: kind, spaceIdFilter: selectedSpaceId, limit: 30 });
        }
      }
      if (merged.length > 0) return { items: merged.map(toMobileSearchResultItem), hasOtherEntities: true };
      const [tasks, projects] = await Promise.all([a.tasks.list({ limit: 1, includeCompleted: true }), a.projects.list({ includeArchived: false })]);
      return { items: EMPTY_SEARCH_DATA.items, hasOtherEntities: tasks.length > 0 || projects.length > 0 };
    },
    EMPTY_SEARCH_DATA,
    `search:${searchKey}`,
  );
  const recentDocuments = recentDocumentsQuery.data;
  const results = trimmedQuery.length > 0 ? searchQuery.data.items : EMPTY_SEARCH_DATA.items;
  const isSearching = trimmedQuery.length > 0 && searchQuery.isPending;
  const hasSyncedDocs =
    recentDocuments.length > 0 || results.length > 0 || searchQuery.data.hasOtherEntities;
  const errorMessage = searchQuery.error ? formatErrorMessage(searchQuery.error, t) : null;

  const fallbackVisibleSpaces = useAppStore((s) =>
    s.connection.status === "connected" ? s.connection.whoami.visibleSpaces : EMPTY_SPACES,
  );
  const activeSpaces = useMemo(
    () => selectActiveSpaces(spacesQuery.data.length > 0 ? spacesQuery.data : fallbackVisibleSpaces),
    [fallbackVisibleSpaces, spacesQuery.data],
  );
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
          { paddingTop: Math.max(insets.top + 6, 12), paddingBottom: keyboardInset },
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
        {isLocalVaultMode ? (
          <Text testID="search-local-only-scope-banner" maxFontSizeMultiplier={theme.typography.caption.maxFontSizeMultiplier} style={{ color: theme.colors.mutedForeground, fontSize: theme.typography.caption.fontSize, lineHeight: theme.typography.caption.lineHeight, paddingHorizontal: 18, paddingBottom: 4 }}>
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

        {keyboardInset === 0 && insets.bottom > 0 ? <View testID="search-bottom-safe-shield" style={{ height: insets.bottom, backgroundColor: theme.colors.canvas }} /> : null}
      </KeyboardAvoidingView>
    </MobileScreen>
  );
}

const styles = StyleSheet.create({ container: { flex: 1 } });
