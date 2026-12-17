import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { AppearanceSettingsContent } from "../../src/features/settings/AppearanceSettingsContent.tsx";
import { SettingsSubScreenShell } from "../../src/features/settings/SettingsSubScreenShell.tsx";

export default function SettingsAppearanceRoute(): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsSubScreenShell
      testID="settings-appearance-screen"
      title={t("mobile.settings.appearanceTheme")}
      subtitle={t("mobile.settings.appearanceSheetSubtitle")}
    >
      <AppearanceSettingsContent />
    </SettingsSubScreenShell>
  );
}
