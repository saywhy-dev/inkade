import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, cn, CommandInput, Kbd, SpaceIcon } from "@inkade/ui";
import { CloseIcon, SearchIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import type {
  CommandPaletteFilterChip,
  CommandPaletteScopeLockChip,
  CommandSearchMode,
} from "./command-palette-types.tsx";

export interface CommandSearchHeaderProps {
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly placeholder: string;
  readonly isCommandMode: boolean;
  readonly inSubPanel?: boolean | undefined;
  readonly inputRef?: React.RefObject<HTMLInputElement | null> | undefined;
  readonly scopeLockChip: CommandPaletteScopeLockChip | null;
  readonly searchMode: CommandSearchMode;
  readonly onSearchModeChange?: ((mode: CommandSearchMode) => void) | undefined;
  readonly semanticFallbackError?: string | null | undefined;
  readonly spaces: readonly Space[];
  readonly selectedSpaceId: SpaceId | null;
  readonly onToggleSpace?: ((spaceId: SpaceId) => void) | undefined;
  readonly availableTags: readonly string[];
  readonly selectedTag: string | null;
  readonly onToggleTag?: ((tag: string) => void) | undefined;
  readonly activeFilters: readonly CommandPaletteFilterChip[];
}

function CommandQuickFilterChips({
  spaces,
  selectedSpaceId,
  onToggleSpace,
  availableTags,
  selectedTag,
  onToggleTag,
}: Pick<
  CommandSearchHeaderProps,
  "spaces" | "selectedSpaceId" | "onToggleSpace" | "availableTags" | "selectedTag" | "onToggleTag"
>): React.ReactElement {
  return (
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
  );
}

function CommandSearchModeToggle({
  isCommandMode,
  searchMode,
  onSearchModeChange,
}: Pick<CommandSearchHeaderProps, "isCommandMode" | "searchMode" | "onSearchModeChange">): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex min-w-0 shrink items-center gap-1.5 overflow-hidden">
      {isCommandMode && (
        <Badge data-testid="command-slash-mode-badge" size="sm" variant="info">
          {t("command.slashModeBadge")}
        </Badge>
      )}
      {(onSearchModeChange || searchMode === "hybrid") && (
        <button
          className={cn(
            "inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-xs font-medium transition-colors disabled:cursor-default",
            searchMode === "hybrid"
              ? "border-primary/35 bg-primary/10 text-primary hover:bg-primary/15"
              : "border-border bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
          disabled={!onSearchModeChange}
          onClick={() => onSearchModeChange?.(searchMode === "hybrid" ? "keyword" : "hybrid")}
          title={t("command.toggleSearchModeTitle")}
          type="button"
        >
          {searchMode === "hybrid" ? <SparklesIcon className="size-3" /> : <SearchIcon className="size-3" />}
          <span className="truncate">{searchMode === "hybrid" ? t("command.modeHybrid") : t("command.modeKeyword")}</span>
          <span className="sr-only"> — {t("command.toggleSearchModeAria")}</span>
          {onSearchModeChange && (
            <Kbd aria-hidden="true" className="hidden h-4 min-w-0 px-1 text-[10px] text-foreground sm:inline-flex">
              ⌘⇧K
            </Kbd>
          )}
        </button>
      )}
    </div>
  );
}

export function CommandSearchHeader({
  query,
  onQueryChange,
  placeholder,
  isCommandMode,
  inSubPanel = false,
  inputRef,
  scopeLockChip,
  searchMode,
  onSearchModeChange,
  semanticFallbackError,
  spaces,
  selectedSpaceId,
  onToggleSpace,
  availableTags,
  selectedTag,
  onToggleTag,
  activeFilters,
}: CommandSearchHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const hasActiveQuickFilter = Boolean(selectedSpaceId || selectedTag);
  const hasQuickFilterBar =
    !inSubPanel &&
    !isCommandMode &&
    hasActiveQuickFilter &&
    ((Boolean(onToggleSpace) && spaces.length > 0) ||
      (Boolean(onToggleTag) && availableTags.length > 0));

  return (
    <>
      <div
        className="flex w-full min-w-0 max-w-full items-center gap-2 overflow-hidden border-b border-border/70 pr-3"
        data-testid="command-search-header"
      >
        {!inSubPanel && scopeLockChip && (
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

        <div className="min-w-0 flex-1 overflow-hidden">
          <CommandInput onValueChange={onQueryChange} placeholder={placeholder} ref={inputRef} value={query} />
        </div>

        {!inSubPanel ? (
          <CommandSearchModeToggle
            isCommandMode={isCommandMode}
            onSearchModeChange={onSearchModeChange}
            searchMode={searchMode}
          />
        ) : null}
      </div>

      {hasQuickFilterBar && (
        <CommandQuickFilterChips
          availableTags={availableTags}
          onToggleSpace={onToggleSpace}
          onToggleTag={onToggleTag}
          selectedSpaceId={selectedSpaceId}
          selectedTag={selectedTag}
          spaces={spaces}
        />
      )}

      {!inSubPanel && activeFilters.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 px-3.5 pt-1.5 pb-1">
          {activeFilters.map((chip) => (
            <Badge key={chip.key} size="sm" variant="info">{chip.label}</Badge>
          ))}
        </div>
      )}

      {!inSubPanel && semanticFallbackError && !isCommandMode && (
        <div
          className="flex items-center gap-2 border-b border-warning/30 bg-warning/10 px-3.5 py-1.5 text-xs text-warning-text"
          data-testid="command-semantic-fallback-warning"
          role="status"
        >
          <Badge size="sm" variant="secondary">{t("command.modeKeyword")}</Badge>
          <span className="min-w-0 truncate">{semanticFallbackError}</span>
        </div>
      )}
    </>
  );
}
