import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Button, cn, GlideHighlight, Input, Kbd, ScrollArea } from "@inkade/ui";
import { ArrowLeftIcon, CloseIcon, ExternalLinkIcon, LayersIcon, SearchIcon } from "@inkade/ui/icons";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { navigateWorkspacePath } from "../../components/shell/route-meta-resolver.ts";
import {
  getAppHistoryService,
} from "../../features/shell/app-history.ts";
import {
  navigateBackOrFallback,
} from "../../features/shell/useWorkspaceListReturnRestore.ts";
import {
  hasActiveOverlayInDom,
  isImeEvent,
  isTextEditableEventTarget,
  useAppShortcut,
} from "../../lib/shortcuts.ts";
import {
  FREQUENT_SETTINGS_SECTIONS,
  getSettingsSectionEntry,
  GROUP_LABEL_KEYS,
} from "./registry.ts";
import { computeSettingsSearchViewModel, type SettingsSearchViewModel } from "./search-view-model.ts";
import {
  type SettingsHighlightRequest,
  SettingsHighlightContext,
  SettingsSearchRegistryContext,
  useSettingsDeclarativeRegistry,
} from "./settings-search-context.tsx";
import { SettingsMobileHeader } from "./SettingsMobileHeader.tsx";
import { SETTINGS_NAV_VARIANTS, SettingsNavAction } from "./SettingsNavAction.tsx";
import { SettingsRailFooter } from "./SettingsRailFooter.tsx";
import { SETTINGS_SCOPE_LABEL_KEYS, type SettingsItemMeta, type SettingsSectionId, type SettingsTrack, type SettingsTranslationKey } from "./types.ts";

const CARD_HIGHLIGHT_CLASSES =
  "[&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:rounded-xl [&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:bg-primary/5 [&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:ring-2 [&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:ring-primary/40 [&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:transition-[box-shadow,background-color] [&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:duration-[var(--duration-fast)]";
const MODAL_COMPACT_CLASSES =
  "[&_h1]:text-lg [&_h1]:sm:text-lg [&_h1]:leading-snug [&_.border-b.pb-5]:pb-3.5 [&_[data-setting-id]]:py-2.5 [&_[data-setting-id]]:sm:py-2.5 [&_[data-slot=item]]:py-2.5 [&_[data-slot=item]]:sm:py-2.5";

export function shouldSkipSettingsEscape(target: EventTarget | null): boolean {
  return isTextEditableEventTarget(target) || hasActiveOverlayInDom();
}

export interface SettingsLayoutProps {
  readonly activeSection: SettingsSectionId;
  readonly children: React.ReactNode;
  readonly mode?: "page" | "modal" | undefined;
  readonly track?: SettingsTrack | undefined;
  readonly onSelectSection?: ((section: SettingsSectionId) => void) | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly onOpenWorkspaceSettings?: (() => void) | undefined;
  readonly onOpenFullPage?: (() => void) | undefined;
}

const INITIAL_MATCH_LIMIT = 8;

const QUICK_ACCESS_SHORT_LABEL_KEYS: Partial<Record<SettingsSectionId, SettingsTranslationKey>> = {
  appearance: "settings.sectionAppearanceShort",
  sync: "settings.sectionSyncShort",
  integrations: "settings.sectionIntegrationsShort",
  account: "settings.sectionAccountShort",
};

function SettingsQuickAccessStrip({
  activeSection,
  onSelectSection,
}: {
  readonly activeSection: SettingsSectionId;
  readonly onSelectSection?: ((section: SettingsSectionId) => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const entries = useMemo(
    () => FREQUENT_SETTINGS_SECTIONS.map((id) => getSettingsSectionEntry(id)),
    [],
  );

  return (
    <div
      className="flex flex-col gap-1 border-b border-border/60 pb-2.5"
      data-testid="settings-quick-access"
    >
      <div className="px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
        {t("settings.quickAccessTitle")}
      </div>
      <div className="grid grid-cols-2 gap-1 px-1">
        {entries.map((entry) => {
          const isActive = entry.id === activeSection;
          const Icon = entry.Icon;
          return (
            <button
              aria-current={isActive ? "page" : undefined}
              className={cn(
                "flex min-w-0 cursor-pointer items-center gap-1.5 rounded-md border px-2 py-1.5 text-left text-xs transition-colors",
                isActive
                  ? "border-border bg-background font-medium text-foreground"
                  : "border-transparent bg-muted/40 text-muted-foreground hover:bg-sidebar-accent hover:text-foreground",
              )}
              data-testid={`settings-quick-access-${entry.id}`}
              key={entry.id}
              onClick={() => {
                if (onSelectSection) {
                  onSelectSection(entry.id);
                  return;
                }
                void navigate({ to: "/settings/$section", params: { section: entry.id } });
              }}
              type="button"
            >
              <Icon className="size-3.5 shrink-0" />
              <span className="truncate">
                {t(QUICK_ACCESS_SHORT_LABEL_KEYS[entry.id] ?? entry.labelKey)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SettingsSearchMatchesList({
  matchingItems,
  highlightedSettingId,
  filterQuery,
  onSelectMatchedItem,
}: {
  readonly matchingItems: readonly SettingsItemMeta[];
  readonly highlightedSettingId: string | null;
  readonly filterQuery: string;
  readonly onSelectMatchedItem: (item: SettingsItemMeta) => void;
}): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [expandedQuery, setExpandedQuery] = useState<string | null>(null);
  if (matchingItems.length === 0) return null;
  const isExpanded = expandedQuery === filterQuery;
  const visibleItems = isExpanded ? matchingItems : matchingItems.slice(0, INITIAL_MATCH_LIMIT);
  const hasMore = matchingItems.length > INITIAL_MATCH_LIMIT;
  return (
    <div className="flex flex-col gap-0.5 border-b border-border/60 pb-2" data-testid="settings-matched-items">
      <div className="px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t("settings.matchedSettingsTitle")}</div>
      {visibleItems.map((item) => {
        const itemLabel = t(item.labelKey);
        const sectionLabel = t(getSettingsSectionEntry(item.sectionId).labelKey);
        return (
          <button
            className={cn("flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-sidebar-accent", highlightedSettingId === item.id && "bg-primary/10 text-primary")}
            data-testid={`settings-search-hit-${item.id}`} key={item.id} onClick={() => onSelectMatchedItem(item)} type="button"
          >
            <span className="truncate text-xs font-medium text-foreground">{itemLabel}</span>
            {sectionLabel !== itemLabel ? (
              <span className="truncate text-[11px] text-muted-foreground">{sectionLabel}</span>
            ) : null}
          </button>
        );
      })}
      {hasMore ? (
        <button
          className="mt-0.5 w-full cursor-pointer rounded-md px-2.5 py-1 text-left text-[11px] font-medium text-primary transition-colors hover:bg-sidebar-accent"
          data-testid="settings-matched-items-toggle"
          onClick={() => setExpandedQuery(isExpanded ? null : filterQuery)}
          type="button"
        >
          {isExpanded
            ? t("settings.searchCollapseMatches")
            : t("settings.searchShowAllMatches", { count: matchingItems.length })}
        </button>
      ) : null}
    </div>
  );
}

function SettingsDesktopSidebarRail({
  isModal,
  activeSection,
  filterQuery,
  highlightedSettingId,
  searchVm,
  onFilterChange,
  onSelectSection,
  onSelectMatchedItem,
  onBackClick,
  onOpenWorkspaceSettings,
}: {
  readonly isModal: boolean;
  readonly activeSection: SettingsSectionId;
  readonly filterQuery: string;
  readonly highlightedSettingId: string | null;
  readonly searchVm: SettingsSearchViewModel;
  readonly onFilterChange: (value: string) => void;
  readonly onSelectSection?: ((section: SettingsSectionId) => void) | undefined;
  readonly onSelectMatchedItem: (item: SettingsItemMeta) => void;
  readonly onBackClick: () => void;
  readonly onOpenWorkspaceSettings?: (() => void) | undefined;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <aside
      aria-label={t("settings.settingsNavAria")}
      className={cn(
        "hidden shrink-0 flex-col border-r border-border bg-sidebar/60 md:flex",
        isModal ? "h-full min-h-0 w-52 sm:w-56" : "w-[264px] md:sticky md:top-0 md:h-svh",
      )}
    >
      <div className={cn("flex shrink-0 flex-col px-2.5", isModal ? "gap-2.5 py-2.5" : "gap-3 py-3")}>
        {isModal ? (
          <div className="flex items-center px-1 pt-0.5">
            <span className="text-sm font-semibold tracking-tight text-foreground">
              {t("settings.preferencesModalTitle")}
            </span>
          </div>
        ) : (
          <Button className="w-full justify-between px-2.5 text-muted-foreground hover:text-foreground" onClick={onBackClick} size="sm" variant="ghost">
            <span className="flex items-center gap-2"><ArrowLeftIcon className="size-3.5" /><span>{t("settings.backToWorkspace")}</span></span>
            <Kbd>Esc</Kbd>
          </Button>
        )}
        <Input
          aria-label={t("settings.filterSectionsPlaceholder")}
          autoComplete="off"
          endAddon={
            filterQuery ? (
              <Button
                aria-label={t("settings.clearFilter")}
                className="size-5 rounded-full p-0 text-muted-foreground hover:bg-muted-foreground/15 hover:text-foreground sm:size-5"
                onClick={() => onFilterChange("")}
                size="icon-xs"
                title={t("settings.clearFilter")}
                type="button"
                variant="ghost"
              >
                <CloseIcon className="size-3" />
              </Button>
            ) : undefined
          }
          name="settings-filter"
          onChange={(e) => onFilterChange(e.target.value)}
          placeholder={t("settings.filterSectionsPlaceholder")}
          size="sm" startAddon={<SearchIcon />} value={filterQuery}
        />
      </div>
      <ScrollArea
        className="min-h-0 flex-1"
        lockAxis="x"
        scrollbarGutter="auto"
        scrollFade
      >
        <nav aria-label={t("settings.settingsNavAria")} className="flex flex-col gap-2.5 px-2.5 py-2">
          {!isModal && !filterQuery.trim() ? (
            <SettingsQuickAccessStrip
              activeSection={activeSection}
              onSelectSection={onSelectSection}
            />
          ) : null}
          <SettingsSearchMatchesList
            filterQuery={filterQuery}
            highlightedSettingId={highlightedSettingId}
            matchingItems={searchVm.matchingItems}
            onSelectMatchedItem={onSelectMatchedItem}
          />
          {searchVm.groupedSections.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">{t("settings.noMatchingSections")}</p>
          ) : (
            searchVm.groupedSections.map(({ group, items }) => (
              <div className="flex flex-col gap-0.5" key={group}>
                {!isModal ? (
                  <div className="px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t(GROUP_LABEL_KEYS[group])}</div>
                ) : null}
                <GlideHighlight className="flex flex-col gap-0.5" highlightClassName="rounded-md bg-sidebar-accent" mode="pointer">
                  {items.map((entry) => (
                    <SettingsNavAction active={entry.id === activeSection} entry={entry} isModal={isModal} key={entry.id} onSelectSection={onSelectSection} variant={SETTINGS_NAV_VARIANTS.byKey.Desktop} />
                  ))}
                </GlideHighlight>
              </div>
            ))
          )}
        </nav>
      </ScrollArea>
      {isModal && onOpenWorkspaceSettings ? (
        <div className="shrink-0 border-t border-border/60 p-2">
          <Button
            className="w-full justify-between px-2.5 text-xs text-muted-foreground hover:text-foreground"
            data-testid="preferences-go-workspace-settings"
            onClick={onOpenWorkspaceSettings}
            size="sm"
            type="button"
            variant="outline"
          >
            <span className="inline-flex min-w-0 items-center gap-2">
              <LayersIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{t("settings.goToWorkspaceSettingsLink")}</span>
            </span>
            <ExternalLinkIcon className="size-3.5 shrink-0 text-muted-foreground" />
          </Button>
        </div>
      ) : (
        <SettingsRailFooter />
      )}
    </aside>
  );
}

export function SettingsLayout({
  activeSection,
  children,
  mode = "page",
  track,
  onSelectSection,
  onClose,
  onOpenWorkspaceSettings,
  onOpenFullPage,
}: SettingsLayoutProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const router = useRouter({ warn: false });
  const navigate = useNavigate();
  const [filterQuery, setFilterQuery] = useState("");
  const [highlightRequest, setHighlightRequest] = useState<SettingsHighlightRequest | null>(null);
  const highlightedSettingId = highlightRequest?.id ?? null;
  const isModal = mode === "modal";
  const resolvedTrack: SettingsTrack | undefined = isModal ? (track ?? "personal") : undefined;
  const contentViewportRef = useRef<HTMLDivElement | null>(null);
  const lastScrollResetKeyRef = useRef("");

  useEffect(() => {
    const nextKey = `${activeSection}:${isModal ? "modal" : "page"}`;
    if (lastScrollResetKeyRef.current === nextKey) return;
    lastScrollResetKeyRef.current = nextKey;
    if (contentViewportRef.current && !highlightedSettingId) contentViewportRef.current.scrollTop = 0;
  }, [activeSection, isModal, highlightedSettingId]);

  const clearHighlight = useCallback(() => setHighlightRequest(null), []);
  const { registryValue, expandDisclosureForSetting } = useSettingsDeclarativeRegistry({
    highlightRequest,
    activeSection,
    contentViewportRef,
    onClear: clearHighlight,
  });

  const handleExitSettings = useCallback((): void => {
    if (onClose) {
      onClose();
      return;
    }
    const service = getAppHistoryService(router);
    const fallback = (): void => {
      void navigate({ to: "/daily" });
    };
    if (service) {
      service.exitSettings(fallback, (target) => {
        if (router) {
          navigateWorkspacePath(router, target, { replace: true });
        } else {
          fallback();
        }
      });
      return;
    }
    navigateBackOrFallback(router ?? null, fallback);
  }, [navigate, onClose, router]);

  useAppShortcut({
    enabled: !isModal,
    ignoreTargets: "none",
    ignoreWhenOverlayOpen: true,
    onKeyDown: (event) => {
      if (event.key !== "Escape" || isImeEvent(event) || shouldSkipSettingsEscape(event.target)) {
        return;
      }
      event.preventDefault();
      handleExitSettings();
    },
  });

  const searchVm = useMemo(
    () => computeSettingsSearchViewModel({
      query: filterQuery,
      track: resolvedTrack,
      getSectionText: (meta) => `${t(meta.labelKey)} ${t(meta.descriptionKey)}`,
      getItemText: (item) => `${t(item.labelKey)} ${item.descriptionKey ? t(item.descriptionKey) : ""}`,
    }),
    [filterQuery, resolvedTrack, t],
  );

  const handleSelectMatchedItem = useCallback((item: SettingsItemMeta) => {
    expandDisclosureForSetting(item.id);
    setHighlightRequest((prev) => ({ id: item.id, nonce: (prev?.nonce ?? 0) + 1 }));
    if (item.sectionId !== activeSection) {
      if (isModal) onSelectSection?.(item.sectionId);
      else void navigate({ to: "/settings/$section", params: { section: item.sectionId }, replace: true });
    }
  }, [activeSection, expandDisclosureForSetting, isModal, navigate, onSelectSection]);

  const activeEntry = getSettingsSectionEntry(activeSection);
  const scopeLabel = t(SETTINGS_SCOPE_LABEL_KEYS[activeEntry.scope]);
  let saveModeLabel: string | null = null;
  if (activeEntry.saveMode === "instant") {
    saveModeLabel = t("settings.saveModeInstant");
  } else if (activeEntry.saveMode === "form") {
    saveModeLabel = t("settings.saveModeForm");
  }

  return (
    <SettingsHighlightContext.Provider value={highlightedSettingId}>
      <SettingsSearchRegistryContext.Provider value={registryValue}>
        <div className={cn("flex flex-col md:flex-row", isModal ? "h-full min-h-0" : "min-h-full")}>
          <SettingsDesktopSidebarRail
            activeSection={activeSection} filterQuery={filterQuery} highlightedSettingId={highlightedSettingId}
            isModal={isModal} onBackClick={handleExitSettings}
            onFilterChange={setFilterQuery} onOpenWorkspaceSettings={onOpenWorkspaceSettings}
            onSelectMatchedItem={handleSelectMatchedItem} onSelectSection={onSelectSection} searchVm={searchVm}
          />
          <SettingsMobileHeader
            activeSection={activeSection} filteredSections={searchVm.filteredSections} filterQuery={filterQuery}
            isModal={isModal} onBack={!isModal ? handleExitSettings : undefined} onClose={onClose}
            onFilterChange={setFilterQuery} onOpenFullPage={onOpenFullPage}
            onSelectSection={onSelectSection}
          />
          {isModal ? (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background" data-slot="settings-content-pane">
              <div className="hidden shrink-0 items-center justify-between gap-2 px-4 pt-2.5 md:flex">
                <div className="flex items-center gap-1.5" data-testid="settings-active-scope-bar">
                  <Badge data-settings-scope-pill={activeEntry.scope} size="sm" variant={activeEntry.scope === "workspace" ? "info" : "secondary"}>
                    {scopeLabel}
                  </Badge>
                  {saveModeLabel ? (
                    <Badge size="sm" variant="outline">{saveModeLabel}</Badge>
                  ) : null}
                </div>
                {onClose ? (
                  <div className="flex items-center gap-1">
                    <Kbd className="text-[11px]">Esc</Kbd>
                    <Button
                      aria-label={t("settings.closeSettingsModalAria")}
                      className="[--inkade-touch-expand-block-pad:6px] [--inkade-touch-expand-inline-pad:6px]"
                      data-touch-expand="true"
                      onClick={onClose}
                      size="icon-sm"
                      variant="ghost"
                    >
                      <CloseIcon />
                    </Button>
                  </div>
                ) : null}
              </div>
              <ScrollArea className="min-h-0 flex-1" lockAxis="x" opticalFade scrollFade viewportRef={contentViewportRef}>
                <div className={cn("mx-auto flex w-full max-w-2xl flex-col gap-5 px-6 pb-5", onClose ? "pt-1" : "pt-5", MODAL_COMPACT_CLASSES, CARD_HIGHLIGHT_CLASSES)}>{children}</div>
              </ScrollArea>
            </div>
          ) : (
            <div className="min-w-0 flex-1">
              <div className={cn("mx-auto flex w-full max-w-[700px] flex-col gap-6 px-4 py-6 sm:px-6 md:px-8 md:py-8", CARD_HIGHLIGHT_CLASSES)}>
                <div className="flex flex-wrap items-center gap-1.5" data-testid="settings-active-scope-bar">
                  <Badge data-settings-scope-pill={activeEntry.scope} size="sm" variant={activeEntry.scope === "workspace" ? "info" : "secondary"}>
                    {scopeLabel}
                  </Badge>
                  {saveModeLabel ? (
                    <Badge size="sm" variant="outline">{saveModeLabel}</Badge>
                  ) : null}
                </div>
                {children}
              </div>
            </div>
          )}
        </div>
      </SettingsSearchRegistryContext.Provider>
    </SettingsHighlightContext.Provider>
  );
}
