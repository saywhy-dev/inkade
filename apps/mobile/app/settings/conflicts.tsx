import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { ConflictResolutionContent } from "../../src/features/settings/ConflictResolutionContent.tsx";
import { SettingsSubScreenShell } from "../../src/features/settings/SettingsSubScreenShell.tsx";

export default function SettingsConflictsRoute(): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsSubScreenShell
      testID="settings-conflicts-screen"
      title={t("mobile.settings.conflicts")}
      subtitle={t("sync.conflictDrawerTitle")}
    >
      <ConflictResolutionContent />
    </SettingsSubScreenShell>
  );
}
