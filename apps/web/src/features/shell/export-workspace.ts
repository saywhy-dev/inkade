import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeClient } from "@inkade/sdk/react";
import { saveBlob } from "@inkade/ui";
import { useCallback, useState } from "react";
import { showErrorToast, showSuccessToast } from "../../lib/undo.ts";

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
      const copy = new Uint8Array(bytes.byteLength);
      copy.set(bytes);
      const blob = new Blob([copy], { type: "application/zip" });
      saveBlob(blob, `inkade-workspace-${new Date().toISOString().slice(0, 10)}.zip`);
      showSuccessToast(successMessage);
    } catch (err) {
      showErrorToast(errorMessage, err);
    } finally {
      setIsExporting(false);
    }
  }, [client, errorMessage, successMessage]);

  return { exportZip, isExporting };
}
