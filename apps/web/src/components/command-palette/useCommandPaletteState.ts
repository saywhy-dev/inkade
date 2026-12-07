import type { SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient, useInkadeSpaces, useInkadeThreadBindings } from "@inkade/sdk/react";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useDebounceValue, useMediaQuery } from "usehooks-ts";
import { getTodayDailyDate } from "../../features/shell/dates.ts";
import { useExportWorkspaceZip } from "../../features/shell/export-workspace.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { parseSuperCommandQuery } from "../../features/shell/super-command-parser.ts";
import { useOptionalWebSyncContext } from "../../features/sync/index.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { aggregateTagCounts, useActiveWorkspaceDocuments } from "../shell/workspace-documents.ts";
import {
  buildCommandActiveFilterChips,
  detectClipUrlFromQuery,
  filterCommandRecentDocs,
  filterCommandSearchHits,
  runCommandPaletteSearch,
} from "./command-filters.ts";
import {
  matchSpaceByQuery,
  parseTodoQuickAddQuery,
  readRecentVisitMap,
} from "./command-helpers.ts";
import type { CommandPaletteScopeLockChip, CommandSearchMode } from "./command-palette-types.tsx";
import { useCommandPaletteHandlers } from "./useCommandPaletteHandlers.ts";
import { useCommandQuickMutations } from "./useCommandQuickMutations.ts";

export interface UseCommandPaletteStateOptions {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function useCommandPaletteState({ open, onOpenChange }: UseCommandPaletteStateOptions) {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const webSync = useOptionalWebSyncContext();
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const isDesktopViewport = useMediaQuery(INKADE_MEDIA_QUERIES.lg);

  const openSplitDocument = useWorkspaceShellStore((s) => s.openSplitDocument);
  const openDispatchAdeDialog = useWorkspaceShellStore((s) => s.openDispatchAdeDialog);
  const [query, setQuery] = useState("");
  const [debouncedQuery] = useDebounceValue(open ? query.trim() : "", 180);
  const [searchMode, setSearchMode] = useState<CommandSearchMode>("hybrid");
  const [lockedSpaceId, setLockedSpaceId] = useState<SpaceId | null>(null);
  const [quickTagFilter, setQuickTagFilter] = useState<string | null>(null);
  const [recentVisitsVersion, setRecentVisitsVersion] = useState(0);
  const [semanticFallbackError, setSemanticFallbackError] = useState<string | null>(null);
  const notifiedSemanticFailureRef = useRef(false);

  const isCommandMode = query.trimStart().startsWith("/");
  const todoQuickAddText = useMemo(
    () => (isCommandMode ? null : parseTodoQuickAddQuery(query)),
    [isCommandMode, query],
  );

  useEffect(() => {
    if (!open) {
      setQuery("");
      setLockedSpaceId(null);
      setQuickTagFilter(null);
      setSemanticFallbackError(null);
      notifiedSemanticFailureRef.current = false;
    }
  }, [open]);

  const { allDocs, activeDocs } = useActiveWorkspaceDocuments({ enabled: open });
  const spacesQuery = useInkadeSpaces({ enabled: open });
  const bindingsQuery = useInkadeThreadBindings({}, { enabled: open });
  const activeSpaces = useMemo(
    () => (spacesQuery.data ?? []).filter((s) => s.archivedAt === null),
    [spacesQuery.data],
  );

  const todayStr = getTodayDailyDate();
  const parsedLive = useMemo(() => parseSuperCommandQuery(query, todayStr), [query, todayStr]);
  const parsedDebounced = useMemo(
    () => parseSuperCommandQuery(debouncedQuery, todayStr),
    [debouncedQuery, todayStr],
  );

  const detectedClipUrl = useMemo(() => detectClipUrlFromQuery(query), [query]);
  const resolvedSpace = useMemo(
    () => matchSpaceByQuery(activeSpaces, parsedLive.spaceQuery),
    [activeSpaces, parsedLive.spaceQuery],
  );
  const resolvedDebouncedSpace = useMemo(
    () => matchSpaceByQuery(activeSpaces, parsedDebounced.spaceQuery),
    [activeSpaces, parsedDebounced.spaceQuery],
  );
  const lockedSpace = useMemo(
    () => (lockedSpaceId ? activeSpaces.find((s) => s.id === lockedSpaceId) ?? null : null),
    [activeSpaces, lockedSpaceId],
  );

  const effectiveScopeSpace = lockedSpace ?? resolvedSpace;
  const effectiveDebouncedSpace = lockedSpace ?? resolvedDebouncedSpace;
  const defaultArticleSpace = useMemo(
    () =>
      effectiveScopeSpace ??
      activeSpaces.find((s) => s.slug === "research") ??
      activeSpaces.find((s) => s.slug !== "inbox" && s.slug !== "daily") ??
      activeSpaces[0] ??
      null,
    [activeSpaces, effectiveScopeSpace],
  );

  const searchQuery = useQuery({
    queryKey:
      searchMode === "hybrid"
        ? inkadeQueryKeys.semanticSearch(
            parsedDebounced.textQuery,
            "hybrid",
            effectiveDebouncedSpace?.id,
            parsedDebounced.kind ?? undefined,
            parsedDebounced.tags[0] ?? quickTagFilter ?? undefined,
          )
        : inkadeQueryKeys.search(
            parsedDebounced.textQuery,
            effectiveDebouncedSpace?.id,
            parsedDebounced.kind ?? undefined,
            parsedDebounced.tags[0] ?? quickTagFilter ?? undefined,
          ),
    queryFn: () =>
      runCommandPaletteSearch({
        client,
        searchMode,
        q: parsedDebounced.textQuery,
        spaceId: effectiveDebouncedSpace?.id,
        kind: parsedDebounced.kind ?? undefined,
        tag: parsedDebounced.tags[0] ?? quickTagFilter ?? undefined,
        isOffline: webSync?.snapshot.syncState.online === false,
        localSearchIndex: webSync?.runtime.searchIndex ?? null,
        replicaStore: webSync?.runtime.replicaStore ?? null,
        onSemanticSuccess: () => {
          setSemanticFallbackError(null);
          notifiedSemanticFailureRef.current = false;
        },
        onSemanticFallback: (semanticErr) => {
          setSemanticFallbackError(
            semanticErr instanceof Error ? semanticErr.message : t("common.unknownError"),
          );
          if (!notifiedSemanticFailureRef.current) {
            notifiedSemanticFailureRef.current = true;
            inkadeNotifier.error(t("command.modeHybrid"), semanticErr);
          }
        },
      }),
    enabled: open && !isCommandMode && parsedDebounced.textQuery.length > 0,
  });

  const mutations = useCommandQuickMutations({
    onOpenChange,
    todayStr,
    detectedClipUrl,
    resolvedSpace,
    effectiveScopeSpace,
    defaultArticleSpace,
    tags: parsedLive.tags,
  });
  const { exportZip: handleExportZip } = useExportWorkspaceZip();

  const availableQuickTags = useMemo(
    () => aggregateTagCounts(activeDocs).slice(0, 6).map((item) => item.tag),
    [activeDocs],
  );
  const docById = useMemo(() => new Map(allDocs.map((d) => [d.id, d])), [allDocs]);
  const spaceNameById = useMemo(
    () => new Map(activeSpaces.map((s) => [s.id, s.name])),
    [activeSpaces],
  );
  const spaceSlugById = useMemo(
    () => new Map(activeSpaces.map((s) => [s.id, s.slug])),
    [activeSpaces],
  );

  const waitingBindings = useMemo(
    () => (bindingsQuery.data ?? []).filter((b) => b.status === "waiting_input"),
    [bindingsQuery.data],
  );
  const waitingDocIds = useMemo(
    () => new Set(waitingBindings.map((b) => b.documentId)),
    [waitingBindings],
  );
  const recentVisitTimestamps = useMemo(() => {
    void recentVisitsVersion;
    return open ? readRecentVisitMap() : {};
  }, [open, recentVisitsVersion]);

  const filteredRecentDocs = useMemo(
    () =>
      filterCommandRecentDocs({
        activeDocs,
        effectiveScopeSpace,
        quickTagFilter,
        parsedLive,
        lockedSpaceSlug: lockedSpace?.slug,
        recentVisitTimestamps,
        filterContext: { spaceNameById, spaceSlugById, waitingDocIds },
      }),
    [
      activeDocs, effectiveScopeSpace, quickTagFilter, parsedLive,
      lockedSpace?.slug, recentVisitTimestamps, spaceNameById, spaceSlugById, waitingDocIds,
    ],
  );

  const filteredSearchHits = useMemo(
    () =>
      filterCommandSearchHits({
        rawHits: searchQuery.data ?? [],
        isCommandMode,
        debouncedTextLength: parsedDebounced.textQuery.length,
        effectiveScopeSpace,
        quickTagFilter,
        parsedLive,
        docById,
        waitingDocIds,
        spaceNameById,
        spaceSlugById,
      }),
    [
      docById, effectiveScopeSpace, isCommandMode, parsedDebounced.textQuery.length,
      parsedLive, quickTagFilter, searchQuery.data, spaceNameById, spaceSlugById, waitingDocIds,
    ],
  );

  const activeFilters = useMemo(
    () =>
      buildCommandActiveFilterChips({
        parsedLive,
        quickTagFilter,
        resolvedSpace,
        formatters: {
          tag: (tag) => t("command.filterChipTag", { tag }),
          space: (space) => t("command.filterChipSpace", { space }),
          kind: (kind) => t("command.filterChipKind", { kind }),
          unread: t("command.filterChipUnread"),
          waiting: t("command.filterChipWaiting"),
        },
      }),
    [parsedLive, quickTagFilter, resolvedSpace, t],
  );

  const scopeLockChip = useMemo<CommandPaletteScopeLockChip | null>(() => {
    if (!lockedSpace) return null;
    return {
      label: t("command.scopeLockChip", { name: lockedSpace.name }),
      color: lockedSpace.color,
      icon: lockedSpace.icon,
      onClear: () => setLockedSpaceId(null),
    };
  }, [lockedSpace, t]);

  const bumpRecentVisits = useCallback(() => {
    setRecentVisitsVersion((v) => v + 1);
  }, []);

  const handlers = useCommandPaletteHandlers({
    pathname, isDesktopViewport, query, setQuery, activeSpaces, resolvedSpace,
    lockedSpaceId, setLockedSpaceId, quickTagFilter, setQuickTagFilter, docById,
    onBumpRecentVisits: bumpRecentVisits, openSplitDocument, openDispatchAdeDialog,
  });

  return {
    t, navigate, pathname, query, setQuery, debouncedQuery, searchMode, setSearchMode,
    semanticFallbackError, lockedSpace, lockedSpaceId, setLockedSpaceId,
    quickTagFilter, setQuickTagFilter, availableQuickTags, todoQuickAddText,
    activeSpaces, parsedLive, detectedClipUrl, defaultArticleSpace, searchQuery,
    ...mutations, handleExportZip, docById, waitingBindings, filteredRecentDocs,
    filteredSearchHits, activeFilters, scopeLockChip, ...handlers,
  };
}
