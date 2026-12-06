import type { DocumentSummary } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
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
  readonly onOpenAskDrawer: () => void;
}

export function GlobalCommandPalette({
  open,
  onOpenChange,
  effectiveTheme,
  onToggleTheme,
  onNewDocument,
  onQuickCapture,
  onOpenAskDrawer,
}: GlobalCommandPaletteProps): React.ReactElement {
  const triggerDailySerendipity = useWorkspaceShellStore((s) => s.triggerDailySerendipity);
  const [pendingSerendipity, setPendingSerendipity] = useState(false);

  const state = useCommandPaletteState({ open, onOpenChange });
  const {
    t,
    navigate,
    pathname,
    query,
    setQuery,
    debouncedQuery,
    searchMode,
    setSearchMode,
    semanticFallbackError,
    lockedSpace,
    lockedSpaceId,
    setLockedSpaceId,
    quickTagFilter,
    setQuickTagFilter,
    availableQuickTags,
    todoQuickAddText,
    activeSpaces,
    parsedLive,
    detectedClipUrl,
    defaultArticleSpace,
    searchQuery,
    urlClipAction,
    createArticleMutation,
    createTodoMutation,
    handleExportZip,
    docById,
    waitingBindings,
    filteredRecentDocs,
    filteredSearchHits,
    activeFilters,
    scopeLockChip,
    handleSelectHit,
    handleSelectDoc,
    handleOpenInSplit,
    handleDispatchAde,
    handleTabAction,
    handleBackspaceEmpty,
  } = state;

  useEffect(() => {
    if (!pendingSerendipity || !pathname.startsWith("/daily") || typeof document === "undefined") {
      return;
    }
    const checkMounted = (): boolean => {
      if (!document.querySelector('[data-testid="daily-body-container"]')) {
        return false;
      }
      setPendingSerendipity(false);
      triggerDailySerendipity();
      return true;
    };
    if (checkMounted()) return;
    const observer = new MutationObserver(() => {
      if (checkMounted()) observer.disconnect();
    });
    observer.observe(document.body, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [pathname, pendingSerendipity, triggerDailySerendipity]);

  const handleRequestDailySerendipity = useCallback(() => {
    if (pathname.startsWith("/daily")) {
      triggerDailySerendipity();
      return;
    }
    setPendingSerendipity(true);
    void navigate({ to: "/daily" });
  }, [navigate, pathname, triggerDailySerendipity]);

  const { extraGroups, actions } = useCommandPaletteActions({
    t,
    navigate,
    pathname,
    effectiveTheme,
    onToggleTheme,
    onNewDocument,
    onQuickCapture,
    onOpenAskDrawer,
    onRequestDailySerendipity: handleRequestDailySerendipity,
    todoQuickAddText,
    detectedClipUrl,
    parsedLive,
    defaultArticleSpace,
    activeSpaces,
    waitingBindings,
    docById,
    searchIsFetching: searchQuery.isFetching,
    filteredSearchHitsCount: filteredSearchHits.length,
    filteredRecentDocsCount: filteredRecentDocs.length,
    onCreateTodo: (text) => createTodoMutation.mutate(text),
    onCreateArticle: (title) => createArticleMutation.mutate(title),
    onExportZip: handleExportZip,
  });

  const recentDocuments: readonly Pick<
    DocumentSummary,
    "id" | "title" | "slug" | "kind" | "spaceId" | "tags" | "excerpt" | "updatedAt"
  >[] = filteredRecentDocs;

  return (
    <CommandPalette
      actions={actions}
      activeFilters={activeFilters}
      availableTags={availableQuickTags}
      bypassDocumentFilter={
        Boolean(lockedSpace) ||
        Boolean(quickTagFilter) ||
        parsedLive.hasStructuredFilters ||
        parsedLive.textQuery.length > 0
      }
      extraGroups={extraGroups}
      filterText={parsedLive.textQuery}
      hintText={t("command.superSyntaxHint")}
      loading={debouncedQuery.length > 0 && parsedLive.textQuery.length > 0 && searchQuery.isFetching}
      onBackspaceEmpty={handleBackspaceEmpty}
      onDispatchAde={handleDispatchAde}
      onOpenChange={onOpenChange}
      onOpenInSplit={handleOpenInSplit}
      onQueryChange={setQuery}
      onSearchModeChange={setSearchMode}
      onSelectDocument={handleSelectDoc}
      onSelectHit={(hit) => void handleSelectHit(hit)}
      onTabAction={handleTabAction}
      onToggleSpace={(spaceId) =>
        setLockedSpaceId((prev) => (prev === spaceId ? null : spaceId))
      }
      onToggleTag={(tag) => setQuickTagFilter((prev) => (prev === tag ? null : tag))}
      open={open}
      query={query}
      recentDocuments={recentDocuments}
      scopeLockChip={scopeLockChip}
      searchHits={filteredSearchHits}
      searchMode={searchMode}
      semanticFallbackError={semanticFallbackError}
      selectedSpaceId={lockedSpaceId}
      selectedTag={quickTagFilter}
      spaces={activeSpaces}
      urlClipAction={urlClipAction}
    />
  );
}
