import { useInkadeTranslation } from "@inkade/i18n";
import { Button, SettingRow, SettingsGroup } from "@inkade/ui";
import { DownloadIcon } from "@inkade/ui/icons";
import type React from "react";
import { useExportWorkspaceZip } from "../../features/shell/export-workspace.ts";
import { useHighlightedSettingId, useSettingsSearchRegistry } from "./settings-search-context.tsx";

export function BackupExportRow(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const { exportZip: handleExportZip, isExporting: exportingZip } = useExportWorkspaceZip({
    successMessage: t("settings.exportZipSuccess"),
    errorMessage: t("settings.exportZipFailed"),
  });

  return (
    <div ref={(el) => registry?.registerSettingAnchor("export-zip", el)}>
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
    </div>
  );
}

export function BackupExportTab(): React.ReactElement {
  return (
    <SettingsGroup>
      <BackupExportRow />
    </SettingsGroup>
  );
}
