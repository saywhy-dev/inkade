/**
 * Canonical contract for Inkade's full-workspace ZIP attachment inventory (P0-05).
 *
 * Batch 2 (P1-09 mirror manifest) should reuse this shape instead of inventing a second inventory:
 * `entryPath` is the ZIP-relative binary path, `bindings` carries every owning document/source,
 * and `completeness` is never `"complete"` while an authorized attachment failed to be packaged.
 */

export const INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH = "_inkade/attachments.json";

export const INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION = 1 as const;

/** HTTP receipt headers a browser client is allowed to read for an export response. */
export const INKADE_EXPORT_RECEIPT_HEADERS = [
  "X-Inkade-Export-Completeness",
  "X-Inkade-Export-Attachments-Count",
  "X-Inkade-Export-Missing-Attachments-Count",
  "X-Inkade-Export-Documents-Count",
] as const;

export type WorkspaceAttachmentSource = "entity_attachment" | "markdown_ref" | "document_asset";

export type WorkspaceAttachmentMissingReason =
  | "missing_file"
  | "hash_mismatch"
  | "read_error";

export interface WorkspaceAttachmentBinding {
  /** ZIP-relative Markdown entry that owns (or references) this attachment. */
  readonly documentPath: string;
  /** Original workspace document id, provided for audit/lineage only; restore maps by path. */
  readonly documentId: string;
  readonly source: WorkspaceAttachmentSource;
  readonly role?: string | undefined;
  readonly assetKind?: string | undefined;
}

export interface WorkspaceAttachmentEntry {
  readonly attachmentId: string;
  readonly entryPath: string;
  /** Original filename, kept verbatim even when the ZIP path was sanitized. */
  readonly filename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly bindings: readonly WorkspaceAttachmentBinding[];
}

export interface WorkspaceMissingAttachment {
  readonly attachmentId: string;
  readonly reason: WorkspaceAttachmentMissingReason;
}

export interface WorkspaceAttachmentManifest {
  readonly version: typeof INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION;
  readonly completeness: "complete" | "partial";
  readonly attachments: readonly WorkspaceAttachmentEntry[];
  /** Authorized attachments only. Out-of-scope references are silently skipped and never listed. */
  readonly missingAttachments: readonly WorkspaceMissingAttachment[];
}

/** Per-attachment restore result surfaced by `ImportCommitResult` and import warnings. */
export interface WorkspaceAttachmentRestoreReport {
  readonly completeness: "complete" | "partial";
  readonly restoredCount: number;
  readonly missingAttachments: readonly WorkspaceMissingAttachment[];
}
