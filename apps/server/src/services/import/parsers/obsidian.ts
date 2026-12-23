import { createHash } from "node:crypto";
import { basename, extname, posix } from "node:path";
import {
  documentKindSchema,
  extractInlineTags,
  hashTextForEmbedding,
  importMarkdownWithFrontmatter,
  INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
  INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
  INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
  INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION,
  isPlainRecord,
  parseMarkdownWithFrontmatter,
  pdfAnnotationArraySchema,
  pdfExtractedPageArraySchema,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  propertyFieldDefinitionSchema,
  SYNC_MAX_PROTOCOL_VERSION,
  SYSTEM_FRONTMATTER_KEYS,
  workspaceBackupManifestSchema,
  workspaceMissingAttachmentReasonSchema,
  type ImportManifestDiagnostic,
  type PropertyFieldDefinition,
  type WorkspaceAttachmentEntry,
  type WorkspaceAttachmentManifest,
  type WorkspaceAttachmentRestoreReport,
  type WorkspaceMissingAttachment,
} from "@inkade/core";
import { INLINE_MIGRATION_JOURNAL } from "@inkade/db";
import { guessMimeTypeFromArchivePath } from "../../../lib/archive-mime.ts";
import { parseObsidianWikiLinks } from "../../../lib/wikilink-ast.ts";
import { recordImportDiagnostic } from "../diagnostics.ts";
import type {
  InkadeWorkspaceSpaceManifestEntry,
  ParsedDocumentAssetMetadata,
  ParsedImportAttachmentCandidate,
  ParsedImportBundle,
  ParsedImportDocCandidate,
  ParsedSchemaFieldPlan,
  ZipEntryFile,
} from "../types.ts";
import { folderSegmentsOf, isObsidianAttachment, normalizeFrontmatterTags } from "./common.ts";
import {
  readInkadeRelationsManifest,
  readInkadeTasksManifest,
} from "./tasks-relations.ts";

const INKADE_SPACE_MANIFEST_PATH = "_inkade/spaces.json";
const INKADE_DOCUMENT_SCHEMAS_PATH = "_inkade/document-schemas.json";
const INKADE_DOCUMENT_ASSETS_PATH = "_inkade/document-assets.json";
const INKADE_OUTLINE_NODES_PATH = "_inkade/outline-nodes.json";
const INKADE_WARNINGS_PATH = "_inkade/warnings.json";

interface InkadeSpaceManifestIndex {
  readonly bySlugPath: ReadonlyMap<string, InkadeWorkspaceSpaceManifestEntry>;
  readonly entries: readonly InkadeWorkspaceSpaceManifestEntry[];
}

interface InkadeExportIndex {
  readonly bySlugPath: ReadonlyMap<string, InkadeWorkspaceSpaceManifestEntry>;
  readonly attachmentEntryPaths: ReadonlySet<string>;
  readonly outlineNodeIdsByDocumentPath: ReadonlyMap<string, readonly string[]>;
}

function parseOptionalSpaceMeta(
  item: Record<string, unknown>,
  reportInvalid: (field: string) => void,
): Pick<InkadeWorkspaceSpaceManifestEntry, "sortOrder" | "archivedAt" | "guidanceDocId"> {
  const out: { sortOrder?: number; archivedAt?: string | null; guidanceDocId?: string | null } = {};
  if (item.sortOrder !== undefined) {
    if (typeof item.sortOrder === "number" && Number.isSafeInteger(item.sortOrder)) out.sortOrder = item.sortOrder;
    else reportInvalid("sortOrder");
  }
  if (item.archivedAt === null) out.archivedAt = null;
  else if (item.archivedAt !== undefined) {
    if (typeof item.archivedAt === "string" && !Number.isNaN(Date.parse(item.archivedAt))) out.archivedAt = item.archivedAt;
    else reportInvalid("archivedAt");
  }
  if (item.guidanceDocId === null) out.guidanceDocId = null;
  else if (item.guidanceDocId !== undefined) {
    if (typeof item.guidanceDocId === "string" && item.guidanceDocId.trim().length > 0) out.guidanceDocId = item.guidanceDocId.trim();
    else reportInvalid("guidanceDocId");
  }
  return out;
}

function parseSpaceManifestEntry(
  value: unknown,
  index: number,
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): InkadeWorkspaceSpaceManifestEntry | null {
  const report = (entryPath: string, itemId: string | undefined, message: string): void =>
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_SPACE_MANIFEST_PATH, severity: "error", code: "invalid_entry", entryPath,
      ...(itemId ? { itemId } : {}), message,
    });
  if (!isPlainRecord(value)) {
    report(`[${index}]`, undefined, `Invalid space manifest entry at index ${index}: expected an object.`);
    return null;
  }
  const slugPath = typeof value.slugPath === "string" ? value.slugPath.trim() : "";
  const name = typeof value.name === "string" ? value.name.trim() : "";
  const itemId = typeof value.id === "string" && value.id.trim() ? value.id.trim() : undefined;
  if (!slugPath || !name) {
    report(slugPath || `[${index}]`, itemId, `Invalid space manifest entry at index ${index}: missing slugPath or name.`);
    return null;
  }
  const reportField = (field: string): void =>
    report(slugPath, itemId, `Invalid space manifest ${field} at entry "${slugPath}".`);
  const defaultKindParsed = value.defaultKind === undefined ? null : documentKindSchema.safeParse(value.defaultKind);
  if (defaultKindParsed !== null && !defaultKindParsed.success) reportField("defaultKind");
  const slug = typeof value.slug === "string" ? value.slug.trim() : "";
  return {
    ...(itemId ? { id: itemId } : {}),
    slugPath, name, slug,
    ...(typeof value.icon === "string" ? { icon: value.icon } : {}),
    ...(typeof value.color === "string" ? { color: value.color } : {}),
    ...(defaultKindParsed?.success ? { defaultKind: defaultKindParsed.data } : {}),
    ...parseOptionalSpaceMeta(value, reportField),
  };
}

/** Reads the optional manifest emitted by Inkade's own full-workspace ZIP exports. */
function readInkadeSpaceManifest(
  entries: readonly ZipEntryFile[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): InkadeSpaceManifestIndex | null {
  const manifestBytes = entries.find((entry) => entry.path === INKADE_SPACE_MANIFEST_PATH)?.bytes;
  if (!manifestBytes) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(manifestBytes));
    if (!Array.isArray(parsed)) throw new Error("expected an array");
    const bySlugPath = new Map<string, InkadeWorkspaceSpaceManifestEntry>();
    const manifestEntries: InkadeWorkspaceSpaceManifestEntry[] = [];
    for (let index = 0; index < parsed.length; index += 1) {
      const entry = parseSpaceManifestEntry(parsed[index], index, warnings, diagnostics);
      if (!entry) continue;
      bySlugPath.set(entry.slugPath.toLowerCase(), entry);
      manifestEntries.push(entry);
    }
    if (bySlugPath.size === 0) throw new Error("no valid space entries");
    return { bySlugPath, entries: manifestEntries };
  } catch (err) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_SPACE_MANIFEST_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: `Ignored malformed Inkade space manifest: ${err instanceof Error ? err.message : String(err)}`,
    });
    return null;
  }
}

function validateAttachmentManifestEntries(
  rawAttachments: readonly unknown[],
  rawMissing: readonly unknown[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): {
  readonly attachments: WorkspaceAttachmentEntry[];
  readonly missingAttachments: WorkspaceMissingAttachment[];
  readonly hasInvalidEntry: boolean;
} {
  const attachments: WorkspaceAttachmentEntry[] = [];
  const missingAttachments: WorkspaceMissingAttachment[] = [];
  let hasInvalidEntry = false;

  for (let index = 0; index < rawAttachments.length; index += 1) {
    const raw: unknown = rawAttachments[index];
    if (!isPlainRecord(raw)) {
      hasInvalidEntry = true;
      recordImportDiagnostic(diagnostics, warnings, {
        manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
        severity: "error",
        code: "invalid_entry",
        entryPath: `attachments[${index}]`,
        message: `Invalid attachment manifest entry at index ${index}: expected an object.`,
      });
      continue;
    }
    const item = raw;
    if (
      typeof item.attachmentId !== "string" ||
      !item.attachmentId.trim() ||
      typeof item.entryPath !== "string" ||
      !item.entryPath.trim()
    ) {
      hasInvalidEntry = true;
      recordImportDiagnostic(diagnostics, warnings, {
        manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
        severity: "error",
        code: "invalid_entry",
        entryPath: typeof item.entryPath === "string" && item.entryPath.trim()
          ? item.entryPath.trim()
          : `attachments[${index}]`,
        ...(typeof item.attachmentId === "string" && item.attachmentId.trim()
          ? { itemId: item.attachmentId.trim() }
          : {}),
        message: `Invalid attachment manifest entry at index ${index}: missing attachmentId or entryPath.`,
      });
      continue;
    }
    let filename = "";
    if (typeof item.filename === "string") filename = item.filename;
    let mimeType = "";
    if (typeof item.mimeType === "string") mimeType = item.mimeType;
    let byteSize = -1;
    if (typeof item.byteSize === "number") byteSize = item.byteSize;
    let sha256 = "";
    if (typeof item.sha256 === "string") sha256 = item.sha256;
    let bindings: WorkspaceAttachmentEntry["bindings"] = [];
    if (Array.isArray(item.bindings)) bindings = item.bindings as WorkspaceAttachmentEntry["bindings"];
    attachments.push({
      attachmentId: item.attachmentId,
      entryPath: item.entryPath,
      filename,
      mimeType,
      byteSize,
      sha256,
      bindings,
    });
  }

  for (let index = 0; index < rawMissing.length; index += 1) {
    const raw: unknown = rawMissing[index];
    const parsedMissing = isPlainRecord(raw)
      ? {
          attachmentId:
            typeof raw.attachmentId === "string" && raw.attachmentId.trim()
              ? raw.attachmentId.trim()
              : null,
          reason: workspaceMissingAttachmentReasonSchema.safeParse(raw.reason),
        }
      : null;
    if (!parsedMissing || parsedMissing.attachmentId === null || !parsedMissing.reason.success) {
      hasInvalidEntry = true;
      recordImportDiagnostic(diagnostics, warnings, {
        manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
        severity: "error",
        code: "invalid_entry",
        entryPath: `missingAttachments[${index}]`,
        message: `Invalid missingAttachments entry at index ${index}.`,
      });
      continue;
    }
    missingAttachments.push({
      attachmentId: parsedMissing.attachmentId,
      reason: parsedMissing.reason.data,
    });
  }
  return { attachments, missingAttachments, hasInvalidEntry };
}

function readInkadeAttachmentManifest(
  entries: readonly ZipEntryFile[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): WorkspaceAttachmentManifest | null {
  const bytes = entries.find((entry) => entry.path === INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH)
    ?.bytes;
  if (!bytes) return null;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    if (!isPlainRecord(parsed)) throw new Error("expected an object");
    if (!Array.isArray(parsed.attachments) || !Array.isArray(parsed.missingAttachments)) {
      throw new Error("expected attachments and missingAttachments arrays");
    }
    let isPartial = parsed.completeness === "partial";
    if (parsed.version !== INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION) {
      isPartial = true;
      recordImportDiagnostic(diagnostics, warnings, {
        manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
        severity: "error",
        code: "unsupported_version",
        message: `Inkade attachment manifest version ${String(parsed.version)} is not supported; restore will be reported as partial.`,
      });
    }
    const validated = validateAttachmentManifestEntries(
      parsed.attachments,
      parsed.missingAttachments,
      warnings,
      diagnostics,
    );
    if (validated.hasInvalidEntry) isPartial = true;
    if (validated.missingAttachments.length > 0) {
      isPartial = true;
      recordImportDiagnostic(diagnostics, warnings, {
        manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
        severity: "error",
        code: "export_partial",
        message: `Inkade export was partial: ${validated.missingAttachments.length} attachment(s) were missing at export time and cannot be restored.`,
      });
    } else if (isPartial && parsed.completeness === "partial") {
      recordImportDiagnostic(diagnostics, warnings, {
        manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
        severity: "error",
        code: "export_partial",
        message: "Inkade export declared partial attachment completeness.",
      });
    }
    return {
      version: INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
      completeness: isPartial ? "partial" : "complete",
      attachments: validated.attachments,
      missingAttachments: validated.missingAttachments,
    };
  } catch (err) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: `Ignored malformed Inkade attachment manifest: ${err instanceof Error ? err.message : String(err)}`,
    });
    return {
      version: INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
      completeness: "partial",
      attachments: [],
      missingAttachments: [],
    };
  }
}

function readInkadeExportWarnings(
  entries: readonly ZipEntryFile[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): void {
  const bytes = entries.find((entry) => entry.path === INKADE_WARNINGS_PATH)?.bytes;
  if (!bytes) return;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const rawList = Array.isArray(parsed)
      ? parsed
      : isPlainRecord(parsed) && Array.isArray(parsed.warnings)
        ? parsed.warnings
        : null;
    if (!rawList) throw new Error("expected warnings array");
    for (const item of rawList) {
      if (typeof item === "string" && item.trim()) {
        recordImportDiagnostic(diagnostics, warnings, {
          manifestPath: INKADE_WARNINGS_PATH,
          severity: "warning",
          code: "export_warning",
          message: item.trim(),
        });
      }
    }
  } catch {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WARNINGS_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: "Ignored malformed Inkade export warnings manifest.",
    });
  }
}

function readInkadeDocumentSchemas(
  entries: readonly ZipEntryFile[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedSchemaFieldPlan[] {
  const bytes = entries.find((entry) => entry.path === INKADE_DOCUMENT_SCHEMAS_PATH)?.bytes;
  if (!bytes) return [];
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const rawSchemas = Array.isArray(parsed)
      ? parsed
      : isPlainRecord(parsed) && Array.isArray(parsed.schemas)
        ? parsed.schemas
        : null;
    if (!rawSchemas) throw new Error("expected schemas array");
    const plans: ParsedSchemaFieldPlan[] = [];
    for (let index = 0; index < rawSchemas.length; index += 1) {
      const item: unknown = rawSchemas[index];
      if (!isPlainRecord(item)) {
        recordImportDiagnostic(diagnostics, warnings, {
          manifestPath: INKADE_DOCUMENT_SCHEMAS_PATH,
          severity: "error",
          code: "invalid_entry",
          entryPath: `schemas[${index}]`,
          message: `Invalid document schema entry at index ${index}: expected an object.`,
        });
        continue;
      }
      const record = item;
      if (!Array.isArray(record.fields)) {
        recordImportDiagnostic(diagnostics, warnings, {
          manifestPath: INKADE_DOCUMENT_SCHEMAS_PATH,
          severity: "error",
          code: "invalid_entry",
          entryPath: `schemas[${index}]`,
          message: `Invalid document schema entry at index ${index}: expected fields array.`,
        });
        continue;
      }
      const fields: PropertyFieldDefinition[] = [];
      for (let fieldIndex = 0; fieldIndex < record.fields.length; fieldIndex += 1) {
        const rawField: unknown = record.fields[fieldIndex];
        const field = propertyFieldDefinitionSchema.safeParse(rawField);
        if (field.success) fields.push(field.data);
        else {
          recordImportDiagnostic(diagnostics, warnings, {
            manifestPath: INKADE_DOCUMENT_SCHEMAS_PATH,
            severity: "error",
            code: "invalid_entry",
            entryPath: `schemas[${index}].fields[${fieldIndex}]`,
            message: `Invalid document schema field at schemas[${index}].fields[${fieldIndex}].`,
          });
        }
      }
      if (fields.length === 0) {
        recordImportDiagnostic(diagnostics, warnings, {
          manifestPath: INKADE_DOCUMENT_SCHEMAS_PATH,
          severity: "error",
          code: "invalid_entry",
          entryPath: `schemas[${index}]`,
          message: `Document schema entry at index ${index} has no valid fields.`,
        });
        continue;
      }
      const scopeType = record.scopeType === "workspace" ? "workspace" : "space";
      const spaceSlugPath =
        typeof record.spaceSlugPath === "string" && record.spaceSlugPath.trim()
          ? record.spaceSlugPath.trim()
          : undefined;
      if (scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && !spaceSlugPath) {
        recordImportDiagnostic(diagnostics, warnings, {
          manifestPath: INKADE_DOCUMENT_SCHEMAS_PATH,
          severity: "error",
          code: "invalid_entry",
          entryPath: `schemas[${index}]`,
          message: `Space-scoped document schema entry at index ${index} is missing spaceSlugPath.`,
        });
        continue;
      }
      plans.push({
        folderPath: spaceSlugPath ?? "",
        fields,
        scopeType,
        ...(spaceSlugPath ? { spaceSlugPath } : {}),
      });
    }
    return plans;
  } catch (err) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_DOCUMENT_SCHEMAS_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: `Ignored malformed Inkade document schema manifest: ${err instanceof Error ? err.message : String(err)}`,
    });
    return [];
  }
}

function parseDocumentAssetItem(
  record: Record<string, unknown>,
  index: number,
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedDocumentAssetMetadata | null {
  let attachmentId = "";
  if (typeof record.attachmentId === "string") attachmentId = record.attachmentId.trim();
  let documentPath = "";
  if (typeof record.documentPath === "string") documentPath = record.documentPath.trim();
  let assetKind = "";
  if (typeof record.assetKind === "string") assetKind = record.assetKind.trim();
  if (!attachmentId || !documentPath || !assetKind) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_DOCUMENT_ASSETS_PATH,
      severity: "error",
      code: "invalid_entry",
      entryPath: documentPath || `assets[${index}]`,
      ...(attachmentId ? { itemId: attachmentId } : {}),
      message: `Invalid document asset entry at index ${index}: missing attachmentId, documentPath, or assetKind.`,
    });
    return null;
  }
  const annotations = pdfAnnotationArraySchema.safeParse(record.annotations ?? []);
  const extractedPages = pdfExtractedPageArraySchema.safeParse(record.extractedPages ?? []);
  const parsedPageCount =
    typeof record.pageCount === "number" &&
    Number.isInteger(record.pageCount) &&
    record.pageCount >= 0
      ? record.pageCount
      : null;
  if (record.pageCount !== undefined && parsedPageCount === null) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_DOCUMENT_ASSETS_PATH,
      severity: "error",
      code: "invalid_entry",
      entryPath: documentPath,
      itemId: attachmentId,
      message: `Document asset "${attachmentId}" has invalid pageCount; defaulted to 0.`,
    });
  }
  if (!annotations.success) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_DOCUMENT_ASSETS_PATH,
      severity: "error",
      code: "invalid_entry",
      entryPath: documentPath,
      itemId: attachmentId,
      message: `Document asset "${attachmentId}" has invalid annotations; skipped annotations.`,
    });
  }
  if (!extractedPages.success) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_DOCUMENT_ASSETS_PATH,
      severity: "error",
      code: "invalid_entry",
      entryPath: documentPath,
      itemId: attachmentId,
      message: `Document asset "${attachmentId}" has invalid extractedPages; skipped extracted pages.`,
    });
  }
  return {
    attachmentId,
    documentPath,
    assetKind,
    pageCount: parsedPageCount ?? 0,
    annotations: annotations.success ? annotations.data : [],
    extractedPages: extractedPages.success ? extractedPages.data : [],
  };
}

function readInkadeDocumentAssetMetadata(
  entries: readonly ZipEntryFile[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): ParsedDocumentAssetMetadata[] {
  const bytes = entries.find((entry) => entry.path === INKADE_DOCUMENT_ASSETS_PATH)?.bytes;
  if (!bytes) return [];
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const rawAssets = Array.isArray(parsed)
      ? parsed
      : isPlainRecord(parsed) && Array.isArray(parsed.assets)
        ? parsed.assets
        : null;
    if (!rawAssets) throw new Error("expected assets array");
    const assets: ParsedDocumentAssetMetadata[] = [];
    for (let index = 0; index < rawAssets.length; index += 1) {
      const item: unknown = rawAssets[index];
      if (!isPlainRecord(item)) {
        recordImportDiagnostic(diagnostics, warnings, {
          manifestPath: INKADE_DOCUMENT_ASSETS_PATH,
          severity: "error",
          code: "invalid_entry",
          entryPath: `assets[${index}]`,
          message: `Invalid document asset entry at index ${index}: expected an object.`,
        });
        continue;
      }
      const asset = parseDocumentAssetItem(item, index, warnings, diagnostics);
      if (asset) assets.push(asset);
    }
    return assets;
  } catch (err) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_DOCUMENT_ASSETS_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: `Ignored malformed Inkade document asset manifest: ${err instanceof Error ? err.message : String(err)}`,
    });
    return [];
  }
}

function readInkadeOutlineNodeIds(
  entries: readonly ZipEntryFile[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): Map<string, readonly string[]> {
  const bytes = entries.find((entry) => entry.path === INKADE_OUTLINE_NODES_PATH)?.bytes;
  const result = new Map<string, readonly string[]>();
  if (!bytes) return result;
  try {
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    const rawDocs = isPlainRecord(parsed) ? parsed.documents : parsed;
    if (!isPlainRecord(rawDocs)) {
      throw new Error("expected documents map");
    }
    for (const [documentPath, rawIds] of Object.entries(rawDocs)) {
      if (!Array.isArray(rawIds)) {
        recordImportDiagnostic(diagnostics, warnings, {
          manifestPath: INKADE_OUTLINE_NODES_PATH,
          severity: "error",
          code: "invalid_entry",
          entryPath: documentPath,
          message: `Invalid outline node manifest entry for "${documentPath}": expected an array of node IDs.`,
        });
        continue;
      }
      const ids: string[] = [];
      for (let index = 0; index < rawIds.length; index += 1) {
        const id: unknown = rawIds[index];
        if (typeof id === "string" && id.trim().length > 0) ids.push(id);
        else {
          recordImportDiagnostic(diagnostics, warnings, {
            manifestPath: INKADE_OUTLINE_NODES_PATH,
            severity: "error",
            code: "invalid_entry",
            entryPath: documentPath,
            message: `Invalid outline node ID at "${documentPath}"[${index}].`,
          });
        }
      }
      if (ids.length > 0) result.set(documentPath, ids);
    }
    return result;
  } catch (err) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_OUTLINE_NODES_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: `Ignored malformed Inkade outline node manifest: ${err instanceof Error ? err.message : String(err)}`,
    });
    return result;
  }
}

function sha256Of(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function buildAttachmentRestoreReport(
  manifest: WorkspaceAttachmentManifest | null,
  integrityFailures: readonly WorkspaceMissingAttachment[],
): WorkspaceAttachmentRestoreReport | null {
  if (!manifest) return null;
  return {
    completeness:
      manifest.completeness === "complete" && integrityFailures.length === 0 ? "complete" : "partial",
    restoredCount: 0,
    missingAttachments: [...manifest.missingAttachments, ...integrityFailures],
  };
}

function readInkadeBackupManifest(
  entries: readonly ZipEntryFile[],
  warnings: string[],
  diagnostics: ImportManifestDiagnostic[],
): void {
  const bytes = entries.find((entry) => entry.path === INKADE_WORKSPACE_BACKUP_MANIFEST_PATH)?.bytes;
  if (!bytes) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch (err) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: `Malformed Inkade backup manifest: ${err instanceof Error ? err.message : String(err)}`,
    });
    return;
  }
  if (!isPlainRecord(parsed)) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: "Malformed Inkade backup manifest: expected a JSON object.",
    });
    return;
  }
  const { manifestVersion, syncProtocolVersion, dbSchemaJournalIdx, exportedAt, completeness } =
    parsed;
  const typesValid =
    typeof manifestVersion === "number" &&
    Number.isInteger(manifestVersion) &&
    typeof syncProtocolVersion === "number" &&
    Number.isInteger(syncProtocolVersion) &&
    syncProtocolVersion >= 1 &&
    typeof dbSchemaJournalIdx === "number" &&
    Number.isInteger(dbSchemaJournalIdx) &&
    dbSchemaJournalIdx >= 0 &&
    typeof exportedAt === "string" &&
    !Number.isNaN(Date.parse(exportedAt)) &&
    (completeness === "complete" || completeness === "partial");
  if (!typesValid) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: "Malformed Inkade backup manifest: missing or invalid version/metadata fields.",
    });
    return;
  }
  const currentJournalIdx =
    INLINE_MIGRATION_JOURNAL.entries[INLINE_MIGRATION_JOURNAL.entries.length - 1]?.idx ?? 1;
  if (
    manifestVersion !== INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION ||
    syncProtocolVersion > SYNC_MAX_PROTOCOL_VERSION ||
    dbSchemaJournalIdx > currentJournalIdx
  ) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
      severity: "error",
      code: "unsupported_version",
      message: `Unsupported Inkade backup manifest version (manifestVersion=${manifestVersion}, syncProtocolVersion=${syncProtocolVersion}, dbSchemaJournalIdx=${dbSchemaJournalIdx}; max supported manifestVersion=${INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION}, syncProtocolVersion=${SYNC_MAX_PROTOCOL_VERSION}, dbSchemaJournalIdx=${currentJournalIdx}).`,
    });
    return;
  }
  const schemaParsed = workspaceBackupManifestSchema.safeParse(parsed);
  if (!schemaParsed.success) {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
      severity: "error",
      code: "malformed_manifest",
      message: "Malformed Inkade backup manifest: failed canonical schema validation.",
    });
    return;
  }
  if (schemaParsed.data.completeness === "partial") {
    recordImportDiagnostic(diagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_BACKUP_MANIFEST_PATH,
      severity: "error",
      code: "export_partial",
      message: "Inkade backup manifest declared partial export completeness.",
    });
  }
}

/**
 * Obsidian vault export: every `.md` becomes an article (frontmatter title/tags/aliases preserved,
 * inline `#tags` collected, `![[embed]]` refs recorded), media files become attachments, and the
 * folder path becomes the target Space path. Inkade's own ZIP inventory additionally restores
 * bound/download-linked `.txt`/other non-media attachments and their document bindings.
 */
function recordDeclaredMissingAttachments(
  entries: readonly ZipEntryFile[],
  declaredByEntryPath: ReadonlyMap<string, WorkspaceAttachmentEntry>,
  integrityFailures: WorkspaceMissingAttachment[],
  warnings: string[],
  manifestDiagnostics: ImportManifestDiagnostic[],
): void {
  const presentEntryPaths = new Set(entries.map((entry) => entry.path));
  for (const [entryPath, item] of declaredByEntryPath) {
    if (presentEntryPaths.has(entryPath)) continue;
    integrityFailures.push({ attachmentId: item.attachmentId, reason: "missing_file" });
    recordImportDiagnostic(manifestDiagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
      severity: "error",
      code: "missing_file",
      entryPath,
      itemId: item.attachmentId,
      message: `Attachment "${item.filename}" declared in the export inventory is absent from the ZIP.`,
    });
  }
}

function verifyDeclaredAttachment(
  entry: ZipEntryFile,
  declared: WorkspaceAttachmentEntry,
  integrityFailures: WorkspaceMissingAttachment[],
  warnings: string[],
  manifestDiagnostics: ImportManifestDiagnostic[],
): ParsedImportAttachmentCandidate | null {
  const actualHash = sha256Of(entry.bytes);
  const hashMismatch = Boolean(declared.sha256 && declared.sha256 !== actualHash);
  const sizeMismatch = declared.byteSize !== entry.bytes.byteLength;
  if (hashMismatch || sizeMismatch) {
    integrityFailures.push({
      attachmentId: declared.attachmentId,
      reason: hashMismatch ? "hash_mismatch" : "byte_size_mismatch",
    });
    recordImportDiagnostic(manifestDiagnostics, warnings, {
      manifestPath: INKADE_WORKSPACE_ATTACHMENTS_MANIFEST_PATH,
      severity: "error",
      code: hashMismatch ? "hash_mismatch" : "byte_size_mismatch",
      entryPath: entry.path,
      itemId: declared.attachmentId,
      message: hashMismatch
        ? `Attachment "${declared.filename}" failed SHA-256 verification and was not restored.`
        : `Attachment "${declared.filename}" byte size mismatch (expected ${declared.byteSize}, got ${entry.bytes.byteLength}) and was not restored.`,
    });
    return null;
  }
  return {
    sourcePath: entry.path,
    filename: declared.filename || basename(entry.path),
    mimeType: declared.mimeType || guessMimeTypeFromArchivePath(entry.path, entry.bytes),
    bytes: entry.bytes,
    sourceAttachmentId: declared.attachmentId,
    expectedSha256: declared.sha256,
    expectedByteSize: declared.byteSize,
  };
}

function collectBundleEntries(
  entries: readonly ZipEntryFile[],
  defaultTags: readonly string[],
  exportIndex: InkadeExportIndex,
  declaredByEntryPath: ReadonlyMap<string, WorkspaceAttachmentEntry>,
  integrityFailures: WorkspaceMissingAttachment[],
  warnings: string[],
  manifestDiagnostics: ImportManifestDiagnostic[],
): { readonly docs: ParsedImportDocCandidate[]; readonly attachments: ParsedImportAttachmentCandidate[] } {
  const docs: ParsedImportDocCandidate[] = [];
  const attachments: ParsedImportAttachmentCandidate[] = [];
  for (const entry of entries) {
    const ext = extname(entry.path).toLowerCase();
    if (ext === ".md" || ext === ".markdown") {
      docs.push(toObsidianDoc(entry, ext, defaultTags, exportIndex));
      continue;
    }
    const declared = declaredByEntryPath.get(entry.path);
    if (declared) {
      const verified = verifyDeclaredAttachment(
        entry,
        declared,
        integrityFailures,
        warnings,
        manifestDiagnostics,
      );
      if (verified) attachments.push(verified);
      continue;
    }
    if (isObsidianAttachment(entry.path)) {
      attachments.push({
        sourcePath: entry.path,
        filename: basename(entry.path),
        mimeType: guessMimeTypeFromArchivePath(entry.path, entry.bytes),
        bytes: entry.bytes,
      });
    }
  }
  return { docs, attachments };
}

export function parseObsidianBundle(
  entries: readonly ZipEntryFile[],
  defaultTags: readonly string[],
): ParsedImportBundle {
  const warnings: string[] = [];
  const manifestDiagnostics: ImportManifestDiagnostic[] = [];
  const manifest = readInkadeSpaceManifest(entries, warnings, manifestDiagnostics);
  readInkadeBackupManifest(entries, warnings, manifestDiagnostics);
  readInkadeExportWarnings(entries, warnings, manifestDiagnostics);
  const documentSchemas = readInkadeDocumentSchemas(entries, warnings, manifestDiagnostics);
  const documentAssetMetadata = readInkadeDocumentAssetMetadata(
    entries,
    warnings,
    manifestDiagnostics,
  );
  const outlineNodeIdsByDocumentPath = readInkadeOutlineNodeIds(
    entries,
    warnings,
    manifestDiagnostics,
  );
  const tasksBundle = readInkadeTasksManifest(entries, warnings, manifestDiagnostics);
  const relationsManifest = readInkadeRelationsManifest(entries, warnings, manifestDiagnostics);
  const attachmentManifest = readInkadeAttachmentManifest(entries, warnings, manifestDiagnostics);
  const declaredByEntryPath = new Map<string, WorkspaceAttachmentEntry>();
  for (const item of attachmentManifest?.attachments ?? []) {
    declaredByEntryPath.set(item.entryPath, item);
  }
  const integrityFailures: WorkspaceMissingAttachment[] = [];
  recordDeclaredMissingAttachments(
    entries,
    declaredByEntryPath,
    integrityFailures,
    warnings,
    manifestDiagnostics,
  );
  const exportIndex: InkadeExportIndex = {
    bySlugPath: manifest?.bySlugPath ?? new Map(),
    attachmentEntryPaths: new Set(declaredByEntryPath.keys()),
    outlineNodeIdsByDocumentPath,
  };
  const { docs, attachments } = collectBundleEntries(
    entries,
    defaultTags,
    exportIndex,
    declaredByEntryPath,
    integrityFailures,
    warnings,
    manifestDiagnostics,
  );

  return {
    docs,
    attachments,
    schemas: documentSchemas,
    warnings,
    manifestDiagnostics,
    attachmentManifest,
    attachmentRestore: buildAttachmentRestoreReport(attachmentManifest, integrityFailures),
    ...(manifest ? { spaceManifest: manifest.entries } : {}),
    ...(documentAssetMetadata.length > 0 ? { documentAssetMetadata } : {}),
    ...(tasksBundle ? { tasksBundle } : {}),
    ...(relationsManifest ? { relationsBundle: relationsManifest.links } : {}),
    ...(relationsManifest && Object.keys(relationsManifest.documentPathBySourceId).length > 0
      ? { documentPathBySourceId: relationsManifest.documentPathBySourceId }
      : {}),
  };
}

function toObsidianDoc(
  entry: ZipEntryFile,
  ext: string,
  defaultTags: readonly string[],
  exportIndex: InkadeExportIndex,
): ParsedImportDocCandidate {
  const rawMarkdown = new TextDecoder().decode(entry.bytes);
  const parsedFm = parseMarkdownWithFrontmatter(rawMarkdown);
  const imported = importMarkdownWithFrontmatter(rawMarkdown);
  const fileStem = basename(entry.path, ext).trim() || "Untitled";
  const fmTitle =
    typeof parsedFm.frontmatter.title === "string" && parsedFm.frontmatter.title.trim()
      ? parsedFm.frontmatter.title.trim()
      : fileStem;
  const tags = [
    ...new Set([
      ...defaultTags,
      ...normalizeFrontmatterTags(parsedFm.frontmatter.tags),
      ...extractInlineTags(parsedFm.bodyMarkdown),
    ]),
  ];
  const aliases = normalizeFrontmatterTags(parsedFm.frontmatter.aliases);

  const cleanProps: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(parsedFm.frontmatter)) {
    if (k === "aliases" || SYSTEM_FRONTMATTER_KEYS.some((key) => key === k)) continue;
    cleanProps[k] = v;
  }

  const wikiLinks = parseObsidianWikiLinks(parsedFm.bodyMarkdown);
  const localAttachmentRefs = wikiLinks
    .filter((link) => link.isEmbed)
    .map((link) => link.target.trim())
    .filter(Boolean);
  const isKnownAttachmentTarget = (target: string): boolean => {
    if (isObsidianAttachment(target)) return true;
    if (/^[a-z][a-z0-9+.-]*:/i.test(target)) return false;
    const resolved = posix.normalize(posix.join(posix.dirname(entry.path), target));
    return exportIndex.attachmentEntryPaths.has(resolved);
  };
  const relativeAttachmentRefs = [
    ...new Set(
      // Capture the destination before an optional Markdown title (e.g. `](x.png "Diagram")`).
      [...parsedFm.bodyMarkdown.matchAll(/(?:!?\[[^\]]*\]\()([^\s)]+)(?=\s|\))/g)]
        .map((match) => match[1] ?? "")
        .filter((target) => isKnownAttachmentTarget(target)),
    ),
  ];

  const rawSegments = folderSegmentsOf(entry.path);
  const [rootSlug, ...childSlugs] = rawSegments;
  const manifestChildSegments = childSlugs.map((slug, index) => {
    const slugPath = `${rootSlug}/${childSlugs.slice(0, index + 1).join("/")}`;
    return exportIndex.bySlugPath.get(slugPath.toLowerCase())?.name ?? slug;
  });
  const hasWorkspaceManifest = exportIndex.bySlugPath.size > 0 && Boolean(rootSlug);

  const outlineNodeIds = exportIndex.outlineNodeIdsByDocumentPath.get(entry.path);
  return {
    sourcePath: entry.path,
    folderSegments: hasWorkspaceManifest ? manifestChildSegments : rawSegments,
    ...(hasWorkspaceManifest && rootSlug ? { workspaceRootSlug: rootSlug } : {}),
    title: fmTitle,
    kind: imported.kind ?? "article",
    ...(imported.icon ? { icon: imported.icon } : {}),
    ...(imported.docStatus ? { docStatus: imported.docStatus } : {}),
    ...(imported.slug ? { slug: imported.slug } : {}),
    ...(imported.dailyDate ? { dailyDate: imported.dailyDate } : {}),
    ...(imported.sourceUrl ? { sourceUrl: imported.sourceUrl } : {}),
    ...(imported.trustTier ? { trustTier: imported.trustTier } : {}),
    createdAt: imported.createdAt,
    ...(imported.updatedAt ? { updatedAt: imported.updatedAt } : {}),
    ...(outlineNodeIds ? { outlineNodeIds } : {}),
    markdownBody: imported.bodyMarkdown.trim(),
    tags,
    aliases,
    properties: cleanProps,
    contentFingerprint: hashTextForEmbedding(`${fmTitle}\n${parsedFm.bodyMarkdown}`),
    rawWikilinksCount: wikiLinks.length,
    localAttachmentRefs,
    relativeAttachmentRefs,
  };
}
