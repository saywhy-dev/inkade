import { z } from "zod";
import {
  spaceIdSchema,
  type AttachmentId,
  type AuditBatchId,
  type DocumentId,
  type SpaceId,
} from "../ids.ts";
import type { DocumentKind } from "./common.ts";
import type { WorkspaceAttachmentRestoreReport } from "./export.ts";
import { defineLiteralSet } from "../domain-literals.ts";
import { IMPORT_ARCHIVE_RATIO_EXEMPT_BYTES } from "../domain-constants-pure.ts";

export { IMPORT_ARCHIVE_RATIO_EXEMPT_BYTES };

export const IMPORT_FORMATS = /*#__PURE__*/ defineLiteralSet(["obsidian", "notion", "readwise", "html", "docx"]);
export type ImportFormat = (typeof IMPORT_FORMATS.values)[number];
export const importFormatSchema = z.enum(IMPORT_FORMATS.values);

export const IMPORT_CONFLICT_POLICIES = /*#__PURE__*/ defineLiteralSet(["rename", "skip", "overwrite"]);
export type ImportConflictPolicy = (typeof IMPORT_CONFLICT_POLICIES.values)[number];
export const importConflictPolicySchema = z.enum(IMPORT_CONFLICT_POLICIES.values);

/**
 * Single source of truth for workspace archive budgets (I2): shared across export pre-checks,
 * multipart/JSON upload limits, Base64 schema validation, and safe ZIP extraction.
 */
export const IMPORT_ARCHIVE_MAX_ENTRIES = 16_000;
export const IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES = 64 * 1024 * 1024;
export const IMPORT_ARCHIVE_MAX_TOTAL_BYTES = 128 * 1024 * 1024;
export const IMPORT_ARCHIVE_MAX_NESTING_DEPTH = 3;
export const IMPORT_ARCHIVE_MAX_COMPRESSION_RATIO = 100;
/** Exact Base64 ASCII character count required to encode `IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES`. */
export const IMPORT_PAYLOAD_BASE64_MAX_CHARS =
  Math.ceil(IMPORT_ARCHIVE_MAX_COMPRESSED_BYTES / 3) * 4;
export const IMPORT_PAYLOAD_TEXT_MAX_CHARS = 20_000_000;

export const IMPORT_MANIFEST_PATHS = [
  "_inkade/attachments.json",
  "_inkade/backup-manifest.json",
  "_inkade/objects.json",
  "_inkade/spaces.json",
  "_inkade/document-schemas.json",
  "_inkade/document-assets.json",
  "_inkade/outline-nodes.json",
  "_inkade/tasks.json",
  "_inkade/relations.json",
  "_inkade/warnings.json",
] as const;
export type ImportManifestPath = (typeof IMPORT_MANIFEST_PATHS)[number];

export type ImportManifestDiagnosticCode =
  | "malformed_manifest"
  | "unsupported_version"
  | "invalid_entry"
  | "missing_file"
  | "hash_mismatch"
  | "byte_size_mismatch"
  | "missing_document"
  | "missing_outline_node"
  | "missing_attachment"
  | "missing_parent_space"
  | "denied_link"
  | "conflict_resolved"
  | "missing_manifest"
  | "export_partial"
  | "export_warning";

export interface ImportManifestDiagnostic {
  readonly manifestPath: ImportManifestPath;
  readonly severity: "error" | "warning";
  readonly code: ImportManifestDiagnosticCode;
  readonly message: string;
  readonly entryPath?: string | undefined;
  readonly itemId?: string | undefined;
}

export type ImportCompleteness = "complete" | "partial";

export const importPreviewInputSchema = z
  .object({
    format: importFormatSchema,
    filename: z.string().trim().max(300).optional(),
    payloadBase64: z.string().max(IMPORT_PAYLOAD_BASE64_MAX_CHARS).optional(),
    payloadText: z.string().max(IMPORT_PAYLOAD_TEXT_MAX_CHARS).optional(),
    targetSpaceId: spaceIdSchema.optional(),
    conflictPolicy: importConflictPolicySchema.default("rename"),
    defaultTags: z.array(z.string().trim().min(1).max(60)).max(20).optional(),
  })
  .refine((v) => Boolean(v.payloadBase64 || v.payloadText), {
    message: "Either payloadBase64 or payloadText must be provided",
  });
export type ImportPreviewInput = z.input<typeof importPreviewInputSchema>;
export type ParsedImportPreviewInput = z.infer<typeof importPreviewInputSchema>;

export const importCommitInputSchema = importPreviewInputSchema;
export type ImportCommitInput = ImportPreviewInput;
export type ParsedImportCommitInput = ParsedImportPreviewInput;

export interface ImportPreviewItem {
  readonly sourcePath: string;
  readonly title: string;
  readonly kind: DocumentKind;
  readonly targetSpaceName: string;
  readonly action: "create" | ImportConflictPolicy;
  readonly wikilinksCount: number;
  readonly attachmentCount: number;
  readonly tags: readonly string[];
  readonly schemaFieldsCount: number;
  readonly dedupeMatchedDocId?: DocumentId | null | undefined;
}

export interface ImportPreviewResult {
  readonly format: ImportFormat;
  readonly targetSpaceId: SpaceId;
  readonly conflictPolicy: ImportConflictPolicy;
  readonly totalFiles: number;
  readonly documentsToCreate: number;
  readonly documentsToUpdate: number;
  readonly documentsSkipped: number;
  readonly spacesToCreate: number;
  readonly schemaFieldsToAdd: number;
  readonly attachmentsToImport: number;
  readonly wikilinksToRebind: number;
  readonly warnings: readonly string[];
  readonly completeness?: ImportCompleteness | undefined;
  readonly manifestDiagnostics?: readonly ImportManifestDiagnostic[] | undefined;
  readonly items: readonly ImportPreviewItem[];
}

export interface ImportCommitResult {
  readonly batchId: AuditBatchId;
  readonly format: ImportFormat;
  readonly createdDocumentIds: readonly DocumentId[];
  readonly updatedDocumentIds: readonly DocumentId[];
  readonly skippedCount: number;
  readonly createdSpaceIds: readonly SpaceId[];
  readonly attachmentIds: readonly AttachmentId[];
  readonly schemaUpdatedSpaceIds: readonly SpaceId[];
  readonly wikilinksReboundCount: number;
  readonly warnings: readonly string[];
  readonly completeness?: ImportCompleteness | undefined;
  readonly manifestDiagnostics?: readonly ImportManifestDiagnostic[] | undefined;
  readonly attachmentRestore?: WorkspaceAttachmentRestoreReport | undefined;
  readonly restoredProjects?: number | undefined;
  readonly restoredTasks?: number | undefined;
  readonly restoredLinks?: number | undefined;
}
