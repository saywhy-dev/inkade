import type {
  AdeThreadBinding,
  BridgeSessionId,
  CommentAuthorType,
  CommentStatus,
  CreateEntityCommentInput,
  DispatchEntityCommentInput,
  EntityCommentId,
  EntityCommentListItem,
  EntityCommentRecord,
  EntityCommentThread,
  OpenEntityType,
  ParsedListEntityCommentsQuery,
  PaginatedEntityCommentsResponse,
  ThreadBindingId,
  UpdateEntityCommentInput,
  WakeEnvelope,
} from "@inkade/core";
import { buildQuery, type InkadeHttpTransport } from "../http-transport.ts";

export interface ReplyEntityCommentInput {
  readonly bodyMarkdown: string;
  readonly authorType?: CommentAuthorType | undefined;
  readonly authorName?: string | undefined;
  readonly mentionBindingId?: ThreadBindingId | null | undefined;
  readonly bridgeSessionId?: BridgeSessionId | null | undefined;
}

export interface DispatchEntityCommentResponse {
  readonly comment: EntityCommentRecord;
  readonly binding?: AdeThreadBinding | null | undefined;
  readonly wakeEvent?: WakeEnvelope | null | undefined;
}

export interface EntityCommentsResource {
  list(params?: Partial<ParsedListEntityCommentsQuery>): Promise<readonly EntityCommentListItem[]>;
  listPage(params?: Partial<ParsedListEntityCommentsQuery>): Promise<PaginatedEntityCommentsResponse>;
  listThreads(
    targetType: OpenEntityType,
    targetId: string,
    status?: CommentStatus | "all",
  ): Promise<readonly EntityCommentThread[]>;
  get(commentId: EntityCommentId): Promise<EntityCommentRecord>;
  create(input: CreateEntityCommentInput): Promise<EntityCommentRecord>;
  reply(commentId: EntityCommentId, input: ReplyEntityCommentInput): Promise<EntityCommentRecord>;
  update(commentId: EntityCommentId, input: UpdateEntityCommentInput): Promise<EntityCommentRecord>;
  resolve(commentId: EntityCommentId): Promise<EntityCommentRecord>;
  reopen(commentId: EntityCommentId): Promise<EntityCommentRecord>;
  delete(commentId: EntityCommentId): Promise<{ readonly deleted: boolean; readonly id: EntityCommentId }>;
  dispatch(
    commentId: EntityCommentId,
    input?: DispatchEntityCommentInput,
  ): Promise<DispatchEntityCommentResponse>;
}

export function createEntityCommentsResource(
  transport: InkadeHttpTransport,
): EntityCommentsResource {
  const listPage = async (
    params: Partial<ParsedListEntityCommentsQuery> = {},
  ): Promise<PaginatedEntityCommentsResponse> => {
    const query = buildQuery({
      targetType: params.targetType,
      targetId: params.targetId,
      spaceId: params.spaceId,
      anchorKind: params.anchorKind,
      color: params.color,
      status: params.status,
      tag: params.tag,
      query: params.query,
      limit: params.limit,
      offset: params.offset,
    });
    const res = await transport.requestJson<Partial<PaginatedEntityCommentsResponse>>(
      `/api/v1/comments${query}`,
    );
    const comments = res.comments ?? [];
    return {
      comments,
      total: res.total ?? comments.length,
      hasMore: Boolean(res.hasMore),
    };
  };

  return {
    async list(params = {}) {
      return (await listPage(params)).comments;
    },

    listPage,

    async listThreads(targetType, targetId, status = "all") {
      const query = buildQuery({ targetType, targetId, status });
      const res = await transport.requestJson<{
        readonly threads: readonly EntityCommentThread[];
      }>(`/api/v1/comments/threads${query}`);
      return res.threads;
    },

    async get(commentId) {
      const res = await transport.requestJson<{ readonly comment: EntityCommentRecord }>(
        `/api/v1/comments/${encodeURIComponent(commentId)}`,
      );
      return res.comment;
    },

    async create(input) {
      const res = await transport.requestJson<{ readonly comment: EntityCommentRecord }>(
        "/api/v1/comments",
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.comment;
    },

    async reply(commentId, input) {
      const res = await transport.requestJson<{ readonly comment: EntityCommentRecord }>(
        `/api/v1/comments/${encodeURIComponent(commentId)}/replies`,
        { method: "POST", body: JSON.stringify(input) },
      );
      return res.comment;
    },

    async update(commentId, input) {
      const res = await transport.requestJson<{ readonly comment: EntityCommentRecord }>(
        `/api/v1/comments/${encodeURIComponent(commentId)}`,
        { method: "PATCH", body: JSON.stringify(input) },
      );
      return res.comment;
    },

    async resolve(commentId) {
      const res = await transport.requestJson<{ readonly comment: EntityCommentRecord }>(
        `/api/v1/comments/${encodeURIComponent(commentId)}`,
        { method: "PATCH", body: JSON.stringify({ status: "resolved" }) },
      );
      return res.comment;
    },

    async reopen(commentId) {
      const res = await transport.requestJson<{ readonly comment: EntityCommentRecord }>(
        `/api/v1/comments/${encodeURIComponent(commentId)}`,
        { method: "PATCH", body: JSON.stringify({ status: "open" }) },
      );
      return res.comment;
    },

    delete(commentId) {
      return transport.requestJson<{ readonly deleted: boolean; readonly id: EntityCommentId }>(
        `/api/v1/comments/${encodeURIComponent(commentId)}`,
        { method: "DELETE" },
      );
    },

    dispatch(commentId, input) {
      return transport.requestJson<DispatchEntityCommentResponse>(
        `/api/v1/comments/${encodeURIComponent(commentId)}/dispatch`,
        { method: "POST", body: JSON.stringify(input ?? {}) },
      );
    },
  };
}
