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
  BatchRollbackResult,
  BindEntityAttachmentInput,
  CreateApiTokenInput,
  EntityAttachmentRecord,
  OpenEntityType,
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
  parseWorkspaceZipExportReceipt,
  type WorkspaceZipExportReceipt,
} from "./admin-export.ts";
export type { WorkspaceZipExportReceipt } from "./admin-export.ts";
import {
  buildMultipartBody,
  buildQuery,
  encodeUint8ArrayToBase64,
  type InkadeHttpTransport,
} from "../http-transport.ts";
import type { AuditLogListFilter } from "../query-keys.ts";

export interface CreateTokenResponse {
  readonly token: ApiTokenRecord;
  readonly rawToken: string;
}

export type UploadAttachmentInput = UploadAttachmentRequest;

export interface UploadAttachmentResponse {
  readonly attachment: AttachmentRecord;
  readonly downloadUrl: string;
}

export interface CleanupOrphanAttachmentsResponse {
  readonly deletedCount: number;
  readonly freedBytes: number;
  readonly deletedIds: readonly AttachmentId[];
  readonly skippedCount: number;
  readonly skippedIds: readonly AttachmentId[];
}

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
  update(
    ruleId: ProjectRuleId,
    input: { readonly [K in keyof ProjectScopeRuleInput]?: ProjectScopeRuleInput[K] | undefined },
  ): Promise<ProjectScopeRule>;
  delete(ruleId: ProjectRuleId): Promise<void>;
}

export interface AttachmentsResource {
  list(options?: {
    readonly entityType?: OpenEntityType | undefined;
    readonly entityId?: string | undefined;
    readonly orphanOnly?: boolean | undefined;
  }): Promise<readonly AttachmentRecord[]>;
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
  rollbackBatch(batchId: AuditBatchId, input?: BatchRollbackInput): Promise<BatchRollbackResult>;
}

export function createTokensResource(transport: InkadeHttpTransport): TokensResource {
  return {
    async list() {
      const res = await transport.requestJson<{ readonly tokens: readonly ApiTokenRecord[] }>(
        "/api/v1/tokens",
      );
      return res.tokens;
    },

    create(input) {
      return transport.requestJson<CreateTokenResponse>("/api/v1/tokens", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },

    async update(tokenId, input) {
      const res = await transport.requestJson<{ readonly token: ApiTokenRecord }>(
        `/api/v1/tokens/${encodeURIComponent(tokenId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(input),
        },
      );
      return res.token;
    },

    async revoke(tokenId) {
      const res = await transport.requestJson<{ readonly token: ApiTokenRecord }>(
        `/api/v1/tokens/${encodeURIComponent(tokenId)}/revoke`,
        { method: "POST" },
      );
      return res.token;
    },

    revokeSelf() {
      return transport.requestJson<{ readonly revoked: true; readonly tokenId: ApiTokenId }>(
        "/api/v1/tokens/self/revoke",
        { method: "POST" },
      );
    },
  };
}

export function createScopeRulesResource(transport: InkadeHttpTransport): ScopeRulesResource {
  return {
    async list() {
      const res = await transport.requestJson<{ readonly rules: readonly ProjectScopeRule[] }>(
        "/api/v1/scope-rules",
      );
      return res.rules;
    },

    match(input) {
      return transport.requestJson<MatchProjectScopeRulesResponse>("/api/v1/scope-rules/match", {
        method: "POST",
        body: JSON.stringify(input),
      });
    },

    async create(input) {
      const res = await transport.requestJson<{ readonly rule: ProjectScopeRule }>(
        "/api/v1/scope-rules",
        {
          method: "POST",
          body: JSON.stringify({
            writableSpaceIds: [],
            readonlySpaceIds: [],
            priority: 0,
            ...input,
          }),
        },
      );
      return res.rule;
    },

    async update(ruleId, input) {
      const res = await transport.requestJson<{ readonly rule: ProjectScopeRule }>(
        `/api/v1/scope-rules/${encodeURIComponent(ruleId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(input),
        },
      );
      return res.rule;
    },

    async delete(ruleId) {
      await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/scope-rules/${encodeURIComponent(ruleId)}`,
        { method: "DELETE" },
      );
    },
  };
}

export function createAttachmentsResource(transport: InkadeHttpTransport): AttachmentsResource {
  return {
    async list(options) {
      const query = buildQuery({
        entityType: options?.entityType,
        entityId: options?.entityId,
        orphanOnly: options?.orphanOnly,
      });
      const res = await transport.requestJson<{ readonly attachments: readonly AttachmentRecord[] }>(
        `/api/v1/attachments${query}`,
      );
      return res.attachments;
    },

    cleanupOrphans(attachmentIds) {
      return transport.requestJson<CleanupOrphanAttachmentsResponse>(
        "/api/v1/attachments/cleanup-orphans",
        {
          method: "POST",
          body: JSON.stringify({ attachmentIds }),
        },
      );
    },

    upload(input) {
      if (transport.prefersJsonAttachmentUpload() && input.data instanceof Uint8Array) {
        return transport.requestJson<UploadAttachmentResponse>("/api/v1/attachments", {
          method: "POST",
          body: JSON.stringify({
            ...(input.id !== undefined ? { id: input.id } : {}),
            ...(input.sha256 !== undefined ? { sha256: input.sha256 } : {}),
            documentId: input.documentId ?? null,
            filename: input.filename,
            mimeType: input.mimeType ?? "application/octet-stream",
            ...(input.extractedText !== undefined ? { extractedText: input.extractedText } : {}),
            contentBase64: encodeUint8ArrayToBase64(input.data),
          }),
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
      return transport.requestJson<UploadAttachmentResponse>("/api/v1/attachments", {
        method: "POST",
        body: form,
      });
    },

    async setExtractedText(attachmentId, extractedText) {
      const res = await transport.requestJson<{ readonly attachment: AttachmentRecord }>(
        `/api/v1/attachments/${encodeURIComponent(attachmentId)}/extract-text`,
        {
          method: "POST",
          body: JSON.stringify({ extractedText }),
        },
      );
      return res.attachment;
    },

    async bindEntity(attachmentId, input) {
      const res = await transport.requestJson<{ readonly binding: EntityAttachmentRecord }>(
        `/api/v1/attachments/${encodeURIComponent(attachmentId)}/bind`,
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
      return res.binding;
    },

    async unbindEntity(attachmentId, input) {
      await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/attachments/${encodeURIComponent(attachmentId)}/unbind`,
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
    },

    async get(attachmentId) {
      const res = await transport.requestJson<{ readonly attachment: AttachmentRecord }>(
        `/api/v1/attachments/${encodeURIComponent(attachmentId)}`,
      );
      return res.attachment;
    },

    async download(attachmentId) {
      const response = await transport.requestRaw(
        `/api/v1/attachments/${encodeURIComponent(attachmentId)}/download`,
      );
      return new Uint8Array(await response.arrayBuffer());
    },
  };
}

export function createWorkspaceResource(transport: InkadeHttpTransport): WorkspaceResource {
  return {
    summary: () => transport.requestJson<WorkspaceSummary>("/api/v1/workspace/summary"),

    storageBuckets: () =>
      transport.requestJson<StorageBucketsResponse>("/api/v1/workspace/storage-buckets"),

    graph(params = {}) {
      const query = buildQuery({
        spaceId: params.spaceId,
        projectId: params.projectId,
        entityTypes: params.entityTypes?.length ? params.entityTypes.join(",") : undefined,
        kind: params.kind,
        tag: params.tag,
        includeSemantic: params.includeSemantic,
        includeIsolated: params.includeIsolated,
        semanticThreshold: params.semanticThreshold,
      });
      return transport.requestJson<WorkspaceGraph>(`/api/v1/workspace/graph${query}`);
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
      const query = buildQuery({
        tokenId: params.tokenId,
        entityType: params.entityType,
        entityId: params.entityId,
        documentId: params.documentId,
        batchId: params.batchId,
        decision: params.decision,
        transport: params.transport,
        action: params.action,
        limit: params.limit,
        offset: params.offset,
      });
      const res = await transport.requestJson<{ readonly auditLogs: readonly AuditLogRecord[] }>(
        `/api/v1/audit-logs${query}`,
      );
      return res.auditLogs;
    },

    rollback(auditLogId) {
      return transport.requestJson<AuditRollbackResult>(
        `/api/v1/audit-logs/${encodeURIComponent(auditLogId)}/rollback`,
        { method: "POST" },
      );
    },

    async listBatches(limit = 20) {
      const query = buildQuery({ limit });
      const res = await transport.requestJson<{
        readonly batches: readonly AuditBatchDigestSummary[];
      }>(`/api/v1/audit-batches${query}`);
      return res.batches;
    },

    rollbackBatch(batchId, input) {
      return transport.requestJson<BatchRollbackResult>(
        `/api/v1/audit/batches/${encodeURIComponent(batchId)}/rollback`,
        {
          method: "POST",
          body: JSON.stringify(input ?? {}),
        },
      );
    },
  };
}
