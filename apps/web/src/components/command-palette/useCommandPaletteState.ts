import { asDocumentId, asSpaceId, isPlainRecord, type DocumentId, type SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeProjects, useInkadeSpaces } from "@inkade/sdk/react";
import { INKADE_MEDIA_QUERIES } from "@inkade/ui";
import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useDebounceValue, useMediaQuery } from "usehooks-ts";
import { useWorkspaceThreadBindings } from "../../lib/useWorkspaceThreadBindings.ts";
import { getTodayDailyDate } from "../../features/shell/dates.ts";
import { useExportWorkspaceZip } from "../../features/shell/export-workspace.ts";
import { parseSuperCommandQuery } from "../../features/shell/super-command-parser.ts";
import { useWorkspaceShellStore } from "../../features/shell/workspace-shell-store.ts";
import { aggregateTagCounts, useActiveWorkspaceDocuments } from "../shell/workspace-documents.ts";
import {
  buildCommandActiveFilterChips,
  detectClipUrlFromQuery,
  filterCommandRecentDocs,
  filterCommandSearchHits,
} from "./command-filters.ts";
import {
  isCommandQuery,
  matchSpaceByQuery,
  parseTodoQuickAddQuery,
  readRecentVisitMap,
} from "./command-helpers.ts";
import type { CommandPaletteScopeLockChip, CommandSearchMode } from "./command-palette-types.tsx";
import { useCommandPaletteHandlers } from "./useCommandPaletteHandlers.ts";
import { useCommandPaletteSearch } from "./useCommandPaletteSearch.ts";
import { useCommandQuickMutations } from "./useCommandQuickMutations.ts";

export interface UseCommandPaletteStateOptions {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
}

export function useCommandPaletteState({ open, onOpenChange }: UseCommandPaletteStateOptions) {
  const { t } = useInkadeTranslation();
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

  useEffect(() => {
    if (!open) { setQuery(""); setLockedSpaceId(null); setQuickTagFilter(null); }
  }, [open]);

  const isCommandMode = isCommandQuery(query);
  const { allDocs, activeDocs } = useActiveWorkspaceDocuments({ enabled: open });
  const spacesQuery = useInkadeSpaces({ enabled: open });
  const projectsQuery = useInkadeProjects({}, { enabled: open });
  const bindingsQuery = useWorkspaceThreadBindings({}, { enabled: open });
  const activeSpaces = useMemo(() => (spacesQuery.data ?? []).filter((s) => s.archivedAt === null), [spacesQuery.data]);
  const activeProjects = useMemo(() => (projectsQuery.data ?? []).filter((p) => p.archivedAt === null), [projectsQuery.data]);

  const todayStr = getTodayDailyDate();
  const parsedLive = useMemo(() => parseSuperCommandQuery(query, todayStr), [query, todayStr]);
  const parsedDebounced = useMemo(() => parseSuperCommandQuery(debouncedQuery, todayStr), [debouncedQuery, todayStr]);
  const detectedClipUrl = useMemo(() => detectClipUrlFromQuery(query), [query]);
  const resolvedSpace = useMemo(() => matchSpaceByQuery(activeSpaces, parsedLive.spaceQuery), [activeSpaces, parsedLive.spaceQuery]);
  const resolvedDebouncedSpace = useMemo(() => matchSpaceByQuery(activeSpaces, parsedDebounced.spaceQuery), [activeSpaces, parsedDebounced.spaceQuery]);
  const lockedSpace = useMemo(() => (lockedSpaceId ? activeSpaces.find((s) => s.id === lockedSpaceId) ?? null : null), [activeSpaces, lockedSpaceId]);

  const effectiveScopeSpace = lockedSpace ?? resolvedSpace;
  const effectiveDebouncedSpace = lockedSpace ?? resolvedDebouncedSpace;
  const defaultArticleSpace = useMemo(
    () => effectiveScopeSpace ?? activeSpaces.find((s) => s.slug === "research") ?? activeSpaces.find((s) => s.slug !== "inbox" && s.slug !== "daily") ?? activeSpaces[0] ?? null,
    [activeSpaces, effectiveScopeSpace],
  );

  const { searchQuery, semanticFallbackError } = useCommandPaletteSearch({
    open, isCommandMode, searchMode, query: parsedDebounced.textQuery,
    spaceId: effectiveDebouncedSpace?.id, kind: parsedDebounced.kind ?? undefined,
    tag: parsedDebounced.tags[0] ?? quickTagFilter ?? undefined,
  });
  const defaultTodoSpaceId = useMemo(
    () =>
      effectiveScopeSpace?.id ??
      activeSpaces.find((s) => s.slug === "inbox")?.id ??
      activeSpaces[0]?.id ??
      asSpaceId("spc_inbox"),
    [activeSpaces, effectiveScopeSpace],
  );
  const mutations = useCommandQuickMutations({
    onOpenChange, todayStr, detectedClipUrl, resolvedSpace, effectiveScopeSpace, defaultArticleSpace, defaultTodoSpaceId, tags: parsedLive.tags,
  });
  const { exportZip: handleExportZip } = useExportWorkspaceZip();

  const availableQuickTags = useMemo(() => aggregateTagCounts(activeDocs).slice(0, 6).map((item) => item.tag), [activeDocs]);
  const docById = useMemo(() => new Map(allDocs.map((d) => [d.id, d])), [allDocs]);
  const spaceNameById = useMemo(() => new Map(activeSpaces.map((s) => [s.id, s.name])), [activeSpaces]);
  const spaceSlugById = useMemo(() => new Map(activeSpaces.map((s) => [s.id, s.slug])), [activeSpaces]);
  const waitingBindings = useMemo(() => (bindingsQuery.data ?? []).filter((b) => b.status === "waiting_input"), [bindingsQuery.data]);
  const waitingDocIds = useMemo(() => {
    const ids = new Set<DocumentId>();
    for (const b of waitingBindings) {
      if (b.target.entityType === "document") {
        ids.add(asDocumentId(b.target.entityId));
      } else if (isPlainRecord(b.anchor) && typeof b.anchor.documentId === "string" && b.anchor.documentId) {
        ids.add(asDocumentId(b.anchor.documentId));
      }
    }
    return ids;
  }, [waitingBindings]);
  const recentVisitTimestamps = useMemo(() => { void recentVisitsVersion; return open ? readRecentVisitMap() : {}; }, [open, recentVisitsVersion]);

  const filteredRecentDocs = useMemo(
    () => filterCommandRecentDocs({ activeDocs, effectiveScopeSpace, quickTagFilter, parsedLive, lockedSpaceSlug: lockedSpace?.slug, recentVisitTimestamps, filterContext: { spaceNameById, spaceSlugById, waitingDocIds } }),
    [activeDocs, effectiveScopeSpace, quickTagFilter, parsedLive, lockedSpace?.slug, recentVisitTimestamps, spaceNameById, spaceSlugById, waitingDocIds],
  );
  const filteredSearchHits = useMemo(
    () => filterCommandSearchHits({ rawHits: searchQuery.data, isCommandMode, debouncedTextLength: parsedDebounced.textQuery.length, effectiveScopeSpace, quickTagFilter, parsedLive, docById, waitingDocIds, spaceNameById, spaceSlugById }),
    [docById, effectiveScopeSpace, isCommandMode, parsedDebounced.textQuery.length, parsedLive, quickTagFilter, searchQuery.data, spaceNameById, spaceSlugById, waitingDocIds],
  );
  const activeFilters = useMemo(
    () => buildCommandActiveFilterChips({ parsedLive, quickTagFilter, resolvedSpace, formatters: { tag: (tag) => t("command.filterChipTag", { tag }), space: (space) => t("command.filterChipSpace", { space }), kind: (kind) => t("command.filterChipKind", { kind }), unread: t("command.filterChipUnread"), waiting: t("command.filterChipWaiting") } }),
    [parsedLive, quickTagFilter, resolvedSpace, t],
  );
  const scopeLockChip = useMemo<CommandPaletteScopeLockChip | null>(
    () => (lockedSpace ? { label: t("command.scopeLockChip", { name: lockedSpace.name }), color: lockedSpace.color, icon: lockedSpace.icon, onClear: () => setLockedSpaceId(null) } : null),
    [lockedSpace, t],
  );
  const bumpRecentVisits = useCallback(() => setRecentVisitsVersion((v) => v + 1), []);
  const handlers = useCommandPaletteHandlers({
    pathname, isDesktopViewport, query, setQuery, activeSpaces, resolvedSpace, lockedSpaceId, setLockedSpaceId,
    quickTagFilter, setQuickTagFilter, docById, onBumpRecentVisits: bumpRecentVisits, openSplitDocument, openDispatchAdeDialog,
  });

  return {
    t, navigate, pathname, query, setQuery, debouncedQuery, searchMode, setSearchMode, semanticFallbackError,
    lockedSpace, lockedSpaceId, setLockedSpaceId, quickTagFilter, setQuickTagFilter, availableQuickTags,
    todoQuickAddText: isCommandMode ? null : parseTodoQuickAddQuery(query), activeSpaces, activeProjects, parsedLive, detectedClipUrl,
    defaultArticleSpace, searchQuery, ...mutations, handleExportZip, docById, waitingBindings, filteredRecentDocs,
    filteredSearchHits, activeFilters, scopeLockChip, ...handlers,
  };
}
