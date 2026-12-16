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

export interface WorkspaceZipReceiptView {
  readonly completeness: "complete" | "partial";
  readonly attachmentsCount: number;
  readonly missingAttachmentsCount: number;
  readonly documentCount: number;
}

export interface UseExportWorkspaceZipResult {
  readonly exportZip: () => Promise<void>;
  readonly isExporting: boolean;
  readonly lastReceipt: WorkspaceZipReceiptView | null;
}

/**
 * Exports the active workspace archive as a ZIP download. The receipt is read from the response
 * headers so a partial archive can never be presented as a complete backup.
 */
export function useExportWorkspaceZip(
  options: UseExportWorkspaceZipOptions = {},
): UseExportWorkspaceZipResult {
  const { t } = useInkadeTranslation();
  const client = useInkadeClient();
  const [isExporting, setIsExporting] = useState(false);
  const [lastReceipt, setLastReceipt] = useState<WorkspaceZipReceiptView | null>(null);

  const successMessage = options.successMessage ?? t("nav.exportZipSuccess");
  const errorMessage = options.errorMessage ?? t("nav.exportZipFailed");

  const exportZip = useCallback(async () => {
    setIsExporting(true);
    try {
      const receipt = await client.workspace.exportZip();
      downloadBinaryFile(
        receipt.bytes,
        `inkade-workspace-${formatTimestamp(new Date().toISOString(), { variant: "iso-date" })}.zip`,
        "application/zip",
      );
      setLastReceipt(receipt);
      if (receipt.completeness === "partial") {
        inkadeNotifier.warning(
          t("nav.exportZipPartial", { count: receipt.missingAttachmentsCount }),
          t("nav.exportZipPartialDetail"),
        );
        return;
      }
      inkadeNotifier.success(
        successMessage,
        t("nav.exportZipSuccessDetail", {
          documentCount: receipt.documentCount,
          attachmentCount: receipt.attachmentsCount,
        }),
      );
    } catch (err) {
      inkadeNotifier.error(errorMessage, err);
    } finally {
      setIsExporting(false);
    }
  }, [client, errorMessage, successMessage, t]);

  return { exportZip, isExporting, lastReceipt };
}
