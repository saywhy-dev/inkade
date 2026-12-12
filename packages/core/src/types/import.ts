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

export const IMPORT_FORMATS = ["obsidian", "notion", "readwise", "html", "docx"] as const;
export type ImportFormat = (typeof IMPORT_FORMATS)[number];
export const importFormatSchema = z.enum(IMPORT_FORMATS);

export const IMPORT_CONFLICT_POLICIES = ["rename", "skip", "overwrite"] as const;
export type ImportConflictPolicy = (typeof IMPORT_CONFLICT_POLICIES)[number];
export const importConflictPolicySchema = z.enum(IMPORT_CONFLICT_POLICIES);

export const importPreviewInputSchema = z
  .object({
    format: importFormatSchema,
    filename: z.string().trim().max(300).optional(),
    payloadBase64: z.string().max(40_000_000).optional(),
    payloadText: z.string().max(20_000_000).optional(),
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
  readonly action: "create" | "skip" | "overwrite" | "rename";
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
  readonly attachmentRestore?: WorkspaceAttachmentRestoreReport | undefined;
}
