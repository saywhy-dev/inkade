import { useInkadeTranslation } from "@inkade/i18n";
import { SettingsGroup, SettingsSectionHeader } from "@inkade/ui";
import type React from "react";
import { SidebarCustomizePanel } from "../../components/workspace-sidebar/SidebarCustomizePopover.tsx";
import { useUserPreferences } from "../../features/shell/preferences-store.ts";
import { DescriptorSettingRows } from "./DescriptorSettingRows.tsx";

export function PersonalBehaviorSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { preferences, updatePreferences } = useUserPreferences();

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionBehaviorDesc")}
        title={t("settings.sectionBehaviorLabel")}
      />

      <SettingsGroup title={t("settings.motionGroupTitle")}>
        <DescriptorSettingRows group="shortcuts-behavior" />
      </SettingsGroup>

      <SettingsGroup title={t("nav.customizeSidebarTitle")}>
        <div className="px-4 py-3.5 sm:px-5">
          <SidebarCustomizePanel
            onUpdatePreferences={updatePreferences}
            sidebarPrefs={preferences.sidebar}
          />
        </div>
      </SettingsGroup>
    </div>
  );
}
