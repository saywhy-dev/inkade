import type {
  EntityCommentId,
  EntityCommentListItem,
  EntityCommentRecord,
  EntityCommentThread,
  OpenEntityType,
  PaginatedEntityCommentsResponse,
} from "@inkade/core";
import { COMMENT_STATUS_FILTERS, type CommentStatusFilter, COMMENT_STATUSES } from "@inkade/core/pure";
import {
  ENTITY_COMMENT_DISPATCH_ENDPOINT,
  ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT,
  ENTITY_COMMENT_THREADS_LIST_ENDPOINT,
  ENTITY_COMMENTS_CREATE_ENDPOINT,
  ENTITY_COMMENTS_DELETE_ENDPOINT,
  ENTITY_COMMENTS_GET_ENDPOINT,
  ENTITY_COMMENTS_LIST_ENDPOINT,
  ENTITY_COMMENTS_UPDATE_ENDPOINT,
  type CreateEntityCommentBodyInput,
  type DispatchEntityCommentBodyInput,
  type DispatchEntityCommentResponse as CoreDispatchEntityCommentResponse,
  type EntityCommentsListQuery,
  type ReplyEntityCommentBodyInput,
  type UpdateEntityCommentBodyInput,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type ReplyEntityCommentInput = ReplyEntityCommentBodyInput;
export type DispatchEntityCommentResponse = CoreDispatchEntityCommentResponse;

export interface EntityCommentWriteOptions {
  readonly idempotencyKey?: string | undefined;
}

export interface EntityCommentsResource {
  list(params?: EntityCommentsListQuery): Promise<readonly EntityCommentListItem[]>;
  listPage(params?: EntityCommentsListQuery): Promise<PaginatedEntityCommentsResponse>;
  listThreads(
    targetType: OpenEntityType,
    targetId: string,
    status?: CommentStatusFilter,
  ): Promise<readonly EntityCommentThread[]>;
  get(commentId: EntityCommentId): Promise<EntityCommentRecord>;
  create(
    input: CreateEntityCommentBodyInput,
    options?: EntityCommentWriteOptions,
  ): Promise<EntityCommentRecord>;
  reply(
    commentId: EntityCommentId,
    input: ReplyEntityCommentInput,
    options?: EntityCommentWriteOptions,
  ): Promise<EntityCommentRecord>;
  update(commentId: EntityCommentId, input: UpdateEntityCommentBodyInput): Promise<EntityCommentRecord>;
  resolve(commentId: EntityCommentId): Promise<EntityCommentRecord>;
  reopen(commentId: EntityCommentId): Promise<EntityCommentRecord>;
  delete(commentId: EntityCommentId): Promise<{ readonly deleted: boolean; readonly id: EntityCommentId }>;
  dispatch(
    commentId: EntityCommentId,
    input?: DispatchEntityCommentBodyInput,
  ): Promise<DispatchEntityCommentResponse>;
}

export function createEntityCommentsResource(
  transport: InkadeHttpTransport,
): EntityCommentsResource {
  const listPage = async (
    params: EntityCommentsListQuery = {},
  ): Promise<PaginatedEntityCommentsResponse> => {
    const res = await transport.requestContract(ENTITY_COMMENTS_LIST_ENDPOINT, {
      query: params,
    });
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

    async listThreads(targetType, targetId, status = COMMENT_STATUS_FILTERS.byKey.All) {
      const res = await transport.requestContract(ENTITY_COMMENT_THREADS_LIST_ENDPOINT, {
        query: { targetType, targetId, status },
      });
      return res.threads;
    },

    async get(commentId) {
      const res = await transport.requestContract(ENTITY_COMMENTS_GET_ENDPOINT, {
        params: { id: commentId },
      });
      return res.comment;
    },

    async create(input, options) {
      const res = await transport.requestContract(
        ENTITY_COMMENTS_CREATE_ENDPOINT,
        { body: input },
        options?.idempotencyKey
          ? { headers: { "Idempotency-Key": options.idempotencyKey } }
          : undefined,
      );
      return res.comment;
    },

    async reply(commentId, input, options) {
      const res = await transport.requestContract(
        ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT,
        {
          params: { id: commentId },
          body: input,
        },
        options?.idempotencyKey
          ? { headers: { "Idempotency-Key": options.idempotencyKey } }
          : undefined,
      );
      return res.comment;
    },

    async update(commentId, input) {
      const res = await transport.requestContract(ENTITY_COMMENTS_UPDATE_ENDPOINT, {
        params: { id: commentId },
        body: input,
      });
      return res.comment;
    },

    async resolve(commentId) {
      const body: UpdateEntityCommentBodyInput = { status: COMMENT_STATUSES.byKey.Resolved };
      const res = await transport.requestContract(ENTITY_COMMENTS_UPDATE_ENDPOINT, {
        params: { id: commentId },
        body,
      });
      return res.comment;
    },

    async reopen(commentId) {
      const body: UpdateEntityCommentBodyInput = { status: COMMENT_STATUSES.byKey.Open };
      const res = await transport.requestContract(ENTITY_COMMENTS_UPDATE_ENDPOINT, {
        params: { id: commentId },
        body,
      });
      return res.comment;
    },

    delete(commentId) {
      return transport.requestContract(ENTITY_COMMENTS_DELETE_ENDPOINT, {
        params: { id: commentId },
      });
    },

    dispatch(commentId, input) {
      return transport.requestContract(ENTITY_COMMENT_DISPATCH_ENDPOINT, {
        params: { id: commentId },
        body: input ?? {},
      });
    },
  };
}
