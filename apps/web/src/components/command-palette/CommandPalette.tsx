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
import { SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { CommandEntryRow } from "./CommandEntryRow.tsx";
import { CommandPaletteFooter, CommandPreviewPane } from "./CommandPreviewPane.tsx";
import { CommandSearchHeader } from "./CommandSearchHeader.tsx";
import { buildCommandPaletteGroups } from "./command-helpers.ts";
import {
  extractHighlightedEntryId,
  getEntryDocumentTarget,
  type CommandPaletteProps,
  type CommandSearchMode,
  type InternalCommandPaletteEntry,
} from "./command-palette-types.tsx";

export type {
  CommandHitMatchSource,
  CommandPaletteAction,
  CommandPaletteEntry,
  CommandPaletteFilterChip,
  CommandPaletteGroup,
  CommandPaletteProps,
  CommandPaletteScopeLockChip,
  CommandPaletteSearchHit,
  CommandPaletteUrlClipAction,
  CommandSearchMode,
} from "./command-palette-types.tsx";

function handleCommandPaletteKeyDown(
  event: React.KeyboardEvent<HTMLDivElement>,
  ctx: {
    readonly query: string;
    readonly searchMode: CommandSearchMode;
    readonly activeEntry: InternalCommandPaletteEntry | null;
    readonly untitledLabel: string;
    readonly onOpenChange: (open: boolean) => void;
    readonly onTabAction?: CommandPaletteProps["onTabAction"];
    readonly onBackspaceEmpty?: CommandPaletteProps["onBackspaceEmpty"];
    readonly onSearchModeChange?: CommandPaletteProps["onSearchModeChange"];
    readonly onOpenInSplit?: CommandPaletteProps["onOpenInSplit"];
    readonly onDispatchAde?: CommandPaletteProps["onDispatchAde"];
  },
): void {
  if (event.nativeEvent.isComposing) return;
  if (event.key === "Tab" && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && ctx.onTabAction) {
    const targetEntry = ctx.activeEntry && ctx.activeEntry.entryType !== "url-clip" ? ctx.activeEntry : null;
    if (ctx.onTabAction(targetEntry)) { event.preventDefault(); event.stopPropagation(); return; }
  }
  if (event.key === "Backspace" && ctx.query.length === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && ctx.onBackspaceEmpty) {
    if (ctx.onBackspaceEmpty()) { event.preventDefault(); event.stopPropagation(); return; }
  }
  if ((event.metaKey || event.ctrlKey) && event.shiftKey && event.key.toLowerCase() === "k" && ctx.onSearchModeChange) {
    event.preventDefault(); event.stopPropagation();
    ctx.onSearchModeChange(ctx.searchMode === "hybrid" ? "keyword" : "hybrid");
    return;
  }
  if (event.key !== "Enter") return;
  const targetDoc = getEntryDocumentTarget(ctx.activeEntry, ctx.untitledLabel);
  if (!targetDoc) return;
  if (event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && ctx.onOpenInSplit) {
    event.preventDefault(); event.stopPropagation(); ctx.onOpenChange(false);
    ctx.onOpenInSplit(targetDoc.documentId);
    return;
  }
  if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && ctx.onDispatchAde) {
    event.preventDefault(); event.stopPropagation(); ctx.onOpenChange(false);
    ctx.onDispatchAde(targetDoc.documentId, targetDoc.title);
  }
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

export function CommandPalette({
  open, onOpenChange, query, onQueryChange, filterText, activeFilters = [], scopeLockChip = null,
  onTabAction, onBackspaceEmpty, searchHits = [], recentDocuments = [], spaces = [],
  selectedSpaceId = null, onToggleSpace, availableTags = [], selectedTag = null, onToggleTag,
  bypassDocumentFilter = false, actions = [], extraGroups = [], loading = false, placeholder,
  hintText, searchMode = "keyword", onSearchModeChange, semanticFallbackError = null,
  urlClipAction = null, onSelectHit, onSelectDocument, onOpenInSplit, onDispatchAde, className,
}: CommandPaletteProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [highlightedEntryId, setHighlightedEntryId] = useState<string | null>(null);
  const trimmedStart = query.trimStart();
  const isCommandMode = trimmedStart.startsWith("/");
  const normalizedFilter = isCommandMode ? trimmedStart.slice(1).trim().toLowerCase() : (filterText ?? query).trim().toLowerCase();
  const docById = useMemo(() => new Map(recentDocuments.map((d) => [d.id, d])), [recentDocuments]);
  const spaceById = useMemo(() => new Map(spaces.map((s) => [s.id, s])), [spaces]);
  useEffect(() => { if (!open) setHighlightedEntryId(null); }, [open]);

  const untitledLabel = t("common.untitled");
  const groups = useMemo(
    () => buildCommandPaletteGroups({
      isCommandMode, normalizedFilter, urlClipAction, extraGroups, searchHits, recentDocuments,
      bypassDocumentFilter, actions, untitledLabel,
      labels: { groupUrlClip: t("command.groupUrlClip"), groupSearchResults: t("command.groupSearchResults"), groupRecentDocs: t("command.groupRecentDocs"), groupQuickActions: t("command.groupQuickActions") },
    }),
    [isCommandMode, normalizedFilter, urlClipAction, extraGroups, searchHits, recentDocuments, bypassDocumentFilter, actions, untitledLabel, t],
  );
  const allEntries = useMemo(() => groups.flatMap((group) => group.items), [groups]);
  const activeEntry = useMemo<InternalCommandPaletteEntry | null>(() => {
    if (highlightedEntryId) {
      const matched = allEntries.find((entry) => entry.id === highlightedEntryId);
      if (matched) return matched;
    }
    return allEntries[0] ?? null;
  }, [allEntries, highlightedEntryId]);

  const handleSelectEntry = (entry: InternalCommandPaletteEntry): void => {
    if (entry.entryType === "url-clip") { if (!entry.urlClip.loading) entry.urlClip.onClip(); return; }
    onOpenChange(false);
    if (entry.entryType === "hit") onSelectHit?.(entry.hit);
    else if (entry.entryType === "document") onSelectDocument?.(entry.document.id);
    else entry.action.onSelect();
  };

  const showPreviewPane =
    !isCommandMode &&
    normalizedFilter.length > 0 &&
    (activeEntry?.entryType === "document" || activeEntry?.entryType === "hit");

  return (
    <CommandDialog
      className={cn(showPreviewPane ? "max-w-3xl" : "max-w-2xl", className)}
      commandProps={{
        onKeyDownCapture: (event: React.KeyboardEvent<HTMLDivElement>) =>
          handleCommandPaletteKeyDown(event, { query, searchMode, activeEntry, untitledLabel, onOpenChange, onTabAction, onBackspaceEmpty, onSearchModeChange, onOpenInSplit, onDispatchAde }),
        shouldFilter: false,
        value: highlightedEntryId ?? "",
        onValueChange: (value: string) => {
          const nextId = extractHighlightedEntryId(value);
          setHighlightedEntryId((prev) => (prev === nextId ? prev : nextId));
        },
      }}
      description={t("command.dialogDescription")} onOpenChange={onOpenChange} open={open} title={t("command.dialogTitle")}
    >
      <CommandSearchHeader
        activeFilters={activeFilters} availableTags={availableTags} isCommandMode={isCommandMode}
        onQueryChange={onQueryChange} onSearchModeChange={onSearchModeChange} onToggleSpace={onToggleSpace}
        onToggleTag={onToggleTag} placeholder={placeholder ?? t("command.placeholder")} query={query}
        scopeLockChip={scopeLockChip} searchMode={searchMode} selectedSpaceId={selectedSpaceId}
        selectedTag={selectedTag} semanticFallbackError={semanticFallbackError} spaces={spaces}
      />
      <CommandPanel>
        <div className="flex min-h-0 flex-1 overflow-hidden">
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
                    <CommandEntryRow entry={entry} key={entry.id} onHover={setHighlightedEntryId} onSelect={handleSelectEntry} />
                  ))}
                </CommandGroup>
              </div>
            ))}
          </CommandList>
          {showPreviewPane ? (
            <CommandPreviewPane activeEntry={activeEntry} docById={docById} onSelectEntry={handleSelectEntry} spaceById={spaceById} />
          ) : null}
        </div>
      </CommandPanel>
      <CommandPaletteFooter hintText={hintText} searchMode={searchMode} />
    </CommandDialog>
  );
}
