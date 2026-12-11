"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import {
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
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CommandEntryRow } from "./CommandEntryRow.tsx";
import { CommandPaletteFooter, CommandPreviewPane } from "./CommandPreviewPane.tsx";
import { CommandSearchHeader } from "./CommandSearchHeader.tsx";
import { buildCommandPaletteGroups } from "./command-helpers.ts";
import {
  type CommandPaletteAction,
  type CommandPaletteProps,
  type CommandPaletteSubAction,
  extractHighlightedEntryId,
  type InternalCommandPaletteEntry,
  type InternalCommandPaletteGroup,
} from "./command-palette-types.tsx";
import { handleCommandPaletteKeyDown } from "./command-palette-keydown.ts";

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

interface SubPanelState {
  readonly id: string;
  readonly title: string;
  readonly items: readonly CommandPaletteSubAction[];
}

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

function matchesSubAction(item: CommandPaletteSubAction, query: string): boolean {
  if (!query) return true;
  return (
    item.label.toLowerCase().includes(query) ||
    Boolean(item.description?.toLowerCase().includes(query)) ||
    Boolean(item.keywords?.some((keyword) => keyword.toLowerCase().includes(query)))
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
      <span className="ml-auto shrink-0 text-[11px] text-muted-foreground">{t("cmdk.subHint")}</span>
    </div>
  );
}

function CommandPaletteResults({
  groups,
  loading,
  onHover,
  onSelect,
}: {
  readonly groups: readonly InternalCommandPaletteGroup[];
  readonly loading: boolean;
  readonly onHover: (entryId: string) => void;
  readonly onSelect: (entry: InternalCommandPaletteEntry) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <CommandList className="min-w-0 flex-1 pb-2" getResultsLabel={(count: number) => t("command.resultsCount", { count })}>
      {loading && <CommandPaletteLoadingSkeleton />}
      {groups.length === 0 && !loading && (
        <CommandEmpty>
          <div className="flex flex-col items-center gap-1.5 py-6 text-center">
            <SearchIcon className="size-5 text-muted-foreground/70" />
            <p className="text-sm font-medium text-foreground">{t("command.noResultsTitle")}</p>
            <p className="text-xs text-muted-foreground">{t("command.noResultsDesc")}</p>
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

function toSubPanelEntries(
  items: readonly CommandPaletteSubAction[],
  subQuery: string,
): readonly InternalCommandPaletteEntry[] {
  return items
    .filter((item) => matchesSubAction(item, subQuery))
    .map((item) => ({
      id: `sub:${item.id}`,
      entryType: "action",
      label: item.label,
      action: {
        id: item.id,
        label: item.label,
        ...(item.description ? { description: item.description } : {}),
        ...(item.icon ? { icon: item.icon } : {}),
        ...(item.shortcut ? { shortcut: item.shortcut } : {}),
        ...(item.keywords ? { keywords: item.keywords } : {}),
        ...(item.active ? { active: true } : {}),
        onSelect: item.onSelect,
      } satisfies CommandPaletteAction,
    }));
}

function focusCommandInputElement(headerEl: HTMLDivElement | null): void {
  const findInput = () => headerEl?.querySelector<HTMLInputElement>("[cmdk-input], input");
  const el = findInput();
  if (el?.isConnected) el.focus();
  if (typeof requestAnimationFrame === "function") {
    requestAnimationFrame(() => {
      const nextEl = findInput();
      if (nextEl?.isConnected) nextEl.focus();
    });
  }
}

function useCommandPaletteSubPanel(
  open: boolean,
  onQueryChange: (query: string) => void,
  searchHeaderRef: React.RefObject<HTMLDivElement | null>,
) {
  const [highlightedEntryId, setHighlightedEntryId] = useState<string | null>(null);
  const [subPanel, setSubPanel] = useState<SubPanelState | null>(null);

  useEffect(() => {
    if (!open) {
      setHighlightedEntryId(null);
      setSubPanel(null);
    }
  }, [open]);

  const pushSubPanel = useCallback(
    (action: CommandPaletteAction): void => {
      if (!action.submenu || action.submenu.length === 0) return;
      setSubPanel({ id: action.id, title: action.label, items: action.submenu });
      setHighlightedEntryId(null);
      onQueryChange("");
      focusCommandInputElement(searchHeaderRef.current);
    },
    [onQueryChange, searchHeaderRef],
  );

  const popSubPanel = useCallback((): void => {
    setSubPanel(null);
    setHighlightedEntryId(null);
    onQueryChange("");
    focusCommandInputElement(searchHeaderRef.current);
  }, [onQueryChange, searchHeaderRef]);

  return { highlightedEntryId, setHighlightedEntryId, subPanel, pushSubPanel, popSubPanel };
}

export function CommandPalette({
  open, onOpenChange, query, onQueryChange, filterText, activeFilters = [], scopeLockChip = null,
  onTabAction, onBackspaceEmpty, searchHits = [], recentDocuments = [], spaces = [],
  selectedSpaceId = null, onToggleSpace, availableTags = [], selectedTag = null, onToggleTag,
  bypassDocumentFilter = false, actions = [], extraGroups = [], loading = false, placeholder,
  hintText, searchMode = "keyword", onSearchModeChange, semanticFallbackError = null,
  urlClipAction = null, onSelectHit, onSelectDocument, onOpenInSplit, onDispatchAde, className,
}: CommandPaletteProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const searchHeaderRef = useRef<HTMLDivElement | null>(null);
  const { highlightedEntryId, setHighlightedEntryId, subPanel, pushSubPanel, popSubPanel } =
    useCommandPaletteSubPanel(open, onQueryChange, searchHeaderRef);
  const trimmedStart = query.trimStart();
  const isCommandMode = trimmedStart.startsWith("/");
  const normalizedFilter = isCommandMode ? trimmedStart.slice(1).trim().toLowerCase() : (filterText ?? query).trim().toLowerCase();
  const docById = useMemo(() => new Map(recentDocuments.map((d) => [d.id, d])), [recentDocuments]);
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);

  const untitledLabel = t("common.untitled");
  const rootGroups = useMemo(
    () => buildCommandPaletteGroups({
      isCommandMode, normalizedFilter, urlClipAction, extraGroups, searchHits, recentDocuments,
      bypassDocumentFilter, actions, untitledLabel,
      labels: { groupUrlClip: t("command.groupUrlClip"), groupSearchResults: t("command.groupSearchResults"), groupRecentDocs: t("command.groupRecentDocs"), groupQuickActions: t("command.groupQuickActions") },
    }),
    [isCommandMode, normalizedFilter, urlClipAction, extraGroups, searchHits, recentDocuments, bypassDocumentFilter, actions, untitledLabel, t],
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

  const showPreviewPane =
    !subPanel &&
    !isCommandMode &&
    normalizedFilter.length > 0 &&
    (activeEntry?.entryType === "document" || activeEntry?.entryType === "hit");
  const resolvedPlaceholder = subPanel
    ? t("cmdk.subPlaceholder", { title: subPanel.title.replace(/[….]+\s*$/u, "") })
    : (placeholder ?? t("command.placeholder"));
  const resolvedFooterHint = subPanel
    ? t("cmdk.subHint")
    : (!hintText || hintText === t("command.superSyntaxHint") ? t("cmdk.footerHint") : hintText);

  return (
    <CommandDialog
      className={cn(showPreviewPane ? "max-w-3xl" : "max-w-2xl", className)}
      commandProps={{
        onKeyDownCapture: (event: React.KeyboardEvent<HTMLDivElement>) =>
          handleCommandPaletteKeyDown(event, {
            query, searchMode, activeEntry, untitledLabel, onOpenChange, onTabAction, onBackspaceEmpty,
            onSearchModeChange, onOpenInSplit, onDispatchAde, onSubPanelBack: popSubPanel,
            hasSubPanel: subPanel !== null,
          }),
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
        activeFilters={subPanel ? [] : activeFilters} availableTags={availableTags} headerRef={searchHeaderRef}
        inSubPanel={subPanel !== null} isCommandMode={isCommandMode}
        onQueryChange={onQueryChange} onSearchModeChange={onSearchModeChange} onToggleSpace={onToggleSpace}
        onToggleTag={onToggleTag} placeholder={resolvedPlaceholder} query={query}
        scopeLockChip={subPanel ? null : scopeLockChip} searchMode={searchMode} selectedSpaceId={subPanel ? null : selectedSpaceId}
        selectedTag={subPanel ? null : selectedTag} semanticFallbackError={semanticFallbackError} spaces={spaces}
      />
      {subPanel ? <CommandPaletteSubPanelBar onBack={popSubPanel} title={subPanel.title} /> : null}
      <CommandPanel>
        <div className="flex min-h-0 flex-1 overflow-hidden">
          <CommandPaletteResults
            groups={groups}
            loading={loading && !subPanel}
            onHover={setHighlightedEntryId}
            onSelect={handleSelectEntry}
          />
          {showPreviewPane ? (
            <CommandPreviewPane activeEntry={activeEntry} docById={docById} onSelectEntry={handleSelectEntry} spaceById={spaceById} />
          ) : null}
        </div>
      </CommandPanel>
      <CommandPaletteFooter hintText={resolvedFooterHint} inSubPanel={subPanel !== null} searchMode={searchMode} />
    </CommandDialog>
  );
}
