import type {
  BatchSendHighlightsInput,
  BatchSendHighlightsResult,
  CreateDocumentHighlightInput,
  CreateHighlightCommentInput,
  DocumentHighlight,
  DocumentId,
  HighlightComment,
  HighlightCommentThread,
  HighlightId,
  HighlightStatus,
  ParsedListWorkspaceHighlightsQuery,
  SendHighlightToAgentInput,
  SendHighlightToAgentResult,
  UpdateDocumentHighlightInput,
  WorkspaceHighlightsPageResponse,
} from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export interface HighlightCommentsResponse {
  readonly highlight: DocumentHighlight;
  readonly comments: readonly HighlightComment[];
}

export interface HighlightsResource {
  list(documentId: DocumentId): Promise<readonly DocumentHighlight[]>;
  listAll(params?: ParsedListWorkspaceHighlightsQuery): Promise<WorkspaceHighlightsPageResponse>;
  create(documentId: DocumentId, input: CreateDocumentHighlightInput): Promise<DocumentHighlight>;
  update(highlightId: HighlightId, input: UpdateDocumentHighlightInput): Promise<DocumentHighlight>;
  delete(highlightId: HighlightId): Promise<void>;
  listCommentThreads(
    documentId: DocumentId,
    status?: HighlightStatus | "all",
  ): Promise<readonly HighlightCommentThread[]>;
  listComments(highlightId: HighlightId): Promise<HighlightCommentsResponse>;
  addComment(
    highlightId: HighlightId,
    input: CreateHighlightCommentInput,
  ): Promise<{ readonly highlight: DocumentHighlight; readonly comment: HighlightComment }>;
  sendToAgent(
    highlightId: HighlightId,
    input?: SendHighlightToAgentInput,
  ): Promise<SendHighlightToAgentResult>;
  batchSend(
    documentId: DocumentId,
    input: BatchSendHighlightsInput,
  ): Promise<BatchSendHighlightsResult>;
  resolve(highlightId: HighlightId): Promise<DocumentHighlight>;
  reopen(highlightId: HighlightId): Promise<DocumentHighlight>;
}

function createHighlightLifecycleMethods(
  transport: InkadeHttpTransport,
): Pick<HighlightsResource, "list" | "listAll" | "create" | "update" | "delete"> {
  return {
    async list(documentId) {
      const res = await transport.requestJson<{ readonly highlights: readonly DocumentHighlight[] }>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/highlights`,
      );
      return res.highlights;
    },

    listAll(params = {}) {
      const query = buildQuery({
        spaceId: params.spaceId,
        tag: params.tag,
        color: params.color,
        status: params.status,
        kind: params.kind,
        query: params.query,
        limit: params.limit,
        offset: params.offset,
      });
      return transport.requestJson<WorkspaceHighlightsPageResponse>(`/api/v1/highlights${query}`);
    },

    async create(documentId, input) {
      const res = await transport.requestJson<{ readonly highlight: DocumentHighlight }>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/highlights`,
        {
          method: "POST",
          body: JSON.stringify({
            prefixContext: "",
            suffixContext: "",
            color: "amber",
            noteMarkdown: "",
            ...input,
          }),
        },
      );
      return res.highlight;
    },

    async update(highlightId, input) {
      const res = await transport.requestJson<{ readonly highlight: DocumentHighlight }>(
        `/api/v1/highlights/${encodeURIComponent(highlightId)}`,
        {
          method: "PATCH",
          body: JSON.stringify(input),
        },
      );
      return res.highlight;
    },

    async delete(highlightId) {
      await transport.requestJson<{ readonly deleted: boolean }>(
        `/api/v1/highlights/${encodeURIComponent(highlightId)}`,
        { method: "DELETE" },
      );
    },
  };
}

export function createHighlightsResource(transport: InkadeHttpTransport): HighlightsResource {
  return {
    ...createHighlightLifecycleMethods(transport),

    async listCommentThreads(documentId, status = "all") {
      const query = buildQuery({ status });
      const res = await transport.requestJson<{
        readonly threads: readonly HighlightCommentThread[];
      }>(`/api/v1/documents/${encodeURIComponent(documentId)}/comment-threads${query}`);
      return res.threads;
    },

    listComments(highlightId) {
      return transport.requestJson<HighlightCommentsResponse>(
        `/api/v1/highlights/${encodeURIComponent(highlightId)}/comments`,
      );
    },

    addComment(highlightId, input) {
      return transport.requestJson<{
        readonly highlight: DocumentHighlight;
        readonly comment: HighlightComment;
      }>(`/api/v1/highlights/${encodeURIComponent(highlightId)}/comments`, {
        method: "POST",
        body: JSON.stringify(input),
      });
    },

    sendToAgent(highlightId, input = {}) {
      return transport.requestJson<SendHighlightToAgentResult>(
        `/api/v1/highlights/${encodeURIComponent(highlightId)}/send-to-agent`,
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
    },

    batchSend(documentId, input) {
      return transport.requestJson<BatchSendHighlightsResult>(
        `/api/v1/documents/${encodeURIComponent(documentId)}/highlights/batch-send`,
        {
          method: "POST",
          body: JSON.stringify(input),
        },
      );
    },

    async resolve(highlightId) {
      const res = await transport.requestJson<{ readonly highlight: DocumentHighlight }>(
        `/api/v1/highlights/${encodeURIComponent(highlightId)}/resolve`,
        { method: "POST", body: JSON.stringify({}) },
      );
      return res.highlight;
    },

    async reopen(highlightId) {
      const res = await transport.requestJson<{ readonly highlight: DocumentHighlight }>(
        `/api/v1/highlights/${encodeURIComponent(highlightId)}/reopen`,
        { method: "POST", body: JSON.stringify({}) },
      );
      return res.highlight;
    },
  };
}
