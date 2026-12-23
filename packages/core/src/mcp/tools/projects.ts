import { z } from "zod";
import {
  ID_PREFIXES,
  documentIdSchema,
  projectIdSchema,
  projectMilestoneIdSchema,
} from "../../ids.ts";
import {
  PROJECT_STATUSES,
  dailyDateSchema,
  projectKeyPrefixSchema,
  projectStatusSchema,
} from "../../types/index.ts";
import { mcpGenericRecordSchema, mcpSpaceRefSchema } from "../schemas.ts";
import { defineToolDefinition, INKADE_TOOL_ACTION_CATEGORIES } from "../tool-builder.ts";
import { MCP_TOOLSETS } from "../toolsets.ts";
import { TOKEN_PERMISSIONS } from "../../domain-constants-pure.ts";

const PROJECT_STATUSES_LABEL = PROJECT_STATUSES.values.map((s) => `'${s}'`).join("|");

/**
 * Strict handler-boundary schema for `manage_project` enforcing action and milestone constraints
 * while keeping the exported MCP tool `inputSchema` flat for broad host JSON-Schema compatibility.
 */
export const manageProjectStrictSchema = z
  .discriminatedUnion("action", [
    z.object({
      action: z.literal("get"),
      projectId: projectIdSchema,
    }),
    z.object({
      action: z.literal("create"),
      spaceId: mcpSpaceRefSchema,
      name: z.string().trim().min(1).max(160),
      keyPrefix: projectKeyPrefixSchema.optional(),
      status: projectStatusSchema.optional(),
      descriptionDocId: documentIdSchema.nullable().optional(),
      guidanceDocId: documentIdSchema.nullable().optional(),
      summary: z.string().trim().max(4000).optional(),
      targetDate: dailyDateSchema.nullable().optional(),
    }),
    z.object({
      action: z.literal("update"),
      projectId: projectIdSchema,
      spaceId: mcpSpaceRefSchema.optional(),
      name: z.string().trim().min(1).max(160).optional(),
      status: projectStatusSchema.optional(),
      descriptionDocId: documentIdSchema.nullable().optional(),
      guidanceDocId: documentIdSchema.nullable().optional(),
      summary: z.string().trim().max(4000).optional(),
      targetDate: dailyDateSchema.nullable().optional(),
      expectedVersion: z.number().int().positive().optional(),
    }),
    z.object({
      action: z.literal("archive"),
      projectId: projectIdSchema,
    }),
    z.object({
      action: z.literal("upsert_milestone"),
      projectId: projectIdSchema,
      milestoneId: projectMilestoneIdSchema.optional(),
      name: z.string().trim().min(1).max(160).optional(),
      summary: z.string().trim().max(4000).optional(),
      targetDate: dailyDateSchema.nullable().optional(),
      completed: z.boolean().optional(),
      expectedVersion: z.number().int().positive().optional(),
    }),
    z.object({
      action: z.literal("delete_milestone"),
      milestoneId: projectMilestoneIdSchema,
    }),
  ])
  .superRefine((val, ctx) => {
    if (val.action === "upsert_milestone" && !val.milestoneId && !val.name) {
      ctx.addIssue({
        code: "custom",
        path: ["name"],
        message: "name is required when creating a new milestone",
      });
    }
  });
export type ManageProjectStrictInput = z.infer<typeof manageProjectStrictSchema>;

export const PROJECTS_MCP_TOOL_DEFINITIONS = {
  manage_project: defineToolDefinition({
    mcpName: "manage_project",
    title: "Manage Project & Milestones",
    toolset: MCP_TOOLSETS.byKey.Projects,
    description:
      "Get, create, update, or archive a Project (`prj_*`), or upsert/delete its Milestones (`mls_*`).",
    whenToUse:
      "Manage project containers, frozen task key prefixes, attested guidanceDocId links, and project milestones.",
    requiredPermission: TOKEN_PERMISSIONS.byKey.Write,
    requiredEntityTypes: ["project", "project_milestone"],
    actionCategory: INKADE_TOOL_ACTION_CATEGORIES.byKey.Write,
    mutating: true,
    idempotentHint: true,
    openWorldHint: false,
    strictInputSchema: manageProjectStrictSchema,
    inputShape: {
      action: z
        .enum(["get", "create", "update", "archive", "upsert_milestone", "delete_milestone"])
        .describe("'get', 'create', 'update', 'archive', 'upsert_milestone', or 'delete_milestone'."),
      projectId: projectIdSchema
        .optional()
        .describe(`Project ID (${ID_PREFIXES.project}_*); required for get/update/archive/milestone ops.`),
      spaceId: mcpSpaceRefSchema.optional(),
      name: z
        .string()
        .trim()
        .min(1)
        .max(160)
        .optional()
        .describe("Project or milestone name (required on create / new milestone)."),
      keyPrefix: projectKeyPrefixSchema
        .optional()
        .describe("2–8 uppercase prefix (e.g. 'INK'); frozen at project creation."),
      status: projectStatusSchema.optional().describe(`Project status: ${PROJECT_STATUSES_LABEL}.`),
      descriptionDocId: documentIdSchema
        .nullable()
        .optional()
        .describe(`PRD/overview Document ID (${ID_PREFIXES.document}_*) or null.`),
      guidanceDocId: documentIdSchema
        .nullable()
        .optional()
        .describe(`Owner-attested guidance Document ID (${ID_PREFIXES.document}_*) or null.`),
      milestoneId: projectMilestoneIdSchema
        .optional()
        .describe(`Milestone ID (${ID_PREFIXES.projectMilestone}_*) for update/delete_milestone.`),
      summary: z.string().trim().max(4000).optional().describe("Project summary or milestone description."),
      targetDate: dailyDateSchema
        .nullable()
        .optional()
        .describe("Target date (YYYY-MM-DD) for project or milestone, or null."),
      completed: z.boolean().optional().describe("Milestone completion flag on upsert_milestone."),
      expectedVersion: z.number().int().positive().optional().describe("Optimistic lock version."),
    },
    refineInput: (schema) =>
      schema.superRefine((val, ctx) => {
        if (val.action === "create") {
          if (!val.spaceId || !val.name) {
            ctx.addIssue({
              code: "custom",
              path: ["spaceId"],
              message: "spaceId and name are required when action is 'create'",
            });
          }
          return;
        }
        if (val.action === "delete_milestone") {
          if (!val.milestoneId) {
            ctx.addIssue({
              code: "custom",
              path: ["milestoneId"],
              message: "milestoneId is required when action is 'delete_milestone'",
            });
          }
          return;
        }
        if (!val.projectId) {
          ctx.addIssue({
            code: "custom",
            path: ["projectId"],
            message: `projectId is required when action is '${val.action}'`,
          });
        }
        if (val.action === "upsert_milestone" && !val.milestoneId && !val.name) {
          ctx.addIssue({
            code: "custom",
            path: ["name"],
            message: "name is required when creating a new milestone",
          });
        }
      }),
    outputShape: {
      action: z.enum(["get", "create", "update", "archive", "upsert_milestone", "delete_milestone"]),
      project: mcpGenericRecordSchema.optional(),
      milestones: z.array(mcpGenericRecordSchema).optional(),
      milestone: mcpGenericRecordSchema.optional(),
      deleted: z.boolean().optional(),
    },
  }),
} as const;
