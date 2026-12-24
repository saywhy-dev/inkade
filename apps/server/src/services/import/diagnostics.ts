import type {
  ImportCompleteness,
  ImportManifestDiagnostic,
  ImportManifestDiagnosticCode,
  InkadeErrorCategory,
  WorkspaceAttachmentRestoreReport,
} from "@inkade/core";
import { INKADE_ERROR_CATEGORIES } from "@inkade/core";

/**
 * Exhaustive mapping from import manifest diagnostic codes to core `InkadeErrorCategory` values.
 */
export const IMPORT_DIAGNOSTIC_ERROR_CATEGORY: Readonly<
  Record<ImportManifestDiagnosticCode, InkadeErrorCategory>
> = {
  malformed_manifest: INKADE_ERROR_CATEGORIES.byKey.Permanent,
  unsupported_version: INKADE_ERROR_CATEGORIES.byKey.Protocol,
  invalid_entry: INKADE_ERROR_CATEGORIES.byKey.Permanent,
  missing_file: INKADE_ERROR_CATEGORIES.byKey.NotFound,
  hash_mismatch: INKADE_ERROR_CATEGORIES.byKey.Conflict,
  byte_size_mismatch: INKADE_ERROR_CATEGORIES.byKey.Permanent,
  missing_document: INKADE_ERROR_CATEGORIES.byKey.NotFound,
  missing_outline_node: INKADE_ERROR_CATEGORIES.byKey.NotFound,
  missing_attachment: INKADE_ERROR_CATEGORIES.byKey.NotFound,
  missing_parent_space: INKADE_ERROR_CATEGORIES.byKey.NotFound,
  denied_link: INKADE_ERROR_CATEGORIES.byKey.Auth,
  conflict_resolved: INKADE_ERROR_CATEGORIES.byKey.Conflict,
  missing_manifest: INKADE_ERROR_CATEGORIES.byKey.NotFound,
  export_partial: INKADE_ERROR_CATEGORIES.byKey.Permanent,
  export_warning: INKADE_ERROR_CATEGORIES.byKey.Permanent,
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
