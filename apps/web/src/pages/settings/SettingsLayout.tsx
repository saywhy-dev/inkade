import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, GlideHighlight, Input, Kbd, ScrollArea } from "@inkade/ui";
import { ArrowLeftIcon, ArrowRightIcon, CloseIcon, SearchIcon } from "@inkade/ui/icons";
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
import type { SettingsItemMeta, SettingsSectionId, SettingsTrack } from "./types.ts";

const HIGHLIGHT_WAIT_TIMEOUT_MS = 2000;
const HIGHLIGHT_VISIBLE_DURATION_MS = 2500;
const CARD_HIGHLIGHT_CLASSES =
  "[&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:rounded-xl [&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:bg-primary/5 [&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:ring-2 [&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:ring-primary/40 [&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:transition-[box-shadow,background-color] [&_[data-setting-id]:not([id^=setting-])[data-highlighted=true]]:duration-[var(--duration-fast)]";
const MODAL_COMPACT_CLASSES =
  "[&_h1]:text-lg [&_h1]:sm:text-lg [&_h1]:leading-snug [&_.border-b.pb-5]:pb-3.5 [&_[data-setting-id]]:py-2.5 [&_[data-setting-id]]:sm:py-2.5 [&_[data-slot=item]]:py-2.5 [&_[data-slot=item]]:sm:py-2.5";

function escapeCssAttrValue(value: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, "\\$&");
}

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
        isModal ? "h-full min-h-0 w-[184px]" : "w-[236px] md:sticky md:top-0 md:h-svh",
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
          {searchVm.matchingItems.length > 0 ? (
            <div className="flex flex-col gap-0.5 border-b border-border/60 pb-2" data-testid="settings-matched-items">
              <div className="px-2.5 py-0.5 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">{t("settings.matchedSettingsTitle")}</div>
              {searchVm.matchingItems.slice(0, 8).map((item) => {
                const itemLabel = t(item.labelKey);
                const sectionLabel = t(getSettingsSectionEntry(item.sectionId).labelKey);
                return (
                  <button
                    className={cn("flex w-full cursor-pointer flex-col gap-0.5 rounded-md px-2.5 py-1.5 text-left transition-colors hover:bg-sidebar-accent", highlightedSettingId === item.id && "bg-primary/10 text-primary")}
                    data-testid={`settings-search-hit-${item.id}`} key={item.id} onClick={() => onSelectMatchedItem(item)} type="button"
                  >
                    <span className="truncate text-xs font-medium text-foreground">{itemLabel}</span>
                    {sectionLabel !== itemLabel ? (
                      <span className="truncate text-[10px] text-muted-foreground">{sectionLabel}</span>
                    ) : null}
                  </button>
                );
              })}
            </div>
          ) : null}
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
                    <SettingsNavAction active={entry.id === activeSection} entry={entry} isModal={isModal} key={entry.id} onSelectSection={onSelectSection} variant="desktop" />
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
            variant="ghost"
          >
            <span>{t("settings.goToWorkspaceSettingsLink")}</span>
            <ArrowRightIcon className="size-3.5" />
          </Button>
        </div>
      ) : (
        <SettingsRailFooter />
      )}
    </aside>
  );
}

interface HighlightRequest {
  readonly id: string;
  readonly nonce: number;
}

function useSettingsHighlightEffect({
  highlightRequest,
  activeSection,
  contentViewportRef,
  onClear,
}: {
  readonly highlightRequest: HighlightRequest | null;
  readonly activeSection: SettingsSectionId;
  readonly contentViewportRef: React.RefObject<HTMLDivElement | null>;
  readonly onClear: () => void;
}): void {
  useEffect(() => {
    if (!highlightRequest) return;
    const selector = `[data-setting-id="${escapeCssAttrValue(highlightRequest.id)}"]`;
    let cancelled = false;
    let observer: MutationObserver | null = null;
    let retryRafId = 0;
    let waitTimeoutId = 0;
    let clearTimeoutId = 0;
    let appliedEl: HTMLElement | null = null;

    const stopObserving = (): void => {
      if (retryRafId) {
        window.cancelAnimationFrame(retryRafId);
        retryRafId = 0;
      }
      if (waitTimeoutId) {
        window.clearTimeout(waitTimeoutId);
        waitTimeoutId = 0;
      }
      if (observer) {
        observer.disconnect();
        observer = null;
      }
    };

    const locateAndHighlight = (): boolean => {
      if (cancelled) return true;
      const root = contentViewportRef.current ?? document;
      const targetEl = root.querySelector<HTMLElement>(selector);
      if (!targetEl) return false;
      stopObserving();
      if (typeof targetEl.scrollIntoView === "function") {
        targetEl.scrollIntoView({ behavior: "smooth", block: "center" });
      }
      if (!targetEl.hasAttribute("data-highlighted")) {
        targetEl.setAttribute("data-highlighted", "true");
        appliedEl = targetEl;
      }
      clearTimeoutId = window.setTimeout(() => {
        if (!cancelled) onClear();
      }, HIGHLIGHT_VISIBLE_DURATION_MS);
      return true;
    };

    const initialRafId = window.requestAnimationFrame(() => {
      if (locateAndHighlight() || cancelled) return;
      const observeRoot = contentViewportRef.current ?? document.body;
      if (observeRoot && typeof MutationObserver !== "undefined") {
        observer = new MutationObserver(() => {
          if (retryRafId || cancelled) return;
          retryRafId = window.requestAnimationFrame(() => {
            retryRafId = 0;
            locateAndHighlight();
          });
        });
        observer.observe(observeRoot, {
          childList: true,
          subtree: true,
          attributes: true,
          attributeFilter: ["data-setting-id"],
        });
      }
      waitTimeoutId = window.setTimeout(() => {
        stopObserving();
        if (!cancelled) onClear();
      }, HIGHLIGHT_WAIT_TIMEOUT_MS);
    });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(initialRafId);
      stopObserving();
      if (clearTimeoutId) window.clearTimeout(clearTimeoutId);
      if (appliedEl) {
        appliedEl.removeAttribute("data-highlighted");
        appliedEl = null;
      }
    };
  }, [activeSection, contentViewportRef, highlightRequest, onClear]);
}

export function SettingsLayout({
  activeSection, children, mode = "page", track, onSelectSection, onClose, onOpenWorkspaceSettings,
}: SettingsLayoutProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const [filterQuery, setFilterQuery] = useState("");
  const [highlightRequest, setHighlightRequest] = useState<HighlightRequest | null>(null);
  const highlightedSettingId = highlightRequest?.id ?? null;
  const isModal = mode === "modal";
  const resolvedTrack: SettingsTrack = track ?? (isModal ? "personal" : "workspace");
  const contentViewportRef = useRef<HTMLDivElement | null>(null);
  const lastScrollResetKeyRef = useRef("");

  useEffect(() => {
    const nextKey = `${activeSection}:${isModal ? "modal" : "page"}`;
    if (lastScrollResetKeyRef.current === nextKey) return;
    lastScrollResetKeyRef.current = nextKey;
    if (contentViewportRef.current && !highlightedSettingId) contentViewportRef.current.scrollTop = 0;
  }, [activeSection, isModal, highlightedSettingId]);

  const clearHighlight = useCallback(() => setHighlightRequest(null), []);
  useSettingsHighlightEffect({ highlightRequest, activeSection, contentViewportRef, onClear: clearHighlight });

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
      track: resolvedTrack,
      getSectionText: (meta) => `${t(meta.labelKey)} ${t(meta.descriptionKey)}`,
      getItemText: (item) => `${t(item.labelKey)} ${item.descriptionKey ? t(item.descriptionKey) : ""}`,
    }),
    [filterQuery, resolvedTrack, t],
  );

  const handleSelectMatchedItem = useCallback((item: SettingsItemMeta) => {
    setHighlightRequest((prev) => ({ id: item.id, nonce: (prev?.nonce ?? 0) + 1 }));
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
          onFilterChange={setFilterQuery} onOpenWorkspaceSettings={onOpenWorkspaceSettings}
          onSelectMatchedItem={handleSelectMatchedItem} onSelectSection={onSelectSection} searchVm={searchVm}
        />
        <SettingsMobileHeader
          activeSection={activeSection} filteredSections={searchVm.filteredSections} filterQuery={filterQuery}
          isModal={isModal} onClose={onClose} onFilterChange={setFilterQuery}
          onSelectSection={onSelectSection}
        />
        {isModal ? (
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background">
            <div className="hidden h-[var(--inkade-header-h)] shrink-0 items-center justify-between gap-2 border-b border-[var(--inkade-divider)] px-6 md:flex">
              <span className="truncate text-xs font-medium text-muted-foreground">{t(activeMeta.labelKey)}</span>
              {onClose ? (
                <div className="flex items-center gap-1">
                  <Kbd className="text-[10px]">Esc</Kbd>
                  <Button aria-label={t("settings.closeSettingsModalAria")} onClick={onClose} size="icon-xs" variant="ghost"><CloseIcon /></Button>
                </div>
              ) : null}
            </div>
            <ScrollArea className="min-h-0 flex-1" opticalFade scrollFade viewportRef={contentViewportRef}>
              <div className={cn("mx-auto flex w-full max-w-2xl flex-col gap-5 px-6 py-5", MODAL_COMPACT_CLASSES, CARD_HIGHLIGHT_CLASSES)}>{children}</div>
            </ScrollArea>
          </div>
        ) : (
          <div className="min-w-0 flex-1">
            <div className={cn("mx-auto flex w-full max-w-[680px] flex-col gap-6 px-4 py-6 sm:px-6 md:px-8 md:py-8", CARD_HIGHLIGHT_CLASSES)}>{children}</div>
          </div>
        )}
      </div>
    </SettingsHighlightContext.Provider>
  );
}
