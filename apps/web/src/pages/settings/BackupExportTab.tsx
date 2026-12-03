import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { Button } from "@inkade/ui";
import { DownloadIcon } from "@solar-icons/react/linear/download";
import type React from "react";
import { useState } from "react";
import { showErrorToast, showSuccessToast } from "../../lib/undo.ts";
import { SettingRow, SettingsGroup } from "./SettingRow.tsx";

export function BackupExportTab(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const [exportingZip, setExportingZip] = useState(false);

  const handleExportZip = async (): Promise<void> => {
    setExportingZip(true);
    try {
      const bytes = await client.workspace.exportZip();
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: "application/zip" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `inkade-workspace-${new Date().toISOString().slice(0, 10)}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      showSuccessToast(t("settings.exportZipSuccess"));
    } catch (err) {
      showErrorToast(t("settings.exportZipFailed"), err);
    } finally {
      setExportingZip(false);
    }
  };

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
