import { z } from "zod";
import {
  documentIdSchema,
  projectIdSchema,
  spaceIdSchema,
  type DocumentId,
  type ProjectId,
  type ProjectMilestoneId,
  type SpaceId,
  type UserId,
  type WorkspaceId,
} from "../ids.ts";
import { dailyDateSchema } from "./common.ts";
import { spaceIconSchema } from "./space.ts";
import { PROJECT_STATUSES, type ProjectStatus } from "../domain-constants-pure.ts";

export { PROJECT_STATUSES, type ProjectStatus };
export const projectStatusSchema = z.enum(PROJECT_STATUSES.values);

export const projectKeyPrefixSchema = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^[A-Z][A-Z0-9]{1,7}$/, {
    message: "Project keyPrefix must be 2-8 uppercase alphanumeric characters starting with A-Z",
  });

export const PROJECT_NAME_MAX_LENGTH = 160;
export const PROJECT_SUMMARY_MAX_LENGTH = 4000;
export const PROJECT_COLOR_MAX_LENGTH = 32;
export const PROJECT_LEAD_ID_MAX_LENGTH = 128;
export const PROJECT_SLUG_MAX_LENGTH = 120;

export const projectSlugSchema = z
  .string()
  .trim()
  .toLowerCase()
  .min(1)
  .max(PROJECT_SLUG_MAX_LENGTH)
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, {
    message: "Project slug must use lowercase alphanumeric characters and single hyphens",
  });

export interface ProjectRecord {
  readonly id: ProjectId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly slug: string;
  readonly keyPrefix: string;
  readonly name: string;
  readonly summary: string;
  readonly icon: string | null;
  readonly color: string;
  readonly status: ProjectStatus;
  readonly leadId: UserId | null;
  readonly descriptionDocId: DocumentId | null;
  readonly guidanceDocId: DocumentId | null;
  readonly startDate: string | null;
  readonly targetDate: string | null;
  readonly properties: Record<string, unknown> | null;
  readonly sortOrder: number;
  readonly version: number;
  readonly archivedAt: string | null;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ProjectMilestoneRecord {
  readonly id: ProjectMilestoneId;
  readonly workspaceId: WorkspaceId;
  readonly projectId: ProjectId;
  readonly name: string;
  readonly description: string;
  readonly targetDate: string | null;
  readonly sortOrder: number;
  readonly completedAt: string | null;
  readonly version: number;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export const createProjectInputSchema = z.object({
  spaceId: spaceIdSchema,
  slug: projectSlugSchema.optional(),
  keyPrefix: projectKeyPrefixSchema.optional(),
  name: z.string().trim().min(1).max(PROJECT_NAME_MAX_LENGTH),
  summary: z.string().trim().max(PROJECT_SUMMARY_MAX_LENGTH).default(""),
  icon: spaceIconSchema.nullable().optional(),
  color: z.string().trim().min(1).max(PROJECT_COLOR_MAX_LENGTH).default("indigo"),
  status: projectStatusSchema.default("planned"),
  leadId: z.string().trim().min(1).max(PROJECT_LEAD_ID_MAX_LENGTH).nullable().optional(),
  descriptionDocId: documentIdSchema.nullable().optional(),
  guidanceDocId: documentIdSchema.nullable().optional(),
  startDate: dailyDateSchema.nullable().optional(),
  targetDate: dailyDateSchema.nullable().optional(),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  sortOrder: z.number().int().default(0),
});
export type CreateProjectInput = z.input<typeof createProjectInputSchema>;
export type ParsedCreateProjectInput = z.infer<typeof createProjectInputSchema>;

export const updateProjectInputSchema = z.object({
  spaceId: spaceIdSchema.optional(),
  slug: projectSlugSchema.optional(),
  name: z.string().trim().min(1).max(PROJECT_NAME_MAX_LENGTH).optional(),
  summary: z.string().trim().max(PROJECT_SUMMARY_MAX_LENGTH).optional(),
  icon: spaceIconSchema.nullable().optional(),
  color: z.string().trim().min(1).max(PROJECT_COLOR_MAX_LENGTH).optional(),
  status: projectStatusSchema.optional(),
  leadId: z.string().trim().min(1).max(PROJECT_LEAD_ID_MAX_LENGTH).nullable().optional(),
  descriptionDocId: documentIdSchema.nullable().optional(),
  guidanceDocId: documentIdSchema.nullable().optional(),
  startDate: dailyDateSchema.nullable().optional(),
  targetDate: dailyDateSchema.nullable().optional(),
  properties: z.record(z.string(), z.unknown()).nullable().optional(),
  sortOrder: z.number().int().optional(),
  archived: z.boolean().optional(),
  expectedVersion: z.number().int().positive().optional(),
});
export type UpdateProjectInput = z.infer<typeof updateProjectInputSchema>;

export const createMilestoneInputSchema = z.object({
  projectId: projectIdSchema.optional(),
  name: z.string().trim().min(1).max(160),
  description: z.string().trim().max(4000).default(""),
  targetDate: dailyDateSchema.nullable().optional(),
  sortOrder: z.number().int().default(0),
});
export type CreateMilestoneInput = z.input<typeof createMilestoneInputSchema>;
export type ParsedCreateMilestoneInput = z.infer<typeof createMilestoneInputSchema>;

export const updateMilestoneInputSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  description: z.string().trim().max(4000).optional(),
  targetDate: dailyDateSchema.nullable().optional(),
  sortOrder: z.number().int().optional(),
  completed: z.boolean().optional(),
  expectedVersion: z.number().int().positive().optional(),
});
export type UpdateMilestoneInput = z.infer<typeof updateMilestoneInputSchema>;
