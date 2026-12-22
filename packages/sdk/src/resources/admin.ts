import type {
  UploadAttachmentRequest,
  ApiTokenId,
  ApiTokenRecord,
  AttachmentId,
  AttachmentRecord,
  AuditBatchDigestSummary,
  AuditBatchId,
  AuditLogId,
  AuditLogRecord,
  AuditRollbackResult,
  BatchRollbackInput,
  BatchRollbackPreviewResult,
  BatchRollbackResult,
  BindEntityAttachmentInput,
  CreateApiTokenInput,
  EntityAttachmentRecord,
  MatchProjectScopeRulesInput,
  MatchProjectScopeRulesResponse,
  ProjectRuleId,
  ProjectScopeRule,
  ProjectScopeRuleInput,
  StorageBucketsResponse,
  UnbindEntityAttachmentInput,
  UpdateApiTokenInput,
  WorkspaceGraph,
  WorkspaceGraphQuery,
  WorkspaceSummary,
} from "@inkade/core";
import {
  DELETE_SCOPE_RULE_ENDPOINT,
  GET_API_TOKENS_ENDPOINT,
  GET_ATTACHMENTS_ENDPOINT,
  GET_ATTACHMENT_DOWNLOAD_ENDPOINT,
  GET_ATTACHMENT_ENDPOINT,
  GET_AUDIT_BATCHES_ENDPOINT,
  GET_AUDIT_BATCH_ROLLBACK_PREVIEW_ENDPOINT,
  GET_AUDIT_LOGS_ENDPOINT,
  GET_SCOPE_RULES_ENDPOINT,
  GET_WORKSPACE_GRAPH_ENDPOINT,
  GET_WORKSPACE_STORAGE_BUCKETS_ENDPOINT,
  GET_WORKSPACE_SUMMARY_ENDPOINT,
  PATCH_API_TOKEN_ENDPOINT,
  PATCH_SCOPE_RULE_ENDPOINT,
  POST_API_TOKENS_ENDPOINT,
  POST_API_TOKEN_REVOKE_ENDPOINT,
  POST_ATTACHMENTS_CLEANUP_ORPHANS_ENDPOINT,
  POST_ATTACHMENTS_UPLOAD_ENDPOINT,
  POST_ATTACHMENT_BIND_ENDPOINT,
  POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT,
  POST_ATTACHMENT_UNBIND_ENDPOINT,
  POST_AUDIT_BATCH_ROLLBACK_ENDPOINT,
  POST_AUDIT_LOG_ROLLBACK_ENDPOINT,
  POST_SCOPE_RULES_ENDPOINT,
  POST_SCOPE_RULES_MATCH_ENDPOINT,
  POST_TOKEN_SELF_REVOKE_ENDPOINT,
} from "@inkade/core/contracts";
import {
  interpolateEndpointPath,
  type AttachmentsListQuery,
  type CleanupOrphanAttachmentsResponse,
  type CreateTokenResponse,
  type ProjectScopeRulePatchInput,
  type UploadAttachmentResponse,
} from "@inkade/core/contracts";
import {
  parseWorkspaceZipExportReceipt,
  type WorkspaceZipExportReceipt,
} from "./admin-export.ts";
export type { WorkspaceZipExportReceipt } from "./admin-export.ts";
export type {
  CleanupOrphanAttachmentsResponse,
  CreateTokenResponse,
  UploadAttachmentResponse,
};
import {
  buildMultipartBody,
  encodeUint8ArrayToBase64,
  type InkadeHttpTransport,
} from "../http-transport.ts";
import type { AuditLogListFilter } from "../query-keys.ts";

export type UploadAttachmentInput = UploadAttachmentRequest;

export type ListAuditLogsParams = AuditLogListFilter;

export interface TokensResource {
  list(): Promise<readonly ApiTokenRecord[]>;
  create(input: CreateApiTokenInput): Promise<CreateTokenResponse>;
  update(tokenId: ApiTokenId, input: UpdateApiTokenInput): Promise<ApiTokenRecord>;
  revoke(tokenId: ApiTokenId): Promise<ApiTokenRecord>;
  revokeSelf(): Promise<{ readonly revoked: true; readonly tokenId: ApiTokenId }>;
}

export interface ScopeRulesResource {
  list(): Promise<readonly ProjectScopeRule[]>;
  match(input: MatchProjectScopeRulesInput): Promise<MatchProjectScopeRulesResponse>;
  create(input: ProjectScopeRuleInput): Promise<ProjectScopeRule>;
  update(ruleId: ProjectRuleId, input: ProjectScopeRulePatchInput): Promise<ProjectScopeRule>;
  delete(ruleId: ProjectRuleId): Promise<void>;
}

export interface AttachmentsResource {
  list(options?: AttachmentsListQuery): Promise<readonly AttachmentRecord[]>;
  cleanupOrphans(attachmentIds?: readonly AttachmentId[]): Promise<CleanupOrphanAttachmentsResponse>;
  upload(input: UploadAttachmentInput): Promise<UploadAttachmentResponse>;
  bindEntity(
    attachmentId: AttachmentId,
    input: BindEntityAttachmentInput,
  ): Promise<EntityAttachmentRecord>;
  unbindEntity(attachmentId: AttachmentId, input: UnbindEntityAttachmentInput): Promise<void>;
  setExtractedText(attachmentId: AttachmentId, extractedText: string): Promise<AttachmentRecord>;
  get(attachmentId: AttachmentId): Promise<AttachmentRecord>;
  download(attachmentId: AttachmentId): Promise<Uint8Array>;
}

export interface WorkspaceResource {
  summary(): Promise<WorkspaceSummary>;
  storageBuckets(): Promise<StorageBucketsResponse>;
  graph(params?: WorkspaceGraphQuery): Promise<WorkspaceGraph>;
  exportZip(): Promise<WorkspaceZipExportReceipt>;
}

export interface AuditLogsResource {
  list(params?: ListAuditLogsParams): Promise<readonly AuditLogRecord[]>;
  rollback(auditLogId: AuditLogId): Promise<AuditRollbackResult>;
  listBatches(limit?: number): Promise<readonly AuditBatchDigestSummary[]>;
  previewBatchRollback(batchId: AuditBatchId): Promise<BatchRollbackPreviewResult>;
  rollbackBatch(batchId: AuditBatchId, input?: BatchRollbackInput): Promise<BatchRollbackResult>;
}

export function createTokensResource(transport: InkadeHttpTransport): TokensResource {
  return {
    async list() {
      const res = await transport.requestContract(GET_API_TOKENS_ENDPOINT, {});
      return res.tokens;
    },

    create(input) {
      return transport.requestContract(POST_API_TOKENS_ENDPOINT, { body: input });
    },

    async update(tokenId, input) {
      const res = await transport.requestContract(PATCH_API_TOKEN_ENDPOINT, {
        params: { id: tokenId },
        body: input,
      });
      return res.token;
    },

    async revoke(tokenId) {
      const res = await transport.requestContract(POST_API_TOKEN_REVOKE_ENDPOINT, {
        params: { id: tokenId },
      });
      return res.token;
    },

    revokeSelf() {
      return transport.requestContract(POST_TOKEN_SELF_REVOKE_ENDPOINT, {});
    },
  };
}

export function createScopeRulesResource(transport: InkadeHttpTransport): ScopeRulesResource {
  return {
    async list() {
      const res = await transport.requestContract(GET_SCOPE_RULES_ENDPOINT, {});
      return res.rules;
    },

    match(input) {
      return transport.requestContract(POST_SCOPE_RULES_MATCH_ENDPOINT, { body: input });
    },

    async create(input) {
      const res = await transport.requestContract(POST_SCOPE_RULES_ENDPOINT, {
        body: {
          writableSpaceIds: [],
          readonlySpaceIds: [],
          priority: 0,
          ...input,
        },
      });
      return res.rule;
    },

    async update(ruleId, input) {
      const res = await transport.requestContract(PATCH_SCOPE_RULE_ENDPOINT, {
        params: { id: ruleId },
        body: input,
      });
      return res.rule;
    },

    async delete(ruleId) {
      await transport.requestContract(DELETE_SCOPE_RULE_ENDPOINT, {
        params: { id: ruleId },
      });
    },
  };
}

export function createAttachmentsResource(transport: InkadeHttpTransport): AttachmentsResource {
  return {
    async list(options) {
      const query: AttachmentsListQuery = {
        entityType: options?.entityType,
        entityId: options?.entityId,
        orphanOnly: options?.orphanOnly,
      };
      const res = await transport.requestContract(GET_ATTACHMENTS_ENDPOINT, { query });
      return res.attachments;
    },

    cleanupOrphans(attachmentIds) {
      return transport.requestContract(POST_ATTACHMENTS_CLEANUP_ORPHANS_ENDPOINT, {
        body: { attachmentIds },
      });
    },

    upload(input) {
      if (transport.prefersJsonAttachmentUpload() && input.data instanceof Uint8Array) {
        return transport.requestContract(POST_ATTACHMENTS_UPLOAD_ENDPOINT, {
          body: {
            ...(input.id !== undefined ? { id: input.id } : {}),
            ...(input.sha256 !== undefined ? { sha256: input.sha256 } : {}),
            documentId: input.documentId ?? null,
            filename: input.filename,
            mimeType: input.mimeType ?? "application/octet-stream",
            ...(input.extractedText !== undefined ? { extractedText: input.extractedText } : {}),
            contentBase64: encodeUint8ArrayToBase64(input.data),
          },
        });
      }
      const form = buildMultipartBody(
        {
          file: {
            data: input.data,
            filename: input.filename,
            mimeType: input.mimeType,
          },
        },
        {
          id: input.id,
          sha256: input.sha256,
          filename: input.filename,
          mimeType: input.mimeType,
          documentId: input.documentId ?? undefined,
          extractedText: input.extractedText,
        },
      );
      return transport.requestJson<UploadAttachmentResponse>(
        POST_ATTACHMENTS_UPLOAD_ENDPOINT.path,
        {
          method: "POST",
          body: form,
        },
      );
    },

    async setExtractedText(attachmentId, extractedText) {
      const res = await transport.requestContract(POST_ATTACHMENT_EXTRACT_TEXT_ENDPOINT, {
        params: { id: attachmentId },
        body: { extractedText },
      });
      return res.attachment;
    },

    async bindEntity(attachmentId, input) {
      const res = await transport.requestContract(POST_ATTACHMENT_BIND_ENDPOINT, {
        params: { id: attachmentId },
        body: input,
      });
      return res.binding;
    },

    async unbindEntity(attachmentId, input) {
      await transport.requestContract(POST_ATTACHMENT_UNBIND_ENDPOINT, {
        params: { id: attachmentId },
        body: input,
      });
    },

    async get(attachmentId) {
      const res = await transport.requestContract(GET_ATTACHMENT_ENDPOINT, {
        params: { id: attachmentId },
      });
      return res.attachment;
    },

    async download(attachmentId) {
      const response = await transport.requestRaw(
        interpolateEndpointPath(GET_ATTACHMENT_DOWNLOAD_ENDPOINT.path, { id: attachmentId }),
      );
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}

export function createWorkspaceResource(transport: InkadeHttpTransport): WorkspaceResource {
  return {
    summary: () => transport.requestContract(GET_WORKSPACE_SUMMARY_ENDPOINT, {}),

    storageBuckets: () =>
      transport.requestContract(GET_WORKSPACE_STORAGE_BUCKETS_ENDPOINT, {}),

    graph(params = {}) {
      return transport.requestContract(GET_WORKSPACE_GRAPH_ENDPOINT, {
        query: params,
      });
    },

    async exportZip() {
      const response = await transport.requestRaw("/api/v1/export/zip");
      return parseWorkspaceZipExportReceipt(
        response,
        new Uint8Array(await response.arrayBuffer()),
      );
    },
  };
}

export function createAuditLogsResource(transport: InkadeHttpTransport): AuditLogsResource {
  return {
    async list(params = {}) {
      const res = await transport.requestContract(GET_AUDIT_LOGS_ENDPOINT, {
        query: params,
      });
      return res.auditLogs;
    },

    rollback(auditLogId) {
      return transport.requestContract(POST_AUDIT_LOG_ROLLBACK_ENDPOINT, {
        params: { id: auditLogId },
      });
    },

    async listBatches(limit = 20) {
      const res = await transport.requestContract(GET_AUDIT_BATCHES_ENDPOINT, {
        query: { limit },
      });
      return res.batches;
    },

    previewBatchRollback(batchId) {
      return transport.requestContract(GET_AUDIT_BATCH_ROLLBACK_PREVIEW_ENDPOINT, {
        params: { batchId },
      });
    },

    rollbackBatch(batchId, input) {
      return transport.requestContract(POST_AUDIT_BATCH_ROLLBACK_ENDPOINT, {
        params: { batchId },
        body: input ?? {},
      });
    },
  };
}
