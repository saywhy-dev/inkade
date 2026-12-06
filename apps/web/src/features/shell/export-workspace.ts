import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { useCallback, useState } from "react";
import { downloadBinaryFile } from "../../lib/download.ts";
import { formatTimestamp } from "./dates.ts";
import { inkadeNotifier } from "./notifier.ts";

export interface UseExportWorkspaceZipOptions {
  readonly successMessage?: string | undefined;
  readonly errorMessage?: string | undefined;
}

export interface UseExportWorkspaceZipResult {
  readonly exportZip: () => Promise<void>;
  readonly isExporting: boolean;
}

/**
 * Exports the active workspace archive as a ZIP download with shared toast feedback.
 */
export function useExportWorkspaceZip(
  options: UseExportWorkspaceZipOptions = {},
): UseExportWorkspaceZipResult {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const [isExporting, setIsExporting] = useState(false);

  const successMessage = options.successMessage ?? t("nav.exportZipSuccess");
  const errorMessage = options.errorMessage ?? t("nav.exportZipFailed");

  const exportZip = useCallback(async () => {
    setIsExporting(true);
    try {
      const bytes = await client.workspace.exportZip();
      downloadBinaryFile(
        bytes,
        `inkade-workspace-${formatTimestamp(new Date().toISOString(), { variant: "iso-date" })}.zip`,
        "application/zip",
      );
      inkadeNotifier.success(successMessage);
    } catch (err) {
      inkadeNotifier.error(errorMessage, err);
    } finally {
      setIsExporting(false);
    }
  }, [client, errorMessage, successMessage]);

  return { exportZip, isExporting };
}
