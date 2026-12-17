import type { AttachmentId, DocumentId, WorkspaceId } from "../ids.ts";
import type { WorkspaceSummary } from "../types/search.ts";
import type { Space } from "../types/space.ts";
import type { WhoAmIResponse } from "../types/workspace-saas.ts";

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

export interface BootstrapResponse {
  readonly initialized: boolean;
  readonly hasUsers: boolean;
  readonly allowSignup?: boolean | undefined;
  readonly authMode: "local-auto" | "better-auth";
  readonly workspace: BootstrapWorkspaceSummary | null;
  readonly serverInstanceId?: string | undefined;
}

export type SessionBootAuthStatus =
  | "authenticated"
  | "unauthenticated"
  | "session_expired"
  | "invalid_token"
  | "token_revoked"
  | "forbidden";

export type SessionBootUnauthenticatedStatus = Exclude<
  SessionBootAuthStatus,
  "authenticated"
>;

export interface SessionBootAuthenticatedResponse {
  readonly bootstrap: BootstrapResponse;
  readonly authenticated: true;
  readonly authStatus: "authenticated";
  readonly whoami: WhoAmIResponse;
  readonly spaces: readonly Space[];
  readonly workspaceSummary: WorkspaceSummary;
}

export interface SessionBootUnauthenticatedResponse {
  readonly bootstrap: BootstrapResponse;
  readonly authenticated: false;
  readonly authStatus: SessionBootUnauthenticatedStatus;
  readonly whoami?: null | undefined;
  readonly spaces?: null | undefined;
  readonly workspaceSummary?: null | undefined;
}

export type SessionBootResponse =
  | SessionBootAuthenticatedResponse
  | SessionBootUnauthenticatedResponse;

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
