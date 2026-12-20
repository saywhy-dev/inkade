import { useShortcutDisplayFormatter } from "../../lib/hotkey-display.tsx";
import type { Space, SpaceId } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, CommandInput, FilterChip, InlineCallout, Kbd, resolveUserFacingError, SpaceIcon } from "@inkade/ui";
import { CloseIcon, SearchIcon, SparklesIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef } from "react";
import { useOverflowFadeX } from "../../lib/use-overflow-fade-x.ts";
import type {
  CommandPaletteFilterChip,
  CommandPaletteScopeLockChip,
  CommandSearchMode,
} from "./command-palette-types.tsx";
import { SEMANTIC_SEARCH_MODES } from "@inkade/core";

export interface CommandSearchHeaderProps {
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly onClearQueryAndFilters?: (() => void) | undefined;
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
  const chipsRef = useRef<HTMLDivElement | null>(null);
  useOverflowFadeX(chipsRef);
  return (
    <div
      className="inkade-scroll-fade-x flex items-center gap-1 overflow-x-auto border-b border-border/50 px-3 py-1.5 pe-6 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      data-testid="command-quick-filter-chips"
      ref={chipsRef}
    >
      {onToggleSpace &&
        spaces.slice(0, 6).map((space) => {
          const active = selectedSpaceId === space.id;
          return (
            <FilterChip
              active={active}
              key={space.id}
              leading={<SpaceIcon color={space.color} icon={space.icon} size="xs" />}
              onClick={() => onToggleSpace(space.id)}
              size="xs"
            >
              <span className="max-w-24 truncate">{space.name}</span>
            </FilterChip>
          );
        })}

      {onToggleTag &&
        availableTags.slice(0, 5).map((tag) => {
          const active = selectedTag?.toLowerCase() === tag.toLowerCase();
          return (
            <FilterChip
              active={active}
              key={`qtag:${tag}`}
              onClick={() => onToggleTag(tag)}
              size="xs"
            >
              #{tag}
            </FilterChip>
          );
        })}
    </div>
  );
}

function resolveSearchModeLabel(
  searchMode: CommandSearchMode,
  t: ReturnType<typeof useInkadeTranslation>["t"],
): string {
  switch (searchMode) {
    case SEMANTIC_SEARCH_MODES.byKey.Hybrid:
      return t("command.modeHybrid");
    case SEMANTIC_SEARCH_MODES.byKey.Semantic:
      return t("command.matchSourceSemantic");
    case SEMANTIC_SEARCH_MODES.byKey.Keyword:
      return t("command.modeKeyword");
  }
}

function CommandSearchModeToggle({
  isCommandMode,
  searchMode,
  onSearchModeChange,
}: Pick<CommandSearchHeaderProps, "isCommandMode" | "searchMode" | "onSearchModeChange">): React.ReactElement {
  const { t } = useInkadeTranslation();
  const formatShortcut = useShortcutDisplayFormatter();
  const isSemanticMode = searchMode === SEMANTIC_SEARCH_MODES.byKey.Hybrid || searchMode === SEMANTIC_SEARCH_MODES.byKey.Semantic;
  return (
    <div className="flex shrink-0 items-center gap-1.5">
      {isCommandMode && (
        <Badge data-testid="command-slash-mode-badge" size="lg" variant="info">
          {t("command.slashModeBadge")}
        </Badge>
      )}
      {(onSearchModeChange || isSemanticMode) && (
        <FilterChip
          active={isSemanticMode}
          className={!onSearchModeChange ? "disabled:opacity-100" : undefined}
          disabled={!onSearchModeChange}
          leading={isSemanticMode ? <SparklesIcon className="size-3" /> : <SearchIcon className="size-3" />}
          onClick={() => onSearchModeChange?.(searchMode === SEMANTIC_SEARCH_MODES.byKey.Keyword ? "hybrid" : "keyword")}
          size="sm"
          title={t("command.toggleSearchModeTitle")}
          trailing={
            <>
              <span className="sr-only"> — {t("command.toggleSearchModeAria")}</span>
              {onSearchModeChange ? (
                <Kbd aria-hidden="true" className="hidden h-4 min-w-0 px-1 text-[11px] text-foreground sm:inline-flex">
                  {formatShortcut("Mod+Shift+K")}
                </Kbd>
              ) : null}
            </>
          }
        >
          {resolveSearchModeLabel(searchMode, t)}
        </FilterChip>
      )}
    </div>
  );
}

export function CommandSearchHeader({
  query,
  onQueryChange,
  onClearQueryAndFilters,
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
  const hasClearableState =
    query.length > 0 || Boolean(scopeLockChip) || hasActiveQuickFilter;
  const hasQuickFilterBar =
    !inSubPanel &&
    !isCommandMode &&
    hasActiveQuickFilter &&
    ((Boolean(onToggleSpace) && spaces.length > 0) ||
      (Boolean(onToggleTag) && availableTags.length > 0));

  const resolvedFallbackError = semanticFallbackError
    ? resolveUserFacingError(semanticFallbackError)
    : null;

  return (
    <>
      <div
        className="flex w-full min-w-0 max-w-full flex-wrap items-center gap-2 border-b border-border/70 py-0.5 pr-3"
        data-testid="command-search-header"
      >
        {!inSubPanel && scopeLockChip && (
          <Badge
            className="ml-3 min-w-0 max-w-full shrink gap-1 pr-0.5 pl-2"
            data-testid="command-scope-lock-pill"
            size="lg"
            variant="info"
          >
            <SpaceIcon color={scopeLockChip.color} icon={scopeLockChip.icon} size="xs" />
            <span className="min-w-0 max-w-28 truncate">{scopeLockChip.label}</span>
            <Button
              aria-label={t("command.scopeUnlockAria")}
              className="size-5"
              onClick={scopeLockChip.onClear}
              size="icon-xs"
              variant="ghost"
            >
              <CloseIcon />
            </Button>
          </Badge>
        )}

        <div className="min-w-32 flex-1 basis-40 overflow-hidden">
          <CommandInput onValueChange={onQueryChange} placeholder={placeholder} ref={inputRef} value={query} />
        </div>

        {!inSubPanel && hasClearableState ? (
          <Button
            aria-label={t("cmdk.clearQueryAria")}
            data-testid="command-clear-query-btn"
            onClick={() => {
              if (onClearQueryAndFilters) {
                onClearQueryAndFilters();
              } else {
                onQueryChange("");
              }
              inputRef?.current?.focus();
            }}
            size="icon-xs"
            title={t("cmdk.clearQueryAria")}
            type="button"
            variant="ghost"
          >
            <CloseIcon />
          </Button>
        ) : null}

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
        <div className="flex flex-wrap items-center gap-1.5 px-3 pt-1.5 pb-1">
          {activeFilters.map((chip) => (
            <Badge key={chip.key} size="default" variant="info">{chip.label}</Badge>
          ))}
        </div>
      )}

      {!inSubPanel && resolvedFallbackError && !isCommandMode && (
        <InlineCallout
          className="mx-3 my-1.5 rounded-md px-3 py-2"
          role="status"
          testId="command-semantic-fallback-warning"
          tone="warning"
        >
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Badge size="sm" variant="secondary">{t("command.modeKeyword")}</Badge>
              <span className="min-w-0 break-words">{resolvedFallbackError.description}</span>
            </div>
            {resolvedFallbackError.technicalDetail ? (
              <details className="text-[11px] opacity-85">
                <summary className="cursor-pointer select-none">{t("common.errorTechnicalDetails")}</summary>
                <pre className="mt-1 max-h-20 overflow-auto whitespace-pre-wrap break-words font-mono">
                  {resolvedFallbackError.technicalDetail}
                </pre>
              </details>
            ) : null}
          </div>
        </InlineCallout>
      )}
    </>
  );
}
