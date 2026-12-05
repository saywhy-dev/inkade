import { useInkadeTranslation } from "@inkade/i18n";
import { Button, SettingRow, SettingsGroup } from "@inkade/ui";
import { DownloadIcon } from "@solar-icons/react/linear/download";
import type React from "react";
import { useExportWorkspaceZip } from "../../features/shell/export-workspace.ts";
import { useHighlightedSettingId } from "./settings-search-context.tsx";

export function BackupExportTab(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const { exportZip: handleExportZip, isExporting: exportingZip } = useExportWorkspaceZip({
    successMessage: t("settings.exportZipSuccess"),
    errorMessage: t("settings.exportZipFailed"),
  });

  return (
    <SettingsGroup>
      <SettingRow
        description={t("settings.exportZipRowDesc")}
        highlighted={highlightedSettingId === "export-zip"}
        settingId="export-zip"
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
