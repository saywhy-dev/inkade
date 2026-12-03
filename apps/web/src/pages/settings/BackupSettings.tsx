import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeSpaces } from "@inkade/sdk/react";
import type React from "react";
import { BackupExportTab } from "./BackupExportTab.tsx";
import { BackupImportTab } from "./BackupImportTab.tsx";
import { BackupIngestTab } from "./BackupIngestTab.tsx";
import { SettingsSectionHeader } from "./SettingRow.tsx";

export function BackupSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const spacesQuery = useInkadeSpaces();
  const activeSpaces = (spacesQuery.data ?? []).filter((s) => s.archivedAt === null);

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.backupDesc")}
        title={t("settings.backupTitle")}
      />
      <BackupExportTab />
      <BackupImportTab activeSpaces={activeSpaces} />
      <BackupIngestTab activeSpaces={activeSpaces} />
    </div>
  );
}
