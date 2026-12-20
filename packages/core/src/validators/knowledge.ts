// Domain Slice A server-only Zod validators.
import { z } from "zod";
import { InkadeError } from "../errors.ts";
import {
  attachmentIdSchema,
  documentIdSchema,
  objectIdSchema,
  projectIdSchema,
  spaceIdSchema,
} from "../ids.ts";
import {
  assertDocumentContentMarkdownBudget,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
} from "../sync/budgets.ts";
import {
  OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH,
  OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH,
} from "../types/outline.ts";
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
  batchTriageDocumentsInputSchema,
  createDocumentInputSchema as baseCreateDocumentInputSchema,
  ingestClipUrlInputSchema,
  patchDocumentSectionInputSchema as basePatchDocumentSectionInputSchema,
  scaffoldDocumentInputSchema as baseScaffoldDocumentInputSchema,
  scaffoldSectionInputSchema as baseScaffoldSectionInputSchema,
  updateDocumentInputSchema as baseUpdateDocumentInputSchema,
} from "../types/document.ts";

export const DOCUMENT_TITLE_MAX_LENGTH = 300;
export const DOCUMENT_TAGS_MAX_COUNT = 200;
export const DOCUMENT_TAG_MAX_LENGTH = 120;
export const DOCUMENT_TRIAGE_NOTE_MAX_LENGTH = 10_000;
export { OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH };
export const TASK_TITLE_MAX_LENGTH = 1000;
export const TASK_DESCRIPTION_MARKDOWN_MAX_LENGTH = 200_000;
export const TASK_TAGS_MAX_COUNT = 100;
export const TASK_TAG_MAX_LENGTH = 120;

const documentTagSchema = z.string().trim().min(1).max(DOCUMENT_TAG_MAX_LENGTH);
const documentTagsArraySchema = z.array(documentTagSchema).max(DOCUMENT_TAGS_MAX_COUNT);

function assertTagListBudget(
  tags: readonly string[],
  maxCount: number,
  maxLength: number,
  label: string,
): void {
  if (tags.length > maxCount) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `${label} count (${tags.length}) exceeds maximum ${maxCount}`,
    );
  }
  for (const tag of tags) {
    if (tag.length > maxLength) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `${label} entry length (${tag.length}) exceeds maximum ${maxLength} characters`,
      );
    }
  }
}

export function assertDocumentFinalStateLimits(
  input: {
    readonly title?: string | undefined;
    readonly contentMarkdown?: string | undefined;
    readonly tags?: readonly string[] | undefined;
    readonly triageNoteMarkdown?: string | null | undefined;
  },
  label = "Document contentMarkdown",
): void {
  if (input.title !== undefined && input.title.trim().length > DOCUMENT_TITLE_MAX_LENGTH) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Document title length (${input.title.trim().length}) exceeds maximum ${DOCUMENT_TITLE_MAX_LENGTH} characters`,
    );
  }
  if (input.contentMarkdown !== undefined) {
    assertDocumentContentMarkdownBudget(input.contentMarkdown, label);
  }
  if (input.tags !== undefined) {
    assertTagListBudget(
      input.tags,
      DOCUMENT_TAGS_MAX_COUNT,
      DOCUMENT_TAG_MAX_LENGTH,
      "Document tags",
    );
  }
  if (
    input.triageNoteMarkdown !== undefined &&
    input.triageNoteMarkdown !== null &&
    input.triageNoteMarkdown.length > DOCUMENT_TRIAGE_NOTE_MAX_LENGTH
  ) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Document triage noteMarkdown length (${input.triageNoteMarkdown.length}) exceeds maximum ${DOCUMENT_TRIAGE_NOTE_MAX_LENGTH} characters`,
    );
  }
}

export function assertOutlineNodeLimits(input: {
  readonly contentMarkdown?: string | undefined;
  readonly noteMarkdown?: string | undefined;
}): void {
  if (
    input.contentMarkdown !== undefined &&
    input.contentMarkdown.length > OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH
  ) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Outline node contentMarkdown length (${input.contentMarkdown.length}) exceeds maximum ${OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH} characters`,
    );
  }
  if (
    input.noteMarkdown !== undefined &&
    input.noteMarkdown.length > OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH
  ) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Outline node noteMarkdown length (${input.noteMarkdown.length}) exceeds maximum ${OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH} characters`,
    );
  }
}

export function assertTaskFinalStateLimits(input: {
  readonly title?: string | undefined;
  readonly descriptionMarkdown?: string | undefined;
  readonly tags?: readonly string[] | undefined;
}): void {
  if (input.title !== undefined && input.title.trim().length > TASK_TITLE_MAX_LENGTH) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Task title length (${input.title.trim().length}) exceeds maximum ${TASK_TITLE_MAX_LENGTH} characters`,
    );
  }
  if (
    input.descriptionMarkdown !== undefined &&
    input.descriptionMarkdown.length > TASK_DESCRIPTION_MARKDOWN_MAX_LENGTH
  ) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Task descriptionMarkdown length (${input.descriptionMarkdown.length}) exceeds maximum ${TASK_DESCRIPTION_MARKDOWN_MAX_LENGTH} characters`,
    );
  }
  if (input.tags !== undefined) {
    assertTagListBudget(input.tags, TASK_TAGS_MAX_COUNT, TASK_TAG_MAX_LENGTH, "Task tags");
  }
}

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
export { batchTriageDocumentsInputSchema, ingestClipUrlInputSchema };

export const scaffoldSectionInputSchema = baseScaffoldSectionInputSchema.extend({
  initialMarkdown: z.string().max(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH).optional(),
});

export const scaffoldDocumentInputSchema = baseScaffoldDocumentInputSchema.extend({
  introMarkdown: z.string().max(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH).optional(),
  tags: documentTagsArraySchema.default([]),
  sections: z.array(scaffoldSectionInputSchema).min(1).max(50),
});

export const patchDocumentSectionInputSchema = basePatchDocumentSectionInputSchema.superRefine(
  (val, ctx) => {
    if (val.markdown.length > DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH) {
      ctx.addIssue({
        code: "custom",
        path: ["markdown"],
        message: `Section patch markdown length (${val.markdown.length}) exceeds maximum ${DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH} UTF-16 code units`,
      });
    }
  },
);

export const createDocumentInputSchema = baseCreateDocumentInputSchema.extend({
  tags: documentTagsArraySchema.default([]),
  sourceMeta: controlledSourceMetaRecordSchema.nullable().optional(),
});

export const updateDocumentInputSchema = baseUpdateDocumentInputSchema.extend({
  tags: documentTagsArraySchema.optional(),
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

export { deleteDocumentQuerySchema } from "../types/route-queries.ts";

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
