import { z } from "zod";
import type {
  AttachmentId,
  EntityAttachmentId,
  SpaceId,
  WorkspaceId,
} from "../ids.ts";
import { entityTypeSchema, type EntityType } from "./common.ts";

export const ATTACHMENT_EXTRACTION_STATUSES = ["none", "pending", "ready", "failed"] as const;
export type AttachmentExtractionStatus = (typeof ATTACHMENT_EXTRACTION_STATUSES)[number];
export const attachmentExtractionStatusSchema = z.enum(ATTACHMENT_EXTRACTION_STATUSES);

export interface AttachmentRecord {
  readonly id: AttachmentId;
  readonly workspaceId: WorkspaceId;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly storageKey: string;
  readonly filename: string;
  readonly extractedText?: string | null | undefined;
  readonly extractionStatus?: AttachmentExtractionStatus | undefined;
  readonly uploadedByActorKey?: string | null | undefined;
  readonly createdAt: string;
}

export const ENTITY_ATTACHMENT_ROLES = ["inline", "cover", "source_pdf", "companion"] as const;
export type EntityAttachmentRole = (typeof ENTITY_ATTACHMENT_ROLES)[number];
export const entityAttachmentRoleSchema = z.enum(ENTITY_ATTACHMENT_ROLES);

export interface EntityAttachmentRecord {
  readonly id: EntityAttachmentId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly attachmentId: AttachmentId;
  readonly role: EntityAttachmentRole;
  readonly createdAt: string;
  readonly deletedAt: string | null;
}

export const bindEntityAttachmentInputSchema = z.object({
  entityType: entityTypeSchema,
  entityId: z.string().trim().min(1).max(160),
  role: entityAttachmentRoleSchema.default("inline"),
});
export type BindEntityAttachmentInput = z.input<typeof bindEntityAttachmentInputSchema>;
export type ParsedBindEntityAttachmentInput = z.infer<typeof bindEntityAttachmentInputSchema>;

export const unbindEntityAttachmentInputSchema = z.object({
  entityType: entityTypeSchema,
  entityId: z.string().trim().min(1).max(160),
  role: entityAttachmentRoleSchema.optional(),
});
export type UnbindEntityAttachmentInput = z.infer<typeof unbindEntityAttachmentInputSchema>;
