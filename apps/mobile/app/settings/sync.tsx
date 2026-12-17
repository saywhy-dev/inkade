import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { SettingsSubScreenShell } from "../../src/features/settings/SettingsSubScreenShell.tsx";
import { SyncHealthContent } from "../../src/features/settings/SyncHealthContent.tsx";

export default function SettingsSyncRoute(): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsSubScreenShell
      testID="settings-sync-health-screen"
      title={t("mobile.settings.syncHealthSheetTitle")}
      subtitle={t("mobile.settings.syncHealthSheetSubtitle")}
    >
      <SyncHealthContent />
    </SettingsSubScreenShell>
  );
}
