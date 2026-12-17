import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { ReadingTypographySettingsContent } from "../../src/features/settings/ReadingTypographySettingsContent.tsx";
import { SettingsSubScreenShell } from "../../src/features/settings/SettingsSubScreenShell.tsx";

export default function SettingsReadingRoute(): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsSubScreenShell
      testID="settings-reading-screen"
      title={t("mobile.settings.readingTypography")}
      subtitle={t("mobile.settings.readingTypographySheetSubtitle")}
    >
      <ReadingTypographySettingsContent />
    </SettingsSubScreenShell>
  );
}
