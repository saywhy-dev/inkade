import { z } from "zod";
import type { WorkspaceId } from "../ids.ts";
import { normalizedTagSchema } from "../normalizers.ts";

export interface WorkspaceTagMeta {
  readonly workspaceId: WorkspaceId;
  readonly tagKey: string;
  readonly displayName: string;
  readonly color: string | null;
  readonly icon: string | null;
  readonly description: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface WorkspaceTagEntry extends WorkspaceTagMeta {
  readonly count: number;
}

export interface WorkspaceTagImpactResponse {
  readonly tag: string;
  readonly totalEntityCount: number;
  readonly documents: number;
  readonly tasks: number;
  readonly savedViews: number;
  readonly apiTokens: number;
  readonly contextPacks: number;
  readonly webhooks: number;
  readonly briefings: number;
  readonly includesWorkspaceConfigs: boolean;
}

export const tagParamSchema = normalizedTagSchema;

export const tagColorSchema = z.string().trim().min(1).max(32);
export const tagIconSchema = z.string().trim().min(1).max(32);

export const upsertWorkspaceTagInputSchema = z.object({
  displayName: z.string().trim().min(1).max(120).optional(),
  color: tagColorSchema.nullable().optional(),
  icon: tagIconSchema.nullable().optional(),
  description: z.string().max(1000).optional(),
  renameTo: normalizedTagSchema.optional(),
  mergeInto: normalizedTagSchema.optional(),
});
export type UpsertWorkspaceTagInput = z.input<typeof upsertWorkspaceTagInputSchema>;
export type ParsedUpsertWorkspaceTagInput = z.infer<typeof upsertWorkspaceTagInputSchema>;
