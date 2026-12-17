import { useInkadeTranslation } from "@inkade/i18n";
import React from "react";
import { CreateWorkspaceContent } from "../../src/features/settings/CreateWorkspaceContent.tsx";
import { SettingsSubScreenShell } from "../../src/features/settings/SettingsSubScreenShell.tsx";

export default function SettingsCreateWorkspaceRoute(): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <SettingsSubScreenShell
      testID="settings-create-workspace-screen"
      title={t("dialogs.createWorkspaceTitle")}
      subtitle={t("dialogs.createWorkspaceDesc")}
    >
      <CreateWorkspaceContent />
    </SettingsSubScreenShell>
  );
}
