import type {
  ArtifactHtmlValidationResult,
  DocumentArtifact,
  DocumentArtifactId,
  DocumentId,
  DocumentRecord,
  ParsedCreateDocumentArtifactInput,
  SandboxIsolationMode,
} from "@inkade/core";
import type { AttachmentRepo, DocumentRepo, SpaceRepo, TokenRuleRepo } from "@inkade/db";
import type { ValidatedDualOriginConfig } from "../../lib/sandbox-origin.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import type { AttachmentService } from "../attachment-service.ts";
import type { AuditService } from "../audit-service.ts";
import type { DocumentService } from "../document-service.ts";
import type { EntityCommentService } from "../entity-comment-service.ts";
import type { ViewQueryService } from "../view-query-service.ts";
import type { WakeService } from "../wake-service.ts";

export const DEFAULT_SANDBOX_TICKET_TTL_MS = 120_000;
export const DEFAULT_MAX_SANDBOX_TICKETS = 10_000;
export const MAX_TEXT_ATTACHMENT_SOURCE_BYTES = 256 * 1024;

export type ArtifactSourceSpec = NonNullable<ParsedCreateDocumentArtifactInput["sources"]>[number];
export type ArtifactSourceKind = ArtifactSourceSpec["kind"];

export interface SandboxRuntimeConfig {
  readonly mode: SandboxIsolationMode;
  readonly appOrigin: string;
  readonly appHostname: string;
  readonly sandboxOriginPattern: string;
  readonly configuredSandboxOrigin: string | undefined;
  readonly hasExplicitAppOrigin: boolean;
  readonly sameSite: boolean;
  readonly allowedNetworkOrigins: readonly string[];
  readonly extraFrameAncestors: readonly string[];
  readonly hostCookiePrefixEnabled: boolean;
  readonly validated: ValidatedDualOriginConfig;
}

export interface ResolveSandboxRuntimeConfigOptions {
  readonly appOrigin?: string | undefined;
  readonly baseURL?: string | undefined;
  readonly sandboxOrigin?: string | undefined;
  readonly sandboxSameSite?: boolean | undefined;
  readonly sandboxAllowedNetworkOrigins?: readonly string[] | undefined;
  readonly frameAncestors?: string | undefined;
}

export interface SandboxTicketEntry {
  readonly principal: Principal;
  readonly artifactId: DocumentArtifactId;
  readonly documentId: DocumentId;
  readonly appOrigin: string;
  readonly sandboxOrigin: string;
  readonly mode: SandboxIsolationMode;
  readonly sameSite: boolean;
}

export interface ArtifactServiceRepos {
  readonly attachmentRepo: AttachmentRepo;
  readonly documentRepo: DocumentRepo;
  readonly spaceRepo: SpaceRepo;
  readonly tokenRuleRepo?: TokenRuleRepo | undefined;
}

export interface ArtifactServiceDeps {
  readonly sseHub: SseHub;
  readonly runtimeConfig: SandboxRuntimeConfig;
  readonly viewQueryService?: ViewQueryService | undefined;
  readonly attachmentService?: AttachmentService | undefined;
  readonly entityCommentService?: EntityCommentService | undefined;
  readonly documentService?: DocumentService | undefined;
  readonly auditService?: AuditService | undefined;
  readonly wakeService?: WakeService | undefined;
  readonly ticketTtlMs?: number | undefined;
}

export interface ArtifactCreationResult {
  readonly artifact: DocumentArtifact;
  readonly validation: ArtifactHtmlValidationResult;
  readonly fenceMarkdown: string;
  readonly document?: DocumentRecord | undefined;
}

export interface ArtifactUpdateResult {
  readonly artifact: DocumentArtifact;
  readonly validation: ArtifactHtmlValidationResult;
}
