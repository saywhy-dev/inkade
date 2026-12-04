import { useInkadeTranslation } from "@inkade/i18n";
import { Button } from "@inkade/ui";
import { DownloadIcon } from "@solar-icons/react/linear/download";
import type React from "react";
import { useExportWorkspaceZip } from "../../features/shell/export-workspace.ts";
import { SettingRow, SettingsGroup } from "./SettingRow.tsx";

export function BackupExportTab(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { exportZip: handleExportZip, isExporting: exportingZip } = useExportWorkspaceZip({
    successMessage: t("settings.exportZipSuccess"),
    errorMessage: t("settings.exportZipFailed"),
  });

  return (
    <SettingsGroup>
      <SettingRow
        description={t("settings.exportZipRowDesc")}
        title={t("settings.exportZipRowTitle")}
      >
        <Button
          loading={exportingZip}
          onClick={() => void handleExportZip()}
          size="sm"
        >
          <DownloadIcon />
          {t("settings.exportZip")}
        </Button>
      </SettingRow>
    </SettingsGroup>
  );
}
