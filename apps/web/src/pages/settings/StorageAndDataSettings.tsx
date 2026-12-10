import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient, useInkadeSpaces } from "@inkade/sdk/react";
import { SettingsSectionHeader } from "@inkade/ui";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { LocalToRemoteMigrationWizard } from "../../features/desktop/index.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getEffectiveServerBaseUrl } from "../../lib/api.ts";
import { BackupExportTab } from "./BackupExportTab.tsx";
import { BackupImportTab } from "./BackupImportTab.tsx";
import { StorageSettings } from "./StorageSettings.tsx";

export function StorageAndDataSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const spacesQuery = useInkadeSpaces();
  const activeSpaces = (spacesQuery.data ?? []).filter((s) => s.archivedAt === null);
  const configuredRemoteUrl = getEffectiveServerBaseUrl();

  return (
    <div className="flex flex-col gap-8">
      <SettingsSectionHeader
        description={t("settings.sectionStorageDataDesc")}
        title={t("settings.sectionStorageDataLabel")}
      />

      <StorageSettings embedded />

      <div className="flex flex-col gap-6">
        <BackupExportTab />
        <BackupImportTab activeSpaces={activeSpaces} />
        <LocalToRemoteMigrationWizard
          initialRemoteUrl={/^https?:\/\//i.test(configuredRemoteUrl) ? configuredRemoteUrl : ""}
          localClient={client}
          onCompleted={() => {
            inkadeNotifier.success(t("desktop.migrationCompleteTitle"));
            void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.all });
          }}
        />
      </div>
    </div>
  );
}
