import { useInkadeTranslation } from "@inkade/i18n";
import { inkadeQueryKeys } from "@inkade/sdk";
import { useInkadeClient, useInkadeSpaces } from "@inkade/sdk/react";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  SettingRow,
  SettingsDisclosure,
  SettingsGroup,
  SettingsSectionHeader,
} from "@inkade/ui";
import { FolderMoveIcon } from "@inkade/ui/icons";
import { useQueryClient } from "@tanstack/react-query";
import type React from "react";
import { useCallback, useState } from "react";
import { LocalToRemoteMigrationWizard } from "../../features/desktop/index.ts";
import { inkadeNotifier } from "../../features/shell/notifier.ts";
import { getEffectiveServerBaseUrl } from "../../lib/api.ts";
import { BackupExportRow } from "./BackupExportTab.tsx";
import { BackupImportTab } from "./BackupImportTab.tsx";
import {
  useHighlightedSettingId,
  useSettingsDisclosureAutoExpand,
} from "./settings-search-context.tsx";
import { StorageSettings } from "./StorageSettings.tsx";

const MIGRATION_SETTING_IDS = ["storage-migration"] as const;

export function StorageAndDataSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const highlightedSettingId = useHighlightedSettingId();
  const spacesQuery = useInkadeSpaces();
  const activeSpaces = (spacesQuery.data ?? []).filter((s) => s.archivedAt === null);
  const configuredRemoteUrl = getEffectiveServerBaseUrl();

  const [importDialogOpen, setImportDialogOpen] = useState(false);
  const [migrationOpen, setMigrationOpen] = useState(highlightedSettingId === "storage-migration");
  const expandMigration = useCallback(() => setMigrationOpen(true), []);

  useSettingsDisclosureAutoExpand(MIGRATION_SETTING_IDS, expandMigration);

  return (
    <div className="flex flex-col gap-6">
      <SettingsSectionHeader
        description={t("settings.sectionStorageDataDesc")}
        title={t("settings.sectionStorageDataLabel")}
      />

      <StorageSettings embedded />

      <SettingsGroup
        description={t("settings.sectionBackupDesc")}
        title={t("settings.sectionBackupLabel")}
      >
        <BackupExportRow />
        <SettingRow
          description={t("importHub.sectionDesc")}
          title={t("importHub.sectionTitle")}
        >
          <Button onClick={() => setImportDialogOpen(true)} size="sm" variant="outline">
            <FolderMoveIcon className="size-3.5" />
            <span>{t("settings.openImportDialogBtn")}</span>
          </Button>
        </SettingRow>
      </SettingsGroup>

      <SettingsDisclosure
        description={t("desktop.migrationSubtitle")}
        onOpenChange={setMigrationOpen}
        open={migrationOpen}
        settingId="storage-migration"
        title={t("settings.migrationDisclosureTitle")}
      >
        <div className="p-4 sm:p-5 [&_[data-control-ui=card][data-slot=content]]:p-0 [&_[data-control-ui=card][data-slot=header]]:hidden [&_[data-control-ui=card][data-slot=root]]:rounded-none [&_[data-control-ui=card][data-slot=root]]:border-0 [&_[data-control-ui=card][data-slot=root]]:bg-transparent [&_[data-control-ui=card][data-slot=root]]:shadow-none">
          <LocalToRemoteMigrationWizard
            initialRemoteUrl={/^https?:\/\//i.test(configuredRemoteUrl) ? configuredRemoteUrl : ""}
            localClient={client}
            onCompleted={() => {
              inkadeNotifier.success(t("desktop.migrationCompleteTitle"));
              void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.all });
            }}
          />
        </div>
      </SettingsDisclosure>

      <Dialog onOpenChange={setImportDialogOpen} open={importDialogOpen}>
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("importHub.sectionTitle")}</DialogTitle>
            <DialogDescription>{t("importHub.sectionDesc")}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <BackupImportTab activeSpaces={activeSpaces} embedded />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
