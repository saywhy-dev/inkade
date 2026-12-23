import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Input, SegmentedControl, SegmentedControlItem } from "@inkade/ui";
import { ArrowLeftIcon, CloseIcon, ExternalLinkIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import { useRef, useState } from "react";
import { useOverflowFadeX } from "../../lib/use-overflow-fade-x.ts";
import { getSettingsSectionEntry, type SettingsSectionEntry } from "./registry.ts";
import { SETTINGS_NAV_VARIANTS, SettingsNavAction } from "./SettingsNavAction.tsx";
import { SETTINGS_SCOPE_LABEL_KEYS, type SettingsSectionId, type SettingsTranslationKey } from "./types.ts";

const SHORT_MODAL_SECTION_LABEL_KEYS: Partial<Record<SettingsSectionId, SettingsTranslationKey>> = {
  general: "settings.sectionGeneralShort",
  appearance: "settings.sectionAppearanceShort",
  behavior: "settings.sectionBehaviorShort",
  account: "settings.sectionAccountShort",
};

export interface SettingsMobileHeaderProps {
  readonly activeSection: SettingsSectionId;
  readonly filterQuery: string;
  readonly onFilterChange: (next: string) => void;
  readonly filteredSections: readonly SettingsSectionEntry[];
  readonly isModal: boolean;
  readonly onSelectSection?: ((section: SettingsSectionId) => void) | undefined;
  readonly onOpenFullPage?: (() => void) | undefined;
  readonly onClose?: (() => void) | undefined;
  readonly onBack?: (() => void) | undefined;
}

export function SettingsMobileHeader({
  activeSection,
  filterQuery,
  onFilterChange,
  filteredSections,
  isModal,
  onSelectSection,
  onOpenFullPage,
  onClose,
  onBack,
}: SettingsMobileHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navRef = useRef<HTMLElement | null>(null);
  const [directoryExpanded, setDirectoryExpanded] = useState(false);
  useOverflowFadeX(navRef);
  const activeEntry = getSettingsSectionEntry(activeSection);
  const activeScopeLabel = t(SETTINGS_SCOPE_LABEL_KEYS[activeEntry.scope]);

  const useCompactModalTabs =
    isModal &&
    !filterQuery.trim() &&
    filteredSections.length > 0 &&
    filteredSections.every((entry) => Boolean(SHORT_MODAL_SECTION_LABEL_KEYS[entry.id]));

  return (
    <div className="flex shrink-0 flex-col gap-2.5 border-b border-border bg-sidebar/40 px-3 py-2.5 sm:px-4 sm:py-3 md:hidden">
      <div className="flex items-center gap-2">
        {!isModal && onBack ? (
          <Button
            aria-label={t("settings.backToWorkspace")}
            className="size-11 shrink-0"
            data-testid="settings-mobile-exit-back"
            onClick={onBack}
            size="icon"
            title={t("settings.backToWorkspace")}
            type="button"
            variant="ghost"
          >
            <ArrowLeftIcon className="size-4" />
          </Button>
        ) : null}
        <Input
          aria-label={t("settings.filterSectionsPlaceholder")}
          autoComplete="off"
          className="min-w-0 flex-1"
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
          name="settings-filter-mobile"
          onChange={(e) => onFilterChange(e.target.value)}
          placeholder={t("settings.filterSectionsPlaceholder")}
          size="sm"
          startAddon={<SearchIcon />}
          value={filterQuery}
        />
        {isModal && onOpenFullPage ? (
          <Button
            aria-label={t("settings.openFullPage")}
            className="shrink-0"
            onClick={onOpenFullPage}
            size="sm"
            variant="outline"
          >
            <ExternalLinkIcon />
            <span className="hidden sm:inline">{t("settings.openFullPage")}</span>
          </Button>
        ) : null}
        {isModal && onClose ? (
          <Button
            aria-label={t("settings.closeSettingsModalAria")}
            className="shrink-0 [--inkade-touch-expand-block-pad:6px] [--inkade-touch-expand-inline-pad:6px]"
            data-touch-expand="true"
            onClick={onClose}
            size="icon-sm"
            variant="ghost"
          >
            <CloseIcon />
          </Button>
        ) : null}
      </div>

      <nav
        aria-label={t("settings.settingsNavAria")}
        className={
          useCompactModalTabs
            ? "w-full pb-0.5"
            : directoryExpanded
              ? "flex flex-wrap items-center gap-1.5 pb-0.5"
              : "inkade-scroll-fade-x flex items-center gap-1.5 overflow-x-auto pr-6 pb-0.5 scroll-px-4"
        }
        ref={navRef}
      >
        {useCompactModalTabs ? (
          <SegmentedControl className="w-full" size="sm">
            {filteredSections.map((entry) => {
              const shortKey = SHORT_MODAL_SECTION_LABEL_KEYS[entry.id];
              const active = entry.id === activeSection;
              return (
                <SegmentedControlItem
                  aria-current={active ? "page" : undefined}
                  aria-label={t(entry.labelKey)}
                  className="min-w-0 flex-1 justify-center gap-0.5 px-0.5 text-[10px] min-[360px]:px-1 min-[360px]:text-[11px] sm:gap-1 sm:px-1.5 sm:text-xs"
                  key={entry.id}
                  onClick={() => onSelectSection?.(entry.id)}
                  pressed={active}
                  title={`${t(entry.labelKey)} · ${t(SETTINGS_SCOPE_LABEL_KEYS[entry.scope])}`}
                >
                  <entry.Icon className="hidden size-3.5 shrink-0 min-[360px]:block" />
                  <span className="truncate">{shortKey ? t(shortKey) : t(entry.labelKey)}</span>
                </SegmentedControlItem>
              );
            })}
          </SegmentedControl>
        ) : (
          filteredSections.map((entry) => (
            <SettingsNavAction
              active={entry.id === activeSection}
              entry={entry}
              isModal={isModal}
              key={entry.id}
              onSelectSection={(next) => {
                onSelectSection?.(next);
                setDirectoryExpanded(false);
              }}
              variant={SETTINGS_NAV_VARIANTS.byKey.Mobile}
            />
          ))
        )}
      </nav>
      {!useCompactModalTabs ? (
        <div className="flex items-center justify-between gap-2 text-[11px] text-muted-foreground">
          <span>{`${t(activeEntry.labelKey)} · ${activeScopeLabel}`}</span>
          <button
            className="cursor-pointer font-medium text-foreground underline-offset-2 hover:underline"
            data-testid="settings-mobile-directory-toggle"
            onClick={() => setDirectoryExpanded((prev) => !prev)}
            type="button"
          >
            {t("settings.mobileSectionsBtn")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
