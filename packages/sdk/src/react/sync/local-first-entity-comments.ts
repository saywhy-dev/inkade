import {
  useMutation,
  useQueryClient,
  type QueryClient,
  type UseMutationResult,
} from "@tanstack/react-query";
import {
  asSpaceId,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  type CreateEntityCommentInput,
  type EntityCommentId,
  type EntityCommentRecord,
  type OpenEntityType,
  type SpaceId,
  type UpdateEntityCommentInput,
} from "@inkade/core";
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
} from "../replica/replica-readers.ts";
import { useOptionalSyncEngine, type SyncEngineContextValue } from "../sync-provider.tsx";
import { resolveWorkspaceId } from "./sync-hook-helpers.ts";

export interface LocalFirstCreateEntityCommentInput {
  readonly id?: EntityCommentId | undefined;
  readonly spaceId?: SpaceId | undefined;
  readonly input: CreateEntityCommentInput;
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

const DEFAULT_SPACE_ID = asSpaceId("spc_default");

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
): Promise<LocalFirstEntityCommentResult> {
  if (!deps.syncCtx?.engine) {
    const comment = await requireInkadeClient(deps.client).comments.create(vars.input);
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
  const commentId = vars.id ?? createClientDeterministicId(ID_PREFIXES.entityComment);
  const nowIso = new Date().toISOString();
  const [workspaceId, spaceId] = await Promise.all([
    resolveWorkspaceId(replicaStore, deps.queryClient),
    resolveCommentSpaceId(replicaStore, vars.spaceId, vars.input.targetType, vars.input.targetId),
  ]);

  const optimistic: EntityCommentRecord = {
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
    status: "open",
    trustTier: "owner_authored",
    authorType: vars.input.authorType ?? "human",
    authorId: null,
    authorName: vars.input.authorName ?? "You",
    bindingId: vars.input.bindingId ?? null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: nowIso,
    updatedAt: nowIso,
    deletedAt: null,
  };

  if (replicaStore) {
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("entity_comment", commentId, optimistic, {
        spaceId,
        scopeRootType: toReplicaSyncEntityType(optimistic.targetType),
        scopeRootId: optimistic.targetId,
        version: 1,
        updatedAt: nowIso,
      }),
    ]);
    await syncTargetCommentCache(
      deps.queryClient,
      replicaStore,
      optimistic.targetType,
      optimistic.targetId,
    );
  }
  deps.queryClient.setQueryData(inkadeQueryKeys.entityComment(commentId), optimistic);

  const { authorType: _ignoredAuthorType, authorName: _ignoredAuthorName, ...syncInput } = vars.input;
  const record = await deps.syncCtx.engine.enqueueMutation({
    op: "relation.mutate",
    relation: "entity_comment",
    action: "create",
    entityId: commentId,
    targetType: optimistic.targetType,
    targetId: optimistic.targetId,
    spaceId,
    input: syncInput,
  });
  return { comment: optimistic, mutationId: record.mutationId };
}

async function runUpdateComment(
  deps: CommentRunnerDeps,
  vars: LocalFirstUpdateEntityCommentInput,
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
  const nowIso = new Date().toISOString();

  const updated: EntityCommentRecord | null = existing
    ? {
        ...existing,
        ...(vars.patch.color !== undefined ? { color: vars.patch.color } : {}),
        ...(vars.patch.anchor !== undefined ? { anchor: vars.patch.anchor } : {}),
        ...(vars.patch.bodyMarkdown !== undefined ? { bodyMarkdown: vars.patch.bodyMarkdown } : {}),
        ...(vars.patch.status !== undefined ? { status: vars.patch.status } : {}),
        ...(vars.patch.bindingId !== undefined ? { bindingId: vars.patch.bindingId } : {}),
        ...(vars.patch.status === "resolved"
          ? { resolvedAt: nowIso, resolvedByType: "human" }
          : vars.patch.status === "open"
            ? { resolvedAt: null, resolvedByType: null }
            : {}),
        updatedAt: nowIso,
      }
    : null;

  if (updated && replicaStore) {
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("entity_comment", vars.commentId, updated, {
        existing: existingEntity,
        spaceId: updated.spaceId,
        scopeRootType: toReplicaSyncEntityType(updated.targetType),
        scopeRootId: updated.targetId,
        version: updated.version,
        updatedAt: nowIso,
      }),
    ]);
    await syncTargetCommentCache(deps.queryClient, replicaStore, updated.targetType, updated.targetId);
  }
  if (updated) deps.queryClient.setQueryData(inkadeQueryKeys.entityComment(vars.commentId), updated);

  const baseVersion = vars.baseVersion ?? existing?.version;
  const record = await deps.syncCtx.engine.enqueueMutation({
    op: "relation.mutate",
    relation: "entity_comment",
    action: "update",
    entityId: vars.commentId,
    ...(baseVersion !== undefined ? { expectedVersion: baseVersion } : {}),
    patch: vars.patch,
  });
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
  if (replicaStore) {
    await replicaStore.deleteEntity("entity_comment", vars.commentId);
    const tType = vars.targetType ?? (isPlainRecord(existing?.data) ? existing.data.targetType : undefined);
    const tId = vars.targetId ?? (isPlainRecord(existing?.data) ? existing.data.targetId : undefined);
    if (tType && tId) {
      await syncTargetCommentCache(deps.queryClient, replicaStore, tType, tId);
    }
  }
  deps.queryClient.removeQueries({ queryKey: inkadeQueryKeys.entityComment(vars.commentId) });
  const record = await deps.syncCtx.engine.enqueueMutation({
    op: "relation.mutate",
    relation: "entity_comment",
    action: "delete",
    entityId: vars.commentId,
  });
  return { mutationId: record.mutationId };
}

/** Local-first Sync V3 entity comment mutations (`create`, `reply`, `update`, `resolve`, `reopen`, `remove`). */
export function useLocalFirstEntityCommentMutations(): UseLocalFirstEntityCommentMutationsResult {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const deps: CommentRunnerDeps = { syncCtx, client: sdkCtx?.client ?? null, queryClient };

  const create = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstCreateEntityCommentInput) => runCreateComment(deps, vars),
  });
  const reply = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstReplyEntityCommentInput) =>
      deps.syncCtx?.engine
        ? runCreateComment(deps, {
            spaceId: vars.spaceId,
            input: {
              targetType: vars.targetType,
              targetId: vars.targetId,
              parentId: vars.commentId,
              anchorKind: "entity",
              bodyMarkdown: vars.input.bodyMarkdown,
              authorType: vars.input.authorType,
              authorName: vars.input.authorName,
              bindingId: vars.input.mentionBindingId,
            },
          })
        : requireInkadeClient(deps.client)
            .comments.reply(vars.commentId, vars.input)
            .then((comment) => ({ comment, mutationId: null })),
  });
  const update = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstUpdateEntityCommentInput) => runUpdateComment(deps, vars),
  });
  const resolve = useMutation({
    networkMode: "always",
    mutationFn: (commentId: EntityCommentId) =>
      runUpdateComment(deps, { commentId, patch: { status: "resolved" } }),
  });
  const reopen = useMutation({
    networkMode: "always",
    mutationFn: (commentId: EntityCommentId) =>
      runUpdateComment(deps, { commentId, patch: { status: "open" } }),
  });
  const remove = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstDeleteEntityCommentInput) => runRemoveComment(deps, vars),
  });

  return { create, reply, update, resolve, reopen, remove };
}
