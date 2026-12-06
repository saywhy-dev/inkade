import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Input } from "@inkade/ui";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { MagnifierIcon } from "@solar-icons/react/linear/magnifier";
import { SquareTopDownIcon } from "@solar-icons/react/linear/square-top-down";
import type React from "react";
import type { SettingsSectionEntry } from "./registry.ts";
import { SettingsNavAction } from "./SettingsNavAction.tsx";
import type { SettingsSectionId } from "./types.ts";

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

  return (
    <div className="flex shrink-0 flex-col gap-2.5 border-b border-border bg-sidebar/40 px-4 py-3 md:hidden">
      <div className="flex items-center gap-2">
        <Input
          aria-label={t("settings.filterSectionsPlaceholder")}
          className="flex-1"
          onChange={(e) => onFilterChange(e.target.value)}
          placeholder={t("settings.filterSectionsPlaceholder")}
          size="sm"
          startAddon={<MagnifierIcon />}
          value={filterQuery}
        />
        {isModal && onOpenFullPage ? (
          <Button onClick={onOpenFullPage} size="sm" variant="outline">
            <SquareTopDownIcon />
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
        className="flex items-center gap-1.5 overflow-x-auto pb-0.5 pr-6 [mask-image:linear-gradient(to_right,black_calc(100%-24px),transparent)] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
      >
        {filteredSections.map((entry) => (
          <SettingsNavAction
            active={entry.id === activeSection}
            entry={entry}
            isModal={isModal}
            key={entry.id}
            onSelectSection={onSelectSection}
            variant="mobile"
          />
        ))}
      </nav>
    </div>
  );
}
