import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { SettingsSubScreenShell } from "../../src/features/settings/SettingsSubScreenShell.tsx";
import { WorkspaceSwitcherContent } from "../../src/features/settings/WorkspaceSwitcherContent.tsx";

export default function SettingsWorkspaceRoute(): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsSubScreenShell
      testID="settings-workspace-screen"
      title={t("nav.switchWorkspaceGroup")}
    >
      <WorkspaceSwitcherContent />
    </SettingsSubScreenShell>
  );
}
