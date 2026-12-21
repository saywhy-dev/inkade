import { INKADE_EXPORT_RECEIPT_HEADERS } from "@inkade/core/pure";

/** Browser-readable receipt for a full-workspace ZIP export (P0-05). */
export interface WorkspaceZipExportReceipt {
  readonly bytes: Uint8Array;
  readonly completeness: "complete" | "partial";
  readonly attachmentsCount: number;
  readonly missingAttachmentsCount: number;
  readonly documentCount: number;
}

const [
  EXPORT_COMPLETENESS_HEADER,
  EXPORT_ATTACHMENTS_HEADER,
  EXPORT_MISSING_HEADER,
  EXPORT_DOCUMENTS_HEADER,
] = INKADE_EXPORT_RECEIPT_HEADERS.values;

function readCount(response: Response, header: string): number {
  const raw = response.headers.get(header);
  if (!raw) return 0;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

/** Reads the export receipt headers so a partial archive can never be shown as a complete backup. */
export function parseWorkspaceZipExportReceipt(
  response: Response,
  bytes: Uint8Array,
): WorkspaceZipExportReceipt {
  return {
    bytes,
    completeness: response.headers.get(EXPORT_COMPLETENESS_HEADER) === "partial" ? "partial" : "complete",
    attachmentsCount: readCount(response, EXPORT_ATTACHMENTS_HEADER),
    missingAttachmentsCount: readCount(response, EXPORT_MISSING_HEADER),
    documentCount: readCount(response, EXPORT_DOCUMENTS_HEADER),
  };
}
