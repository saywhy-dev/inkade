import { useInkadeTranslation } from "@inkade/i18n";
import { Button, cn, Input } from "@inkade/ui";
import { CloseIcon, ExternalLinkIcon, SearchIcon } from "@inkade/ui/icons";
import type React from "react";
import type { SettingsSectionEntry } from "./registry.ts";
import { SettingsNavAction } from "./SettingsNavAction.tsx";
import type { SettingsSectionId, SettingsTranslationKey } from "./types.ts";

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
}: SettingsMobileHeaderProps): React.ReactElement {
  const { t } = useInkadeTranslation();

  const useCompactModalTabs =
    isModal &&
    !filterQuery.trim() &&
    filteredSections.length > 0 &&
    filteredSections.every((entry) => Boolean(SHORT_MODAL_SECTION_LABEL_KEYS[entry.id]));

  return (
    <div className="flex shrink-0 flex-col gap-2.5 border-b border-border bg-sidebar/40 px-3 py-2.5 sm:px-4 sm:py-3 md:hidden">
      <div className="flex items-center gap-2">
        <Input
          aria-label={t("settings.filterSectionsPlaceholder")}
          className="flex-1"
          onChange={(e) => onFilterChange(e.target.value)}
          placeholder={t("settings.filterSectionsPlaceholder")}
          size="sm"
          startAddon={<SearchIcon />}
          value={filterQuery}
        />
        {isModal && onOpenFullPage ? (
          <Button onClick={onOpenFullPage} size="sm" variant="outline">
            <ExternalLinkIcon />
            <span>{t("settings.openFullPage")}</span>
          </Button>
        ) : null}
        {isModal && onClose ? (
          <Button aria-label={t("settings.closeSettingsModalAria")} onClick={onClose} size="icon-sm" variant="ghost">
            <CloseIcon />
          </Button>
        ) : null}
      </div>

      <nav
        aria-label={t("settings.settingsNavAria")}
        className={cn(
          "flex items-center pb-0.5",
          useCompactModalTabs
            ? "w-full gap-1"
            : "gap-1.5 overflow-x-auto pr-4 scroll-px-4 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden",
        )}
      >
        {filteredSections.map((entry) => {
          const shortKey = SHORT_MODAL_SECTION_LABEL_KEYS[entry.id];
          if (useCompactModalTabs && shortKey) {
            const active = entry.id === activeSection;
            return (
              <button
                aria-current={active ? "page" : undefined}
                aria-label={t(entry.labelKey)}
                className={cn(
                  "inline-flex min-w-0 flex-1 cursor-pointer items-center justify-center gap-1 rounded-md px-1.5 py-1.5 text-xs font-medium whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--border-focus)]",
                  active
                    ? "bg-accent text-accent-foreground shadow-xs"
                    : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                )}
                key={entry.id}
                onClick={() => onSelectSection?.(entry.id)}
                title={t(entry.labelKey)}
                type="button"
              >
                <entry.Icon className="size-3.5 shrink-0" />
                <span className="truncate">{t(shortKey)}</span>
              </button>
            );
          }
          return (
            <SettingsNavAction
              active={entry.id === activeSection}
              entry={entry}
              isModal={isModal}
              key={entry.id}
              onSelectSection={onSelectSection}
              variant="mobile"
            />
          );
        })}
      </nav>
    </div>
  );
}
