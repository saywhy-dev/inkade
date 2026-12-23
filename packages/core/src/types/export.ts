import { defineLiteralSet } from "../domain-literals.ts";
import { z } from "zod";
import {
  attachmentIdSchema,
  objectIdSchema,
  spaceIdSchema,
  type OutlineNodeId,
} from "../ids.ts";
import {
  OBJECT_CAPABILITIES,
  objectBlobRoleSchema,
  objectBlobSourceSchema,
  objectCapabilitySchema,
  objectDataJsonSchema,
  objectDefaultLayoutSchema,
  objectTypeIconSchema,
  openEntityTypeSchema,
  type OpenEntityType,
} from "../open-objects/types.ts";
import { documentVisibilitySchema, isoTimestampSchema, type DocumentKind } from "./common.ts";
import { propertyFieldDefinitionSchema } from "./property-schema.ts";
import { contentTrustTierSchema } from "./trust.ts";

/**
 * Canonical contract for Inkade's full-workspace ZIP attachment inventory (P0-05).
 *
 * Batch 2 (P1-09 mirror manifest) should reuse this shape instead of inventing a second inventory:
 * `entryPath` is the ZIP-relative binary path, `bindings` carries every owning document/source,
 * and `completeness` is never `"complete"` while an authorized attachment failed to be packaged.
 */

import {
  INKADE_WORKSPACE_ATTACHMENT_MANIFEST_VERSION,
  INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION,
  INKADE_WORKSPACE_OBJECTS_MANIFEST_VERSION,
} from "./export-constants.ts";

export type WorkspaceAttachmentSource = "entity_attachment" | "markdown_ref" | "document_asset";

const WORKSPACE_ATTACHMENT_MISSING_REASONS = /*#__PURE__*/ defineLiteralSet([
  "missing_file",
  "hash_mismatch",
  "byte_size_mismatch",
  "read_error",
]);
export const workspaceMissingAttachmentReasonSchema = z.enum(
  WORKSPACE_ATTACHMENT_MISSING_REASONS.values,
);
export type WorkspaceAttachmentMissingReason =
  (typeof WORKSPACE_ATTACHMENT_MISSING_REASONS.values)[number];

export interface WorkspaceDocumentAttachmentBinding {
  /** ZIP-relative Markdown entry that owns (or references) this attachment. */
  readonly documentPath: string;
  /** Original workspace document id, provided for audit/lineage only; restore maps by path. */
  readonly documentId: string;
  readonly source: WorkspaceAttachmentSource;
  readonly role?: string | undefined;
  readonly assetKind?: string | undefined;
  /** Owning entity kind; outline-node bindings carry `"outline_node"` alongside `nodeId`. */
  readonly entityType?: Exclude<OpenEntityType, "task"> | undefined;
  /** Original outline node id so import can rebind attachments to the restored node. */
  readonly nodeId?: OutlineNodeId | undefined;
}

export interface WorkspaceTaskAttachmentBinding {
  readonly entityType: "task";
  /** Original workspace task id; restore maps through `importedTaskIdBySourceId`. */
  readonly entityId: string;
  readonly source: "entity_attachment";
  readonly role?: string | undefined;
}

export type WorkspaceAttachmentBinding =
  | WorkspaceDocumentAttachmentBinding
  | WorkspaceTaskAttachmentBinding;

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

/**
 * D0 portable standalone-object ZIP section. Object identity is the stable `objectId`, never a
 * `documentPath`: a `custom:*` object travels with its type definition, fields, tags, authorized
 * edges and original bytes. Import validates every declared byte before writing anything.
 */
/** Content-addressed ZIP entry names: `objects/blobs/<sha256>` (no user-controlled path). */
const standaloneArchivePathSchema = z
  .string()
  .regex(/^objects\/blobs\/[A-Za-z0-9._-]{1,220}$/)
  .refine((value) => !value.includes(".."), {
    message: "Standalone blob archive path must not contain parent segments",
  });

const standaloneSha256Schema = z.string().regex(/^[0-9a-f]{64}$/);

export const exportedObjectTypeSchema = z
  .object({
    typeId: openEntityTypeSchema,
    name: z.string().trim().min(1).max(80),
    pluralName: z.string().trim().min(1).max(80),
    icon: objectTypeIconSchema.nullable(),
    description: z.string().max(500),
    capabilities: z.array(objectCapabilitySchema).max(OBJECT_CAPABILITIES.values.length),
    defaultLayout: objectDefaultLayoutSchema,
    allowAgentWrite: z.boolean(),
    fields: z.array(propertyFieldDefinitionSchema).max(200),
  })
  .strict();
export type ExportedObjectType = z.infer<typeof exportedObjectTypeSchema>;

export const exportedObjectFileSchema = z
  .object({
    blobId: attachmentIdSchema,
    role: objectBlobRoleSchema,
    source: objectBlobSourceSchema,
    sourceRefId: z.string().max(160).default(""),
    archivePath: standaloneArchivePathSchema,
    filename: z.string().max(255),
    mimeType: z.string().min(1).max(160),
    byteSize: z.number().int().nonnegative(),
    sha256: standaloneSha256Schema,
  })
  .strict();
export type ExportedObjectFile = z.infer<typeof exportedObjectFileSchema>;

export const exportedObjectEntrySchema = z
  .object({
    objectId: objectIdSchema,
    typeId: openEntityTypeSchema,
    spacePath: z.string().max(500),
    spaceId: spaceIdSchema.nullable(),
    title: z.string().max(500),
    summary: z.string().max(4000),
    icon: z.string().max(64).nullable(),
    trustTier: contentTrustTierSchema,
    visibility: documentVisibilitySchema,
    data: objectDataJsonSchema,
    tags: z.array(z.string().trim().min(1).max(120)).max(200),
    coverBlobId: attachmentIdSchema.nullable(),
    createdAt: isoTimestampSchema,
    updatedAt: isoTimestampSchema,
    files: z.array(exportedObjectFileSchema).max(100),
  })
  .strict();
export type ExportedObjectEntry = z.infer<typeof exportedObjectEntrySchema>;

export const exportedObjectLinkSchema = z
  .object({
    srcType: openEntityTypeSchema,
    srcId: objectIdSchema,
    dstType: openEntityTypeSchema,
    dstId: objectIdSchema,
    relationKind: z.string().trim().min(1).max(80),
    label: z.string().max(400).optional(),
  })
  .strict();
export type ExportedObjectLink = z.infer<typeof exportedObjectLinkSchema>;

export const standaloneObjectMissingFileSchema = z
  .object({
    objectId: objectIdSchema,
    blobId: attachmentIdSchema,
    reason: z.enum(WORKSPACE_ATTACHMENT_MISSING_REASONS.values),
  })
  .strict();
export type StandaloneObjectMissingFile = z.infer<typeof standaloneObjectMissingFileSchema>;

/** Strict schema: malformed JSON, unknown keys, bad ids or prototype keys are all rejected. */
export const workspaceStandaloneObjectManifestSchema = z
  .object({
    version: z.literal(INKADE_WORKSPACE_OBJECTS_MANIFEST_VERSION),
    completeness: z.enum(["complete", "partial"]),
    objectTypes: z.array(exportedObjectTypeSchema).max(500),
    objects: z.array(exportedObjectEntrySchema).max(1000),
    objectLinks: z.array(exportedObjectLinkSchema).max(2000),
    missingFiles: z.array(standaloneObjectMissingFileSchema).max(1000),
  })
  .strict();
export type WorkspaceStandaloneObjectManifest = z.infer<
  typeof workspaceStandaloneObjectManifestSchema
>;

export const workspaceBackupManifestSchema = z
  .object({
    manifestVersion: z.literal(INKADE_WORKSPACE_BACKUP_MANIFEST_VERSION),
    syncProtocolVersion: z.number().int().positive(),
    dbSchemaJournalIdx: z.number().int().nonnegative(),
    exportedAt: isoTimestampSchema,
    completeness: z.enum(["complete", "partial"]),
  })
  .strict();
export type WorkspaceBackupManifest = z.infer<typeof workspaceBackupManifestSchema>;

/** Canonical `_inkade/spaces.json` manifest entry shared by export and import. */
export interface InkadeWorkspaceSpaceManifestEntry {
  readonly id?: string | undefined;
  readonly slugPath: string;
  readonly name: string;
  readonly slug: string;
  readonly icon?: string | undefined;
  readonly color?: string | undefined;
  readonly defaultKind?: DocumentKind | undefined;
  readonly sortOrder?: number | undefined;
  readonly archivedAt?: string | null | undefined;
  readonly guidanceDocId?: string | null | undefined;
}

/** Result surface returned by `ImportService` for a standalone-object section. */
export interface StandaloneObjectImportReport {
  readonly objectTypesCreated: readonly string[];
  readonly objectTypesReused: readonly string[];
  readonly createdObjectIds: readonly string[];
  /** Stable source id -> new target id, including deterministic collision remapping. */
  readonly objectIdMap: Readonly<Record<string, string>>;
  readonly blobIds: readonly string[];
  readonly restoredTags: number;
  readonly restoredLinks: number;
  readonly deniedLinks: readonly {
    readonly srcId: string;
    readonly dstId: string;
    readonly reason: string;
  }[];
}
