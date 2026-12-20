import { createHash } from "node:crypto";
import {
  INKADE_STANDALONE_BLOB_PATH_PREFIX,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
  InkadeError,
  isPlainRecord,
  workspaceStandaloneObjectManifestSchema,
  type ImportCommitInput,
  type ImportManifestDiagnostic,
  type WorkspaceStandaloneObjectManifest,
} from "@inkade/core";
import { recordImportDiagnostic } from "./diagnostics.ts";
import { collectPayloadEntries } from "./payload.ts";
import type { ZipEntryFile } from "./types.ts";

const FORBIDDEN_DATA_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);
const MAX_DATA_DEPTH = 64;

/** Document parsers must never treat standalone object bytes as Markdown attachments. */
export function isStandaloneBlobEntry(path: string): boolean {
  return path.startsWith(INKADE_STANDALONE_BLOB_PATH_PREFIX);
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function assertNoPrototypePollution(value: unknown, location: string, depth = 1): void {
  if (depth > MAX_DATA_DEPTH) {
    throw new InkadeError("VALIDATION_ERROR", `${location} exceeds object data depth ${MAX_DATA_DEPTH}`);
  }
  if (Array.isArray(value)) {
    for (const item of value) assertNoPrototypePollution(item, location, depth + 1);
    return;
  }
  if (!isPlainRecord(value)) return;
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_DATA_KEYS.has(key)) {
      throw new InkadeError("VALIDATION_ERROR", `${location} contains prototype-pollution key "${key}"`);
    }
    assertNoPrototypePollution(item, location, depth + 1);
  }
}

interface StandaloneArchiveInspection {
  readonly manifest: WorkspaceStandaloneObjectManifest | null;
  readonly bytesByArchivePath: Map<string, Uint8Array>;
  readonly diagnostics: ImportManifestDiagnostic[];
  readonly warnings: string[];
}

function recordObjectInspectionDiagnostics(
  object: WorkspaceStandaloneObjectManifest["objects"][number],
  declaredTypes: ReadonlySet<string>,
  byPath: ReadonlyMap<string, Uint8Array>,
  bytesByArchivePath: Map<string, Uint8Array>,
  diagnostics: ImportManifestDiagnostic[],
  warnings: string[],
): void {
  try {
    assertNoPrototypePollution(object.data, `Object "${object.objectId}" data`);
  } catch (err) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
      severity: "error",
      code: "invalid_entry",
      itemId: object.objectId,
      message: messageOf(err),
    });
  }
  if (!declaredTypes.has(object.typeId)) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
      severity: "error",
      code: "invalid_entry",
      itemId: object.objectId,
      message: `Object "${object.objectId}" references undeclared type "${object.typeId}".`,
    });
  }
  const coverDeclared =
    object.coverBlobId === null ||
    object.files.some((file) => file.blobId === object.coverBlobId);
  if (!coverDeclared) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
      severity: "error",
      code: "invalid_entry",
      itemId: object.objectId,
      message: `Object "${object.objectId}" declares a cover blob with no packaged bytes.`,
    });
  }
  for (const file of object.files) {
    const bytes = byPath.get(file.archivePath);
    if (!bytes) {
      recordImportDiagnostic(diagnostics, warnings, {
        manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
        severity: "error",
        code: "missing_file",
        entryPath: file.archivePath,
        itemId: file.blobId,
        message: `Missing declared bytes for blob "${file.blobId}" at "${file.archivePath}".`,
      });
      continue;
    }
    if (bytes.byteLength !== file.byteSize) {
      recordImportDiagnostic(diagnostics, warnings, {
        manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
        severity: "error",
        code: "byte_size_mismatch",
        entryPath: file.archivePath,
        itemId: file.blobId,
        message: `Byte-size mismatch for blob "${file.blobId}": expected ${file.byteSize}, got ${bytes.byteLength}.`,
      });
      continue;
    }
    const actualSha256 = createHash("sha256").update(bytes).digest("hex");
    if (actualSha256 !== file.sha256) {
      recordImportDiagnostic(diagnostics, warnings, {
        manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
        severity: "error",
        code: "hash_mismatch",
        entryPath: file.archivePath,
        itemId: file.blobId,
        message: `SHA-256 mismatch for blob "${file.blobId}" at "${file.archivePath}".`,
      });
      continue;
    }
    bytesByArchivePath.set(file.archivePath, bytes);
  }
}

/**
 * Single shared parser and validator for `_inkade/objects.json` consumed by both preview
 * diagnostics and fail-closed commit validation.
 */
function inspectStandaloneArchiveEntries(
  entries: readonly ZipEntryFile[],
): StandaloneArchiveInspection {
  const diagnostics: ImportManifestDiagnostic[] = [];
  const warnings: string[] = [];
  const bytesByArchivePath = new Map<string, Uint8Array>();
  const manifestBytes = entries.find(
    (entry) => entry.path === INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
  )?.bytes;
  if (!manifestBytes) {
    return { manifest: null, bytesByArchivePath, diagnostics, warnings };
  }

  let raw: unknown;
  try {
    raw = JSON.parse(new TextDecoder().decode(manifestBytes));
  } catch (err) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: `Malformed standalone object manifest: ${messageOf(err)}`,
    });
    return { manifest: null, bytesByArchivePath, diagnostics, warnings };
  }

  if (isPlainRecord(raw) && typeof raw.version === "number" && raw.version !== 1) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
      severity: "error",
      code: "unsupported_version",
      message: `Standalone object manifest version ${raw.version} is not supported.`,
    });
    return { manifest: null, bytesByArchivePath, diagnostics, warnings };
  }

  const parsed = workspaceStandaloneObjectManifestSchema.safeParse(raw);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: `Invalid standalone object manifest: ${first ? `${first.path.join(".")} ${first.message}` : "unknown schema violation"}`,
    });
    return { manifest: null, bytesByArchivePath, diagnostics, warnings };
  }

  const manifest = parsed.data;
  if (manifest.completeness === "partial" || manifest.missingFiles.length > 0) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
      severity: "error",
      code: "export_partial",
      message: `Standalone object export was incomplete (${manifest.missingFiles.length} missing file(s)).`,
    });
    for (const missing of manifest.missingFiles) {
      recordImportDiagnostic(diagnostics, warnings, {
        manifestPath: INKADE_WORKSPACE_OBJECTS_MANIFEST_PATH,
        severity: "error",
        code: "missing_file",
        itemId: missing.blobId,
        message: `Exported object "${missing.objectId}" is missing blob "${missing.blobId}" (${missing.reason}).`,
      });
    }
  }

  const declaredTypes = new Set(manifest.objectTypes.map((type) => type.typeId));
  const byPath = new Map(entries.map((entry) => [entry.path, entry.bytes]));
  for (const object of manifest.objects) {
    recordObjectInspectionDiagnostics(
      object,
      declaredTypes,
      byPath,
      bytesByArchivePath,
      diagnostics,
      warnings,
    );
  }
  return { manifest, bytesByArchivePath, diagnostics, warnings };
}

export interface ValidatedStandaloneArchive {
  readonly manifest: WorkspaceStandaloneObjectManifest;
  readonly bytesByArchivePath: ReadonlyMap<string, Uint8Array>;
}

/**
 * Fail-closed gate: every declared object byte is present and hash-verified BEFORE any import
 * write. A missing/corrupt manifest or archive rejects the whole import, never a partial-success
 * report.
 */
export function validateStandaloneObjectArchive(
  input: ImportCommitInput,
  preExtractedEntries?: readonly ZipEntryFile[],
): ValidatedStandaloneArchive | null {
  const entries = preExtractedEntries ?? collectPayloadEntries(input);
  const inspection = inspectStandaloneArchiveEntries(entries);
  const firstError = inspection.diagnostics.find((diag) => diag.severity === "error");
  if (firstError) {
    throw new InkadeError("VALIDATION_ERROR", firstError.message);
  }
  if (!inspection.manifest) return null;
  return {
    manifest: inspection.manifest,
    bytesByArchivePath: inspection.bytesByArchivePath,
  };
}

/**
 * Read-only preview check for `_inkade/objects.json`: never throws and never writes, surfacing
 * malformed, unsupported, partial, or corrupted standalone object entries in preview diagnostics.
 */
export function inspectStandaloneObjectArchiveForPreview(
  entries: readonly ZipEntryFile[],
  diagnostics: ImportManifestDiagnostic[],
  warnings: string[],
): void {
  const inspection = inspectStandaloneArchiveEntries(entries);
  diagnostics.push(...inspection.diagnostics);
  warnings.push(...inspection.warnings);
}
