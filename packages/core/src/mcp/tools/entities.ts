import { z } from "zod";
import {
  ID_PREFIXES,
  attachmentIdSchema,
  linkIdSchema,
  objectIdSchema,
  projectIdSchema,
  workflowStateIdSchema,
} from "../../ids.ts";
import { defineLiteralSubset } from "../../domain-literals.ts";
import {
  CORE_ENTITY_TYPES,
  ENTITY_LINK_REANCHOR_STATUSES,
  ENTITY_LINK_RELATION_KINDS,
  documentVisibilitySchema,
  entityLinkAnchorSchema,
  entityLinkReanchorStatusSchema,
  entityLinkRelationKindSchema,
  sortDirectionSchema,
} from "../../types/index.ts";
import {
  OBJECT_CAPABILITIES,
  objectCapabilitySchema,
  objectDefaultLayoutSchema,
  openEntityTypeSchema,
} from "../../open-objects/types.ts";
import { contentTrustTierSchema } from "../../types/index.ts";
import { mcpGenericRecordSchema, mcpSpaceRefSchema } from "../schemas.ts";
import { defineToolDefinition, INKADE_TOOL_ACTION_CATEGORIES } from "../tool-builder.ts";
import { MCP_TOOLSETS } from "../toolsets.ts";
import { mcpResponseFormatSchema } from "../toolsets.ts";
import { TOKEN_PERMISSIONS } from "../../domain-constants-pure.ts";

const LINK_RELATIONS_LABEL = ENTITY_LINK_RELATION_KINDS.values.map((k) => `'${k}'`).join("|");
const LINK_REANCHOR_LABEL = ENTITY_LINK_REANCHOR_STATUSES.values.map((s) => `'${s}'`).join("|");

const GUIDANCE_SCOPE_TYPES = /*#__PURE__*/ defineLiteralSubset(CORE_ENTITY_TYPES, [
  "space",
  "project",
]);

const guidanceMetaItemSchema = z.object({
  scopeType: z.enum(GUIDANCE_SCOPE_TYPES.values),
  scopeId: z.string(),
  guidanceDocId: z.string(),
  title: z.string(),
  trustTier: z.string(),
  ownerAttested: z.boolean(),
  tokenEstimate: z.number(),
});

const polymorphicEntityIdDescription = (role: string): string =>
  `${role} (${ID_PREFIXES.document}_*, ${ID_PREFIXES.task}_*, ${ID_PREFIXES.project}_*, ${ID_PREFIXES.outlineNode}_*, etc.).`;

/**
 * Strict handler-boundary schema for `manage_entity_link` enforcing action-specific required fields
 * while keeping the exported MCP tool `inputSchema` flat for broad host JSON-Schema compatibility.
 */
export const manageEntityLinkStrictSchema = z
  .discriminatedUnion("action", [
    z.object({
      action: z.literal("list"),
      srcType: openEntityTypeSchema.optional(),
      srcId: z.string().trim().min(1).max(160).optional(),
      dstType: openEntityTypeSchema.optional(),
      dstId: z.string().trim().min(1).max(160).nullable().optional(),
      relationKind: entityLinkRelationKindSchema.optional(),
      includeUnresolved: z.boolean().optional(),
      limit: z.number().int().min(1).max(500).optional(),
    }),
    z.object({
      action: z.literal("create"),
      srcType: openEntityTypeSchema,
      srcId: z.string().trim().min(1).max(160),
      dstType: openEntityTypeSchema,
      dstId: z.string().trim().min(1).max(160).nullable().optional(),
      dstUnresolvedKey: z.string().trim().min(1).max(300).nullable().optional(),
      relationKind: entityLinkRelationKindSchema.optional(),
      anchor: entityLinkAnchorSchema.nullable().optional(),
    }),
    z.object({
      action: z.literal("update"),
      linkId: linkIdSchema,
      dstType: openEntityTypeSchema.optional(),
      dstId: z.string().trim().min(1).max(160).nullable().optional(),
      dstUnresolvedKey: z.string().trim().min(1).max(300).nullable().optional(),
      relationKind: entityLinkRelationKindSchema.optional(),
      anchor: entityLinkAnchorSchema.nullable().optional(),
      reanchorStatus: entityLinkReanchorStatusSchema.optional(),
      expectedVersion: z.number().int().positive().optional(),
    }),
    z.object({
      action: z.literal("delete"),
      linkId: linkIdSchema,
    }),
  ])
  .superRefine((val, ctx) => {
    if (val.action === "create" && !val.dstId && !val.dstUnresolvedKey) {
      ctx.addIssue({
        code: "custom",
        path: ["dstId"],
        message: "Either dstId or dstUnresolvedKey must be provided when action is 'create'",
      });
    }
  });
export type ManageEntityLinkStrictInput = z.infer<typeof manageEntityLinkStrictSchema>;

/**
 * Strict handler-boundary schema for `manage_object_type` enforcing action-specific required fields
 * while keeping the exported MCP tool `inputSchema` flat for broad host JSON-Schema compatibility.
 */
export const manageObjectTypeStrictSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("list"),
  }),
  z.object({
    action: z.literal("get"),
    typeId: openEntityTypeSchema,
  }),
  z.object({
    action: z.literal("create"),
    typeId: openEntityTypeSchema,
    name: z.string().trim().min(1).max(80),
    pluralName: z.string().trim().min(1).max(80),
    icon: z.string().trim().min(1).max(64).optional(),
    description: z.string().max(500).optional(),
    capabilities: z.array(objectCapabilitySchema).max(OBJECT_CAPABILITIES.values.length).optional(),
    defaultLayout: objectDefaultLayoutSchema.optional(),
    allowAgentWrite: z.boolean().optional(),
  }),
  z.object({
    action: z.literal("update"),
    typeId: openEntityTypeSchema,
    name: z.string().trim().min(1).max(80).optional(),
    pluralName: z.string().trim().min(1).max(80).optional(),
    icon: z.string().trim().min(1).max(64).optional(),
    description: z.string().max(500).optional(),
    capabilities: z.array(objectCapabilitySchema).max(OBJECT_CAPABILITIES.values.length).optional(),
    defaultLayout: objectDefaultLayoutSchema.optional(),
    allowAgentWrite: z.boolean().optional(),
    expectedVersion: z.number().int().positive().optional(),
  }),
  z.object({
    action: z.literal("delete"),
    typeId: openEntityTypeSchema,
    expectedVersion: z.number().int().positive().optional(),
  }),
]);
export type ManageObjectTypeStrictInput = z.infer<typeof manageObjectTypeStrictSchema>;

/**
 * Strict handler-boundary schema for `manage_object` enforcing action-specific required fields
 * while keeping the exported MCP tool `inputSchema` flat for broad host JSON-Schema compatibility.
 */
export const manageObjectStrictSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("list"),
    typeId: openEntityTypeSchema.optional(),
    spaceId: mcpSpaceRefSchema.optional(),
    trustTier: contentTrustTierSchema.optional(),
  }),
  z.object({
    action: z.literal("get"),
    objectId: objectIdSchema,
  }),
  z.object({
    action: z.literal("create"),
    typeId: openEntityTypeSchema,
    spaceId: mcpSpaceRefSchema.optional(),
    title: z.string().trim().min(1).max(500),
    summary: z.string().max(4000).optional(),
    icon: z.string().trim().min(1).max(64).optional(),
    coverBlobId: attachmentIdSchema.nullable().optional(),
    trustTier: contentTrustTierSchema.optional(),
    visibility: documentVisibilitySchema.optional(),
    data: mcpGenericRecordSchema.optional(),
  }),
  z.object({
    action: z.literal("update"),
    objectId: objectIdSchema,
    typeId: openEntityTypeSchema.optional(),
    spaceId: mcpSpaceRefSchema.optional(),
    title: z.string().trim().min(1).max(500).optional(),
    summary: z.string().max(4000).optional(),
    icon: z.string().trim().min(1).max(64).optional(),
    coverBlobId: attachmentIdSchema.nullable().optional(),
    trustTier: contentTrustTierSchema.optional(),
    visibility: documentVisibilitySchema.optional(),
    data: mcpGenericRecordSchema.optional(),
    expectedVersion: z.number().int().positive().optional(),
  }),
  z.object({
    action: z.literal("trash"),
    objectId: objectIdSchema,
  }),
  z.object({
    action: z.literal("restore"),
    objectId: objectIdSchema,
  }),
  z.object({
    action: z.literal("hard_delete"),
    objectId: objectIdSchema,
  }),
]);
export type ManageObjectStrictInput = z.infer<typeof manageObjectStrictSchema>;

export const ENTITIES_MCP_TOOL_DEFINITIONS = {
  discover_schema: defineToolDefinition({
    mcpName: "discover_schema",
    title: "Discover Entity Schema & Guidance",
    toolset: MCP_TOOLSETS.byKey.Entities,
    description:
      "Return visible spaces, entity registry descriptors, workflow states, custom property schemas, and attested guidance metadata (never guidance body text).",
    whenToUse:
      "Inspect entity capabilities, valid workflow state IDs, property fields, and guidanceDocId pointers before querying or mutating.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      spaceId: mcpSpaceRefSchema
        .optional()
        .describe(`Optional Space ID (${ID_PREFIXES.space}_*), slug, or path to scope schema and guidance metadata.`),
      projectId: projectIdSchema
        .optional()
        .describe(`Optional Project ID (${ID_PREFIXES.project}_*) to include project-scoped states, fields, and guidance metadata.`),
      entityType: openEntityTypeSchema
        .optional()
        .describe("Optional EntityType filter (e.g. 'document', 'task', 'custom:media_asset')."),
      includeGuidanceMeta: z
        .boolean()
        .default(true)
        .describe("Include hierarchical guidance metadata only (default true; body omitted)."),
      includeWorkflowStates: z
        .boolean()
        .default(true)
        .describe("Include workflow states (default true)."),
      includePropertySchemas: z
        .boolean()
        .default(true)
        .describe("Include custom property schemas (default true)."),
    },
    outputShape: {
      spaces: z.array(mcpGenericRecordSchema),
      entityTypes: z.array(mcpGenericRecordSchema),
      workflowStates: z.array(mcpGenericRecordSchema).optional(),
      propertySchemas: z.array(mcpGenericRecordSchema).optional(),
      guidanceDocs: z.array(guidanceMetaItemSchema).optional(),
    },
  }),

  query_entities: defineToolDefinition({
    mcpName: "query_entities",
    title: "Query Workspace Entities",
    toolset: MCP_TOOLSETS.byKey.Entities,
    description:
      "Unified cursor-paginated query across document, task, project, entity_comment, and entity_link entities.",
    whenToUse:
      "Filter and list structured workspace records by space, project, workflow state, tags, or custom property filters.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Read,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Read,
    mutating: false,
    openWorldHint: false,
    inputShape: {
      entityTypes: z
        .array(openEntityTypeSchema)
        .min(1)
        .max(5)
        .optional()
        .describe("Entity types to query (built-in types or `custom:<slug>`)."),
      spaceId: mcpSpaceRefSchema.optional(),
      projectId: projectIdSchema.optional().describe(`Filter by Project ID (${ID_PREFIXES.project}_*).`),
      statusId: workflowStateIdSchema.optional().describe(`Filter by WorkflowState ID (${ID_PREFIXES.workflowState}_*).`),
      tags: z.array(z.string().trim().min(1).max(120)).max(20).optional().describe("Tag filters (no '#')."),
      q: z.string().trim().max(300).optional().describe("Optional text substring filter."),
      propertyFilters: mcpGenericRecordSchema
        .optional()
        .describe("Custom property filters ({ fieldKey: value | { op, value } })."),
      sortBy: z.string().trim().min(1).max(64).optional().describe("Sortable field name from discover_schema."),
      sortDir: sortDirectionSchema.optional().describe("Sort direction ('asc' or 'desc')."),
      cursor: z.string().trim().min(1).max(500).optional().describe("Opaque cursor from previous page."),
      limit: z.number().int().min(1).max(100).default(50).describe("Page size (1–100; default 50)."),
      responseFormat: mcpResponseFormatSchema,
    },
    outputShape: {
      items: z.array(mcpGenericRecordSchema),
      hasMore: z.boolean(),
      nextCursor: z.string().nullable(),
      trustTier: z.string().optional(),
      untrustedDataNotice: z.string().optional(),
    },
  }),

  manage_entity_link: defineToolDefinition({
    mcpName: "manage_entity_link",
    title: "Manage Entity Links",
    toolset: MCP_TOOLSETS.byKey.Entities,
    description:
      "List, create, update, or delete directed entity links across documents, tasks, projects, and outline nodes.",
    whenToUse: "Inspect or mutate knowledge/dependency links (`wikilink`, `embeds`, `blocks`, `relates_to`, `governs`).",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["entity_link"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    strictInputSchema: manageEntityLinkStrictSchema,
    inputShape: {
      action: z.enum(["list", "create", "update", "delete"]).describe("'list', 'create', 'update', or 'delete'."),
      linkId: linkIdSchema
        .optional()
        .describe(`Entity link ID (${ID_PREFIXES.link}_*); required for update/delete.`),
      srcType: openEntityTypeSchema.optional().describe("Source entity type (required for create; supports `custom:<slug>`)."),
      srcId: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe(polymorphicEntityIdDescription("Source entity ID; required for create")),
      dstType: openEntityTypeSchema.optional().describe("Target entity type (required for create; supports `custom:<slug>`)."),
      dstId: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .nullable()
        .optional()
        .describe(polymorphicEntityIdDescription("Target entity ID or null")),
      dstUnresolvedKey: z
        .string()
        .trim()
        .min(1)
        .max(300)
        .nullable()
        .optional()
        .describe("Unresolved target slug/title when dstId is null."),
      relationKind: entityLinkRelationKindSchema
        .optional()
        .describe(`Relation kind: ${LINK_RELATIONS_LABEL} (default 'relates_to' on create).`),
      anchor: entityLinkAnchorSchema
        .nullable()
        .optional()
        .describe("Optional anchor metadata (anchorText, contextSnippet, lineNumber, blockKey, nodeId, quote)."),
      reanchorStatus: entityLinkReanchorStatusSchema
        .optional()
        .describe(`Reanchor status on update (${LINK_REANCHOR_LABEL}).`),
      includeUnresolved: z.boolean().optional().describe("Include unresolved links on list (default true)."),
      expectedVersion: z.number().int().positive().optional().describe("Optimistic lock version on update."),
      limit: z.number().int().min(1).max(500).optional().describe("Max results on list (1–500; default 100)."),
    },
    refineInput: (schema) =>
      schema.superRefine((val, ctx) => {
        if (val.action === "create") {
          if (!val.srcType || !val.srcId || !val.dstType) {
            ctx.addIssue({
              code: "custom",
              path: ["srcType"],
              message: "srcType, srcId, and dstType are required when action is 'create'",
            });
          }
          if (!val.dstId && !val.dstUnresolvedKey) {
            ctx.addIssue({
              code: "custom",
              path: ["dstId"],
              message: "Either dstId or dstUnresolvedKey must be provided when action is 'create'",
            });
          }
        }
        if ((val.action === "update" || val.action === "delete") && !val.linkId) {
          ctx.addIssue({
            code: "custom",
            path: ["linkId"],
            message: `linkId is required when action is '${val.action}'`,
          });
        }
      }),
    outputShape: {
      action: z.enum(["list", "create", "update", "delete"]),
      link: mcpGenericRecordSchema.optional(),
      links: z.array(mcpGenericRecordSchema).optional(),
      deleted: z.boolean().optional(),
    },
  }),

  manage_object_type: defineToolDefinition({
    mcpName: "manage_object_type",
    title: "Manage Open Object Types",
    toolset: MCP_TOOLSETS.byKey.Entities,
    description:
      "List, get, create, update, or soft-delete workspace object types (built-in types plus `custom:<slug>`). Type mutations require owner/admin governance scope.",
    whenToUse:
      "Register or inspect a custom object type before defining its property schema or creating objects of that type.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Admin,
    requiredEntityTypes: ["object_type"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Governance,
    mutating: true,
    destructiveHint: true,
    openWorldHint: true,
    strictInputSchema: manageObjectTypeStrictSchema,
    inputShape: {
      action: z
        .enum(["list", "get", "create", "update", "delete"])
        .describe("'list', 'get', 'create', 'update', or 'delete'."),
      typeId: openEntityTypeSchema
        .optional()
        .describe("Built-in EntityType or `custom:<slug>`; required for get/update/delete."),
      name: z.string().trim().min(1).max(80).optional().describe("Display name on create/update."),
      pluralName: z.string().trim().min(1).max(80).optional().describe("Plural display name on create/update."),
      icon: z.string().trim().min(1).max(64).optional().describe("Safe semantic icon token."),
      description: z.string().max(500).optional().describe("Human-readable type description."),
      capabilities: z
        .array(objectCapabilitySchema)
        .max(OBJECT_CAPABILITIES.values.length)
        .optional()
        .describe("ENTITY_REGISTRY capability names plus ProseBody/TreeBody/WorkItem traits."),
      defaultLayout: objectDefaultLayoutSchema.optional().describe("Default layout: table, cards, or board."),
      allowAgentWrite: z
        .boolean()
        .optional()
        .describe("Explicit opt-in for external Agent writes to an unmanaged custom type (default false)."),
      expectedVersion: z.number().int().positive().optional().describe("Optimistic lock version on update/delete."),
    },
    refineInput: (schema) =>
      schema.superRefine((val, ctx) => {
        if (val.action === "create" && (!val.typeId || !val.name || !val.pluralName)) {
          ctx.addIssue({
            code: "custom",
            path: ["typeId"],
            message: "typeId, name, and pluralName are required when action is 'create'",
          });
        }
        if (["get", "update", "delete"].includes(val.action) && !val.typeId) {
          ctx.addIssue({
            code: "custom",
            path: ["typeId"],
            message: `typeId is required when action is '${val.action}'`,
          });
        }
      }),
    outputShape: {
      action: z.enum(["list", "get", "create", "update", "delete"]),
      objectType: mcpGenericRecordSchema.optional(),
      objectTypes: z.array(mcpGenericRecordSchema).optional(),
      deleted: z.boolean().optional(),
    },
  }),

  manage_object: defineToolDefinition({
    mcpName: "manage_object",
    title: "Manage Open Objects",
    toolset: MCP_TOOLSETS.byKey.Entities,
    description:
      "List, get, create, update, trash, restore, or hard-delete open objects, including `custom:<slug>` instances with typed data and authorized blob covers.",
    whenToUse:
      "Manage generic open objects after discovering their type schema; use dedicated document/task tools for built-in specialized bodies.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
    strictInputSchema: manageObjectStrictSchema,
    inputShape: {
      action: z
        .enum(["list", "get", "create", "update", "trash", "restore", "hard_delete"])
        .describe("'list', 'get', 'create', 'update', 'trash', 'restore', or 'hard_delete'."),
      objectId: objectIdSchema
        .optional()
        .describe(`Object ID (${ID_PREFIXES.object}_*); required except on list.`),
      typeId: openEntityTypeSchema
        .optional()
        .describe("Object type (built-in EntityType or `custom:<slug>`); required on create."),
      spaceId: mcpSpaceRefSchema.optional(),
      title: z.string().trim().min(1).max(500).optional().describe("Object title on create/update."),
      summary: z.string().max(4000).optional().describe("Short object summary."),
      icon: z.string().trim().min(1).max(64).optional().describe("Object icon token or null to clear."),
      coverBlobId: attachmentIdSchema
        .nullable()
        .optional()
        .describe(`Pre-authorized cover blob ID (${ID_PREFIXES.attachment}_*) or null to clear.`),
      trustTier: contentTrustTierSchema.optional().describe("Content trust tier for scoped writes."),
      visibility: documentVisibilitySchema.optional().describe("'user' or 'system_hidden'."),
      data: mcpGenericRecordSchema.optional().describe("Typed open fields validated against discover_schema."),
      expectedVersion: z.number().int().positive().optional().describe("Optimistic lock version on update."),
    },
    refineInput: (schema) =>
      schema.superRefine((val, ctx) => {
        if (val.action === "create" && (!val.typeId || !val.title)) {
          ctx.addIssue({
            code: "custom",
            path: ["typeId"],
            message: "typeId and title are required when action is 'create'",
          });
        }
        if (val.action !== "list" && val.action !== "create" && !val.objectId) {
          ctx.addIssue({
            code: "custom",
            path: ["objectId"],
            message: `objectId is required when action is '${val.action}'`,
          });
        }
      }),
    outputShape: {
      action: z.enum(["list", "get", "create", "update", "trash", "restore", "hard_delete"]),
      object: mcpGenericRecordSchema.optional(),
      objects: z.array(mcpGenericRecordSchema).optional(),
      deleted: z.boolean().optional(),
      restored: z.boolean().optional(),
    },
  }),
} as const;
