import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, GlideHighlight, Input, Kbd, ScrollArea } from "@inkade/ui";
import { ArrowLeftIcon, CloseIcon, ExternalLinkIcon, SearchIcon } from "@inkade/ui/icons";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";
import { hasActiveOverlayInDom, isImeEvent, isTextEditableEventTarget } from "../../lib/shortcuts.ts";
import { getSettingsSectionEntry, GROUP_LABEL_KEYS } from "./registry.ts";
import { computeSettingsSearchViewModel, type SettingsSearchViewModel } from "./search-view-model.ts";
import { SettingsHighlightContext } from "./settings-search-context.tsx";
import { SettingsMobileHeader } from "./SettingsMobileHeader.tsx";
import { SettingsNavAction } from "./SettingsNavAction.tsx";
import { SettingsRailFooter } from "./SettingsRailFooter.tsx";
import type { SettingsItemMeta, SettingsSectionId } from "./types.ts";

/**
 * Escape's only competing owners inside Settings are real text-editing controls (the search input,
 * text fields) and an open overlay. Nav items are `<a>`/`<button>`, so they must not swallow `Esc`.
 */
export function shouldSkipSettingsEscape(target: EventTarget | null): boolean {
  return isTextEditableEventTarget(target) || hasActiveOverlayInDom();
}

export interface SettingsLayoutProps {
  readonly activeSection: SettingsSectionId;
  readonly children: React.ReactNode;
  readonly mode?: "page" | "modal" | undefined;
  readonly onSelectSection?: ((section: SettingsSectionId) => void) | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly onOpenFullPage?: (() => void) | undefined;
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
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <aside
      aria-label={t("settings.settingsNavAria")}
      className={cn(
        "hidden w-[228px] shrink-0 flex-col border-r border-border bg-sidebar/60 md:flex lg:w-[244px]",
        isModal ? "h-full min-h-0" : "md:sticky md:top-0 md:h-svh",
      )}
    >
      <div className="flex shrink-0 flex-col gap-3 px-2.5 py-3">
        {isModal ? (
          <div className="flex items-center px-1 pt-0.5">
            <span className="text-sm font-semibold tracking-tight text-foreground">{t("common.settings")}</span>
          </div>
        ) : (
          <Button className="w-full justify-between px-2.5 text-muted-foreground hover:text-foreground" onClick={onBackClick} size="sm" variant="ghost">
            <span className="flex items-center gap-2"><ArrowLeftIcon className="size-3.5" /><span>{t("settings.backToWorkspace")}</span></span>
            <Kbd>Esc</Kbd>
          </Button>
        )}
        <Input
          aria-label={t("settings.filterSectionsPlaceholder")}
          endAddon={
            filterQuery ? (
              <button aria-label={t("settings.clearFilter")} className="cursor-pointer rounded-sm p-0.5 text-muted-foreground hover:text-foreground" onClick={() => onFilterChange("")} type="button">
                <CloseIcon className="size-3" />
              </button>
            ) : undefined
          }
          onChange={(e) => onFilterChange(e.target.value)}
          placeholder={t("settings.filterSectionsPlaceholder")}
          size="sm" startAddon={<SearchIcon />} value={filterQuery}
        />
      </div>
      <ScrollArea className="min-h-0 flex-1" scrollFade>
        <nav aria-label={t("settings.settingsNavAria")} className="flex flex-col gap-2.5 px-2.5 py-2">
          {searchVm.matchingItems.length > 0 && (
            <div className="flex flex-col gap-0.5 border-b border-border/60 pb-2" data-testid="settings-matched-items">
              <div className="px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t("settings.matchedSettingsTitle")}</div>
              {searchVm.matchingItems.slice(0, 8).map((item) => (
                <button
                  className={cn("flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-sidebar-accent", highlightedSettingId === item.id && "bg-primary/10 text-primary")}
                  data-testid={`settings-search-hit-${item.id}`} key={item.id} onClick={() => onSelectMatchedItem(item)} type="button"
                >
                  <span className="truncate text-xs font-medium text-foreground">{t(item.labelKey)}</span>
                  <span className="truncate text-[10px] text-muted-foreground">{t(getSettingsSectionEntry(item.sectionId).labelKey)}</span>
                </button>
              ))}
            </div>
          )}
          {searchVm.groupedSections.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">{t("settings.noMatchingSections")}</p>
          ) : (
            searchVm.groupedSections.map(({ group, items }) => (
              <div className="flex flex-col gap-0.5" key={group}>
                <div className="px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t(GROUP_LABEL_KEYS[group])}</div>
                <GlideHighlight className="flex flex-col gap-0.5" highlightClassName="rounded-md bg-sidebar-accent" mode="pointer">
                  {items.map((entry) => (
                    <SettingsNavAction active={entry.id === activeSection} entry={entry} isModal={isModal} key={entry.id} onSelectSection={onSelectSection} variant="desktop" />
                  ))}
                </GlideHighlight>
              </div>
            ))
          )}
        </nav>
      </ScrollArea>
      <SettingsRailFooter />
    </aside>
  );
}

export function SettingsLayout({
  activeSection, children, mode = "page", onSelectSection, onClose, onOpenFullPage,
}: SettingsLayoutProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const [filterQuery, setFilterQuery] = useState("");
  const [highlightedSettingId, setHighlightedSettingId] = useState<string | null>(null);
  const isModal = mode === "modal";
  const contentViewportRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (contentViewportRef.current && !highlightedSettingId) contentViewportRef.current.scrollTop = 0;
  }, [activeSection, isModal, highlightedSettingId]);

  useEffect(() => {
    if (!highlightedSettingId) return;
    const rafId = window.requestAnimationFrame(() => {
      const root = contentViewportRef.current ?? document;
      const targetEl = root.querySelector<HTMLElement>(`[data-setting-id="${highlightedSettingId}"]`);
      if (targetEl && typeof targetEl.scrollIntoView === "function") targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
    });
    const timer = window.setTimeout(() => setHighlightedSettingId(null), 4500);
    return () => { window.cancelAnimationFrame(rafId); window.clearTimeout(timer); };
  }, [activeSection, highlightedSettingId]);

  const onEscapeKeyDown = useCallback((event: KeyboardEvent): void => {
    if (isModal || event.key !== "Escape" || event.defaultPrevented || isImeEvent(event)) return;
    if (shouldSkipSettingsEscape(event.target)) return;
    event.preventDefault();
    if (onClose) onClose();
    else void navigate({ to: "/daily" });
  }, [isModal, navigate, onClose]);
  useEventListener("keydown", onEscapeKeyDown);

  const searchVm = useMemo(
    () => computeSettingsSearchViewModel({
      query: filterQuery,
      getSectionText: (meta) => `${t(meta.labelKey)} ${t(meta.descriptionKey)}`,
      getItemText: (item) => `${t(item.labelKey)} ${item.descriptionKey ? t(item.descriptionKey) : ""}`,
    }),
    [filterQuery, t],
  );

  const handleSelectMatchedItem = useCallback((item: SettingsItemMeta) => {
    setHighlightedSettingId(item.id);
    if (item.sectionId !== activeSection) {
      if (isModal) onSelectSection?.(item.sectionId);
      else void navigate({ to: "/settings/$section", params: { section: item.sectionId } });
    }
  }, [activeSection, isModal, navigate, onSelectSection]);

  const activeMeta = getSettingsSectionEntry(activeSection);

  return (
    <SettingsHighlightContext.Provider value={highlightedSettingId}>
      <div className={cn("flex flex-col md:flex-row", isModal ? "h-full min-h-0" : "min-h-full")}>
        <SettingsDesktopSidebarRail
          activeSection={activeSection} filterQuery={filterQuery} highlightedSettingId={highlightedSettingId}
          isModal={isModal} onBackClick={() => (onClose ? onClose() : void navigate({ to: "/daily" }))}
          onFilterChange={setFilterQuery} onSelectMatchedItem={handleSelectMatchedItem}
          onSelectSection={onSelectSection} searchVm={searchVm}
        />
        <SettingsMobileHeader
          activeSection={activeSection} filteredSections={searchVm.filteredSections} filterQuery={filterQuery}
          isModal={isModal} onClose={onClose} onFilterChange={setFilterQuery}
          onOpenFullPage={onOpenFullPage} onSelectSection={onSelectSection}
        />
        {isModal ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
            <div className="hidden h-[var(--inkade-header-h)] shrink-0 items-center justify-between gap-2 border-b border-[var(--inkade-divider)] px-6 md:flex">
              <span className="truncate text-xs font-medium text-muted-foreground">{t(GROUP_LABEL_KEYS[activeMeta.group])}</span>
              <div className="flex shrink-0 items-center gap-1.5">
                {onOpenFullPage ? <Button onClick={onOpenFullPage} size="xs" variant="outline"><ExternalLinkIcon /><span>{t("settings.openFullPage")}</span></Button> : null}
                {onClose ? (
                  <div className="flex items-center gap-1">
                    <Kbd className="text-[10px]">Esc</Kbd>
                    <Button aria-label={t("settings.closeSettingsModalAria")} onClick={onClose} size="icon-xs" variant="ghost"><CloseIcon /></Button>
                  </div>
                ) : null}
              </div>
            </div>
            <ScrollArea className="min-h-0 flex-1" opticalFade scrollFade viewportRef={contentViewportRef}>
              <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 md:px-8 md:py-8">{children}</div>
            </ScrollArea>
          </div>
        ) : (
          <div className="min-w-0 flex-1">
            <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 md:px-8 md:py-8">{children}</div>
          </div>
        )}
      </div>
    </SettingsHighlightContext.Provider>
  );
}
