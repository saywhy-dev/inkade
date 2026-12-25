import type {
  AttachmentId,
  AttachmentRecord,
  BindEntityAttachmentInput,
  EntityAttachmentRecord,
  OpenEntityType,
  Space,
  SpaceId,
  WorkspaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { ExecutionContext } from "../../application/execution-context.ts";
import type { ServerLogger } from "../../logger.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AuditService } from "../audit-service.ts";
import { MAX_ATTACHMENT_BYTES } from "../blob/blob-limits.ts";
import type { BlobReleaseDeps } from "../blob/blob-unlink-ops.ts";
import { decodeExtractedTextPayload } from "../blob/derivative-commands.ts";
import type { BlobObjectStore } from "../blob/object-store.ts";
import type { BlobProcessorRegistry } from "../blob/processor-registry.ts";
import type { ScopeAction } from "../scope-guard.ts";

export const DEFAULT_MAX_ATTACHMENT_BYTES = MAX_ATTACHMENT_BYTES;
/**
 * Default draft lease for an uploaded-but-not-yet-bound attachment. While the lease is live the
 * orphan sweep can never reclaim the bytes, which closes the "upload 201 -> another tab runs
 * cleanup -> commit binds a deleted attachment" window (P0-06).
 */
export const DEFAULT_ATTACHMENT_DRAFT_LEASE_MS = 30 * 60 * 1000;
export const EXTRACTED_TEXT_MAX_CHARS = 500_000;

/**
 * Kernel slice the attachment service needs: blob rows + entity-attachment bindings, document/task/
 * project/outline targets for polymorphic authorization, FTS cleanup, spaces and one tx runner.
 */
export type AttachmentServiceKernel = Pick<
  InkadeDbKernel,
  | "tx"
  | "blob"
  | "object"
  | "proseTree"
  | "work"
  | "workspaceAuth"
  | "searchRag"
  | "getCachedWorkspaceSpaces"
>;

export interface AttachmentServiceDeps {
  readonly kernel: AttachmentServiceKernel;
  readonly blobStorageDir: string;
  readonly blobStore?: BlobObjectStore | undefined;
  readonly maxAttachmentBytes?: number | undefined;
  /** Draft upload lease duration granted to every new upload (defaults to 30 minutes). */
  readonly draftLeaseTtlMs?: number | undefined;
  /** Injectable clock (ISO-8601 instant); production uses the wall clock. */
  readonly now?: (() => string) | undefined;
  readonly allowDirectBlobUrl?: boolean | undefined;
  readonly sseHub?: SseHub | undefined;
  readonly auditService?: AuditService | undefined;
  readonly blobProcessors?: BlobProcessorRegistry | undefined;
  readonly logger?: ServerLogger | undefined;
}

export interface UploadAttachmentServiceInput {
  readonly id?: AttachmentId | undefined;
  readonly sha256?: string | undefined;
  readonly filename: string;
  readonly mimeType: string;
  readonly bytes: Uint8Array;
  readonly extractedText?: string | undefined;
  readonly bindTarget?: BindEntityAttachmentInput | undefined;
}

export interface UploadAttachmentFromFileInput {
  readonly id?: AttachmentId | undefined;
  /** Incrementally computed SHA-256 hex digest of the staged temp file. */
  readonly sha256: string;
  /** Optional client-declared SHA-256 checksum to verify against `sha256`. */
  readonly expectedSha256?: string | undefined;
  readonly filename: string;
  readonly mimeType: string;
  readonly filePath: string;
  readonly byteSize: number;
  readonly extractedText?: string | undefined;
  readonly bindTarget?: BindEntityAttachmentInput | undefined;
}

export interface UploadAttachmentResult {
  readonly attachment: AttachmentRecord;
  readonly downloadUrl: string;
  readonly binding?: EntityAttachmentRecord | undefined;
  /** True when this call created the physical content-addressed file (safe to unlink on rollback). */
  readonly createdStorageFile?: boolean | undefined;
}

export interface AttachmentUploadSpec {
  readonly uploadUrl: string;
  readonly method: "POST";
  readonly maxBytes: number;
  readonly filename: string;
  readonly mimeType: string;
}

export interface AuthorizedEntityTarget {
  readonly spaceId: SpaceId;
  readonly tags: readonly string[];
  readonly allSpaces: readonly Space[];
}

export interface AttachmentOpsContext {
  readonly kernel: AttachmentServiceKernel;
  readonly attachmentsRoot: string;
  readonly blobStore: BlobObjectStore;
  readonly maxBytes: number;
  readonly draftLeaseTtlMs: number;
  readonly sseHub?: SseHub | undefined;
  readonly auditService?: AuditService | undefined;
  readonly blobProcessors?: BlobProcessorRegistry | undefined;
  readonly logger?: ServerLogger | undefined;
  readonly nowIso: () => string;
  readonly draftLeaseExpiryIso: () => string;
  readonly blobReleaseDeps: () => BlobReleaseDeps;
  readonly authorizeEntity: (
    principal: Principal,
    entityType: OpenEntityType,
    entityId: string,
    action: ScopeAction,
  ) => Promise<AuthorizedEntityTarget>;
  readonly getAttachment: (
    principal: Principal,
    attachmentId: AttachmentId,
  ) => Promise<AttachmentRecord>;
  readonly bindToEntity: (
    principal: Principal,
    attachmentId: AttachmentId,
    rawInput: BindEntityAttachmentInput,
    ctx?: ExecutionContext,
  ) => Promise<EntityAttachmentRecord>;
  readonly setAttachmentExtractedText: (
    principal: Principal,
    attachmentId: AttachmentId,
    rawText: string,
  ) => Promise<AttachmentRecord>;
  readonly scheduleAsyncImageOcrIfConfigured: (
    principal: Principal,
    attachment: AttachmentRecord,
    ctx?: ExecutionContext,
  ) => Promise<void>;
  readonly releaseRolledBackStorageFile: (
    workspaceId: WorkspaceId,
    storageKey: string,
  ) => Promise<void>;
  readonly deleteBlobsByStorageKeys: (
    storageKeys: readonly string[],
  ) => Promise<void>;
}

export function normalizeAttachmentRecord(record: AttachmentRecord): AttachmentRecord {
  if (typeof record.extractedText !== "string") return record;
  const decoded = decodeExtractedTextPayload(record.extractedText);
  return decoded === record.extractedText ? record : { ...record, extractedText: decoded };
}
