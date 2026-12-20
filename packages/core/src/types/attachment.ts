import { z } from "zod";
import type {
  AttachmentId,
  EntityAttachmentId,
  SpaceId,
  WorkspaceId,
} from "../ids.ts";
import {
  objectBlobRoleSchema,
  openEntityTypeSchema,
  type ObjectBlobRole,
  type OpenEntityType,
} from "../open-objects/types.ts";
import { defineLiteralSet } from "../domain-literals.ts";

export const ATTACHMENT_EXTRACTION_STATUSES = /*#__PURE__*/ defineLiteralSet(["none", "pending", "ready", "failed"]);
export type AttachmentExtractionStatus = (typeof ATTACHMENT_EXTRACTION_STATUSES.values)[number];
export const attachmentExtractionStatusSchema = z.enum(ATTACHMENT_EXTRACTION_STATUSES.values);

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
  /**
   * Expiry of the in-flight draft upload lease. A freshly uploaded attachment is protected from
   * orphan reclamation until this instant; `null` means the lease was completed by an atomic claim.
   * Optional because persisted client replicas may predate the field.
   */
  readonly draftLeaseExpiresAt?: string | null | undefined;
  /**
   * Reclamation tombstone. Reclaimed attachments are never returned by read paths and can never be
   * claimed or re-bound; the field is optional for the same replica-hydration reason as the lease.
   */
  readonly deletedAt?: string | null | undefined;
}

export interface EntityAttachmentRecord {
  readonly id: EntityAttachmentId;
  readonly workspaceId: WorkspaceId;
  readonly spaceId: SpaceId;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly attachmentId: AttachmentId;
  readonly role: ObjectBlobRole;
  readonly createdAt: string;
  readonly deletedAt: string | null;
}

export const bindEntityAttachmentInputSchema = z.object({
  entityType: openEntityTypeSchema,
  entityId: z.string().trim().min(1).max(160),
  role: objectBlobRoleSchema.default("inline"),
});
export type BindEntityAttachmentInput = z.input<typeof bindEntityAttachmentInputSchema>;
export type ParsedBindEntityAttachmentInput = z.infer<typeof bindEntityAttachmentInputSchema>;

export const unbindEntityAttachmentInputSchema = z.object({
  entityType: openEntityTypeSchema,
  entityId: z.string().trim().min(1).max(160),
  role: objectBlobRoleSchema.optional(),
});
export type UnbindEntityAttachmentInput = z.infer<typeof unbindEntityAttachmentInputSchema>;
