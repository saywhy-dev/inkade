import { invalidateAllWorkspaceCaches } from "../../lib/query-invalidation.ts";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { useInkadeSpaces, useSessionCapabilities } from "@inkade/client-runtime";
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
import { BackupImportContent } from "./BackupImportTab.tsx";
import {
  useHighlightedSettingId,
  useSettingsDisclosureAutoExpand,
} from "./settings-search-context.tsx";
import { SettingsPanelStateShell, SettingsReadOnlyNotice } from "./SettingsPanelStateShell.tsx";
import { SettingsGroupSkeleton } from "./SettingsSkeletons.tsx";
import { StorageOverviewSections } from "./StorageSettings.tsx";

const MIGRATION_SETTING_IDS = ["storage-migration"] as const;

export function StorageAndDataSettings(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const queryClient = useQueryClient();
  const capabilities = useSessionCapabilities();
  const canImportData = capabilities.isUnrestrictedAdmin;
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

      <section className="flex flex-col gap-3" data-testid="storage-zone-usage">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("settings.storageZoneUsageTitle")}
        </h2>
        <StorageOverviewSections />
      </section>

      <section className="flex flex-col gap-3" data-testid="storage-zone-backup">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("settings.storageZoneBackupTitle")}
        </h2>
        <SettingsGroup
          description={t("settings.sectionBackupDesc")}
          title={t("settings.sectionBackupLabel")}
        >
          {!canImportData ? (
            <SettingsReadOnlyNotice
              message={t("settings.panelAdminRequiredHint")}
              testId="storage-import-readonly-hint"
            />
          ) : null}
          <BackupExportRow />
        </SettingsGroup>
      </section>

      <section className="flex flex-col gap-3" data-testid="storage-zone-import">
        <h2 className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
          {t("settings.storageZoneImportTitle")}
        </h2>
        <SettingsGroup
          description={t("importHub.sectionDesc")}
          title={t("importHub.sectionTitle")}
        >
          <SettingsPanelStateShell
            error={spacesQuery.error}
            errorTestId="storage-import-error"
            isError={spacesQuery.isError}
            isPending={spacesQuery.isPending}
            onRetry={() => {
              void spacesQuery.refetch();
            }}
            skeleton={<SettingsGroupSkeleton rows={1} variant="account" />}
          >
            <SettingRow
              description={t("importHub.sectionDesc")}
              title={t("importHub.sectionTitle")}
            >
              <Button
                disabled={!canImportData}
                onClick={() => setImportDialogOpen(true)}
                size="sm"
                variant="outline"
              >
                <FolderMoveIcon className="size-3.5" />
                <span>{t("settings.openImportDialogBtn")}</span>
              </Button>
            </SettingRow>
          </SettingsPanelStateShell>
        </SettingsGroup>

        <SettingsDisclosure
          description={t("desktop.migrationSubtitle")}
          onOpenChange={setMigrationOpen}
          open={migrationOpen}
          settingId="storage-migration"
          title={t("settings.migrationDisclosureTitle")}
        >
          {canImportData ? (
            <LocalToRemoteMigrationWizard
              bare
              initialRemoteUrl={/^https?:\/\//i.test(configuredRemoteUrl) ? configuredRemoteUrl : ""}
              localClient={client}
              onCompleted={() => {
                inkadeNotifier.success(t("desktop.migrationCompleteTitle"));
                void invalidateAllWorkspaceCaches(queryClient, { inkadeOnly: true });
              }}
            />
          ) : (
            <div className="px-4 py-3 sm:px-5">
              <SettingsReadOnlyNotice
                message={t("settings.panelAdminRequiredHint")}
                testId="storage-migration-readonly-hint"
              />
            </div>
          )}
        </SettingsDisclosure>
      </section>

      <Dialog onOpenChange={setImportDialogOpen} open={importDialogOpen}>
        <DialogPopup className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t("importHub.sectionTitle")}</DialogTitle>
            <DialogDescription>{t("importHub.sectionDesc")}</DialogDescription>
          </DialogHeader>
          <DialogPanel>
            <BackupImportContent activeSpaces={activeSpaces} />
          </DialogPanel>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
