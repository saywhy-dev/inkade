import { z } from "zod";
import { ID_PREFIXES, linkIdSchema, projectIdSchema, workflowStateIdSchema } from "../../ids.ts";
import {
  ENTITY_LINK_REANCHOR_STATUSES,
  ENTITY_LINK_RELATION_KINDS,
  entityLinkAnchorSchema,
  entityLinkReanchorStatusSchema,
  entityLinkRelationKindSchema,
  entityTypeSchema,
  sortDirectionSchema,
} from "../../types/index.ts";
import { mcpGenericRecordSchema, mcpSpaceRefSchema } from "../schemas.ts";
import { defineToolDefinition } from "../tool-builder.ts";
import { mcpResponseFormatSchema } from "../toolsets.ts";

const QUERYABLE_ENTITY_TYPES = [
  "document",
  "task",
  "project",
  "entity_comment",
  "entity_link",
] as const;
const QUERYABLE_ENTITY_TYPE_SCHEMA = z.enum(QUERYABLE_ENTITY_TYPES);
const LINK_RELATIONS_LABEL = ENTITY_LINK_RELATION_KINDS.map((k) => `'${k}'`).join("|");
const LINK_REANCHOR_LABEL = ENTITY_LINK_REANCHOR_STATUSES.map((s) => `'${s}'`).join("|");

const guidanceMetaItemSchema = z.object({
  scopeType: z.enum(["space", "project"]),
  scopeId: z.string(),
  guidanceDocId: z.string(),
  title: z.string(),
  trustTier: z.string(),
  ownerAttested: z.boolean(),
  tokenEstimate: z.number(),
});

const polymorphicEntityIdDescription = (role: string): string =>
  `${role} (${ID_PREFIXES.document}_*, ${ID_PREFIXES.task}_*, ${ID_PREFIXES.project}_*, ${ID_PREFIXES.outlineNode}_*, etc.).`;

export const ENTITIES_MCP_TOOL_DEFINITIONS = {
  discover_schema: defineToolDefinition({
    mcpName: "discover_schema",
    title: "Discover Entity Schema & Guidance",
    toolset: "entities",
    description:
      "Return visible spaces, entity registry descriptors, workflow states, custom property schemas, and attested guidance metadata (never guidance body text).",
    whenToUse:
      "Inspect entity capabilities, valid workflow state IDs, property fields, and guidanceDocId pointers before querying or mutating.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      spaceId: mcpSpaceRefSchema
        .optional()
        .describe(`Optional Space ID (${ID_PREFIXES.space}_*), slug, or path to scope schema and guidance metadata.`),
      projectId: projectIdSchema
        .optional()
        .describe(`Optional Project ID (${ID_PREFIXES.project}_*) to include project-scoped states, fields, and guidance metadata.`),
      entityType: entityTypeSchema
        .optional()
        .describe("Optional EntityType filter (e.g. 'document', 'task', 'project')."),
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
    toolset: "entities",
    description:
      "Unified cursor-paginated query across document, task, project, entity_comment, and entity_link entities.",
    whenToUse:
      "Filter and list structured workspace records by space, project, workflow state, tags, or custom property filters.",
    requiredPermission: "read",
    actionCategory: "read",
    mutating: false,
    openWorldHint: false,
    inputShape: {
      entityTypes: z
        .array(QUERYABLE_ENTITY_TYPE_SCHEMA)
        .min(1)
        .max(5)
        .optional()
        .describe("Entity types to query ('document'|'task'|'project'|'entity_comment'|'entity_link')."),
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
    toolset: "entities",
    description:
      "List, create, update, or delete directed entity links across documents, tasks, projects, and outline nodes.",
    whenToUse: "Inspect or mutate knowledge/dependency links (`wikilink`, `embeds`, `blocks`, `relates_to`, `governs`).",
    requiredPermission: "write",
    requiredEntityTypes: ["entity_link"],
    actionCategory: "write",
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    inputShape: {
      action: z.enum(["list", "create", "update", "delete"]).describe("'list', 'create', 'update', or 'delete'."),
      linkId: linkIdSchema
        .optional()
        .describe(`Entity link ID (${ID_PREFIXES.link}_*); required for update/delete.`),
      srcType: entityTypeSchema.optional().describe("Source entity type (required for create)."),
      srcId: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe(polymorphicEntityIdDescription("Source entity ID; required for create")),
      dstType: entityTypeSchema.optional().describe("Target entity type (required for create)."),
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
} as const;
