import type {
  ArtifactHtmlValidationResult,
  ArtifactSandboxTicket,
  CreateDocumentArtifactInput,
  DocumentArtifact,
  DocumentArtifactId,
  DocumentArtifactSummary,
  DocumentId,
  SandboxRuntimeConfigStatus,
  SubmitArtifactCommentInput,
  UpdateDocumentArtifactInput,
  ValidateDocumentArtifactInput,
} from "@inkade/core";
import {
  createDocumentArtifactEndpoint,
  deleteArtifactEndpoint,
  getArtifactEndpoint,
  getArtifactRuntimeConfigEndpoint,
  issueArtifactSandboxTicketEndpoint,
  listDocumentArtifactsEndpoint,
  submitArtifactCommentEndpoint,
  updateArtifactEndpoint,
  validateArtifactEndpoint,
  type CreateDocumentArtifactResponse as CoreCreateDocumentArtifactResponse,
  type DeleteDocumentArtifactResponse as CoreDeleteDocumentArtifactResponse,
  type SubmitArtifactCommentResponse as CoreSubmitArtifactCommentResponse,
  type UpdateDocumentArtifactResponse as CoreUpdateDocumentArtifactResponse,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type SubmitArtifactCommentResponse = CoreSubmitArtifactCommentResponse;

export type CreateDocumentArtifactResponse = CoreCreateDocumentArtifactResponse;

export type UpdateDocumentArtifactResponse = CoreUpdateDocumentArtifactResponse;

export type DeleteDocumentArtifactResponse = CoreDeleteDocumentArtifactResponse;

export interface ArtifactsResource {
  list(documentId: DocumentId): Promise<readonly DocumentArtifactSummary[]>;
  get(artifactId: DocumentArtifactId): Promise<DocumentArtifact>;
  create(
    documentId: DocumentId,
    input: CreateDocumentArtifactInput,
  ): Promise<CreateDocumentArtifactResponse>;
  update(
    artifactId: DocumentArtifactId,
    input: UpdateDocumentArtifactInput,
  ): Promise<UpdateDocumentArtifactResponse>;
  delete(artifactId: DocumentArtifactId): Promise<DeleteDocumentArtifactResponse>;
  validate(input: ValidateDocumentArtifactInput): Promise<ArtifactHtmlValidationResult>;
  getRuntimeConfig(): Promise<SandboxRuntimeConfigStatus>;
  issueSandboxTicket(artifactId: DocumentArtifactId): Promise<ArtifactSandboxTicket>;
  submitComment(
    artifactId: DocumentArtifactId,
    input: SubmitArtifactCommentInput,
  ): Promise<SubmitArtifactCommentResponse>;
}

export function createArtifactsResource(transport: InkadeHttpTransport): ArtifactsResource {
  return {
    async list(documentId) {
      const res = await transport.requestContract(listDocumentArtifactsEndpoint, {
        params: { id: documentId },
      });
      return res.artifacts;
    },
    async get(artifactId) {
      const res = await transport.requestContract(getArtifactEndpoint, {
        params: { id: artifactId },
      });
      return res.artifact;
    },
    create(documentId, input) {
      return transport.requestContract(createDocumentArtifactEndpoint, {
        params: { id: documentId },
        body: input,
      });
    },
    update(artifactId, input) {
      return transport.requestContract(updateArtifactEndpoint, {
        params: { id: artifactId },
        body: input,
      });
    },
    delete(artifactId) {
      return transport.requestContract(deleteArtifactEndpoint, {
        params: { id: artifactId },
      });
    },
    validate(input) {
      return transport.requestContract(validateArtifactEndpoint, { body: input });
    },
    getRuntimeConfig() {
      return transport.requestContract(getArtifactRuntimeConfigEndpoint, {});
    },
    issueSandboxTicket(artifactId) {
      return transport.requestContract(issueArtifactSandboxTicketEndpoint, {
        params: { id: artifactId },
      });
    },
    submitComment(artifactId, input) {
      return transport.requestContract(submitArtifactCommentEndpoint, {
        params: { id: artifactId },
        body: input,
      });
    },
  };
}
