import { useInkadeTranslation } from "@inkade/i18n";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "@inkade/ui";
import { useNavigate, useRouter } from "@tanstack/react-router";
import type React from "react";
import { useState } from "react";
import {
  type AppHistoryRouter,
  getAppHistoryService,
} from "../features/shell/app-history.ts";
import { SettingsLayoutAdapter } from "../pages/SettingsPage.tsx";
import {
  DEFAULT_PERSONAL_SECTION,
  DEFAULT_WORKSPACE_SECTION,
  isPersonalSettingsSection,
  type SettingsSectionId,
} from "../pages/settings/types.ts";

export interface SettingsModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialSection?: SettingsSectionId | undefined;
}

/**
 * Track A — Personal Preferences Modal (`⌘,`):
 * Houses strictly personal preferences (General / Appearance / Behavior / Account), with a clean
 * link to full-page Workspace Settings and zero hybrid "open full page" overlap.
 */
export function SettingsModal({
  open,
  onOpenChange,
  initialSection = DEFAULT_PERSONAL_SECTION,
}: SettingsModalProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const router = useRouter({ warn: false }) as AppHistoryRouter | undefined;
  const navigate = useNavigate();
  const [selectedSection, setSelectedSection] = useState<SettingsSectionId | null>(null);
  if (!open && selectedSection !== null) {
    setSelectedSection(null);
  }
  const normalizedInitial = isPersonalSettingsSection(initialSection)
    ? initialSection
    : DEFAULT_PERSONAL_SECTION;
  const activeSection = selectedSection ?? normalizedInitial;

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      setSelectedSection(null);
    }
    onOpenChange(nextOpen);
  };

  const openFullSettingsPage = (targetSection: SettingsSectionId): void => {
    const loc = router?.state.location;
    if (loc) {
      const searchStr = typeof loc.searchStr === "string" ? loc.searchStr : "";
      getAppHistoryService(router)?.recordSettingsReturnTarget(
        `${loc.pathname ?? ""}${searchStr}`,
      );
    }
    handleOpenChange(false);
    void navigate({
      to: "/settings/$section",
      params: { section: targetSection },
    });
  };

  const handleOpenFullPage = (): void => {
    openFullSettingsPage(activeSection);
  };

  const handleOpenWorkspaceSettings = (): void => {
    openFullSettingsPage(DEFAULT_WORKSPACE_SECTION);
  };

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogPopup
        className="top-1/2 -translate-y-1/2 h-[min(600px,calc(100dvh-48px))] max-h-[calc(100dvh-48px)] max-w-[min(780px,calc(100vw-24px))] overflow-hidden p-0 sm:max-w-[min(780px,calc(100vw-24px))] max-sm:top-auto max-sm:bottom-0 max-sm:translate-y-0 max-sm:h-[calc(100dvh-24px)] max-sm:max-h-[calc(100dvh-24px)]"
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{t("settings.preferencesModalTitle")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("settings.sectionGeneralDesc")}
        </DialogDescription>
        {open ? (
          <SettingsLayoutAdapter
            activeSection={activeSection}
            onClose={() => handleOpenChange(false)}
            onOpenFullPage={handleOpenFullPage}
            onOpenWorkspaceSettings={handleOpenWorkspaceSettings}
            onSelectSection={setSelectedSection}
          />
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
