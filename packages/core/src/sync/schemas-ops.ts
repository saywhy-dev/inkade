import { z } from "zod";
import { defineLiteralSubset } from "../domain-literals.ts";
import { isKnownSyncEntityType } from "../entity-registry.ts";
import {
  attachmentIdSchema,
  documentAssetIdSchema,
  documentIdSchema,
  entityAttachmentIdSchema,
  entityCommentIdSchema,
  entityPropertySchemaIdSchema,
  entityTagIdSchema,
  linkIdSchema,
  objectIdSchema,
  outlineNodeIdSchema,
  pdfAnnotationIdSchema,
  projectIdSchema,
  projectMilestoneIdSchema,
  savedViewIdSchema,
  spaceIdSchema,
  taskIdSchema,
  templateIdSchema,
  threadBindingIdSchema,
  trashGenerationSchema,
  workflowStateIdSchema,
} from "../ids.ts";
import { normalizedTagSchema } from "../normalizers.ts";
import { isCustomEntityType } from "../open-objects/custom-entity-type-pure.ts";
import {
  customEntityTypeSchema,
  objectBlobRoleSchema,
  objectBlobSourceSchema,
  objectCapabilitySchema,
  objectDataJsonSchema,
  objectDefaultLayoutSchema,
  objectTypeIconSchema,
  OBJECT_CAPABILITIES,
  openEntityTypeSchema,
} from "../open-objects/types.ts";
import { userPreferencesPatchSchema } from "../preferences.ts";
import {
  CORE_ENTITY_TYPES,
  dailyDateSchema,
  documentKindSchema,
  entityRefSchema,
} from "../types/common.ts";
import {
  createDocumentInputSchema,
  DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH,
  documentIconSchema,
  documentSlugSchema,
  documentStatusSchema,
  documentTriagePatchSchema,
  updateDocumentInputSchema,
} from "../types/document.ts";
import {
  createEntityCommentInputSchema,
  updateEntityCommentInputSchema,
} from "../types/entity-comment.ts";
import {
  createEntityLinkInputSchema,
  updateEntityLinkInputSchema,
} from "../types/entity-link.ts";
import {
  OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH,
  OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH,
  outlineBatchCreateOpSchema,
  outlineBatchDeleteOpSchema,
  outlineBatchMoveOpSchema,
  outlineBatchUpdateOpSchema,
  outlineOrderKeySchema,
} from "../types/outline.ts";
import {
  createPdfAnnotationInputSchema,
  updatePdfAnnotationInputSchema,
} from "../types/pdf.ts";
import {
  createMilestoneInputSchema,
  createProjectInputSchema,
  updateMilestoneInputSchema,
  updateProjectInputSchema,
} from "../types/project.ts";
import {
  entityPropertySchemaFieldsArraySchema,
  propertySchemaScopeTypeSchema,
} from "../types/property-schema.ts";
import {
  createSavedViewInputSchema,
  updateSavedViewInputSchema,
} from "../types/saved-view.ts";
import { createSpaceInputSchema, updateSpaceInputSchema } from "../types/space.ts";
import {
  SYNC_LIFECYCLE_ENTITY_TYPES,
  SYNC_LIFECYCLE_TRANSITIONS,
  SYNC_MUTATION_STATUSES,
  SYNC_PULL_MODES,
  type SyncLifecycleTransition,
  type SyncMutationOp,
  type SyncOutlineBatchOperation,
} from "../types/sync.ts";
import { upsertWorkspaceTagInputSchema } from "../types/tag.ts";
import { createTaskInputSchema, updateTaskInputSchema } from "../types/task.ts";
import {
  createDocumentTemplateInputSchema,
  updateDocumentTemplateInputSchema,
} from "../types/template.ts";
import {
  createThreadBindingInputSchema,
  updateThreadBindingInputSchema,
} from "../types/thread.ts";
import {
  createWorkflowStateInputSchema,
  updateWorkflowStateInputSchema,
} from "../types/workflow.ts";
import { isPlainRecord } from "../utils/object.ts";
import { OUTLINE_BATCH_MAX_OPS } from "./budgets.ts";
import { addProtectedServerFieldIssues } from "./protected-fields.ts";

export const syncEntityTypeSchema = z
  .string()
  .refine(isKnownSyncEntityType, "Expected a known Sync V3 entity type or custom:<slug>");

export const syncPullModeSchema = z.enum(SYNC_PULL_MODES.values);
export const syncMutationStatusSchema = z.enum(SYNC_MUTATION_STATUSES.values);

export const boundedEntityIdSchema = z.string().trim().min(1).max(160);
export const sha256HexSchema = z
  .string()
  .trim()
  .regex(/^[0-9a-f]{64}$/i, "Expected 64-character hex SHA-256");

function strictWithAllowedKeys<T extends z.ZodType>(
  schema: T,
  allowedKeys: ReadonlySet<string>,
): z.ZodType<z.output<T>, unknown> {
  return z
    .unknown()
    .superRefine((raw, ctx) => {
      if (!isPlainRecord(raw)) return;
      for (const key of Object.keys(raw)) {
        if (!allowedKeys.has(key)) {
          ctx.addIssue({
            code: "custom",
            path: [key],
            message: `Unrecognized key "${key}" in strict sync payload`,
          });
        }
      }
    })
    .pipe(schema);
}

const syncOutlineBatchOperationSchema = z.discriminatedUnion("op", [
  outlineBatchCreateOpSchema.extend({
    id: outlineNodeIdSchema.optional(),
    explicitOrderKey: outlineOrderKeySchema.optional(),
  }),
  outlineBatchUpdateOpSchema,
  outlineBatchMoveOpSchema.extend({
    explicitOrderKey: outlineOrderKeySchema.optional(),
  }),
  outlineBatchDeleteOpSchema,
]) as unknown as z.ZodType<SyncOutlineBatchOperation>;

const syncDailyAppendInputSchema = z
  .object({
    contentMarkdown: z.string().max(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH),
    noteMarkdown: z.string().max(OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH).optional(),
    checked: z.boolean().nullable().optional(),
    collapsed: z.boolean().optional(),
    parentNodeId: outlineNodeIdSchema.nullable().optional(),
    orderKey: outlineOrderKeySchema.optional(),
    embeddedEntity: entityRefSchema.nullable().optional(),
  })
  .strict();

const objectTypeCreatePayloadSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    pluralName: z.string().trim().min(1).max(80),
    icon: objectTypeIconSchema.nullable().optional(),
    description: z.string().max(500).optional(),
    capabilities: z.array(objectCapabilitySchema).max(OBJECT_CAPABILITIES.values.length).optional(),
    defaultLayout: objectDefaultLayoutSchema.optional(),
    allowAgentWrite: z.boolean().optional(),
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict();

const objectTypePatchPayloadSchema = z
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

const syncDocumentUpsertPayloadSchema = z
  .object({
    spaceId: spaceIdSchema,
    kind: documentKindSchema,
    title: z.string().trim().max(300).default(""),
    icon: documentIconSchema.nullable().optional(),
    docStatus: documentStatusSchema.nullable().optional(),
    slug: documentSlugSchema.optional(),
    dailyDate: dailyDateSchema.nullable().optional(),
    tags: z.array(z.string().trim().min(1)).default([]),
    sourceUrl: createDocumentInputSchema.shape.sourceUrl,
    sourceMeta: createDocumentInputSchema.shape.sourceMeta,
    properties: createDocumentInputSchema.shape.properties,
    pinned: z.boolean().default(false),
    referencedAttachmentIds: z.array(attachmentIdSchema).max(500).optional(),
    contentMarkdown: z.string().max(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH).optional(),
    contentBlobSha256: sha256HexSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasMarkdown = val.contentMarkdown !== undefined;
    const hasBlob = val.contentBlobSha256 !== undefined;
    if (hasMarkdown === hasBlob) {
      ctx.addIssue({
        code: "custom",
        path: [hasMarkdown ? "contentBlobSha256" : "contentMarkdown"],
        message: "Document upsert requires exactly one of contentMarkdown or contentBlobSha256",
      });
    }
  });

const syncDocumentMetaPatchSchema = z
  .object({
    title: z.string().trim().max(300).optional(),
    icon: documentIconSchema.nullable().optional(),
    docStatus: documentStatusSchema.nullable().optional(),
    slug: documentSlugSchema.optional(),
    spaceId: spaceIdSchema.optional(),
    pinned: z.boolean().optional(),
    sourceUrl: updateDocumentInputSchema.shape.sourceUrl,
    sourceMeta: updateDocumentInputSchema.shape.sourceMeta,
    addTags: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
    removeTags: z.array(z.string().trim().min(1).max(120)).max(200).optional(),
    propertiesPatch: z.record(z.string(), z.unknown()).optional(),
    triagePatch: z.strictObject(documentTriagePatchSchema.shape).optional(),
    syncBacklinks: z.boolean().optional(),
  })
  .strict();

const openObjectUpsertPayloadSchema = z
  .object({
    spaceId: spaceIdSchema.nullable().optional(),
    parentId: objectIdSchema.nullable().optional(),
    title: z.string().trim().min(1).max(500),
    summary: z.string().max(4000).optional(),
    icon: z.string().trim().min(1).max(64).nullable().optional(),
    coverBlobId: attachmentIdSchema.nullable().optional(),
    data: objectDataJsonSchema.optional(),
  })
  .strict();

const openObjectPatchPayloadSchema = z
  .object({
    spaceId: spaceIdSchema.nullable().optional(),
    parentId: objectIdSchema.nullable().optional(),
    title: z.string().trim().min(1).max(500).optional(),
    summary: z.string().max(4000).optional(),
    icon: z.string().trim().min(1).max(64).nullable().optional(),
    coverBlobId: attachmentIdSchema.nullable().optional(),
    data: objectDataJsonSchema.optional(),
    expectedVersion: z.number().int().positive().optional(),
  })
  .strict();

const syncProjectMilestoneUpsertPayloadSchema = z.union([
  z.strictObject({
    ...createMilestoneInputSchema.shape,
    projectId: projectIdSchema,
  }),
  z.strictObject({
    ...updateMilestoneInputSchema.shape,
    projectId: projectIdSchema,
  }),
]);

const syncDocumentAssetUpsertPayloadSchema = z.union([
  z.strictObject({
    ...createPdfAnnotationInputSchema.shape,
    annotationId: pdfAnnotationIdSchema,
    documentId: documentIdSchema,
    noteNodeId: outlineNodeIdSchema.nullable().optional(),
  }),
  z.strictObject({
    ...updatePdfAnnotationInputSchema.shape,
    annotationId: pdfAnnotationIdSchema,
    documentId: documentIdSchema,
    noteNodeId: outlineNodeIdSchema.nullable().optional(),
  }),
]);

const strictTaskCreateSchema = strictWithAllowedKeys(
  createTaskInputSchema,
  new Set(Object.keys(createTaskInputSchema.shape)),
);
const strictTaskUpdateSchema = strictWithAllowedKeys(
  updateTaskInputSchema,
  new Set(Object.keys(updateTaskInputSchema.shape)),
);
const strictWorkflowCreateSchema = strictWithAllowedKeys(
  createWorkflowStateInputSchema,
  new Set(Object.keys(createWorkflowStateInputSchema.shape)),
);
const strictWorkflowUpdateSchema = z.strictObject(updateWorkflowStateInputSchema.shape);

const strictCommentCreateSchema = strictWithAllowedKeys(
  createEntityCommentInputSchema,
  new Set(
    Object.keys(createEntityCommentInputSchema.shape).filter(
      (key) => key !== "authorType" && key !== "authorName",
    ),
  ),
);
const strictLinkCreateSchema = strictWithAllowedKeys(
  createEntityLinkInputSchema,
  new Set(Object.keys(createEntityLinkInputSchema.shape)),
);

const syncThreadBindingUpsertInputSchema = z.union([
  z.strictObject({
    anchor: createThreadBindingInputSchema.shape.anchor,
    adeKind: createThreadBindingInputSchema.shape.adeKind,
    externalWorkspaceId: createThreadBindingInputSchema.shape.externalWorkspaceId,
    externalThreadId: createThreadBindingInputSchema.shape.externalThreadId,
    deepLink: createThreadBindingInputSchema.shape.deepLink,
    title: createThreadBindingInputSchema.shape.title,
    status: createThreadBindingInputSchema.shape.status,
    runningSince: createThreadBindingInputSchema.shape.runningSince,
    lastSummary: createThreadBindingInputSchema.shape.lastSummary,
    unreadResult: createThreadBindingInputSchema.shape.unreadResult,
    parentBindingId: createThreadBindingInputSchema.shape.parentBindingId,
    progressSteps: createThreadBindingInputSchema.shape.progressSteps,
    activities: createThreadBindingInputSchema.shape.activities,
    pendingApproval: createThreadBindingInputSchema.shape.pendingApproval,
    steeringQueue: createThreadBindingInputSchema.shape.steeringQueue,
    leaseExpiresAt: createThreadBindingInputSchema.shape.leaseExpiresAt,
  }),
  z.strictObject(updateThreadBindingInputSchema.shape),
]);

function makeUpsertOpSchema(
  entityType: string,
  entityIdSchema: z.ZodType,
  payloadSchema: z.ZodType,
): z.ZodType {
  return z
    .object({
      op: z.literal("object.upsert"),
      entityType: z.literal(entityType),
      entityId: entityIdSchema,
      payload: payloadSchema,
    })
    .strict();
}

const UPSERT_OP_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  object_type: makeUpsertOpSchema(
    "object_type",
    openEntityTypeSchema,
    z.union([objectTypeCreatePayloadSchema, objectTypePatchPayloadSchema]),
  ),
  space: makeUpsertOpSchema(
    "space",
    spaceIdSchema,
    z.union([
      z.strictObject(createSpaceInputSchema.shape),
      z.strictObject(updateSpaceInputSchema.shape),
    ]),
  ),
  workflow_state: makeUpsertOpSchema(
    "workflow_state",
    workflowStateIdSchema,
    z.union([strictWorkflowCreateSchema, strictWorkflowUpdateSchema]),
  ),
  project: makeUpsertOpSchema(
    "project",
    projectIdSchema,
    z.strictObject(createProjectInputSchema.shape),
  ),
  project_milestone: makeUpsertOpSchema(
    "project_milestone",
    projectMilestoneIdSchema,
    syncProjectMilestoneUpsertPayloadSchema,
  ),
  document: makeUpsertOpSchema("document", documentIdSchema, syncDocumentUpsertPayloadSchema),
  task: makeUpsertOpSchema("task", taskIdSchema, strictTaskCreateSchema),
  document_template: makeUpsertOpSchema(
    "document_template",
    templateIdSchema,
    z.union([
      z.strictObject(createDocumentTemplateInputSchema.shape),
      z.strictObject(updateDocumentTemplateInputSchema.shape),
    ]),
  ),
  saved_view: makeUpsertOpSchema(
    "saved_view",
    savedViewIdSchema,
    z.union([
      z.strictObject(createSavedViewInputSchema.shape),
      z.strictObject(updateSavedViewInputSchema.shape),
    ]),
  ),
  workspace_tag: makeUpsertOpSchema(
    "workspace_tag",
    normalizedTagSchema,
    z.strictObject(upsertWorkspaceTagInputSchema.shape),
  ),
  document_asset: makeUpsertOpSchema(
    "document_asset",
    documentAssetIdSchema,
    syncDocumentAssetUpsertPayloadSchema,
  ),
};

const customObjectUpsertOpSchema = z
  .object({
    op: z.literal("object.upsert"),
    entityType: customEntityTypeSchema,
    entityId: objectIdSchema,
    payload: openObjectUpsertPayloadSchema,
  })
  .strict();

function makePatchOpSchema(
  entityType: string,
  entityIdSchema: z.ZodType,
  patchSchema: z.ZodType,
): z.ZodType {
  return z
    .object({
      op: z.literal("object.patch"),
      entityType: z.literal(entityType),
      entityId: entityIdSchema,
      expectedVersion: z.number().int().positive().optional(),
      patch: patchSchema,
    })
    .strict();
}

const PATCH_OP_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  document: makePatchOpSchema("document", documentIdSchema, syncDocumentMetaPatchSchema),
  task: makePatchOpSchema("task", taskIdSchema, strictTaskUpdateSchema),
  project: makePatchOpSchema("project", projectIdSchema, z.strictObject(updateProjectInputSchema.shape)),
  user_preferences: makePatchOpSchema(
    "user_preferences",
    boundedEntityIdSchema,
    z.strictObject(userPreferencesPatchSchema.shape),
  ),
  object_type: makePatchOpSchema("object_type", openEntityTypeSchema, objectTypePatchPayloadSchema),
};

const customObjectPatchOpSchema = z
  .object({
    op: z.literal("object.patch"),
    entityType: customEntityTypeSchema,
    entityId: objectIdSchema,
    expectedVersion: z.number().int().positive().optional(),
    patch: openObjectPatchPayloadSchema,
  })
  .strict();

const LIFECYCLE_ENTITY_ID_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  object_type: openEntityTypeSchema,
  space: spaceIdSchema,
  workflow_state: workflowStateIdSchema,
  project: projectIdSchema,
  project_milestone: projectMilestoneIdSchema,
  document: documentIdSchema,
  task: taskIdSchema,
  document_template: templateIdSchema,
  saved_view: savedViewIdSchema,
  document_asset: documentAssetIdSchema,
};

const LIFECYCLE_DELETE_ONLY = /*#__PURE__*/ defineLiteralSubset(SYNC_LIFECYCLE_TRANSITIONS, [
  "delete",
]).set;
const LIFECYCLE_ARCHIVE_DELETE_HARD = /*#__PURE__*/ defineLiteralSubset(
  SYNC_LIFECYCLE_TRANSITIONS,
  ["archive", "delete", "hard_delete"],
).set;
const LIFECYCLE_PROJECT_TRANSITIONS = /*#__PURE__*/ defineLiteralSubset(
  SYNC_LIFECYCLE_TRANSITIONS,
  ["archive", "restore", "delete", "hard_delete"],
).set;
const LIFECYCLE_TRASH_RESTORE_HARD = /*#__PURE__*/ defineLiteralSubset(
  SYNC_LIFECYCLE_TRANSITIONS,
  ["trash", "restore", "hard_delete"],
).set;
const LIFECYCLE_TASK_TRANSITIONS = /*#__PURE__*/ defineLiteralSubset(
  SYNC_LIFECYCLE_TRANSITIONS,
  ["trash", "restore", "delete", "hard_delete"],
).set;

const ALLOWED_LIFECYCLE_TRANSITIONS: Readonly<Record<string, ReadonlySet<SyncLifecycleTransition>>> = {
  object_type: LIFECYCLE_DELETE_ONLY,
  space: LIFECYCLE_ARCHIVE_DELETE_HARD,
  workflow_state: LIFECYCLE_DELETE_ONLY,
  project: LIFECYCLE_PROJECT_TRANSITIONS,
  project_milestone: LIFECYCLE_DELETE_ONLY,
  document: LIFECYCLE_TRASH_RESTORE_HARD,
  task: LIFECYCLE_TASK_TRANSITIONS,
  document_template: LIFECYCLE_DELETE_ONLY,
  saved_view: LIFECYCLE_DELETE_ONLY,
  document_asset: LIFECYCLE_DELETE_ONLY,
  custom: LIFECYCLE_TRASH_RESTORE_HARD,
};

const syncLifecycleTransitionParamsSchema = z
  .object({
    fallbackStateId: workflowStateIdSchema.optional(),
    projectId: projectIdSchema.optional(),
    annotationId: pdfAnnotationIdSchema.optional(),
    documentId: documentIdSchema.optional(),
    archived: z.boolean().optional(),
    expectedTrashGeneration: trashGenerationSchema.optional(),
  })
  .strict();

const objectLifecycleBaseSchema = z
  .object({
    op: z.literal("object.lifecycle"),
    entityType: z.union([
      z.enum(SYNC_LIFECYCLE_ENTITY_TYPES.values),
      customEntityTypeSchema,
    ]),
    entityId: boundedEntityIdSchema,
    transition: z.enum(SYNC_LIFECYCLE_TRANSITIONS.values),
    expectedVersion: z.number().int().positive().optional(),
    transitionParams: syncLifecycleTransitionParamsSchema.optional(),
  })
  .strict();

function validateLifecycleParams(
  val: z.infer<typeof objectLifecycleBaseSchema>,
  ctx: z.RefinementCtx,
): void {
  const isCustom = isCustomEntityType(val.entityType);
  const idSchema = isCustom ? objectIdSchema : LIFECYCLE_ENTITY_ID_SCHEMAS[val.entityType];
  if (!idSchema || !idSchema.safeParse(val.entityId).success) {
    ctx.addIssue({
      code: "custom",
      path: ["entityId"],
      message: `Invalid entityId "${val.entityId}" for lifecycle entityType "${val.entityType}"`,
    });
  }
  const allowed = ALLOWED_LIFECYCLE_TRANSITIONS[isCustom ? "custom" : val.entityType];
  if (!allowed?.has(val.transition)) {
    ctx.addIssue({
      code: "custom",
      path: ["transition"],
      message: `Lifecycle transition "${val.transition}" is not supported for "${val.entityType}"`,
    });
  }
  if (val.entityType === CORE_ENTITY_TYPES.byKey.WorkflowState && !val.transitionParams?.fallbackStateId) {
    ctx.addIssue({
      code: "custom",
      path: ["transitionParams", "fallbackStateId"],
      message: "workflow_state delete requires transitionParams.fallbackStateId",
    });
  }
  if (val.entityType === CORE_ENTITY_TYPES.byKey.ProjectMilestone && !val.transitionParams?.projectId) {
    ctx.addIssue({
      code: "custom",
      path: ["transitionParams", "projectId"],
      message: "project_milestone delete requires transitionParams.projectId",
    });
  }
  if (
    val.entityType === CORE_ENTITY_TYPES.byKey.DocumentAsset &&
    (!val.transitionParams?.annotationId || !val.transitionParams?.documentId)
  ) {
    ctx.addIssue({
      code: "custom",
      path: ["transitionParams"],
      message: "document_asset annotation delete requires transitionParams.annotationId and documentId",
    });
  }
  const hasExpectedTrashGeneration = val.transitionParams?.expectedTrashGeneration !== undefined;
  if (val.entityType === CORE_ENTITY_TYPES.byKey.Document && val.transition === SYNC_LIFECYCLE_TRANSITIONS.byKey.HardDelete) {
    if (!val.transitionParams?.expectedTrashGeneration) {
      ctx.addIssue({
        code: "custom",
        path: ["transitionParams", "expectedTrashGeneration"],
        message: "document hard_delete requires transitionParams.expectedTrashGeneration",
      });
    }
  } else if (hasExpectedTrashGeneration) {
    ctx.addIssue({
      code: "custom",
      path: ["transitionParams", "expectedTrashGeneration"],
      message: "transitionParams.expectedTrashGeneration is only allowed for document hard_delete",
    });
  }
}

const objectLifecycleOpSchema = objectLifecycleBaseSchema.superRefine(validateLifecycleParams);

const RELATION_OP_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  "entity_tag:attach": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("entity_tag"),
      action: z.literal("attach"),
      entityId: entityTagIdSchema,
      spaceId: spaceIdSchema.optional(),
      targetType: openEntityTypeSchema,
      targetId: boundedEntityIdSchema,
      tagKey: normalizedTagSchema,
    })
    .strict(),
  "entity_tag:detach": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("entity_tag"),
      action: z.literal("detach"),
      entityId: entityTagIdSchema,
      targetType: openEntityTypeSchema,
      targetId: boundedEntityIdSchema,
      tagKey: normalizedTagSchema,
    })
    .strict(),
  "entity_link:create": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("entity_link"),
      action: z.literal("create"),
      entityId: linkIdSchema,
      input: strictLinkCreateSchema,
    })
    .strict(),
  "entity_link:update": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("entity_link"),
      action: z.literal("update"),
      entityId: linkIdSchema,
      expectedVersion: z.number().int().positive().optional(),
      patch: z.strictObject(updateEntityLinkInputSchema.shape),
    })
    .strict(),
  "entity_link:delete": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("entity_link"),
      action: z.literal("delete"),
      entityId: linkIdSchema,
    })
    .strict(),
  "entity_comment:create": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("entity_comment"),
      action: z.literal("create"),
      entityId: entityCommentIdSchema,
      targetType: openEntityTypeSchema,
      targetId: boundedEntityIdSchema,
      spaceId: spaceIdSchema.optional(),
      input: strictCommentCreateSchema,
    })
    .strict(),
  "entity_comment:update": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("entity_comment"),
      action: z.literal("update"),
      entityId: entityCommentIdSchema,
      expectedVersion: z.number().int().positive().optional(),
      patch: z.strictObject(updateEntityCommentInputSchema.shape),
    })
    .strict(),
  "entity_comment:delete": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("entity_comment"),
      action: z.literal("delete"),
      entityId: entityCommentIdSchema,
    })
    .strict(),
  "object_blob:bind": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("object_blob"),
      action: z.literal("bind"),
      entityId: entityAttachmentIdSchema,
      blobId: attachmentIdSchema,
      targetType: openEntityTypeSchema,
      targetId: boundedEntityIdSchema,
      role: objectBlobRoleSchema,
      source: objectBlobSourceSchema.optional(),
      sourceRefId: z.string().trim().max(160).optional(),
    })
    .strict(),
  "object_blob:unbind": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("object_blob"),
      action: z.literal("unbind"),
      entityId: entityAttachmentIdSchema,
      blobId: attachmentIdSchema,
      targetType: openEntityTypeSchema,
      targetId: boundedEntityIdSchema,
      role: objectBlobRoleSchema.optional(),
      sourceRefId: z.string().trim().max(160).optional(),
    })
    .strict(),
  "entity_property_schema:upsert": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("entity_property_schema"),
      action: z.literal("upsert"),
      entityId: entityPropertySchemaIdSchema,
      entityType: openEntityTypeSchema,
      scopeType: propertySchemaScopeTypeSchema,
      scopeId: z.string().trim().min(1).max(128).nullable().optional(),
      fields: entityPropertySchemaFieldsArraySchema,
    })
    .strict(),
  "entity_property_schema:delete": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("entity_property_schema"),
      action: z.literal("delete"),
      entityId: entityPropertySchemaIdSchema,
    })
    .strict(),
  "thread_binding:upsert": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("thread_binding"),
      action: z.literal("upsert"),
      entityId: threadBindingIdSchema,
      targetType: openEntityTypeSchema,
      targetId: boundedEntityIdSchema,
      spaceId: spaceIdSchema.optional(),
      input: syncThreadBindingUpsertInputSchema,
    })
    .strict(),
  "thread_binding:delete": z
    .object({
      op: z.literal("relation.mutate"),
      relation: z.literal("thread_binding"),
      action: z.literal("delete"),
      entityId: threadBindingIdSchema,
      targetType: openEntityTypeSchema.optional(),
      targetId: boundedEntityIdSchema.optional(),
    })
    .strict(),
};

const prosePatchOpSchema = z
  .object({
    op: z.literal("prose.patch"),
    documentId: documentIdSchema,
    baseVersion: z.number().int().min(0),
    baseContentSha256: sha256HexSchema,
    contentSha256: sha256HexSchema.optional(),
    referencedAttachmentIds: z.array(attachmentIdSchema).max(500),
    contentMarkdown: z.string().max(DOCUMENT_CONTENT_MARKDOWN_MAX_LENGTH).optional(),
    contentBlobSha256: sha256HexSchema.optional(),
  })
  .strict()
  .superRefine((val, ctx) => {
    const hasMarkdown = val.contentMarkdown !== undefined;
    const hasBlob = val.contentBlobSha256 !== undefined;
    if (hasMarkdown === hasBlob) {
      ctx.addIssue({
        code: "custom",
        path: [hasMarkdown ? "contentBlobSha256" : "contentMarkdown"],
        message: "prose.patch requires exactly one of contentMarkdown or contentBlobSha256",
      });
    }
  });

const outlineBatchOpSchema = z
  .object({
    op: z.literal("outline.batch"),
    entityId: documentIdSchema,
    dailyDate: dailyDateSchema.optional(),
    baseVersion: z.number().int().min(0).optional(),
    operations: z.array(syncOutlineBatchOperationSchema).min(1).max(OUTLINE_BATCH_MAX_OPS),
  })
  .strict();

const dailyAppendOpSchema = z
  .object({
    op: z.literal("daily.append"),
    entityId: boundedEntityIdSchema,
    date: dailyDateSchema,
    nodeId: outlineNodeIdSchema,
    input: syncDailyAppendInputSchema,
  })
  .strict();

function validateRawProtectedFields(raw: Record<string, unknown>, ctx: z.RefinementCtx): boolean {
  const before = ctx.issues.length;
  addProtectedServerFieldIssues(raw, ctx);
  for (const nestedKey of ["payload", "patch", "input", "transitionParams"] as const) {
    if (nestedKey in raw) {
      addProtectedServerFieldIssues(raw[nestedKey], ctx, [nestedKey]);
    }
  }
  return ctx.issues.length === before;
}

function resolveMutationSchema(raw: Record<string, unknown>): z.ZodType | null {
  switch (raw.op) {
    case "object.upsert": {
      const et = raw.entityType;
      if (typeof et !== "string") return null;
      return isCustomEntityType(et)
        ? customObjectUpsertOpSchema
        : (UPSERT_OP_SCHEMAS[et] ?? null);
    }
    case "object.patch": {
      const et = raw.entityType;
      if (typeof et !== "string") return null;
      return isCustomEntityType(et)
        ? customObjectPatchOpSchema
        : (PATCH_OP_SCHEMAS[et] ?? null);
    }
    case "object.lifecycle":
      return objectLifecycleOpSchema;
    case "relation.mutate": {
      if (typeof raw.relation !== "string" || typeof raw.action !== "string") return null;
      return RELATION_OP_SCHEMAS[`${raw.relation}:${raw.action}`] ?? null;
    }
    case "prose.patch":
      return prosePatchOpSchema;
    case "outline.batch":
      return outlineBatchOpSchema;
    case "daily.append":
      return dailyAppendOpSchema;
    default:
      return null;
  }
}

export const syncMutationOpSchema: z.ZodType<SyncMutationOp, unknown> = z
  .unknown()
  .transform((raw, ctx): SyncMutationOp => {
    if (!isPlainRecord(raw)) {
      ctx.addIssue({ code: "custom", message: "Sync mutation op must be a plain object" });
      return z.NEVER;
    }
    if (!validateRawProtectedFields(raw, ctx)) {
      return z.NEVER;
    }
    const targetSchema = resolveMutationSchema(raw);
    if (!targetSchema) {
      const opLabel = typeof raw.op === "string" ? raw.op : JSON.stringify(raw.op ?? null);
      ctx.addIssue({
        code: "custom",
        path: ["op"],
        message: `Unsupported or malformed Sync V3 mutation op "${opLabel}"`,
      });
      return z.NEVER;
    }
    const parsed = targetSchema.safeParse(raw);
    if (!parsed.success) {
      for (const issue of parsed.error.issues) {
        ctx.addIssue({ ...issue });
      }
      return z.NEVER;
    }
    return parsed.data as SyncMutationOp;
  });
