import type {
  ArtifactHtmlValidationResult,
  ArtifactSandboxResolvedPayload,
  ArtifactSandboxTicket,
  DocumentArtifact,
  DocumentArtifactId,
  DocumentArtifactSummary,
  DocumentId,
  ParsedCreateDocumentArtifactInput,
  ParsedUpdateDocumentArtifactInput,
  ParsedValidateDocumentArtifactInput,
  SandboxRuntimeConfigStatus,
  SubmitArtifactCommentInput,
} from "@inkade/core";
import type { DispatchCommentResult } from "./entity-comment-service.ts";
import type { ExecutionContext } from "../application/execution-context.ts";
import { TRUSTED_NATIVE_SHELL_ORIGINS } from "../auth/origin-policy.ts";
import { EphemeralTicketStore } from "../lib/ephemeral-ticket-store.ts";
import type { Principal } from "../types.ts";
import {
  loadAuthorizedArtifactDocument,
  loadAuthorizedArtifactRecord,
} from "./artifact/auth.ts";
import {
  createDocumentArtifactOp,
  deleteDocumentArtifactOp,
  submitArtifactCommentOp,
  updateDocumentArtifactOp,
} from "./artifact/crud.ts";
import {
  resolveSandboxRuntimeConfig,
  toSandboxRuntimeConfigStatus,
  validateArtifactWithRuntimeConfig,
} from "./artifact/sandbox-config.ts";
import {
  issueArtifactSandboxTicketOp,
  resolveArtifactSandboxRenderDataOp,
} from "./artifact/sandbox.ts";
import {
  DEFAULT_MAX_SANDBOX_TICKETS,
  DEFAULT_SANDBOX_TICKET_TTL_MS,
  type ArtifactCreationResult,
  type ArtifactServiceDeps,
  type ArtifactServiceKernel,
  type ArtifactUpdateResult,
  type ResolveSandboxRuntimeConfigOptions,
  type SandboxRuntimeConfig,
  type SandboxTicketEntry,
} from "./artifact/types.ts";

export {
  resolveSandboxRuntimeConfig,
  type ArtifactCreationResult,
  type ArtifactServiceDeps,
  type ArtifactServiceKernel,
  type ArtifactUpdateResult,
  type ResolveSandboxRuntimeConfigOptions,
  type SandboxRuntimeConfig,
};

function appendTrustedNativeShellFrameAncestors(cspHeader: string): string {
  const directives = cspHeader
    .split(";")
    .map((part) => part.trim())
    .filter(Boolean);
  let hasFrameAncestors = false;
  const nextDirectives = directives.map((directive) => {
    if (!directive.toLowerCase().startsWith("frame-ancestors")) {
      return directive;
    }
    hasFrameAncestors = true;
    const tokens = directive.split(/\s+/).slice(1);
    const merged = new Set<string>(tokens);
    for (const origin of TRUSTED_NATIVE_SHELL_ORIGINS) {
      merged.add(origin);
    }
    return `frame-ancestors ${[...merged].join(" ")}`;
  });
  if (!hasFrameAncestors) {
    nextDirectives.push(`frame-ancestors ${TRUSTED_NATIVE_SHELL_ORIGINS.join(" ")}`);
  }
  return nextDirectives.join("; ");
}

export class ArtifactService {
  private readonly tickets: EphemeralTicketStore<SandboxTicketEntry>;
  private readonly ticketTtlMs: number;

  constructor(
    private readonly kernel: ArtifactServiceKernel,
    private readonly deps: ArtifactServiceDeps,
  ) {
    this.ticketTtlMs = deps.ticketTtlMs ?? DEFAULT_SANDBOX_TICKET_TTL_MS;
    this.tickets = new EphemeralTicketStore<SandboxTicketEntry>({
      ttlMs: this.ticketTtlMs,
      maxEntries: DEFAULT_MAX_SANDBOX_TICKETS,
      pruneThrottleMs: 0,
    });
  }

  getRuntimeConfigStatus(): SandboxRuntimeConfigStatus {
    return toSandboxRuntimeConfigStatus(this.deps.runtimeConfig);
  }

  validateArtifact(input: ParsedValidateDocumentArtifactInput): ArtifactHtmlValidationResult {
    return validateArtifactWithRuntimeConfig(this.deps.runtimeConfig, input);
  }

  async listArtifacts(
    principal: Principal,
    documentId: DocumentId,
  ): Promise<readonly DocumentArtifactSummary[]> {
    await loadAuthorizedArtifactDocument(this.kernel, principal, documentId, "read");
    return this.kernel.blob.listDocumentArtifactsByDocument(
      principal.workspaceId,
      documentId,
    );
  }

  async getArtifact(
    principal: Principal,
    artifactId: DocumentArtifactId,
  ): Promise<DocumentArtifact> {
    const { artifact } = await loadAuthorizedArtifactRecord(
      this.kernel,
      principal,
      artifactId,
      "read",
    );
    return artifact;
  }

  createArtifact(
    principal: Principal,
    documentId: DocumentId,
    input: ParsedCreateDocumentArtifactInput,
    ctx?: ExecutionContext,
  ): Promise<ArtifactCreationResult> {
    return createDocumentArtifactOp(this.kernel, this.deps, principal, documentId, input, ctx);
  }

  updateArtifact(
    principal: Principal,
    artifactId: DocumentArtifactId,
    input: ParsedUpdateDocumentArtifactInput,
    options?: {
      readonly requireIfMatch?: boolean | undefined;
      readonly ctx?: ExecutionContext | undefined;
    },
  ): Promise<ArtifactUpdateResult> {
    return updateDocumentArtifactOp(
      this.kernel,
      this.deps,
      principal,
      artifactId,
      input,
      options,
    );
  }

  deleteArtifact(
    principal: Principal,
    artifactId: DocumentArtifactId,
    ctx?: ExecutionContext,
  ): Promise<{ readonly deleted: boolean; readonly id: DocumentArtifactId }> {
    return deleteDocumentArtifactOp(this.kernel, this.deps, principal, artifactId, ctx);
  }

  issueSandboxTicket(
    principal: Principal,
    artifactId: DocumentArtifactId,
    requestContext?: {
      readonly serverOrigin?: string | undefined;
      readonly clientOrigin?: string | undefined;
    },
  ): Promise<ArtifactSandboxTicket> {
    return issueArtifactSandboxTicketOp({
      kernel: this.kernel,
      deps: this.deps,
      tickets: this.tickets,
      ticketTtlMs: this.ticketTtlMs,
      principal,
      artifactId,
      requestContext,
    });
  }

  async resolveArtifactSandboxRenderData(
    rawTicket: string,
  ): Promise<ArtifactSandboxResolvedPayload | null> {
    const payload = await resolveArtifactSandboxRenderDataOp({
      kernel: this.kernel,
      deps: this.deps,
      tickets: this.tickets,
      rawTicket,
    });
    if (!payload) {
      return null;
    }
    return {
      ...payload,
      cspHeader: appendTrustedNativeShellFrameAncestors(payload.cspHeader),
    };
  }

  submitArtifactComment(
    principal: Principal,
    artifactId: DocumentArtifactId,
    input: SubmitArtifactCommentInput,
    ctx?: ExecutionContext,
  ): Promise<DispatchCommentResult> {
    return submitArtifactCommentOp(this.kernel, this.deps, principal, artifactId, input, ctx);
  }
}
