"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  cn,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandGroupLabel,
  CommandList,
  CommandPanel,
  CommandSeparator,
  Skeleton,
} from "@inkade/ui";
import { ChevronLeftIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo, useRef } from "react";
import { CommandEntryRow, resolveEntityGroupLabel } from "./CommandEntryRow.tsx";
import { CommandPaletteFooter, CommandPreviewPane } from "./CommandPreviewPane.tsx";
import { CommandSearchHeader } from "./CommandSearchHeader.tsx";
import { buildCommandPaletteGroups, isCommandQuery, parseTodoQuickAddQuery, stripCommandQueryPrefix } from "./command-helpers.ts";
import {
  type CommandPaletteAction,
  type CommandPaletteFilterChip,
  type CommandPaletteProps,
  type CommandPaletteScopeLockChip,
  extractHighlightedEntryId,
  type InternalCommandPaletteEntry,
  type InternalCommandPaletteGroup,
} from "./command-palette-types.tsx";
import { handleCommandPaletteKeyDown } from "./command-palette-keydown.ts";
import { toSubPanelEntries, useCommandPaletteSubPanel } from "./use-command-palette-subpanel.ts";

export type {
  CommandHitMatchSource,
  CommandPaletteAction,
  CommandPaletteEntry,
  CommandPaletteFilterChip,
  CommandPaletteGroup,
  CommandPaletteProps,
  CommandPaletteScopeLockChip,
  CommandPaletteSearchHit,
  CommandPaletteSubAction,
  CommandPaletteUrlClipAction,
  CommandSearchMode,
} from "./command-palette-types.tsx";

function CommandPaletteLoadingSkeleton(): React.ReactElement {
  return (
    <div aria-busy="true" className="flex flex-col gap-1 px-2 py-2">
      <Skeleton className="mx-2 mb-1 h-3 w-20" />
      {["w-44", "w-56", "w-36"].map((wClass, idx) => (
        <div className="flex items-center justify-between gap-2.5 px-2 py-2" key={idx}>
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <Skeleton className="size-4 shrink-0 rounded-sm" />
            <Skeleton className={`h-4 max-w-full ${wClass}`} />
          </div>
          <Skeleton className="h-4 w-12 shrink-0 rounded-full" />
        </div>
      ))}
    </div>
  );
}

function CommandPaletteSubPanelBar({
  title,
  onBack,
}: {
  readonly title: string;
  readonly onBack: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className="flex w-full min-w-0 items-center gap-2 border-b border-border/70 px-3.5 py-1"
      data-testid="command-subpanel-bar"
    >
      <button
        aria-label={t("cmdk.subBackAria")}
        className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-sm text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
        data-testid="command-subpanel-back"
        onClick={onBack}
        type="button"
      >
        <ChevronLeftIcon className="size-3.5 shrink-0" />
        <span className="max-w-64 truncate">{title}</span>
      </button>
    </div>
  );
}

function CommandPaletteResults({
  groups,
  loading,
  activeFilters,
  scopeLockChip,
  canClearFilters,
  onClearFilters,
  onHover,
  onSelect,
}: {
  readonly groups: readonly InternalCommandPaletteGroup[];
  readonly loading: boolean;
  readonly activeFilters: readonly CommandPaletteFilterChip[];
  readonly scopeLockChip: CommandPaletteScopeLockChip | null;
  readonly canClearFilters: boolean;
  readonly onClearFilters?: (() => void) | undefined;
  readonly onHover: (entryId: string) => void;
  readonly onSelect: (entry: InternalCommandPaletteEntry) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hasScope = Boolean(scopeLockChip) || activeFilters.length > 0;
  return (
    <CommandList className="min-w-0 flex-1 pb-2" getResultsLabel={(count: number) => t("command.resultsCount", { count })}>
      {loading && <CommandPaletteLoadingSkeleton />}
      {groups.length === 0 && !loading && (
        <CommandEmpty>
          <div className="flex flex-col items-center gap-2 py-6 text-center" data-testid="command-empty-state">
            <SearchIcon className="size-5 text-muted-foreground/70" />
            <p className="text-sm font-medium text-foreground">{t("command.noResultsTitle")}</p>
            {hasScope ? (
              <div className="flex flex-wrap items-center justify-center gap-1.5 px-4" data-testid="command-empty-scope">
                {scopeLockChip ? <Badge size="sm" variant="info">{scopeLockChip.label}</Badge> : null}
                {activeFilters.map((chip) => (
                  <Badge key={chip.key} size="sm" variant="outline">{chip.label}</Badge>
                ))}
              </div>
            ) : null}
            <p className="text-xs text-muted-foreground">{t("command.noResultsDesc")}</p>
            {canClearFilters && onClearFilters ? (
              <Button
                data-testid="command-empty-clear-filters"
                onClick={onClearFilters}
                size="xs"
                type="button"
                variant="outline"
              >
                {t("library.clearFilters")}
              </Button>
            ) : null}
          </div>
        </CommandEmpty>
      )}
      {groups.map((group, groupIdx) => (
        <div key={group.value}>
          {groupIdx > 0 && <CommandSeparator />}
          <CommandGroup>
            <CommandGroupLabel>{group.value}</CommandGroupLabel>
            {group.items.map((entry) => (
              <CommandEntryRow entry={entry} key={entry.id} onHover={onHover} onSelect={onSelect} />
            ))}
          </CommandGroup>
        </div>
      ))}
    </CommandList>
  );
}

function activateEntry(
  entry: InternalCommandPaletteEntry,
  handlers: {
    readonly onOpenChange: (open: boolean) => void;
    readonly onSelectHit?: CommandPaletteProps["onSelectHit"];
    readonly onSelectDocument?: CommandPaletteProps["onSelectDocument"];
    readonly pushSubPanel: (action: CommandPaletteAction) => void;
  },
): void {
  if (entry.entryType === "url-clip") { if (!entry.urlClip.loading) entry.urlClip.onClip(); return; }
  if (entry.entryType === "action" && entry.action.submenu && entry.action.submenu.length > 0) {
    handlers.pushSubPanel(entry.action);
    return;
  }
  handlers.onOpenChange(false);
  if (entry.entryType === "hit") handlers.onSelectHit?.(entry.hit);
  else if (entry.entryType === "document") handlers.onSelectDocument?.(entry.document.id);
  else entry.action.onSelect();
}

function resolvePaletteTexts(params: {
  readonly subPanelTitle: string | null;
  readonly placeholder: string | undefined;
  readonly hintText: string | undefined;
  readonly t: ReturnType<typeof useInkadeTranslation>["t"];
}) {
  const { subPanelTitle, placeholder, hintText, t } = params;
  const resolvedPlaceholder = subPanelTitle
    ? t("cmdk.subPlaceholder", { title: subPanelTitle.replace(/[….]+\s*$/u, "") })
    : (placeholder ?? t("command.placeholder"));
  const resolvedFooterHint = subPanelTitle
    ? t("cmdk.subHint")
    : (!hintText || hintText === t("command.superSyntaxHint") ? t("cmdk.footerHint") : hintText);
  return { resolvedPlaceholder, resolvedFooterHint };
}

function isNavigationArrowKey(key: string): boolean {
  return key === "ArrowDown" || key === "ArrowUp" || key === "Home" || key === "End";
}

export function CommandPalette({
  open, onOpenChange, query, onQueryChange, onClearQueryAndFilters, filterText, activeFilters = [], scopeLockChip = null,
  onTabAction, onBackspaceEmpty, searchHits = [], recentDocuments = [], spaces = [],
  selectedSpaceId = null, onToggleSpace, availableTags = [], selectedTag = null, onToggleTag,
  bypassDocumentFilter = false, actions = [], extraGroups = [], loading = false, placeholder,
  hintText, searchMode = "keyword", onSearchModeChange, semanticFallbackError = null,
  urlClipAction = null, onSelectHit, onSelectDocument, onOpenInSplit, onOpenInSidePeek, onDispatchAde, resolveTagColor, className,
}: CommandPaletteProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const {
    highlightedEntryId, setHighlightedEntryId, subPanel, suppressPointerHover, suppressPointerHoverRef,
    recordPointerCoords, handlePointerMoveCapture, clearPointerHoverSuppression, pushSubPanel, popSubPanel,
  } = useCommandPaletteSubPanel(open, onQueryChange, searchInputRef);
  const isCommandMode = isCommandQuery(query) && parseTodoQuickAddQuery(query) === null;
  const normalizedFilter = isCommandMode
    ? stripCommandQueryPrefix(query).trim().toLowerCase()
    : (filterText ?? query).trim().toLowerCase();
  const docById = useMemo(() => new Map(recentDocuments.map((d) => [d.id, d])), [recentDocuments]);
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);

  const untitledLabel = t("common.untitled");
  const hasStructuredFilter = Boolean(
    activeFilters.length > 0 || scopeLockChip || selectedSpaceId || selectedTag,
  );
  const rootGroups = useMemo(
    () => buildCommandPaletteGroups({
      isCommandMode, normalizedFilter, hasStructuredFilter, urlClipAction, extraGroups, searchHits, recentDocuments,
      bypassDocumentFilter, actions, untitledLabel,
      labels: {
        groupUrlClip: t("command.groupUrlClip"),
        groupRecentDocs: t("command.groupRecentDocs"),
        groupQuickActions: t("command.groupQuickActions"),
        entityGroup: resolveEntityGroupLabel(t),
      },
    }),
    [isCommandMode, normalizedFilter, hasStructuredFilter, urlClipAction, extraGroups, searchHits, recentDocuments, bypassDocumentFilter, actions, untitledLabel, t],
  );
  const groups = useMemo<readonly InternalCommandPaletteGroup[]>(() => {
    if (!subPanel) return rootGroups;
    const items = toSubPanelEntries(subPanel.items, query.trim().toLowerCase());
    return items.length > 0 ? [{ value: subPanel.title, items }] : [];
  }, [rootGroups, subPanel, query]);

  const allEntries = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const activeEntry = useMemo<InternalCommandPaletteEntry | null>(() => {
    if (highlightedEntryId) {
      const matched = allEntries.find((entry) => entry.id === highlightedEntryId);
      if (matched) return matched;
    }
    return allEntries[0] ?? null;
  }, [allEntries, highlightedEntryId]);

  const handleSelectEntry = useCallback(
    (entry: InternalCommandPaletteEntry): void =>
      activateEntry(entry, { onOpenChange, onSelectHit, onSelectDocument, pushSubPanel }),
    [onOpenChange, onSelectDocument, onSelectHit, pushSubPanel],
  );
  const handleHoverEntry = useCallback(
    (entryId: string): void => {
      if (!suppressPointerHoverRef.current) setHighlightedEntryId(entryId);
    },
    [setHighlightedEntryId, suppressPointerHoverRef],
  );

  const showPreviewPane =
    !subPanel && !isCommandMode && normalizedFilter.length > 0 && (activeEntry?.entryType === "document" || activeEntry?.entryType === "hit");
  const canClearEmptyFilters =
    !subPanel && Boolean(onClearQueryAndFilters) &&
    (query.length > 0 || Boolean(scopeLockChip) || Boolean(selectedSpaceId) || Boolean(selectedTag) || activeFilters.length > 0);
  const handleClearFromEmpty = useCallback(() => {
    onClearQueryAndFilters?.();
    searchInputRef.current?.focus();
  }, [onClearQueryAndFilters]);
  const { resolvedPlaceholder, resolvedFooterHint } = resolvePaletteTexts({
    subPanelTitle: subPanel?.title ?? null, placeholder, hintText, t,
  });

  return (
    <CommandDialog
      className={cn(showPreviewPane ? "max-w-3xl" : "max-w-2xl", className)}
      commandProps={{
        disablePointerSelection: suppressPointerHover,
        onKeyDownCapture: (event: React.KeyboardEvent<HTMLDivElement>) => {
          if (isNavigationArrowKey(event.key)) clearPointerHoverSuppression();
          handleCommandPaletteKeyDown(event, {
            query, searchMode, activeEntry, untitledLabel, onOpenChange, onTabAction, onBackspaceEmpty,
            onSearchModeChange, onOpenInSplit, onOpenInSidePeek, onDispatchAde, onSubPanelBack: popSubPanel, hasSubPanel: subPanel !== null,
          });
        },
        shouldFilter: false,
        value: activeEntry?.id ?? "",
        onValueChange: (value: string) => {
          const nextId = extractHighlightedEntryId(value);
          setHighlightedEntryId((prev) => (prev === nextId ? prev : nextId));
        },
      }}
      description={t("command.dialogDescription")} onOpenChange={onOpenChange} open={open} title={t("command.dialogTitle")}
    >
      <CommandSearchHeader
        activeFilters={subPanel ? [] : activeFilters} availableTags={availableTags}
        inSubPanel={subPanel !== null} inputRef={searchInputRef} isCommandMode={isCommandMode}
        onClearQueryAndFilters={onClearQueryAndFilters} onQueryChange={onQueryChange}
        onSearchModeChange={onSearchModeChange} onToggleSpace={onToggleSpace}
        onToggleTag={onToggleTag} placeholder={resolvedPlaceholder} query={query}
        scopeLockChip={subPanel ? null : scopeLockChip} searchMode={searchMode} selectedSpaceId={subPanel ? null : selectedSpaceId}
        selectedTag={subPanel ? null : selectedTag} semanticFallbackError={semanticFallbackError} spaces={spaces}
      />
      {subPanel ? <CommandPaletteSubPanelBar onBack={popSubPanel} title={subPanel.title} /> : null}
      <CommandPanel>
        <div
          className="flex min-h-0 flex-1 overflow-hidden"
          onMouseDownCapture={(event) => recordPointerCoords(event.clientX, event.clientY)}
          onMouseMoveCapture={(event) => handlePointerMoveCapture(event.clientX, event.clientY)}
          onPointerMoveCapture={(event) => handlePointerMoveCapture(event.clientX, event.clientY)}
        >
          <CommandPaletteResults
            activeFilters={subPanel ? [] : activeFilters}
            canClearFilters={canClearEmptyFilters}
            groups={groups}
            loading={loading && !subPanel}
            onClearFilters={onClearQueryAndFilters ? handleClearFromEmpty : undefined}
            onHover={handleHoverEntry}
            onSelect={handleSelectEntry}
            scopeLockChip={subPanel ? null : scopeLockChip}
          />
          {showPreviewPane ? (
            <CommandPreviewPane
              activeEntry={activeEntry}
              docById={docById}
              onSelectEntry={handleSelectEntry}
              resolveTagColor={resolveTagColor}
              spaceById={spaceById}
            />
          ) : null}
        </div>
      </CommandPanel>
      <CommandPaletteFooter hintText={resolvedFooterHint} inSubPanel={subPanel !== null} searchMode={searchMode} />
    </CommandDialog>
  );
}
