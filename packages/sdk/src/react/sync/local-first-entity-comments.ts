import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import type {
  CreateEntityCommentInput,
  EntityCommentId,
  EntityCommentListItem,
  EntityCommentRecord,
  OpenEntityType,
  PaginatedEntityCommentsResponse,
  SpaceId,
  ThreadBindingId,
  UpdateEntityCommentInput,
} from "@inkade/core";
import {
  asSpaceId,
  COMMENT_STATUSES,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  ACTOR_TYPES,
  COMMENT_ANCHOR_KINDS,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
} from "@inkade/core/pure";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { InkadeClient, ReplyEntityCommentInput } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { syncCommentCachesFromReplica } from "../replica/replica-cache-sync.ts";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import {
  buildReplicaEntityRecord,
  toReplicaSyncEntityType,
  type ReadReplicaEntityCommentsFilter,
} from "../replica/replica-readers.ts";
import { useOptionalSyncEngine, type SyncEngineContextValue } from "../sync-provider.tsx";
import {
  pushQueuedState,
  removeQueuedState,
  resolveWorkspaceId,
  resolveWorkspaceIdSync,
  rollbackQuerySnapshots,
  shiftQueuedState,
  type QuerySnapshotEntry,
} from "./sync-hook-helpers.ts";

export interface LocalFirstCreateEntityCommentInput {
  readonly id?: EntityCommentId | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly mentionBindingId?: ThreadBindingId | null | undefined;
  readonly input: CreateEntityCommentInput & {
    readonly mentionBindingId?: ThreadBindingId | null | undefined;
  };
}

export interface LocalFirstReplyEntityCommentInput {
  readonly commentId: EntityCommentId;
  readonly targetType: OpenEntityType;
  readonly targetId: string;
  readonly spaceId?: SpaceId | undefined;
  readonly input: ReplyEntityCommentInput;
}

export interface LocalFirstUpdateEntityCommentInput {
  readonly commentId: EntityCommentId;
  readonly patch: UpdateEntityCommentInput;
  readonly baseVersion?: number | undefined;
}

export interface LocalFirstDeleteEntityCommentInput {
  readonly commentId: EntityCommentId;
  readonly targetType?: OpenEntityType | undefined;
  readonly targetId?: string | undefined;
}

export interface LocalFirstEntityCommentResult {
  readonly comment: EntityCommentRecord | null;
  readonly mutationId: string | null;
}

export interface UseLocalFirstEntityCommentMutationsResult {
  readonly create: UseMutationResult<
    LocalFirstEntityCommentResult,
    Error,
    LocalFirstCreateEntityCommentInput
  >;
  readonly reply: UseMutationResult<
    LocalFirstEntityCommentResult,
    Error,
    LocalFirstReplyEntityCommentInput
  >;
  readonly update: UseMutationResult<
    LocalFirstEntityCommentResult,
    Error,
    LocalFirstUpdateEntityCommentInput
  >;
  readonly resolve: UseMutationResult<LocalFirstEntityCommentResult, Error, EntityCommentId>;
  readonly reopen: UseMutationResult<LocalFirstEntityCommentResult, Error, EntityCommentId>;
  readonly remove: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstDeleteEntityCommentInput
  >;
}

interface CommentRunnerDeps {
  readonly syncCtx: SyncEngineContextValue | null;
  readonly client: InkadeClient | null;
  readonly queryClient: QueryClient;
}

interface SharedCommentIdentity {
  readonly commentId: EntityCommentId;
  readonly nowIso: string;
}

const DEFAULT_SPACE_ID = asSpaceId("spc_default");
const createCommentSharedMap = new WeakMap<
  LocalFirstCreateEntityCommentInput,
  SharedCommentIdentity[]
>();
const replyCommentSharedMap = new WeakMap<
  LocalFirstReplyEntityCommentInput,
  SharedCommentIdentity[]
>();
const updateCommentSharedMap = new WeakMap<
  LocalFirstUpdateEntityCommentInput,
  { readonly nowIso: string }[]
>();
const statusTransitionTimestampMap = new Map<EntityCommentId, string[]>();

function resolveCommentBindingId(
  vars: LocalFirstCreateEntityCommentInput,
): ThreadBindingId | null | undefined {
  if (vars.input.bindingId !== undefined) return vars.input.bindingId;
  if (vars.mentionBindingId !== undefined) return vars.mentionBindingId;
  return vars.input.mentionBindingId;
}

function buildOptimisticCommentRecord(params: {
  readonly commentId: EntityCommentId;
  readonly workspaceId: ReturnType<typeof resolveWorkspaceIdSync>;
  readonly spaceId: SpaceId;
  readonly vars: LocalFirstCreateEntityCommentInput;
  readonly nowIso: string;
}): EntityCommentRecord {
  const { commentId, workspaceId, spaceId, vars, nowIso } = params;
  return {
    id: commentId,
    workspaceId,
    spaceId,
    targetType: vars.input.targetType,
    targetId: vars.input.targetId,
    parentId: vars.input.parentId ?? null,
    anchorKind: vars.input.anchorKind ?? "entity",
    color: vars.input.color ?? "amber",
    anchor: vars.input.anchor ?? null,
    bodyMarkdown: vars.input.bodyMarkdown ?? "",
    status: COMMENT_STATUSES.byKey.Open,
    trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
    authorType: vars.input.authorType ?? "human",
    authorId: null,
    authorName: vars.input.authorName ?? "You",
    bindingId: resolveCommentBindingId(vars) ?? null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
    deletedAt: null,
  };
}

function matchesCommentListFilter(
  filter: ReadReplicaEntityCommentsFilter,
  comment: Pick<EntityCommentRecord, "targetType" | "targetId" | "spaceId" | "anchorKind" | "status">,
): boolean {
  if (filter.targetType !== undefined && filter.targetType !== comment.targetType) return false;
  if (filter.targetId !== undefined && filter.targetId !== comment.targetId) return false;
  if (filter.spaceId !== undefined && filter.spaceId !== comment.spaceId) return false;
  if (filter.anchorKind !== undefined && filter.anchorKind !== comment.anchorKind) return false;
  if (filter.status !== undefined && filter.status !== comment.status) return false;
  return true;
}

function patchCommentFields(
  comment: EntityCommentListItem,
  patch: UpdateEntityCommentInput,
  nowIso: string,
): EntityCommentListItem {
  return {
    ...comment,
    ...(patch.color !== undefined ? { color: patch.color } : {}),
    ...(patch.anchor !== undefined ? { anchor: patch.anchor } : {}),
    ...(patch.bodyMarkdown !== undefined ? { bodyMarkdown: patch.bodyMarkdown } : {}),
    ...(patch.status !== undefined ? { status: patch.status } : {}),
    ...(patch.bindingId !== undefined ? { bindingId: patch.bindingId } : {}),
    ...(patch.status === COMMENT_STATUSES.byKey.Resolved
      ? { resolvedAt: nowIso, resolvedByType: "human" as const }
      : patch.status === COMMENT_STATUSES.byKey.Open
        ? { resolvedAt: null, resolvedByType: null }
        : {}),
    updatedAt: nowIso,
  };
}

function insertCommentOptimisticallySynchronously(
  queryClient: QueryClient,
  optimistic: EntityCommentRecord,
): QuerySnapshotEntry[] {
  const detailKey = inkadeQueryKeys.entityComment(optimistic.id);
  const snapshots: QuerySnapshotEntry[] = [[detailKey, queryClient.getQueryData(detailKey)]];
  queryClient.setQueryData(detailKey, optimistic);

  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.entityCommentsPrefix() })) {
    const key = q.queryKey;
    const isListKey = key.length === 3 && (isPlainRecord(key[2]) || key[2] === undefined);
    const isPageKey =
      key.length === 4 &&
      key[3] === "page" &&
      (isPlainRecord(key[2]) || key[2] === undefined);
    if (!isListKey && !isPageKey) continue;

    const filter = (key[2] ?? {}) as ReadReplicaEntityCommentsFilter;
    if (!matchesCommentListFilter(filter, optimistic)) continue;

    if (isListKey && Array.isArray(q.state.data)) {
      const prev = q.state.data as readonly EntityCommentListItem[];
      if (!prev.some((c) => c.id === optimistic.id)) {
        snapshots.push([key, q.state.data]);
        queryClient.setQueryData(key, [optimistic, ...prev]);
      }
      continue;
    }
    if (isPageKey && isPaginatedEntityCommentsResponse(q.state.data)) {
      const prev = q.state.data;
      if (!prev.comments.some((c) => c.id === optimistic.id)) {
        snapshots.push([key, q.state.data]);
        const offset = filter.offset !== undefined && filter.offset > 0 ? filter.offset : 0;
        const limit = filter.limit !== undefined && filter.limit > 0 ? filter.limit : 100;
        const nextComments =
          offset === 0 ? [optimistic, ...prev.comments].slice(0, limit) : prev.comments;
        queryClient.setQueryData<PaginatedEntityCommentsResponse>(key, {
          ...prev,
          comments: nextComments,
          total: prev.total + 1,
        });
      }
    }
  }
  return snapshots;
}

function isPaginatedEntityCommentsResponse(
  value: unknown,
): value is PaginatedEntityCommentsResponse {
  return isPlainRecord(value) && Array.isArray(value.comments) && typeof value.total === "number";
}

function updateCommentOptimisticallySynchronously(
  queryClient: QueryClient,
  commentId: EntityCommentId,
  patch: UpdateEntityCommentInput,
  nowIso: string,
): QuerySnapshotEntry[] {
  const detailKey = inkadeQueryKeys.entityComment(commentId);
  const prevDetail = queryClient.getQueryData<EntityCommentRecord>(detailKey);
  const snapshots: QuerySnapshotEntry[] = [[detailKey, prevDetail]];
  if (prevDetail !== undefined) {
    queryClient.setQueryData(detailKey, patchCommentFields(prevDetail, patch, nowIso));
  }

  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.entityCommentsPrefix() })) {
    const key = q.queryKey;
    const isListKey = key.length === 3 && (isPlainRecord(key[2]) || key[2] === undefined);
    const isPageKey =
      key.length === 4 &&
      key[3] === "page" &&
      (isPlainRecord(key[2]) || key[2] === undefined);
    if (!isListKey && !isPageKey) continue;

    if (isListKey && Array.isArray(q.state.data)) {
      const list = q.state.data as readonly EntityCommentListItem[];
      if (list.some((item) => item.id === commentId)) {
        snapshots.push([key, q.state.data]);
        queryClient.setQueryData(
          key,
          list.map((item) => (item.id === commentId ? patchCommentFields(item, patch, nowIso) : item)),
        );
      }
      continue;
    }
    if (isPageKey && isPaginatedEntityCommentsResponse(q.state.data)) {
      const page = q.state.data;
      if (page.comments.some((item) => item.id === commentId)) {
        snapshots.push([key, q.state.data]);
        queryClient.setQueryData<PaginatedEntityCommentsResponse>(key, {
          ...page,
          comments: page.comments.map((item) =>
            item.id === commentId ? patchCommentFields(item, patch, nowIso) : item,
          ),
        });
      }
    }
  }
  return snapshots;
}

function removeCommentOptimisticallySynchronously(
  queryClient: QueryClient,
  commentId: EntityCommentId,
): QuerySnapshotEntry[] {
  const detailKey = inkadeQueryKeys.entityComment(commentId);
  const snapshots: QuerySnapshotEntry[] = [[detailKey, queryClient.getQueryData(detailKey)]];
  queryClient.removeQueries({ queryKey: detailKey, exact: true });

  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.entityCommentsPrefix() })) {
    const key = q.queryKey;
    const isListKey = key.length === 3 && (isPlainRecord(key[2]) || key[2] === undefined);
    const isPageKey =
      key.length === 4 &&
      key[3] === "page" &&
      (isPlainRecord(key[2]) || key[2] === undefined);
    if (!isListKey && !isPageKey) continue;

    if (isListKey && Array.isArray(q.state.data)) {
      const list = q.state.data as readonly EntityCommentListItem[];
      if (list.some((item) => item.id === commentId)) {
        snapshots.push([key, q.state.data]);
        queryClient.setQueryData(
          key,
          list.filter((item) => item.id !== commentId),
        );
      }
      continue;
    }
    if (isPageKey && isPaginatedEntityCommentsResponse(q.state.data)) {
      const page = q.state.data;
      const next = page.comments.filter((item) => item.id !== commentId);
      if (next.length !== page.comments.length) {
        snapshots.push([key, q.state.data]);
        queryClient.setQueryData<PaginatedEntityCommentsResponse>(key, {
          ...page,
          comments: next,
          total: Math.max(0, page.total - (page.comments.length - next.length)),
        });
      }
    }
  }
  return snapshots;
}

async function syncTargetCommentCache(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore | null,
  targetType: OpenEntityType,
  targetId: string,
): Promise<void> {
  await syncCommentCachesFromReplica(queryClient, replicaStore, { targetType, targetId });
}

async function resolveCommentSpaceId(
  replicaStore: LocalReplicaStore | null,
  explicit: SpaceId | undefined,
  targetType: OpenEntityType,
  targetId: string,
): Promise<SpaceId> {
  if (explicit) return explicit;
  const syncType = toReplicaSyncEntityType(targetType);
  if (replicaStore && syncType) {
    const targetEntity = await replicaStore.getEntity(syncType, targetId);
    if (targetEntity?.spaceId) return targetEntity.spaceId;
  }
  return DEFAULT_SPACE_ID;
}

async function runCreateComment(
  deps: CommentRunnerDeps,
  vars: LocalFirstCreateEntityCommentInput,
  shared?: SharedCommentIdentity,
): Promise<LocalFirstEntityCommentResult> {
  const resolvedBindingId = resolveCommentBindingId(vars);
  if (!deps.syncCtx?.engine) {
    const { mentionBindingId: _inputMentionBindingId, ...restInput } = vars.input;
    const comment = await requireInkadeClient(deps.client).comments.create({
      ...restInput,
      ...(resolvedBindingId !== undefined ? { bindingId: resolvedBindingId } : {}),
    });
    deps.queryClient.setQueryData(inkadeQueryKeys.entityComment(comment.id), comment);
    await Promise.all(
      inkadeInvalidations.entityCommentChanged(deps.queryClient, {
        targetType: comment.targetType,
        targetId: comment.targetId,
        commentId: comment.id,
      }),
    );
    return { comment, mutationId: null };
  }

  const replicaStore = deps.syncCtx.replicaStore;
  const commentId =
    shared?.commentId ?? vars.id ?? createClientDeterministicId(ID_PREFIXES.entityComment);
  const nowIso = shared?.nowIso ?? new Date().toISOString();
  const [workspaceId, spaceId] = await Promise.all([
    resolveWorkspaceId(replicaStore, deps.queryClient),
    resolveCommentSpaceId(replicaStore, vars.spaceId, vars.input.targetType, vars.input.targetId),
  ]);

  const optimistic = buildOptimisticCommentRecord({
    commentId,
    workspaceId,
    spaceId,
    vars,
    nowIso,
  });

  const {
    authorType: _ignoredAuthorType,
    authorName: _ignoredAuthorName,
    mentionBindingId: _ignoredMentionBindingId,
    ...syncInput
  } = vars.input;
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "create",
      entityId: commentId,
      targetType: optimistic.targetType,
      targetId: optimistic.targetId,
      spaceId,
      input: {
        ...syncInput,
        ...(resolvedBindingId !== undefined ? { bindingId: resolvedBindingId } : {}),
      },
    },
    ...(replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("entity_comment", commentId, optimistic, {
                spaceId,
                scopeRootType: toReplicaSyncEntityType(optimistic.targetType),
                scopeRootId: optimistic.targetId,
                version: 1,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });

  if (replicaStore) {
    await syncTargetCommentCache(
      deps.queryClient,
      replicaStore,
      optimistic.targetType,
      optimistic.targetId,
    );
  }
  deps.queryClient.setQueryData(inkadeQueryKeys.entityComment(commentId), optimistic);
  return { comment: optimistic, mutationId: record.mutationId };
}

async function runUpdateComment(
  deps: CommentRunnerDeps,
  vars: LocalFirstUpdateEntityCommentInput,
  sharedNowIso?: string,
): Promise<LocalFirstEntityCommentResult> {
  if (!deps.syncCtx?.engine) {
    const comment = await requireInkadeClient(deps.client).comments.update(vars.commentId, vars.patch);
    deps.queryClient.setQueryData(inkadeQueryKeys.entityComment(comment.id), comment);
    await Promise.all(
      inkadeInvalidations.entityCommentChanged(deps.queryClient, {
        targetType: comment.targetType,
        targetId: comment.targetId,
        commentId: comment.id,
      }),
    );
    return { comment, mutationId: null };
  }

  const replicaStore = deps.syncCtx.replicaStore;
  const existingEntity = replicaStore
    ? await replicaStore.getEntity<EntityCommentRecord>("entity_comment", vars.commentId)
    : null;
  const existing =
    (existingEntity && isPlainRecord(existingEntity.data) ? existingEntity.data : null) ??
    deps.queryClient.getQueryData<EntityCommentRecord>(
      inkadeQueryKeys.entityComment(vars.commentId),
    ) ??
    null;
  const nowIso = sharedNowIso ?? new Date().toISOString();

  const updated: EntityCommentRecord | null = existing
    ? {
        ...existing,
        ...(vars.patch.color !== undefined ? { color: vars.patch.color } : {}),
        ...(vars.patch.anchor !== undefined ? { anchor: vars.patch.anchor } : {}),
        ...(vars.patch.bodyMarkdown !== undefined ? { bodyMarkdown: vars.patch.bodyMarkdown } : {}),
        ...(vars.patch.status !== undefined ? { status: vars.patch.status } : {}),
        ...(vars.patch.bindingId !== undefined ? { bindingId: vars.patch.bindingId } : {}),
        ...(vars.patch.status === COMMENT_STATUSES.byKey.Resolved
          ? { resolvedAt: nowIso, resolvedByType: ACTOR_TYPES.byKey.Human }
          : vars.patch.status === COMMENT_STATUSES.byKey.Open
            ? { resolvedAt: null, resolvedByType: null }
            : {}),
        updatedAt: nowIso,
      }
    : null;

  const baseVersion = vars.baseVersion ?? existing?.version;
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "update",
      entityId: vars.commentId,
      ...(baseVersion !== undefined ? { expectedVersion: baseVersion } : {}),
      patch: vars.patch,
    },
    ...(updated && replicaStore
      ? {
          projection: {
            puts: [
              buildReplicaEntityRecord("entity_comment", vars.commentId, updated, {
                existing: existingEntity,
                spaceId: updated.spaceId,
                scopeRootType: toReplicaSyncEntityType(updated.targetType),
                scopeRootId: updated.targetId,
                version: updated.version,
                updatedAt: nowIso,
              }),
            ],
          },
        }
      : {}),
  });

  if (updated && replicaStore) {
    await syncTargetCommentCache(deps.queryClient, replicaStore, updated.targetType, updated.targetId);
  }
  if (updated) deps.queryClient.setQueryData(inkadeQueryKeys.entityComment(vars.commentId), updated);
  return { comment: updated, mutationId: record.mutationId };
}

async function runRemoveComment(
  deps: CommentRunnerDeps,
  vars: LocalFirstDeleteEntityCommentInput,
): Promise<{ readonly mutationId: string | null }> {
  if (!deps.syncCtx?.engine) {
    await requireInkadeClient(deps.client).comments.delete(vars.commentId);
    await Promise.all(
      inkadeInvalidations.entityCommentChanged(deps.queryClient, {
        targetType: vars.targetType,
        targetId: vars.targetId,
        commentId: vars.commentId,
      }),
    );
    return { mutationId: null };
  }
  const replicaStore = deps.syncCtx.replicaStore;
  const existing = replicaStore
    ? await replicaStore.getEntity<EntityCommentRecord>("entity_comment", vars.commentId)
    : null;
  const { record } = await deps.syncCtx.engine.enqueueMutationWithProjection({
    op: {
      op: "relation.mutate",
      relation: "entity_comment",
      action: "delete",
      entityId: vars.commentId,
    },
    ...(replicaStore
      ? {
          projection: {
            deletes: [{ entityType: CORE_ENTITY_TYPES.byKey.EntityComment, entityId: vars.commentId }],
          },
        }
      : {}),
  });
  if (replicaStore) {
    const tType = vars.targetType ?? (isPlainRecord(existing?.data) ? existing.data.targetType : undefined);
    const tId = vars.targetId ?? (isPlainRecord(existing?.data) ? existing.data.targetId : undefined);
    if (tType && tId) {
      await syncTargetCommentCache(deps.queryClient, replicaStore, tType, tId);
    }
  }
  deps.queryClient.removeQueries({ queryKey: inkadeQueryKeys.entityComment(vars.commentId) });
  return { mutationId: record.mutationId };
}

function buildReplyAsCreateInput(
  vars: LocalFirstReplyEntityCommentInput,
): LocalFirstCreateEntityCommentInput {
  return {
    spaceId: vars.spaceId,
    mentionBindingId: vars.input.mentionBindingId,
    input: {
      targetType: vars.targetType,
      targetId: vars.targetId,
      parentId: vars.commentId,
      anchorKind: COMMENT_ANCHOR_KINDS.byKey.Entity,
      bodyMarkdown: vars.input.bodyMarkdown,
      authorType: vars.input.authorType,
      authorName: vars.input.authorName,
      bindingId: vars.input.mentionBindingId,
    },
  };
}

async function runReplyCommentOnline(
  deps: CommentRunnerDeps,
  vars: LocalFirstReplyEntityCommentInput,
): Promise<LocalFirstEntityCommentResult> {
  const comment = await requireInkadeClient(deps.client).comments.reply(
    vars.commentId,
    vars.input,
  );
  deps.queryClient.setQueryData(inkadeQueryKeys.entityComment(comment.id), comment);
  await Promise.all(
    inkadeInvalidations.entityCommentChanged(deps.queryClient, {
      targetType: comment.targetType,
      targetId: comment.targetId,
      commentId: comment.id,
    }),
  );
  return { comment, mutationId: null };
}

/** Local-first Sync V3 entity comment mutations (`create`, `reply`, `update`, `resolve`, `reopen`, `remove`). */
export function useLocalFirstEntityCommentMutations(): UseLocalFirstEntityCommentMutationsResult {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const deps: CommentRunnerDeps = { syncCtx, client: sdkCtx?.client ?? null, queryClient };

  const rollback = (context: unknown): void => {
    const ctx = context as { readonly snapshots?: readonly QuerySnapshotEntry[] } | undefined;
    if (ctx?.snapshots) rollbackQuerySnapshots(queryClient, ctx.snapshots);
  };

  const create = useMutation({
    networkMode: "always",
    onMutate: (vars: LocalFirstCreateEntityCommentInput) => {
      if (!deps.syncCtx?.engine) return undefined;
      const commentId = vars.id ?? createClientDeterministicId(ID_PREFIXES.entityComment);
      const nowIso = new Date().toISOString();
      const shared: SharedCommentIdentity = { commentId, nowIso };
      pushQueuedState(createCommentSharedMap, vars, shared);
      const optimistic = buildOptimisticCommentRecord({
        commentId,
        workspaceId: resolveWorkspaceIdSync(queryClient),
        spaceId: vars.spaceId ?? DEFAULT_SPACE_ID,
        vars,
        nowIso,
      });
      return {
        snapshots: insertCommentOptimisticallySynchronously(queryClient, optimistic),
        shared,
      };
    },
    mutationFn: (vars: LocalFirstCreateEntityCommentInput) =>
      runCreateComment(deps, vars, shiftQueuedState(createCommentSharedMap, vars)),
    onError: (_err, _vars, context) => rollback(context),
    onSettled: (_data, _err, vars, context) => {
      const ctx = context as { readonly shared?: SharedCommentIdentity } | undefined;
      removeQueuedState(createCommentSharedMap, vars, ctx?.shared);
    },
  });

  const reply = useMutation({
    networkMode: "always",
    onMutate: (vars: LocalFirstReplyEntityCommentInput) => {
      if (!deps.syncCtx?.engine) return undefined;
      const commentId = createClientDeterministicId(ID_PREFIXES.entityComment);
      const nowIso = new Date().toISOString();
      const shared: SharedCommentIdentity = { commentId, nowIso };
      pushQueuedState(replyCommentSharedMap, vars, shared);
      const optimistic = buildOptimisticCommentRecord({
        commentId,
        workspaceId: resolveWorkspaceIdSync(queryClient),
        spaceId: vars.spaceId ?? DEFAULT_SPACE_ID,
        vars: buildReplyAsCreateInput(vars),
        nowIso,
      });
      return {
        snapshots: insertCommentOptimisticallySynchronously(queryClient, optimistic),
        shared,
      };
    },
    mutationFn: (vars: LocalFirstReplyEntityCommentInput) => {
      const shared = shiftQueuedState(replyCommentSharedMap, vars);
      return deps.syncCtx?.engine
        ? runCreateComment(deps, buildReplyAsCreateInput(vars), shared)
        : runReplyCommentOnline(deps, vars);
    },
    onError: (_err, _vars, context) => rollback(context),
    onSettled: (_data, _err, vars, context) => {
      const ctx = context as { readonly shared?: SharedCommentIdentity } | undefined;
      removeQueuedState(replyCommentSharedMap, vars, ctx?.shared);
    },
  });

  const update = useMutation({
    networkMode: "always",
    onMutate: (vars: LocalFirstUpdateEntityCommentInput) => {
      const nowIso = new Date().toISOString();
      const shared = { nowIso };
      pushQueuedState(updateCommentSharedMap, vars, shared);
      return {
        snapshots: updateCommentOptimisticallySynchronously(
          queryClient,
          vars.commentId,
          vars.patch,
          nowIso,
        ),
        shared,
      };
    },
    mutationFn: (vars: LocalFirstUpdateEntityCommentInput) =>
      runUpdateComment(deps, vars, shiftQueuedState(updateCommentSharedMap, vars)?.nowIso),
    onError: (_err, _vars, context) => rollback(context),
    onSettled: (_data, _err, vars, context) => {
      const ctx = context as { readonly shared?: { readonly nowIso: string } } | undefined;
      removeQueuedState(updateCommentSharedMap, vars, ctx?.shared);
    },
  });

  const resolve = useMutation({
    networkMode: "always",
    onMutate: (commentId: EntityCommentId) => {
      const nowIso = new Date().toISOString();
      pushQueuedState(statusTransitionTimestampMap, commentId, nowIso);
      return {
        snapshots: updateCommentOptimisticallySynchronously(
          queryClient,
          commentId,
          { status: COMMENT_STATUSES.byKey.Resolved },
          nowIso,
        ),
        nowIso,
      };
    },
    mutationFn: (commentId: EntityCommentId) =>
      runUpdateComment(
        deps,
        { commentId, patch: { status: COMMENT_STATUSES.byKey.Resolved } },
        shiftQueuedState(statusTransitionTimestampMap, commentId),
      ),
    onError: (_err, _commentId, context) => rollback(context),
    onSettled: (_data, _err, commentId, context) => {
      const ctx = context as { readonly nowIso?: string } | undefined;
      removeQueuedState(statusTransitionTimestampMap, commentId, ctx?.nowIso);
    },
  });

  const reopen = useMutation({
    networkMode: "always",
    onMutate: (commentId: EntityCommentId) => {
      const nowIso = new Date().toISOString();
      pushQueuedState(statusTransitionTimestampMap, commentId, nowIso);
      return {
        snapshots: updateCommentOptimisticallySynchronously(
          queryClient,
          commentId,
          { status: COMMENT_STATUSES.byKey.Open },
          nowIso,
        ),
        nowIso,
      };
    },
    mutationFn: (commentId: EntityCommentId) =>
      runUpdateComment(
        deps,
        { commentId, patch: { status: COMMENT_STATUSES.byKey.Open } },
        shiftQueuedState(statusTransitionTimestampMap, commentId),
      ),
    onError: (_err, _commentId, context) => rollback(context),
    onSettled: (_data, _err, commentId, context) => {
      const ctx = context as { readonly nowIso?: string } | undefined;
      removeQueuedState(statusTransitionTimestampMap, commentId, ctx?.nowIso);
    },
  });

  const remove = useMutation({
    networkMode: "always",
    onMutate: (vars: LocalFirstDeleteEntityCommentInput) => ({
      snapshots: removeCommentOptimisticallySynchronously(queryClient, vars.commentId),
    }),
    mutationFn: (vars: LocalFirstDeleteEntityCommentInput) => runRemoveComment(deps, vars),
    onError: (_err, _vars, context) => rollback(context),
  });

  return { create, reply, update, resolve, reopen, remove };
}
