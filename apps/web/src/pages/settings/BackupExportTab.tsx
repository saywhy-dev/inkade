import { useInkadeTranslation } from "@inkade/i18n";
import { Button, InlineCallout, SettingRow } from "@inkade/ui";
import { DownloadIcon } from "@inkade/ui/icons";
import type React from "react";
import { useExportWorkspaceZip } from "../../features/shell/export-workspace.ts";
import { useHighlightedSettingId, useSettingsSearchRegistry } from "./settings-search-context.tsx";

export function BackupExportRow(): React.ReactElement {
  const { t } = useInkadeTranslation();
  const highlightedSettingId = useHighlightedSettingId();
  const registry = useSettingsSearchRegistry();
  const {
    exportZip: handleExportZip,
    isExporting: exportingZip,
    lastReceipt,
  } = useExportWorkspaceZip({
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
      <div className="flex flex-col gap-2 px-4 pb-3 sm:px-5">
        {lastReceipt?.completeness === "partial" && lastReceipt.missingAttachmentsCount > 0 ? (
          <InlineCallout role="alert" tone="warning">
            {t("settings.exportZipPartialBanner", {
              count: lastReceipt.missingAttachmentsCount,
            })}
          </InlineCallout>
        ) : null}
        {lastReceipt?.completeness === "partial" && lastReceipt.missingAttachmentsCount === 0 ? (
          <InlineCallout role="alert" tone="warning">
            {t("settings.exportZipRestrictedBanner")}
          </InlineCallout>
        ) : null}
        {lastReceipt?.completeness === "complete" ? (
          <p className="text-xs text-muted-foreground">
            {t("settings.exportZipSuccessBanner", {
              documentCount: lastReceipt.documentCount,
              attachmentCount: lastReceipt.attachmentsCount,
            })}
          </p>
        ) : null}
        <p className="text-xs text-muted-foreground">
          {t("settings.exportZipScopeDistinctionNote")}
        </p>
      </div>
    </div>
  );
}
