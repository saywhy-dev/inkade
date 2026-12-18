import type { DocumentSummary } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { CommandPalette } from "./command-palette/CommandPalette.tsx";
import { useCommandPaletteActions } from "./command-palette/useCommandPaletteActions.tsx";
import { useCommandPaletteState } from "./command-palette/useCommandPaletteState.ts";

export interface GlobalCommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly effectiveTheme: "light" | "dark";
  readonly onToggleTheme: () => void;
  readonly onNewDocument: () => void;
  readonly onQuickCapture: () => void;
  readonly onExportContextPack: () => void;
}

function useDailySerendipityTrigger(
  pathname: string,
  navigateToDaily: () => unknown,
): () => void {
  const triggerDailySerendipity = useWorkspaceShellStore((s) => s.triggerDailySerendipity);
  const [pendingSerendipity, setPendingSerendipity] = useState(false);
  const startPathnameRef = useRef<string | null>(null);
  const requestSeqRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      requestSeqRef.current += 1;
      startPathnameRef.current = null;
    };
  }, []);

  useEffect(() => {
    if (!pendingSerendipity || pathname.startsWith("/daily")) return;
    // A blocked/cancelled router navigation may never settle its promise; clean up the deferred
    // request so a later unrelated /daily visit cannot replay stale serendipity intent.
    const timeoutId = window.setTimeout(() => {
      startPathnameRef.current = null;
      setPendingSerendipity(false);
    }, 1_000);
    return () => window.clearTimeout(timeoutId);
  }, [pathname, pendingSerendipity]);

  useEffect(() => {
    if (!pendingSerendipity) return;
    const startPathname = startPathnameRef.current;
    if (startPathname !== null && pathname !== startPathname && !pathname.startsWith("/daily")) {
      startPathnameRef.current = null;
      setPendingSerendipity(false);
      return;
    }
    if (!pathname.startsWith("/daily") || typeof document === "undefined") return;
    let settled = false;
    let observer: MutationObserver | null = null;
    const settle = (): void => {
      if (settled) return;
      settled = true;
      observer?.disconnect();
      observer = null;
      startPathnameRef.current = null;
      setPendingSerendipity(false);
      triggerDailySerendipity();
    };
    if (document.querySelector('[data-testid="daily-body-container"]')) {
      settle();
      return;
    }
    observer = new MutationObserver(() => {
      if (document.querySelector('[data-testid="daily-body-container"]')) settle();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => {
      settled = true;
      observer?.disconnect();
      observer = null;
    };
  }, [pathname, pendingSerendipity, triggerDailySerendipity]);

  return useCallback(() => {
    if (pathname.startsWith("/daily")) {
      triggerDailySerendipity();
      return;
    }
    const seq = requestSeqRef.current + 1;
    requestSeqRef.current = seq;
    startPathnameRef.current = pathname;
    setPendingSerendipity(true);
    Promise.resolve()
      .then(() => navigateToDaily())
      .then((result) => {
        if (!mountedRef.current || requestSeqRef.current !== seq) return;
        if (result === false) {
          startPathnameRef.current = null;
          setPendingSerendipity(false);
        }
      })
      .catch(() => {
        if (!mountedRef.current || requestSeqRef.current !== seq) return;
        startPathnameRef.current = null;
        setPendingSerendipity(false);
      });
  }, [navigateToDaily, pathname, triggerDailySerendipity]);
}

export function GlobalCommandPalette({
  open,
  onOpenChange,
  effectiveTheme,
  onToggleTheme,
  onNewDocument,
  onQuickCapture,
  onExportContextPack,
}: GlobalCommandPaletteProps): React.ReactElement {
  const state = useCommandPaletteState({ open, onOpenChange });
  const handleRequestDailySerendipity = useDailySerendipityTrigger(state.pathname, () =>
    state.navigate({ to: "/daily" }),
  );

  const { extraGroups, actions } = useCommandPaletteActions({
    t: state.t, navigate: state.navigate, pathname: state.pathname, effectiveTheme, onToggleTheme,
    onNewDocument, onQuickCapture, onExportContextPack,
    onRequestDailySerendipity: handleRequestDailySerendipity,
    todoQuickAddText: state.todoQuickAddText, detectedClipUrl: state.detectedClipUrl,
    parsedLive: state.parsedLive, defaultArticleSpace: state.defaultArticleSpace,
    activeSpaces: state.activeSpaces, activeProjects: state.activeProjects, waitingBindings: state.waitingBindings, docById: state.docById,
    searchIsFetching: state.searchQuery.isFetching,
    filteredSearchHitsCount: state.filteredSearchHits.length,
    filteredRecentDocsCount: state.filteredRecentDocs.length,
    onCreateTodo: (text) => state.createTodoMutation.mutate(text),
    onCreateArticle: (title) => state.createArticleMutation.mutate(title),
    onExportZip: state.handleExportZip,
  });

  const recentDocuments: readonly Pick<
    DocumentSummary,
    "id" | "title" | "slug" | "kind" | "spaceId" | "tags" | "excerpt" | "updatedAt"
  >[] = state.filteredRecentDocs;

  return (
    <CommandPalette
      actions={actions} activeFilters={state.activeFilters} availableTags={state.availableQuickTags}
      bypassDocumentFilter={Boolean(state.lockedSpace) || Boolean(state.quickTagFilter) || state.parsedLive.hasStructuredFilters || state.parsedLive.textQuery.length > 0}
      extraGroups={extraGroups} filterText={state.parsedLive.textQuery}
      hintText={state.t("command.superSyntaxHint")}
      loading={state.parsedLive.textQuery.length > 0 && state.filteredSearchHits.length === 0 && state.searchQuery.isFetching}
      onBackspaceEmpty={state.handleBackspaceEmpty} onClearQueryAndFilters={state.clearQueryAndFilters} onDispatchAde={state.handleDispatchAde}
      onOpenChange={onOpenChange} onOpenInSidePeek={state.handleOpenInSidePeek} onOpenInSplit={state.handleOpenInSplit} onQueryChange={state.setQuery}
      onSearchModeChange={state.setSearchMode} onSelectDocument={state.handleSelectDoc}
      onSelectHit={(hit) => void state.handleSelectHit(hit)} onTabAction={state.handleTabAction}
      onToggleSpace={(spaceId) => state.setLockedSpaceId((prev) => (prev === spaceId ? null : spaceId))}
      onToggleTag={(tag) => state.setQuickTagFilter((prev) => (prev === tag ? null : tag))}
      open={open} query={state.query} recentDocuments={recentDocuments} scopeLockChip={state.scopeLockChip}
      searchHits={state.filteredSearchHits} searchMode={state.searchMode}
      semanticFallbackError={state.semanticFallbackError} selectedSpaceId={state.lockedSpaceId}
      selectedTag={state.quickTagFilter} spaces={state.activeSpaces} urlClipAction={state.urlClipAction}
    />
  );
}
