import { z } from "zod";
import { InkadeError } from "../errors.ts";
import {
  attachmentIdSchema,
  blobDerivativeIdSchema,
  entityAttachmentIdSchema,
  objectIdSchema,
  spaceIdSchema,
  type AttachmentId,
  type BlobDerivativeId,
  type EntityAttachmentId,
  type ObjectId,
  type SpaceId,
  type WorkspaceId,
} from "../ids.ts";
import {
  documentVisibilitySchema,
  entityTypeSchema,
  isoTimestampSchema,
  type DocumentVisibility,
  type EntityType,
} from "../types/common.ts";
import { contentTrustTierSchema, type ContentTrustTier } from "../types/trust.ts";
import { isPlainRecord } from "../utils/object.ts";
import {
  CUSTOM_ENTITY_TYPE_RE,
  CUSTOM_ENTITY_TYPE_SLUG_RE,
  isCustomEntityType,
  type CustomEntityType,
} from "./custom-entity-type-pure.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export {
  CUSTOM_ENTITY_TYPE_RE,
  CUSTOM_ENTITY_TYPE_SLUG_RE,
  isCustomEntityType,
};
export type { CustomEntityType };

/**
 * Open-object contracts. These types intentionally widen ONLY the external/open-world surface:
 * `CORE_ENTITY_TYPES`, `EntityType`, `SyncEntityType`, `ENTITY_REGISTRY` and the sync manifest
 * hash remain untouched, so Sync V2 stays byte-for-byte stable.
 */

export const customEntityTypeSchema = z
  .string()
  .regex(CUSTOM_ENTITY_TYPE_RE, "Custom entity type must match ^custom:[a-z][a-z0-9_]{0,63}$") as unknown as z.ZodType<
  CustomEntityType,
  CustomEntityType
  >;

export type OpenEntityType = EntityType | CustomEntityType;
export const openEntityTypeSchema = z.union([
  entityTypeSchema,
  customEntityTypeSchema,
]) as unknown as z.ZodType<OpenEntityType, OpenEntityType>;

export function isOpenEntityType(value: string): value is OpenEntityType {
  return entityTypeSchema.safeParse(value).success || isCustomEntityType(value);
}

/**
 * Engine traits reuse capability names already present in `ENTITY_REGISTRY`; this is a value
 * vocabulary, NOT a second registry with duplicated metadata.
 */
export const OBJECT_ENGINE_TRAITS = /*#__PURE__*/ defineLiteralSet(["ProseBody", "TreeBody", "WorkItem"]);
export type ObjectEngineTrait = (typeof OBJECT_ENGINE_TRAITS.values)[number];

export const OBJECT_DEFAULT_LAYOUTS = /*#__PURE__*/ defineLiteralSet(["table", "cards", "board"]);
export type ObjectDefaultLayout = (typeof OBJECT_DEFAULT_LAYOUTS.values)[number];
export const objectDefaultLayoutSchema = z.enum(OBJECT_DEFAULT_LAYOUTS.values);

export const OBJECT_CAPABILITIES = /*#__PURE__*/ defineLiteralSet([
  "cvrRoot",
  "spaceScoped",
  "scope",
  "tags",
  "tagScope",
  "links",
  "attachments",
  "comments",
  "customProperties",
  "threads",
  "search",
  "trustTier",
  "reversibleUndo",
  ...OBJECT_ENGINE_TRAITS.values,
]);
export type ObjectCapability = (typeof OBJECT_CAPABILITIES.values)[number];
export const objectCapabilitySchema = z.enum(OBJECT_CAPABILITIES.values);

/**
 * Explicit allowlist: object type icons are safe semantic tokens, never free-form markup.
 */
export const OBJECT_TYPE_ICONS = [
  "archive",
  "bell",
  "bookmark",
  "box",
  "briefcase",
  "calendar",
  "check-square",
  "circle",
  "clipboard",
  "clock",
  "code",
  "compass",
  "database",
  "file-text",
  "flag",
  "folder",
  "globe",
  "hash",
  "image",
  "layers",
  "layout-grid",
  "lightbulb",
  "link",
  "list",
  "map",
  "music",
  "package",
  "paperclip",
  "pen",
  "search",
  "shield",
  "star",
  "table",
  "tag",
  "task",
  "user",
  "users",
  "video",
  "wrench",
  "zap",
] as const;
export type ObjectTypeIcon = (typeof OBJECT_TYPE_ICONS)[number];
export const objectTypeIconSchema = z.enum(OBJECT_TYPE_ICONS);

export interface ObjectTypeRecord {
  readonly workspaceId: WorkspaceId;
  readonly typeId: OpenEntityType;
  readonly name: string;
  readonly pluralName: string;
  readonly icon: ObjectTypeIcon | null;
  readonly description: string;
  readonly capabilities: readonly ObjectCapability[];
  readonly defaultLayout: ObjectDefaultLayout;
  readonly builtIn: boolean;
  /** Fail-closed for external agents until a human management surface exists. */
  readonly allowAgentWrite: boolean;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export const objectTypeRecordSchema = z.object({
  workspaceId: z.string(),
  typeId: openEntityTypeSchema,
  name: z.string().trim().min(1).max(80),
  pluralName: z.string().trim().min(1).max(80),
  icon: objectTypeIconSchema.nullable(),
  description: z.string().max(500),
  capabilities: z.array(objectCapabilitySchema).max(OBJECT_CAPABILITIES.values.length),
  defaultLayout: objectDefaultLayoutSchema,
  builtIn: z.boolean(),
  allowAgentWrite: z.boolean(),
  version: z.number().int().positive(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
  deletedAt: isoTimestampSchema.nullable(),
});

export const createObjectTypeInputSchema = z
  .object({
    typeId: openEntityTypeSchema.describe("Built-in EntityType or custom:<slug> type ID."),
    name: z.string().trim().min(1).max(80),
    pluralName: z.string().trim().min(1).max(80),
    icon: objectTypeIconSchema.nullable().optional(),
    description: z.string().max(500).optional(),
    capabilities: z.array(objectCapabilitySchema).max(OBJECT_CAPABILITIES.values.length).optional(),
    defaultLayout: objectDefaultLayoutSchema.optional(),
    allowAgentWrite: z.boolean().default(false),
  })
  .strict();
export type CreateObjectTypeInput = z.input<typeof createObjectTypeInputSchema>;
export type ParsedCreateObjectTypeInput = z.infer<typeof createObjectTypeInputSchema>;

export const updateObjectTypeInputSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    pluralName: z.string().trim().min(1).max(80).optional(),
    icon: objectTypeIconSchema.nullable().optional(),
    description: z.string().max(500).optional(),
    capabilities: z.array(objectCapabilitySchema).max(OBJECT_CAPABILITIES.values.length).optional(),
    defaultLayout: objectDefaultLayoutSchema.optional(),
    allowAgentWrite: z.boolean().optional(),
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict();
export type UpdateObjectTypeInput = z.input<typeof updateObjectTypeInputSchema>;
export type ParsedUpdateObjectTypeInput = z.infer<typeof updateObjectTypeInputSchema>;

export const OBJECT_DATA_MAX_DEPTH = 8;
export const OBJECT_DATA_MAX_UTF8_BYTES = 256 * 1024;
const FORBIDDEN_OBJECT_DATA_KEYS: ReadonlySet<string> = new Set([
  "__proto__",
  "constructor",
  "prototype",
]);

function sanitizeObjectDataValue(value: unknown, depth: number): unknown {
  if (depth > OBJECT_DATA_MAX_DEPTH) {
    throw new InkadeError("VALIDATION_ERROR", `Object data exceeds depth ${OBJECT_DATA_MAX_DEPTH}`);
  }
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeObjectDataValue(item, depth + 1));
  }
  if (!isPlainRecord(value)) {
    throw new InkadeError("VALIDATION_ERROR", "Object data contains a non-JSON value");
  }
  const out: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) {
    if (FORBIDDEN_OBJECT_DATA_KEYS.has(key)) continue;
    out[key] = sanitizeObjectDataValue(item, depth + 1);
  }
  return out;
}

/**
 * Strips prototype-pollution keys, enforces bounded depth and bounded serialized UTF-8 size.
 * Throws `VALIDATION_ERROR` on non-JSON values and on either bound being exceeded.
 */
export function sanitizeObjectDataJson(value: unknown): Record<string, unknown> {
  const sanitized = sanitizeObjectDataValue(value, 1);
  if (!isPlainRecord(sanitized)) {
    throw new InkadeError("VALIDATION_ERROR", "Object data must be a JSON object");
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(sanitized);
  } catch {
    throw new InkadeError("VALIDATION_ERROR", "Object data is not JSON-serializable");
  }
  if (new TextEncoder().encode(serialized).byteLength > OBJECT_DATA_MAX_UTF8_BYTES) {
    throw new InkadeError("VALIDATION_ERROR", "Object data exceeds 256 KiB");
  }
  return sanitized;
}

export const objectDataJsonSchema = z
  .record(z.string(), z.unknown())
  .transform((value) => sanitizeObjectDataJson(value));

export interface ObjectRecord {
  readonly id: ObjectId;
  readonly typeId: OpenEntityType;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId | null;
  readonly parentId: ObjectId | null;
  readonly title: string;
  readonly summary: string;
  readonly icon: string | null;
  readonly coverBlobId: AttachmentId | null;
  readonly trustTier: ContentTrustTier;
  readonly visibility: DocumentVisibility;
  readonly data: Record<string, unknown>;
  readonly ownerAttestedAt: string | null;
  readonly ownerAttestedBy: string | null;
  readonly ownerAttestedHash: string | null;
  readonly version: number;
  readonly syncSeq: number;
  readonly trashedAt: string | null;
  readonly deletedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const objectRecordSchema = z.object({
  id: objectIdSchema,
  typeId: openEntityTypeSchema,
  workspaceId: z.string(),
  spaceId: spaceIdSchema.nullable(),
  parentId: objectIdSchema.nullable(),
  title: z.string().max(500),
  summary: z.string().max(4000),
  icon: z.string().max(64).nullable(),
  coverBlobId: attachmentIdSchema.nullable(),
  trustTier: contentTrustTierSchema,
  visibility: documentVisibilitySchema,
  data: objectDataJsonSchema,
  ownerAttestedAt: isoTimestampSchema.nullable(),
  ownerAttestedBy: z.string().max(160).nullable(),
  ownerAttestedHash: z.string().max(128).nullable(),
  version: z.number().int().positive(),
  syncSeq: z.number().int().nonnegative(),
  trashedAt: isoTimestampSchema.nullable(),
  deletedAt: isoTimestampSchema.nullable(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
});

export const createObjectInputSchema = z
  .object({
    typeId: openEntityTypeSchema,
    spaceId: spaceIdSchema.nullable().optional(),
    parentId: objectIdSchema.nullable().optional(),
    title: z.string().trim().min(1).max(500),
    summary: z.string().max(4000).optional(),
    icon: z.string().trim().min(1).max(64).nullable().optional(),
    coverBlobId: attachmentIdSchema.nullable().optional(),
    trustTier: contentTrustTierSchema.optional(),
    visibility: documentVisibilitySchema.optional(),
    data: objectDataJsonSchema.optional(),
  })
  .strict();
export type CreateObjectInput = z.input<typeof createObjectInputSchema>;
export type ParsedCreateObjectInput = z.infer<typeof createObjectInputSchema>;

export const updateObjectInputSchema = z
  .object({
    spaceId: spaceIdSchema.nullable().optional(),
    parentId: objectIdSchema.nullable().optional(),
    title: z.string().trim().min(1).max(500).optional(),
    summary: z.string().max(4000).optional(),
    icon: z.string().trim().min(1).max(64).nullable().optional(),
    coverBlobId: attachmentIdSchema.nullable().optional(),
    trustTier: contentTrustTierSchema.optional(),
    visibility: documentVisibilitySchema.optional(),
    data: objectDataJsonSchema.optional(),
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict();
export type UpdateObjectInput = z.input<typeof updateObjectInputSchema>;
export type ParsedUpdateObjectInput = z.infer<typeof updateObjectInputSchema>;

export const queryObjectsInputSchema = z
  .object({
    typeId: openEntityTypeSchema.optional(),
    spaceId: spaceIdSchema.optional(),
    parentId: objectIdSchema.optional(),
    includeTrashed: z.boolean().default(false),
    visibility: documentVisibilitySchema.optional(),
    trustTier: contentTrustTierSchema.optional(),
    tags: z.array(z.string().trim().min(1).max(120)).max(20).optional(),
    q: z.string().trim().max(300).optional(),
    cursor: z.string().trim().min(1).max(500).optional(),
    limit: z.number().int().min(1).max(500).default(50),
  })
  .strict();
export type QueryObjectsInput = z.input<typeof queryObjectsInputSchema>;
export type ParsedQueryObjectsInput = z.infer<typeof queryObjectsInputSchema>;

export const BLOB_LIFECYCLES = /*#__PURE__*/ defineLiteralSet(["draft", "live", "tombstone", "quarantine", "unlink"]);
export type BlobLifecycle = (typeof BLOB_LIFECYCLES.values)[number];
export const blobLifecycleSchema = z.enum(BLOB_LIFECYCLES.values);

/** Physical bytes only. Semantic extraction lives in `blob_derivatives`. */
export interface BlobRecord {
  readonly id: AttachmentId;
  readonly workspaceId: WorkspaceId;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly storageKey: string;
  readonly filename: string;
  readonly lifecycle: BlobLifecycle;
  readonly uploadedByActorKey: string | null;
  readonly draftLeaseExpiresAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly deletedAt: string | null;
}

export const blobRecordSchema = z.object({
  id: attachmentIdSchema,
  workspaceId: z.string(),
  mimeType: z.string().min(1).max(160),
  byteSize: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  storageKey: z.string().min(1).max(1000),
  filename: z.string().max(255),
  lifecycle: blobLifecycleSchema,
  uploadedByActorKey: z.string().max(160).nullable(),
  draftLeaseExpiresAt: isoTimestampSchema.nullable(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
  deletedAt: isoTimestampSchema.nullable(),
});

export const BLOB_DERIVATIVE_KINDS = /*#__PURE__*/ defineLiteralSet([
  "extracted_text",
  "metadata",
  "pdf_pages",
  "transcript",
]);
export type BlobDerivativeKind = (typeof BLOB_DERIVATIVE_KINDS.values)[number];
export const blobDerivativeKindSchema = z.enum(BLOB_DERIVATIVE_KINDS.values);

export const BLOB_EXTRACTION_ERROR_CODES = /*#__PURE__*/ defineLiteralSet([
  "EXTRACTION_TIMEOUT",
  "EXTRACTION_LIMIT_EXCEEDED",
  "EXTRACTION_UNSUPPORTED",
  "EXTRACTION_FAILED",
]);
export type BlobExtractionErrorCode = (typeof BLOB_EXTRACTION_ERROR_CODES.values)[number];
export const blobExtractionErrorCodeSchema = z.enum(BLOB_EXTRACTION_ERROR_CODES.values);

/** Local-only, recomputable artifact; never written to `sync_changelog`. */
export interface BlobDerivativeRecord {
  readonly id: BlobDerivativeId;
  readonly blobId: AttachmentId;
  readonly workspaceId: WorkspaceId;
  readonly kind: BlobDerivativeKind;
  readonly payloadJson: string | null;
  readonly byteSize: number;
  readonly errorCode: BlobExtractionErrorCode | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const blobDerivativeRecordSchema = z.object({
  id: blobDerivativeIdSchema,
  blobId: attachmentIdSchema,
  workspaceId: z.string(),
  kind: blobDerivativeKindSchema,
  payloadJson: z.string().nullable(),
  byteSize: z.number().int().nonnegative(),
  errorCode: blobExtractionErrorCodeSchema.nullable(),
  createdAt: isoTimestampSchema,
  updatedAt: isoTimestampSchema,
});

export const upsertBlobDerivativeInputSchema = z
  .object({
    blobId: attachmentIdSchema,
    kind: blobDerivativeKindSchema,
    payloadJson: z.string().nullable().optional(),
    byteSize: z.number().int().nonnegative().default(0),
    errorCode: blobExtractionErrorCodeSchema.nullable().optional(),
  })
  .strict();
export type UpsertBlobDerivativeInput = z.input<typeof upsertBlobDerivativeInputSchema>;
export type ParsedUpsertBlobDerivativeInput = z.infer<typeof upsertBlobDerivativeInputSchema>;

export const OBJECT_BLOB_ROLES = /*#__PURE__*/ defineLiteralSet([
  "primary",
  "inline",
  "cover",
  "source",
  "attachment",
  "source_pdf",
  "companion",
]);
export type ObjectBlobRole = (typeof OBJECT_BLOB_ROLES.values)[number];
export const objectBlobRoleSchema = z.enum(OBJECT_BLOB_ROLES.values);

export const OBJECT_BLOB_SOURCES = /*#__PURE__*/ defineLiteralSet(["explicit", "inline_ref"]);
export type ObjectBlobSource = (typeof OBJECT_BLOB_SOURCES.values)[number];
export const objectBlobSourceSchema = z.enum(OBJECT_BLOB_SOURCES.values);

export interface ObjectBlobRecord {
  readonly id: EntityAttachmentId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId | null;
  readonly objectType: OpenEntityType;
  readonly objectId: ObjectId;
  readonly blobId: AttachmentId;
  readonly role: ObjectBlobRole;
  readonly source: ObjectBlobSource;
  readonly sourceRefId: string;
  readonly createdAt: string;
  readonly deletedAt: string | null;
}

export const objectBlobRecordSchema = z.object({
  id: entityAttachmentIdSchema,
  workspaceId: z.string(),
  spaceId: spaceIdSchema.nullable(),
  objectType: openEntityTypeSchema,
  objectId: objectIdSchema,
  blobId: attachmentIdSchema,
  role: objectBlobRoleSchema,
  source: objectBlobSourceSchema,
  sourceRefId: z.string().max(160),
  createdAt: isoTimestampSchema,
  deletedAt: isoTimestampSchema.nullable(),
});

export const bindObjectBlobInputSchema = z
  .object({
    objectType: openEntityTypeSchema,
    objectId: objectIdSchema,
    blobId: attachmentIdSchema,
    role: objectBlobRoleSchema.default("attachment"),
    source: objectBlobSourceSchema.default("explicit"),
    sourceRefId: z.string().trim().max(160).default(""),
  })
  .strict();
export type BindObjectBlobInput = z.input<typeof bindObjectBlobInputSchema>;
export type ParsedBindObjectBlobInput = z.infer<typeof bindObjectBlobInputSchema>;

export const unbindObjectBlobInputSchema = z
  .object({
    objectType: openEntityTypeSchema,
    objectId: objectIdSchema,
    blobId: attachmentIdSchema.optional(),
    role: objectBlobRoleSchema.optional(),
    sourceRefId: z.string().trim().max(160).optional(),
  })
  .strict();
export type UnbindObjectBlobInput = z.input<typeof unbindObjectBlobInputSchema>;
export type ParsedUnbindObjectBlobInput = z.infer<typeof unbindObjectBlobInputSchema>;
