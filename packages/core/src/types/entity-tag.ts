import { z } from "zod";
import {
  spaceIdSchema,
  type EntityTagId,
  type SpaceId,
  type WorkspaceId,
} from "../ids.ts";
import { normalizedTagSchema } from "../normalizers.ts";
import { entityTypeSchema, type EntityType } from "./common.ts";

export interface EntityTagRecord {
  readonly id: EntityTagId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly tagKey: string;
  readonly createdAt: string;
  readonly deletedAt: string | null;
}

export const attachEntityTagInputSchema = z.object({
  entityType: entityTypeSchema,
  entityId: z.string().trim().min(1).max(160),
  tagKey: normalizedTagSchema,
});
export type AttachEntityTagInput = z.input<typeof attachEntityTagInputSchema>;
export type ParsedAttachEntityTagInput = z.infer<typeof attachEntityTagInputSchema>;

export const detachEntityTagInputSchema = attachEntityTagInputSchema;
export type DetachEntityTagInput = AttachEntityTagInput;

export const listEntityTagsQuerySchema = z.object({
  entityType: entityTypeSchema.optional(),
  entityId: z.string().trim().min(1).max(160).optional(),
  spaceId: spaceIdSchema.optional(),
  tagKey: normalizedTagSchema.optional(),
});
export type ListEntityTagsQuery = z.input<typeof listEntityTagsQuerySchema>;
export type ParsedListEntityTagsQuery = z.infer<typeof listEntityTagsQuerySchema>;
