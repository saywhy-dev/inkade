import { useInkadeTranslation } from "@inkade/i18n";
import { Dialog, DialogDescription, DialogPopup, DialogTitle } from "@inkade/ui";
import { useNavigate } from "@tanstack/react-router";
import type React from "react";
import { lazy, Suspense, useState } from "react";
import { DEFAULT_SETTINGS_SECTION, type SettingsSectionId } from "../pages/settings/types.ts";

const LazySettingsModalBody = lazy(() =>
  import("../pages/SettingsPage.tsx").then((mod) => ({
    default: function SettingsModalBody({
      activeSection,
      onClose,
      onOpenFullPage,
      onSelectSection,
    }: {
      readonly activeSection: SettingsSectionId;
      readonly onClose: () => void;
      readonly onOpenFullPage: () => void;
      readonly onSelectSection: (nextSection: SettingsSectionId) => void;
    }) {
      return (
        <mod.SettingsLayoutAdapter
          activeSection={activeSection}
          onClose={onClose}
          onOpenFullPage={onOpenFullPage}
          onSelectSection={onSelectSection}
        />
      );
    },
  })),
);

export interface SettingsModalProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly initialSection?: SettingsSectionId | undefined;
}

export function SettingsModal({
  open,
  onOpenChange,
  initialSection = DEFAULT_SETTINGS_SECTION,
}: SettingsModalProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const navigate = useNavigate();
  const [selectedSection, setSelectedSection] = useState<SettingsSectionId | null>(null);
  if (!open && selectedSection !== null) {
    setSelectedSection(null);
  }
  const activeSection = selectedSection ?? initialSection;

  const handleOpenChange = (nextOpen: boolean): void => {
    if (!nextOpen) {
      setSelectedSection(null);
    }
    onOpenChange(nextOpen);
  };

  const handleOpenFullPage = (): void => {
    handleOpenChange(false);
    void navigate({
      to: "/settings/$section",
      params: { section: activeSection },
    });
  };

  return (
    <Dialog onOpenChange={handleOpenChange} open={open}>
      <DialogPopup
        className="top-1/2 -translate-y-1/2 h-[min(764px,calc(100dvh-48px))] max-h-[calc(100dvh-48px)] max-w-[1080px] overflow-hidden p-0 sm:max-w-[1080px] max-sm:top-auto max-sm:bottom-0 max-sm:translate-y-0 max-sm:h-[calc(100dvh-24px)] max-sm:max-h-[calc(100dvh-24px)]"
        showCloseButton={false}
      >
        <DialogTitle className="sr-only">{t("common.settings")}</DialogTitle>
        <DialogDescription className="sr-only">
          {t("settings.sectionAppearanceDesc")}
        </DialogDescription>
        {open ? (
          <Suspense fallback={null}>
            <LazySettingsModalBody
              activeSection={activeSection}
              onClose={() => handleOpenChange(false)}
              onOpenFullPage={handleOpenFullPage}
              onSelectSection={setSelectedSection}
            />
          </Suspense>
        ) : null}
      </DialogPopup>
    </Dialog>
  );
}
