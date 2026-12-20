import type {
  ImportCompleteness,
  ImportManifestDiagnostic,
  ImportManifestDiagnosticCode,
  InkadeErrorCategory,
  WorkspaceAttachmentRestoreReport,
} from "@inkade/core";

/**
 * Exhaustive mapping from import manifest diagnostic codes to core `InkadeErrorCategory` values.
 */
export const IMPORT_DIAGNOSTIC_ERROR_CATEGORY: Readonly<
  Record<ImportManifestDiagnosticCode, InkadeErrorCategory>
> = {
  malformed_manifest: "permanent",
  unsupported_version: "protocol",
  invalid_entry: "permanent",
  missing_file: "not_found",
  hash_mismatch: "conflict",
  byte_size_mismatch: "permanent",
  missing_document: "not_found",
  missing_outline_node: "not_found",
  missing_attachment: "not_found",
  missing_parent_space: "not_found",
  denied_link: "auth",
  export_partial: "permanent",
  export_warning: "permanent",
};

export function resolveImportDiagnosticCategory(
  code: ImportManifestDiagnosticCode,
): InkadeErrorCategory {
  return IMPORT_DIAGNOSTIC_ERROR_CATEGORY[code];
}

export function recordImportDiagnostic(
  diagnostics: ImportManifestDiagnostic[],
  warnings: string[],
  diagnostic: ImportManifestDiagnostic,
): void {
  diagnostics.push(diagnostic);
  warnings.push(diagnostic.message);
}

export function resolveImportCompleteness(
  diagnostics: readonly ImportManifestDiagnostic[],
  attachmentRestore: WorkspaceAttachmentRestoreReport | null | undefined,
): ImportCompleteness {
  if (attachmentRestore?.completeness === "partial") return "partial";
  if (diagnostics.some((entry) => entry.severity === "error")) return "partial";
  return "complete";
}
