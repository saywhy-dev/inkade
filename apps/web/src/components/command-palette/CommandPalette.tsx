"use client";

import {
  resolveDocumentDisplayTitle,
  type DocumentId,
  type DocumentKind,
  type DocumentSummary,
  type SearchHit,
  type Space,
  type SpaceId,
} from "@inkade/core";
import { DocumentHoverPreviewCard } from "@inkade/editor/render";
import { useInkadeTranslation } from "@inkade/i18n";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { CommandIcon } from "@solar-icons/react/linear/command";
import { FileTextIcon } from "@solar-icons/react/linear/file-text";
import { LinkMinimalistic2Icon } from "@solar-icons/react/linear/link-minimalistic-2";
import { LoaderIcon } from "@solar-icons/react/linear/loader";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { PaperclipIcon } from "@solar-icons/react/linear/paperclip";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import {
  Badge,
  cn,
  CommandDialog,
  CommandEmpty,
  CommandFooter,
  CommandGroup,
  CommandGroupLabel,
  CommandInput,
  CommandItem,
  CommandList,
  CommandPanel,
  CommandSeparator,
  CommandShortcut,
  Kbd,
  Skeleton,
  SpaceIcon,
} from "@inkade/ui";
import { ListTreeIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { parseHighlightSegments } from "./command-highlight.ts";

export type CommandSearchMode = "hybrid" | "keyword";
export type CommandHitMatchSource = "hybrid" | "semantic" | "keyword";

export type CommandPaletteSearchHit = SearchHit & {
  readonly matchSource?: CommandHitMatchSource | undefined;
};

export interface CommandPaletteUrlClipAction {
  readonly url: string;
  readonly label: string;
  readonly loading?: boolean | undefined;
  readonly onClip: () => void;
}

export interface CommandPaletteAction {
  readonly id: string;
  readonly label: string;
  readonly description?: string | undefined;
  readonly shortcut?: string | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly keywords?: readonly string[] | undefined;
  readonly alwaysShow?: boolean | undefined;
  readonly onSelect: () => void;
}

export interface CommandPaletteFilterChip {
  readonly key: string;
  readonly label: string;
}

export interface CommandPaletteScopeLockChip {
  readonly label: string;
  readonly color?: string | undefined;
  readonly icon?: string | undefined;
  readonly onClear: () => void;
}

export type CommandPaletteEntry =
  | {
      readonly id: string;
      readonly entryType: "hit";
      readonly label: string;
      readonly hit: CommandPaletteSearchHit;
      readonly matchSource?: CommandHitMatchSource | undefined;
    }
  | {
      readonly id: string;
      readonly entryType: "document";
      readonly label: string;
      readonly document: Pick<
        DocumentSummary,
        "id" | "title" | "slug" | "kind" | "spaceId" | "tags" | "excerpt" | "updatedAt"
      >;
    }
  | {
      readonly id: string;
      readonly entryType: "action";
      readonly label: string;
      readonly action: CommandPaletteAction;
    };

type InternalCommandPaletteEntry =
  | CommandPaletteEntry
  | {
      readonly id: string;
      readonly entryType: "url-clip";
      readonly label: string;
      readonly urlClip: CommandPaletteUrlClipAction;
    };

export interface CommandPaletteGroup {
  readonly value: string;
  readonly items: readonly CommandPaletteEntry[];
}

interface InternalCommandPaletteGroup {
  readonly value: string;
  readonly items: readonly InternalCommandPaletteEntry[];
}

const KIND_ICONS: Readonly<Record<DocumentKind, React.ReactElement>> = {
  outline: <ListTreeIcon className="size-4 text-muted-foreground" />,
  article: <FileTextIcon className="size-4 text-muted-foreground" />,
  clip: <PaperclipIcon className="size-4 text-muted-foreground" />,
};

export interface CommandPaletteProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly filterText?: string | undefined;
  readonly activeFilters?: readonly CommandPaletteFilterChip[] | undefined;
  readonly scopeLockChip?: CommandPaletteScopeLockChip | null | undefined;
  readonly onTabAction?: ((activeEntry: CommandPaletteEntry | null) => boolean) | undefined;
  readonly onBackspaceEmpty?: (() => boolean) | undefined;
  readonly searchHits?: readonly CommandPaletteSearchHit[] | undefined;
  readonly recentDocuments?: readonly Pick<
    DocumentSummary,
    "id" | "title" | "slug" | "kind" | "spaceId" | "tags" | "excerpt" | "updatedAt"
  >[] | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly selectedSpaceId?: SpaceId | null | undefined;
  readonly onToggleSpace?: ((spaceId: SpaceId) => void) | undefined;
  readonly availableTags?: readonly string[] | undefined;
  readonly selectedTag?: string | null | undefined;
  readonly onToggleTag?: ((tag: string) => void) | undefined;
  readonly bypassDocumentFilter?: boolean | undefined;
  readonly actions?: readonly CommandPaletteAction[] | undefined;
  readonly extraGroups?: readonly CommandPaletteGroup[] | undefined;
  readonly loading?: boolean | undefined;
  readonly placeholder?: string | undefined;
  readonly hintText?: string | undefined;
  readonly searchMode?: CommandSearchMode | undefined;
  readonly onSearchModeChange?: ((mode: CommandSearchMode) => void) | undefined;
  readonly urlClipAction?: CommandPaletteUrlClipAction | null | undefined;
  readonly onSelectHit?: ((hit: CommandPaletteSearchHit) => void) | undefined;
  readonly onSelectDocument?: ((documentId: DocumentId) => void) | undefined;
  readonly onOpenInSplit?: ((documentId: DocumentId) => void) | undefined;
  readonly onDispatchAde?: ((documentId: DocumentId, title: string) => void) | undefined;
  readonly className?: string | undefined;
}

function extractHighlightedEntryId(value: unknown): string | null {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "id" in value) {
    return typeof value.id === "string" ? value.id : null;
  }
  return null;
}

function getEntryDocumentTarget(
  entry: InternalCommandPaletteEntry | null,
  untitledFallback: string,
): { readonly documentId: DocumentId; readonly title: string } | null {
  if (!entry) return null;
  if (entry.entryType === "hit") {
    return { documentId: entry.hit.documentId, title: entry.hit.title.trim() || untitledFallback };
  }
  if (entry.entryType === "document") {
    return {
      documentId: entry.document.id,
      title: resolveDocumentDisplayTitle(entry.document, untitledFallback),
    };
  }
  return null;
}

function HighlightedSnippet({
  snippet,
  className,
}: {
  snippet: string;
  className?: string | undefined;
}): React.ReactElement {
  const segments = useMemo(() => parseHighlightSegments(snippet), [snippet]);
  return (
    <span className={cn("line-clamp-1 text-xs text-muted-foreground", className)}>
      {segments.map((seg, idx) =>
        seg.highlighted ? (
          <mark className="inkade-highlight" key={idx}>
            {seg.text}
          </mark>
        ) : (
          <span key={idx}>{seg.text}</span>
        ),
      )}
    </span>
  );
}

export function CommandPalette({
  open,
  onOpenChange,
  query,
  onQueryChange,
  filterText,
  activeFilters = [],
  scopeLockChip = null,
  onTabAction,
  onBackspaceEmpty,
  searchHits = [],
  recentDocuments = [],
  spaces = [],
  selectedSpaceId = null,
  onToggleSpace,
  availableTags = [],
  selectedTag = null,
  onToggleTag,
  bypassDocumentFilter = false,
  actions = [],
  extraGroups = [],
  loading = false,
  placeholder,
  hintText,
  searchMode = "keyword",
  onSearchModeChange,
  urlClipAction = null,
  onSelectHit,
  onSelectDocument,
  onOpenInSplit,
  onDispatchAde,
  className,
}: CommandPaletteProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [highlightedEntryId, setHighlightedEntryId] = useState<string | null>(null);
  const trimmedStart = query.trimStart();
  const isCommandMode = trimmedStart.startsWith("/");
  const normalizedFilter = isCommandMode
    ? trimmedStart.slice(1).trim().toLowerCase()
    : (filterText ?? query).trim().toLowerCase();
  const resolvedPlaceholder = placeholder ?? t("command.placeholder");

  const docById = useMemo(
    () => new Map(recentDocuments.map((d) => [d.id, d])),
    [recentDocuments],
  );
  const spaceById = useMemo(
    () => new Map(spaces.map((s) => [s.id, s])),
    [spaces],
  );

  useEffect(() => {
    if (!open) {
      setHighlightedEntryId(null);
    }
  }, [open]);

  const kindLabels: Readonly<Record<DocumentKind, string>> = {
    outline: t("common.kindOutline"),
    article: t("common.kindArticle"),
    clip: t("common.kindClip"),
  };

  const groups = useMemo<InternalCommandPaletteGroup[]>(() => {
    const result: InternalCommandPaletteGroup[] = [];

    if (!isCommandMode) {
      if (urlClipAction) {
        result.push({
          value: t("command.groupUrlClip"),
          items: [
            {
              id: `url-clip:${urlClipAction.url}`,
              entryType: "url-clip",
              label: urlClipAction.label,
              urlClip: urlClipAction,
            },
          ],
        });
      }

      for (const extra of extraGroups) {
        if (extra.items.length > 0) {
          result.push(extra);
        }
      }

      if (searchHits.length > 0) {
        result.push({
          value: t("command.groupSearchResults"),
          items: searchHits.map((hit) => ({
            id: `hit:${hit.entityType}:${hit.documentId}:${hit.nodeId ?? "doc"}`,
            entryType: "hit",
            label: hit.title.trim() || t("common.untitled"),
            hit,
            matchSource: hit.matchSource,
          })),
        });
      }

      const filteredRecent = (
        bypassDocumentFilter
          ? recentDocuments
          : recentDocuments.filter(
              (doc) =>
                !normalizedFilter ||
                resolveDocumentDisplayTitle(doc, t("common.untitled"))
                  .toLowerCase()
                  .includes(normalizedFilter),
            )
      ).slice(0, 8);

      if (filteredRecent.length > 0) {
        result.push({
          value: t("command.groupRecentDocs"),
          items: filteredRecent.map((doc) => ({
            id: `doc:${doc.id}`,
            entryType: "document",
            label: resolveDocumentDisplayTitle(doc, t("common.untitled")),
            document: doc,
          })),
        });
      }
    }

    const filteredActions = actions.filter((action) => {
      if (!isCommandMode && action.alwaysShow) return true;
      if (!normalizedFilter) return true;
      if (action.label.toLowerCase().includes(normalizedFilter)) return true;
      if (action.description?.toLowerCase().includes(normalizedFilter)) return true;
      return action.keywords?.some((kw) => kw.toLowerCase().includes(normalizedFilter)) ?? false;
    });

    if (filteredActions.length > 0) {
      result.push({
        value: t("command.groupQuickActions"),
        items: filteredActions.map((action) => ({
          id: `action:${action.id}`,
          entryType: "action",
          label: action.label,
          action,
        })),
      });
    }

    return result;
  }, [
    isCommandMode,
    urlClipAction,
    extraGroups,
    searchHits,
    recentDocuments,
    bypassDocumentFilter,
    actions,
    normalizedFilter,
    t,
  ]);

  const allEntries = useMemo(
    () => groups.flatMap((group) => group.items),
    [groups],
  );

  const activeEntry = useMemo<InternalCommandPaletteEntry | null>(() => {
    if (highlightedEntryId) {
      const matched = allEntries.find((entry) => entry.id === highlightedEntryId);
      if (matched) return matched;
    }
    return allEntries[0] ?? null;
  }, [allEntries, highlightedEntryId]);

  const handleSelectEntry = (entry: InternalCommandPaletteEntry): void => {
    if (entry.entryType === "url-clip") {
      if (!entry.urlClip.loading) {
        entry.urlClip.onClip();
      }
      return;
    }
    onOpenChange(false);
    if (entry.entryType === "hit") {
      onSelectHit?.(entry.hit);
    } else if (entry.entryType === "document") {
      onSelectDocument?.(entry.document.id);
    } else {
      entry.action.onSelect();
    }
  };

  const handlePopupKeyDownCapture = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.nativeEvent.isComposing) return;

    if (
      event.key === "Tab" &&
      !event.shiftKey &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      onTabAction
    ) {
      const targetEntry = activeEntry && activeEntry.entryType !== "url-clip" ? activeEntry : null;
      if (onTabAction(targetEntry)) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    if (
      event.key === "Backspace" &&
      query.length === 0 &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      onBackspaceEmpty
    ) {
      if (onBackspaceEmpty()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
    }

    if (
      (event.metaKey || event.ctrlKey) &&
      event.shiftKey &&
      event.key.toLowerCase() === "k" &&
      onSearchModeChange
    ) {
      event.preventDefault();
      event.stopPropagation();
      onSearchModeChange(searchMode === "hybrid" ? "keyword" : "hybrid");
      return;
    }

    if (event.key !== "Enter") return;

    const targetDoc = getEntryDocumentTarget(activeEntry, t("common.untitled"));
    if (!targetDoc) return;

    if (event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && onOpenInSplit) {
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      onOpenInSplit(targetDoc.documentId);
      return;
    }

    if ((event.metaKey || event.ctrlKey) && !event.shiftKey && !event.altKey && onDispatchAde) {
      event.preventDefault();
      event.stopPropagation();
      onOpenChange(false);
      onDispatchAde(targetDoc.documentId, targetDoc.title);
    }
  };

  return (
    <CommandDialog
      className={cn("max-w-3xl", className)}
      commandProps={{
        onKeyDownCapture: handlePopupKeyDownCapture,
        shouldFilter: false,
        value: highlightedEntryId ?? "",
        onValueChange: (value: string) => {
          const nextId = extractHighlightedEntryId(value);
          setHighlightedEntryId((prev) => (prev === nextId ? prev : nextId));
        },
      }}
      description={t("command.dialogDescription")}
      onOpenChange={onOpenChange}
      open={open}
      title={t("command.dialogTitle")}
    >
          <div className="flex items-center gap-2 border-b border-border/70 pr-3">
            {scopeLockChip && (
              <span
                className="ml-3 inline-flex shrink-0 items-center gap-1 rounded-full border border-primary/35 bg-primary/10 py-0.5 pr-1 pl-2 text-xs font-medium text-primary"
                data-testid="command-scope-lock-pill"
              >
                <SpaceIcon color={scopeLockChip.color} icon={scopeLockChip.icon} size="xs" />
                <span className="max-w-28 truncate">{scopeLockChip.label}</span>
                <button
                  aria-label={t("command.scopeUnlockAria")}
                  className="inline-flex size-4 cursor-pointer items-center justify-center rounded-full hover:bg-primary/20"
                  onClick={scopeLockChip.onClear}
                  type="button"
                >
                  <CloseIcon className="size-3" />
                </button>
              </span>
            )}
            <div className="min-w-0 flex-1">
              <CommandInput
                onValueChange={onQueryChange}
                placeholder={resolvedPlaceholder}
                value={query}
              />
            </div>
            {isCommandMode && (
              <Badge data-testid="command-slash-mode-badge" size="sm" variant="info">
                {t("command.slashModeBadge")}
              </Badge>
            )}
            {(onSearchModeChange || searchMode === "hybrid") && (
              <button
                aria-label={t("command.toggleSearchModeAria")}
                className={cn(
                  "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-default",
                  searchMode === "hybrid"
                    ? "border-primary/35 bg-primary/10 text-primary hover:bg-primary/15"
                    : "border-border bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
                disabled={!onSearchModeChange}
                onClick={() =>
                  onSearchModeChange?.(searchMode === "hybrid" ? "keyword" : "hybrid")
                }
                title={t("command.toggleSearchModeTitle")}
                type="button"
              >
                {searchMode === "hybrid" ? (
                  <SparklesIcon className="size-3" />
                ) : (
                  <MagnifierIcon className="size-3" />
                )}
                <span>
                  {searchMode === "hybrid" ? t("command.modeHybrid") : t("command.modeKeyword")}
                </span>
                {onSearchModeChange && (
                  <Kbd className="hidden h-4 min-w-0 px-1 text-[10px] sm:inline-flex">
                    ⌘⇧K
                  </Kbd>
                )}
              </button>
            )}
          </div>
          {!isCommandMode &&
            ((onToggleSpace && spaces.length > 0) ||
              (onToggleTag && availableTags.length > 0)) && (
              <div
                className="flex items-center gap-1 overflow-x-auto border-b border-border/50 px-3.5 py-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
                data-testid="command-quick-filter-chips"
              >
                {onToggleSpace &&
                  spaces.slice(0, 6).map((space) => {
                    const active = selectedSpaceId === space.id;
                    return (
                      <button
                        aria-pressed={active}
                        className={cn(
                          "inline-flex shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors",
                          active
                            ? "border-primary/45 bg-primary/12 text-primary"
                            : "border-border/70 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                        key={space.id}
                        onClick={() => onToggleSpace(space.id)}
                        type="button"
                      >
                        <SpaceIcon color={space.color} icon={space.icon} size="xs" />
                        <span className="max-w-24 truncate">{space.name}</span>
                      </button>
                    );
                  })}
                {onToggleTag &&
                  availableTags.slice(0, 5).map((tag) => {
                    const active = selectedTag?.toLowerCase() === tag.toLowerCase();
                    return (
                      <button
                        aria-pressed={active}
                        className={cn(
                          "inline-flex shrink-0 cursor-pointer items-center rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors",
                          active
                            ? "border-primary/45 bg-primary/12 text-primary"
                            : "border-border/70 bg-muted/40 text-muted-foreground hover:bg-muted hover:text-foreground",
                        )}
                        key={`qtag:${tag}`}
                        onClick={() => onToggleTag(tag)}
                        type="button"
                      >
                        #{tag}
                      </button>
                    );
                  })}
              </div>
            )}
          {activeFilters.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 px-3.5 pt-1.5 pb-1">
              {activeFilters.map((chip) => (
                <Badge key={chip.key} size="sm" variant="info">
                  {chip.label}
                </Badge>
              ))}
            </div>
          )}
          <CommandPanel>
            <div className="flex min-h-0 flex-1 overflow-hidden">
            <CommandList
              className="min-w-0 flex-1 pb-2"
              getResultsLabel={(count: number) => t("command.resultsCount", { count })}
            >
              {loading && (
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
              )}

              {groups.length === 0 && !loading && (
                <CommandEmpty>
                  <div className="flex flex-col items-center gap-1.5 py-6 text-center">
                    <MagnifierIcon className="size-5 text-muted-foreground/70" />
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
                    {group.items.map((entry: InternalCommandPaletteEntry) => {
                        const hitMatchSource =
                          entry.entryType === "hit"
                            ? (entry.matchSource ?? entry.hit.matchSource)
                            : undefined;

                        return (
                          <CommandItem
                            className={
                              entry.entryType === "url-clip"
                                ? "rounded-[var(--radius-popup-item-fit)] border border-primary/25 bg-primary/8 px-3 py-2 data-highlighted:border-primary/45 data-highlighted:bg-primary/14"
                                : undefined
                            }
                            key={entry.id}
                            onClick={() => handleSelectEntry(entry)}
                            onSelect={() => handleSelectEntry(entry)}
                            onMouseEnter={() => setHighlightedEntryId(entry.id)}
                            value={entry.id}
                          >
                            {entry.entryType === "url-clip" && (
                              <div className="flex w-full min-w-0 items-center justify-between gap-3">
                                <div className="flex min-w-0 items-center gap-2.5">
                                  <span className="shrink-0 text-primary">
                                    {entry.urlClip.loading ? (
                                      <LoaderIcon className="size-4 animate-spin" />
                                    ) : (
                                      <LinkMinimalistic2Icon className="size-4" />
                                    )}
                                  </span>
                                  <div className="flex min-w-0 flex-col gap-0.5">
                                    <span className="truncate font-medium text-foreground">
                                      {entry.urlClip.label}
                                    </span>
                                    <span className="truncate font-mono text-xs text-muted-foreground">
                                      {entry.urlClip.url}
                                    </span>
                                  </div>
                                </div>
                                <Kbd>↵</Kbd>
                              </div>
                            )}

                            {entry.entryType === "hit" && (
                              <div className="flex w-full min-w-0 items-center justify-between gap-3 py-0.5">
                                <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                  <span className="mt-0.5 shrink-0">
                                    {KIND_ICONS[entry.hit.kind]}
                                  </span>
                                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                                    <span className="truncate font-medium text-foreground">
                                      {entry.hit.title.trim() || t("common.untitled")}
                                    </span>
                                    {entry.hit.snippet && (
                                      <HighlightedSnippet snippet={entry.hit.snippet} />
                                    )}
                                  </div>
                                </div>
                                <div className="flex shrink-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                                  {(hitMatchSource === "hybrid" ||
                                    hitMatchSource === "semantic") && (
                                    <Badge
                                      size="sm"
                                      variant={hitMatchSource === "hybrid" ? "info" : "secondary"}
                                    >
                                      <SparklesIcon className="size-2.5" />
                                      {hitMatchSource === "hybrid"
                                        ? t("command.matchSourceHybrid")
                                        : t("command.matchSourceSemantic")}
                                    </Badge>
                                  )}
                                  <span className="font-normal text-muted-foreground/80">
                                    {entry.hit.entityType === "outline_node"
                                      ? t("command.nodeBadge")
                                      : kindLabels[entry.hit.kind]}
                                  </span>
                                </div>
                              </div>
                            )}

                            {entry.entryType === "document" && (
                              <div className="flex w-full min-w-0 items-center justify-between gap-3">
                                <div className="flex min-w-0 items-center gap-2.5">
                                  {KIND_ICONS[entry.document.kind]}
                                  <span className="truncate font-medium text-foreground">
                                    {resolveDocumentDisplayTitle(entry.document, t("common.untitled"))}
                                  </span>
                                </div>
                                <span className="shrink-0 text-[11px] text-muted-foreground/80">
                                  {kindLabels[entry.document.kind]}
                                </span>
                              </div>
                            )}

                            {entry.entryType === "action" && (
                              <div className="flex w-full min-w-0 items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2.5">
                                  <span className="shrink-0 text-muted-foreground [&_svg]:text-current">
                                    {entry.action.icon ?? <SparklesIcon className="size-4" />}
                                  </span>
                                  <div className="flex min-w-0 flex-col">
                                    <span className="truncate font-medium">
                                      {entry.action.label}
                                    </span>
                                    {entry.action.description && (
                                      <span className="truncate text-xs text-muted-foreground">
                                        {entry.action.description}
                                      </span>
                                    )}
                                  </div>
                                </div>
                                {entry.action.shortcut && (
                                  <CommandShortcut>{entry.action.shortcut}</CommandShortcut>
                                )}
                              </div>
                            )}
                          </CommandItem>
                        );
                    })}
                  </CommandGroup>
                </div>
              ))}
            </CommandList>
            <div
              className="hidden w-72 shrink-0 flex-col justify-between gap-3 border-l border-border/70 bg-muted/20 p-3.5 md:flex"
              data-slot="command-preview-pane"
            >
              {activeEntry?.entryType === "document" ? (
                <DocumentHoverPreviewCard
                  compact
                  doc={activeEntry.document}
                  onOpenDocument={() => handleSelectEntry(activeEntry)}
                  space={
                    activeEntry.document.spaceId
                      ? spaceById.get(activeEntry.document.spaceId)
                      : undefined
                  }
                />
              ) : activeEntry?.entryType === "hit" ? (
                <div className="flex flex-col gap-2.5">
                  <DocumentHoverPreviewCard
                    compact
                    doc={
                      docById.get(activeEntry.hit.documentId) ?? {
                        id: activeEntry.hit.documentId,
                        kind: activeEntry.hit.kind,
                        title: activeEntry.hit.title,
                        spaceId: activeEntry.hit.spaceId,
                        tags: activeEntry.hit.tags,
                        updatedAt: activeEntry.hit.updatedAt,
                      }
                    }
                    onOpenDocument={() => handleSelectEntry(activeEntry)}
                    space={spaceById.get(activeEntry.hit.spaceId)}
                  />
                  {activeEntry.hit.snippet && (
                    <div className="rounded-md border border-border/60 bg-background/70 p-2">
                      <HighlightedSnippet
                        className="line-clamp-4 leading-relaxed"
                        snippet={activeEntry.hit.snippet}
                      />
                    </div>
                  )}
                </div>
              ) : activeEntry?.entryType === "action" ? (
                <div className="flex flex-col gap-2">
                  <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                    <span className="shrink-0 text-muted-foreground">
                      {activeEntry.action.icon ?? <SparklesIcon className="size-4" />}
                    </span>
                    <span className="min-w-0 flex-1 break-words">{activeEntry.action.label}</span>
                  </div>
                  {activeEntry.action.description && (
                    <p className="text-xs leading-relaxed text-muted-foreground">
                      {activeEntry.action.description}
                    </p>
                  )}
                  {activeEntry.action.shortcut && (
                    <div className="pt-1">
                      <Kbd>{activeEntry.action.shortcut}</Kbd>
                    </div>
                  )}
                </div>
              ) : activeEntry?.entryType === "url-clip" ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs font-medium text-foreground">
                    {activeEntry.urlClip.label}
                  </span>
                  <span className="break-all font-mono text-[11px] text-muted-foreground">
                    {activeEntry.urlClip.url}
                  </span>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">{t("command.previewEmptyHint")}</p>
              )}
              {(activeEntry?.entryType === "document" || activeEntry?.entryType === "hit") && (
                <div className="flex flex-wrap items-center gap-2 border-t border-border/60 pt-2.5 text-[11px] text-muted-foreground">
                  <span className="inline-flex items-center gap-1">
                    <Kbd>⇧⏎</Kbd>
                    <span>{t("command.splitHint")}</span>
                  </span>
                  <span className="inline-flex items-center gap-1">
                    <Kbd>⌘⏎</Kbd>
                    <span>{t("command.previewAdeHint")}</span>
                  </span>
                </div>
              )}
            </div>
            </div>
          </CommandPanel>

          <CommandFooter className="flex-nowrap gap-3">
            <div className="flex min-w-0 flex-1 items-center gap-2">
              <CommandIcon className="size-3.5 shrink-0" />
              <span className="truncate">
                {hintText ??
                  (searchMode === "hybrid"
                    ? t("command.footerTitleHybrid")
                    : t("command.footerTitle"))}
              </span>
            </div>
            <div className="hidden shrink-0 flex-nowrap items-center gap-x-2.5 whitespace-nowrap sm:flex">
              <span className="flex items-center gap-1">
                <Kbd>↑</Kbd>
                <Kbd>↓</Kbd>
                <span>{t("command.navigateHint")}</span>
              </span>
              <span className="flex items-center gap-1">
                <Kbd>↵</Kbd>
                <span>{t("command.openHint")}</span>
              </span>
              <span className="hidden items-center gap-1 md:flex">
                <Kbd>⇧⏎</Kbd>
                <span>{t("command.splitHint")}</span>
              </span>
              <span className="flex items-center gap-1">
                <Kbd>Esc</Kbd>
                <span>{t("command.closeHint")}</span>
              </span>
            </div>
          </CommandFooter>
    </CommandDialog>
  );
}
