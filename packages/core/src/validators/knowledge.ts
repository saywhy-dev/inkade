// Domain Slice A server-only Zod validators.
import { z } from "zod";
import {
  attachmentIdSchema,
  documentIdSchema,
  objectIdSchema,
  projectIdSchema,
  spaceIdSchema,
} from "../ids.ts";
import { emptyStringToUndefined, normalizedTagSchema } from "../normalizers.ts";
import {
  createObjectInputSchema,
  createObjectTypeInputSchema,
  objectVisibilitySchema,
  openEntityTypeSchema,
  updateObjectInputSchema,
  updateObjectTypeInputSchema,
} from "../open-objects/types.ts";
import { dailyDateSchema } from "../types/common.ts";
import { contentTrustTierSchema } from "../types/trust.ts";
import { entityLinkRelationKindSchema } from "../types/entity-link.ts";
import { propertySchemaScopeTypeSchema } from "../types/property-schema.ts";
import { tagParamSchema } from "../types/tag.ts";
import { safeDecodeUriComponent } from "../url-pure.ts";
import {
  httpQueryBooleanSchema,
  httpQueryCsvTagsSchema,
  httpQueryPositiveIntSchema,
} from "./query-coercion.ts";
import {
  captureOriginGroupSchema,
  captureSourceSchema,
  controlledSourceMetaRecordSchema,
} from "./capture-source.ts";
import {
  createDocumentInputSchema as baseCreateDocumentInputSchema,
  updateDocumentInputSchema as baseUpdateDocumentInputSchema,
} from "../types/document.ts";

export {
  attachEntityTagInputSchema,
  detachEntityTagInputSchema,
} from "../types/entity-tag.ts";
export {
  createEntityLinkInputSchema,
  updateEntityLinkInputSchema,
} from "../types/entity-link.ts";
export {
  batchOutlineNodesInputSchema,
  createOutlineNodeInputSchema,
  moveOutlineNodeInputSchema,
  updateOutlineNodeInputSchema,
} from "../types/outline.ts";
export {
  batchTriageDocumentsInputSchema,
  ingestClipUrlInputSchema,
  patchDocumentSectionInputSchema,
  scaffoldDocumentInputSchema,
} from "../types/document.ts";

export const createDocumentInputSchema = baseCreateDocumentInputSchema.extend({
  sourceMeta: controlledSourceMetaRecordSchema.nullable().optional(),
});

export const updateDocumentInputSchema = baseUpdateDocumentInputSchema.extend({
  sourceMeta: controlledSourceMetaRecordSchema.nullable().optional(),
});
export {
  createDocumentArtifactInputSchema,
  submitArtifactCommentInputSchema,
  updateDocumentArtifactInputSchema,
  validateDocumentArtifactInputSchema,
} from "../types/artifact.ts";
export { createMirrorNodeInputSchema } from "../types/ingest.ts";
export { linkDocumentTargetInputSchema } from "../types/graph.ts";
import { importConflictPolicySchema } from "../types/import.ts";
export { importConflictPolicySchema };
export { upsertEntityPropertySchemaInputSchema } from "../types/property-schema.ts";
export { createShareLinkInputSchema } from "../types/share.ts";
export { upsertWorkspaceTagInputSchema } from "../types/tag.ts";
export { createObjectInputSchema, createObjectTypeInputSchema, updateObjectInputSchema, updateObjectTypeInputSchema };
export {
  documentArtifactIdParamSchema,
  documentIdParamSchema,
  entityLinkIdParamSchema,
  entityPropertySchemaIdParamSchema,
  outlineNodeIdParamSchema,
  promoteOutlineNodeBodySchema,
  rolloverOutlineNodesBodySchema,
  shareLinkIdParamSchema,
} from "../types/route-queries.ts";

export const restoreRevisionBodySchema = z
  .object({
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict();

export const attestDocumentBodySchema = z.object({
  expectedVersion: z.number().int().positive().optional(),
  expectedContentHash: z.string().trim().min(1).max(128).optional(),
});

export const dailyDateParamSchema = z.object({
  date: dailyDateSchema,
});

export const documentRevisionRestoreParamSchema = z.object({
  id: documentIdSchema,
  version: httpQueryPositiveIntSchema,
});

export const listDocumentsQuerySchema = z.object({
  spaceId: spaceIdSchema.optional(),
  kind: z.enum(["outline", "article", "clip"]).optional(),
  trustTier: contentTrustTierSchema.optional(),
  tag: z.string().min(1).optional(),
  pinnedOnly: httpQueryBooleanSchema.optional(),
  includeTrashed: httpQueryBooleanSchema.optional(),
  trashedOnly: httpQueryBooleanSchema.optional(),
  unreadOnly: httpQueryBooleanSchema.optional(),
  captureSource: captureSourceSchema.optional(),
  captureOriginGroup: captureOriginGroupSchema.optional(),
  q: z.preprocess(emptyStringToUndefined, z.string().trim().min(1).max(300).optional()),
  cursor: z.string().trim().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(500).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const deleteDocumentQuerySchema = z.object({
  hard: httpQueryBooleanSchema.optional(),
});

export const exportDocumentQuerySchema = z.object({
  format: z.enum(["markdown", "md", "docx"]).default("markdown"),
});

export const listRevisionsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

export const revisionDiffQuerySchema = z.object({
  from: httpQueryPositiveIntSchema,
  to: httpQueryPositiveIntSchema,
});

export const documentGraphQuerySchema = z.object({
  depth: z.coerce.number().int().min(1).max(2).default(2),
});

export const relatedDocumentsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export const outlineNodeSearchQuerySchema = z.object({
  q: z.string().default(""),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const clipLookupQuerySchema = z.object({
  url: z.string().url(),
});

export const listShareLinksQuerySchema = z.object({
  documentId: documentIdSchema.optional(),
});

export const listEntityTagsQuerySchema = z.object({
  entityType: openEntityTypeSchema.optional(),
  entityId: z.string().trim().min(1).max(160).optional(),
  spaceId: spaceIdSchema.optional(),
  tagKey: normalizedTagSchema.optional(),
});

export const entityPropertySchemaQuerySchema = z.object({
  entityType: openEntityTypeSchema.optional(),
  scopeType: propertySchemaScopeTypeSchema.optional(),
  scopeId: z.string().trim().min(1).max(128).optional(),
});

export const listEntityLinksRouteQuerySchema = z.object({
  srcType: openEntityTypeSchema.optional(),
  srcId: z.string().trim().min(1).max(160).optional(),
  dstType: openEntityTypeSchema.optional(),
  dstId: z.string().trim().min(1).max(160).optional(),
  relationKind: entityLinkRelationKindSchema.optional(),
  includeUnresolved: httpQueryBooleanSchema.optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const replaceEntityTagsBodySchema = z.object({
  targetType: openEntityTypeSchema,
  targetId: z.string().trim().min(1).max(160),
  tags: z.array(z.string().trim().min(1).max(120)).max(200),
});

export const listEntityAttachmentsQuerySchema = z.object({
  entityType: openEntityTypeSchema.optional(),
  entityId: z.string().trim().min(1).max(160).optional(),
  attachmentId: attachmentIdSchema.optional(),
});

export const queryEntitiesBodySchema = z.object({
  entityTypes: z.array(openEntityTypeSchema).min(1).max(20).optional(),
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  statusId: z.string().trim().min(1).max(128).optional(),
  tags: z.array(z.string().trim().min(1).max(120)).max(50).optional(),
  q: z.string().trim().max(300).optional(),
  propertyFilters: z.record(z.string(), z.unknown()).optional(),
  sortBy: z.string().trim().min(1).max(64).optional(),
  sortDir: z.enum(["asc", "desc"]).optional(),
  cursor: z.string().trim().min(1).max(500).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
});

export const discoverSchemaQuerySchema = z.object({
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  entityType: openEntityTypeSchema.optional(),
  includeGuidanceMeta: httpQueryBooleanSchema.optional(),
  includeWorkflowStates: httpQueryBooleanSchema.optional(),
  includePropertySchemas: httpQueryBooleanSchema.optional(),
});

function httpQueryPositiveIntAtMost(max: number) {
  return httpQueryPositiveIntSchema.pipe(z.number().int().max(max));
}

export const resolveGuidanceQuerySchema = z.object({
  spaceId: spaceIdSchema.optional(),
  projectId: projectIdSchema.optional(),
  maxTokensPerLayer: httpQueryPositiveIntAtMost(10_000).optional(),
  maxTotalTokens: httpQueryPositiveIntAtMost(50_000).optional(),
});

export const typeIdParamSchema = z.object({
  typeId: openEntityTypeSchema,
});

export const objectIdParamSchema = z.object({
  id: objectIdSchema,
});

export const deleteTypeQuerySchema = z.object({
  expectedVersion: httpQueryPositiveIntSchema.optional(),
});

export const listObjectsRouteQuerySchema = z
  .object({
    typeId: openEntityTypeSchema.optional(),
    spaceId: spaceIdSchema.optional(),
    parentId: objectIdSchema.optional(),
    includeTrashed: httpQueryBooleanSchema.default(false),
    visibility: objectVisibilitySchema.optional(),
    trustTier: contentTrustTierSchema.optional(),
    tags: httpQueryCsvTagsSchema.optional(),
    q: z.string().trim().max(300).optional(),
    cursor: z.string().trim().min(1).max(500).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(50),
  })
  .strict();

export const tagRouteParamSchema = z.object({
  tag: z.string().transform(safeDecodeUriComponent).pipe(tagParamSchema),
});

export const importDocxJsonBodySchema = z
  .object({
    filename: z.string().trim().max(300).optional(),
    spaceId: z.preprocess(emptyStringToUndefined, spaceIdSchema.optional()),
    title: z.string().trim().max(300).optional(),
    tags: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
    conflictPolicy: importConflictPolicySchema.optional(),
    contentBase64: z.string().min(1),
  })
  .strict();
