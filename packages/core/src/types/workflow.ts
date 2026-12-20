import { z } from "zod";
import {
  projectIdSchema,
  spaceIdSchema,
  workflowStateIdSchema,
  type ProjectId,
  type SpaceId,
  type WorkflowStateId,
  type WorkspaceId,
} from "../ids.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const WORKFLOW_STATE_CATEGORIES = /*#__PURE__*/ defineLiteralSet([
  "triage",
  "backlog",
  "unstarted",
  "started",
  "completed",
  "canceled",
]);
export type WorkflowStateCategory = (typeof WORKFLOW_STATE_CATEGORIES.values)[number];
export const workflowStateCategorySchema = z.enum(WORKFLOW_STATE_CATEGORIES.values);

export const WORKFLOW_SCOPE_TYPES = /*#__PURE__*/ defineLiteralSet(["workspace", "space", "project"]);
export type WorkflowScopeType = (typeof WORKFLOW_SCOPE_TYPES.values)[number];
export const workflowScopeTypeSchema = z.enum(WORKFLOW_SCOPE_TYPES.values);

export interface WorkflowStateRecord {
  readonly id: WorkflowStateId;
  readonly workspaceId: WorkspaceId;
  readonly scopeType: WorkflowScopeType;
  readonly scopeId: SpaceId | ProjectId | null;
  readonly name: string;
  readonly category: WorkflowStateCategory;
  readonly color: string;
  readonly position: number;
  readonly isDefault: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

const workflowScopeIdSchema = z.union([spaceIdSchema, projectIdSchema]);

export const createWorkflowStateInputSchema = z
  .object({
    scopeType: workflowScopeTypeSchema.default("workspace"),
    scopeId: workflowScopeIdSchema.nullable().optional(),
    name: z.string().trim().min(1).max(80),
    category: workflowStateCategorySchema,
    color: z.string().trim().min(1).max(32).default("slate"),
    position: z.number().int().min(0).max(10_000).optional(),
    isDefault: z.boolean().default(false),
  })
  .superRefine((data, ctx) => {
    if (data.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Workspace && data.scopeId != null) {
      ctx.addIssue({
        code: "custom",
        path: ["scopeId"],
        message: "scopeId must be null or omitted when scopeType is 'workspace'",
      });
    }
    if (data.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Space && (!data.scopeId || !data.scopeId.startsWith("spc_"))) {
      ctx.addIssue({
        code: "custom",
        path: ["scopeId"],
        message: "scopeId must be a valid spc_* ID when scopeType is 'space'",
      });
    }
    if (data.scopeType === WORKFLOW_SCOPE_TYPES.byKey.Project && (!data.scopeId || !data.scopeId.startsWith("prj_"))) {
      ctx.addIssue({
        code: "custom",
        path: ["scopeId"],
        message: "scopeId must be a valid prj_* ID when scopeType is 'project'",
      });
    }
  });
export type CreateWorkflowStateInput = z.input<typeof createWorkflowStateInputSchema>;
export type ParsedCreateWorkflowStateInput = z.infer<typeof createWorkflowStateInputSchema>;

export const updateWorkflowStateInputSchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  category: workflowStateCategorySchema.optional(),
  color: z.string().trim().min(1).max(32).optional(),
  position: z.number().int().min(0).max(10_000).optional(),
  isDefault: z.boolean().optional(),
});
export type UpdateWorkflowStateInput = z.infer<typeof updateWorkflowStateInputSchema>;

export const deleteWorkflowStateInputSchema = z.object({
  fallbackStateId: workflowStateIdSchema,
});
export type DeleteWorkflowStateInput = z.infer<typeof deleteWorkflowStateInputSchema>;
