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
  CREATE_DOCUMENT_ARTIFACT_ENDPOINT,
  DELETE_ARTIFACT_ENDPOINT,
  GET_ARTIFACT_ENDPOINT,
  GET_ARTIFACT_RUNTIME_CONFIG_ENDPOINT,
  ISSUE_ARTIFACT_SANDBOX_TICKET_ENDPOINT,
  LIST_DOCUMENT_ARTIFACTS_ENDPOINT,
  SUBMIT_ARTIFACT_COMMENT_ENDPOINT,
  UPDATE_ARTIFACT_ENDPOINT,
  VALIDATE_ARTIFACT_ENDPOINT,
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
      const res = await transport.requestContract(LIST_DOCUMENT_ARTIFACTS_ENDPOINT, {
        params: { id: documentId },
      });
      return res.artifacts;
    },
    async get(artifactId) {
      const res = await transport.requestContract(GET_ARTIFACT_ENDPOINT, {
        params: { id: artifactId },
      });
      return res.artifact;
    },
    create(documentId, input) {
      return transport.requestContract(CREATE_DOCUMENT_ARTIFACT_ENDPOINT, {
        params: { id: documentId },
        body: input,
      });
    },
    update(artifactId, input) {
      return transport.requestContract(UPDATE_ARTIFACT_ENDPOINT, {
        params: { id: artifactId },
        body: input,
      });
    },
    delete(artifactId) {
      return transport.requestContract(DELETE_ARTIFACT_ENDPOINT, {
        params: { id: artifactId },
      });
    },
    validate(input) {
      return transport.requestContract(VALIDATE_ARTIFACT_ENDPOINT, { body: input });
    },
    getRuntimeConfig() {
      return transport.requestContract(GET_ARTIFACT_RUNTIME_CONFIG_ENDPOINT, {});
    },
    issueSandboxTicket(artifactId) {
      return transport.requestContract(ISSUE_ARTIFACT_SANDBOX_TICKET_ENDPOINT, {
        params: { id: artifactId },
      });
    },
    submitComment(artifactId, input) {
      return transport.requestContract(SUBMIT_ARTIFACT_COMMENT_ENDPOINT, {
        params: { id: artifactId },
        body: input,
      });
    },
  };
}
