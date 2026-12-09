import type { AttachmentId, DocumentId, WorkspaceId } from "./ids.ts";

/**
 * Cross-boundary request contracts. These are the API-layer shapes shared by SDK clients and
 * server routes. Persistence-layer records MUST use a distinct `*RecordInput` name so the
 * repository port cannot accidentally accept an HTTP request object (AGENTS.md #2).
 */

/** Unauthenticated-safe bootstrap workspace projection shared by SDK and server routes. */
export interface BootstrapWorkspaceSummary {
  readonly id: WorkspaceId;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CreateWorkspaceRequest {
  readonly name: string;
  readonly slug?: string | undefined;
}

export interface SetupOwnerRequest {
  readonly name: string;
  readonly email: string;
  readonly password: string;
}

export interface UploadAttachmentRequest {
  readonly id?: AttachmentId | undefined;
  readonly sha256?: string | undefined;
  readonly documentId?: DocumentId | null | undefined;
  readonly filename: string;
  readonly mimeType?: string | undefined;
  readonly data: Blob | Uint8Array;
  readonly extractedText?: string | undefined;
}
