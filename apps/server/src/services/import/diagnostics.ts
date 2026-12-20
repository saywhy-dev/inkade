import type {
  ImportCompleteness,
  ImportManifestDiagnostic,
  WorkspaceAttachmentRestoreReport,
} from "@inkade/core";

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
