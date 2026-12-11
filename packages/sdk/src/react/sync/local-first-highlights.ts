import { useMutation, useQueryClient, type UseMutationResult } from "@tanstack/react-query";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  type CreateDocumentHighlightInput,
  type DocumentHighlight,
  type DocumentId,
  type DocumentRecord,
  type HighlightId,
  type UpdateDocumentHighlightInput,
} from "@inkade/core";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { useOptionalInkadeSdkContext } from "../provider.tsx";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import {
  buildReplicaEntityRecord,
  readReplicaDocument,
  readReplicaHighlights,
} from "../replica/replica-readers.ts";
import { useOptionalSyncEngine } from "../sync-provider.tsx";
import {
  runCreateHighlightComment,
  runDeleteHighlightComment,
  type HighlightRunnerDeps,
  type LocalFirstCreateHighlightCommentInput,
  type LocalFirstDeleteHighlightCommentInput,
  type LocalFirstHighlightCommentResult,
} from "./local-first-highlight-comments.ts";
import { resolveWorkspaceId } from "./sync-hook-helpers.ts";

export type {
  LocalFirstCreateHighlightCommentInput,
  LocalFirstDeleteHighlightCommentInput,
  LocalFirstHighlightCommentResult,
};

export interface LocalFirstCreateHighlightInput {
  readonly documentId: DocumentId;
  readonly input: CreateDocumentHighlightInput;
  readonly baseDocVersion?: number | undefined;
  readonly id?: HighlightId | undefined;
}

export interface LocalFirstHighlightResult {
  readonly highlight: DocumentHighlight;
  readonly mutationId: string | null;
}

export interface LocalFirstPatchHighlightInput {
  readonly highlightId: HighlightId;
  readonly documentId: DocumentId;
  readonly patch: UpdateDocumentHighlightInput;
}

export interface LocalFirstPatchHighlightResult {
  readonly highlight: DocumentHighlight | null;
  readonly mutationId: string | null;
}

export interface LocalFirstDeleteHighlightInput {
  readonly highlightId: HighlightId;
  readonly documentId: DocumentId;
}

export interface UseLocalFirstHighlightMutationsResult {
  readonly create: UseMutationResult<
    LocalFirstHighlightResult,
    Error,
    LocalFirstCreateHighlightInput
  >;
  readonly patch: UseMutationResult<
    LocalFirstPatchHighlightResult,
    Error,
    LocalFirstPatchHighlightInput
  >;
  readonly remove: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstDeleteHighlightInput
  >;
  readonly createComment: UseMutationResult<
    LocalFirstHighlightCommentResult,
    Error,
    LocalFirstCreateHighlightCommentInput
  >;
  readonly deleteComment: UseMutationResult<
    { readonly mutationId: string | null },
    Error,
    LocalFirstDeleteHighlightCommentInput
  >;
}

async function runCreateHighlight(
  deps: HighlightRunnerDeps,
  vars: LocalFirstCreateHighlightInput,
): Promise<LocalFirstHighlightResult> {
  const { syncCtx, client, queryClient } = deps;
  if (!syncCtx?.engine) {
    const created = await requireInkadeClient(client).highlights.create(vars.documentId, vars.input);
    await Promise.all(
      inkadeInvalidations.highlightChanged(queryClient, {
        documentId: vars.documentId,
        highlightId: created.id,
      }),
    );
    return { highlight: created, mutationId: null };
  }

  const replicaStore = syncCtx.replicaStore;
  const highlightId = vars.id ?? createClientDeterministicId(ID_PREFIXES.highlight);
  const workspaceId = await resolveWorkspaceId(replicaStore, queryClient);
  const doc = replicaStore
    ? await readReplicaDocument(replicaStore, vars.documentId)
    : (queryClient.getQueryData<DocumentRecord>(inkadeQueryKeys.document(vars.documentId)) ?? null);
  const nowIso = new Date().toISOString();

  const optimisticHighlight: DocumentHighlight = {
    id: highlightId,
    workspaceId,
    documentId: vars.documentId,
    anchorKind: vars.input.anchorKind ?? "quote",
    quote: vars.input.quote ?? "",
    prefixContext: vars.input.prefixContext ?? "",
    suffixContext: vars.input.suffixContext ?? "",
    color: vars.input.color ?? "amber",
    noteMarkdown: vars.input.noteMarkdown ?? "",
    bindingId: vars.input.bindingId ?? null,
    status: "open",
    anchorStatus: "anchored",
    resolvedAt: null,
    resolvedByType: null,
    commentCount: 0,
    createdAt: nowIso,
    updatedAt: nowIso,
  };

  if (replicaStore) {
    await replicaStore.applyEntriesMonotonic([
      buildReplicaEntityRecord("document_highlight", highlightId, optimisticHighlight, {
        spaceId: doc?.spaceId ?? null,
        documentId: vars.documentId,
        version: null,
        updatedAt: nowIso,
      }),
    ]);
    queryClient.setQueryData(
      inkadeQueryKeys.highlights(vars.documentId),
      await readReplicaHighlights(replicaStore, vars.documentId),
    );
  } else {
    queryClient.setQueryData<readonly DocumentHighlight[]>(
      inkadeQueryKeys.highlights(vars.documentId),
      (prev) => [optimisticHighlight, ...(prev ?? [])],
    );
  }

  const record = await syncCtx.engine.enqueueMutation({
    kind: "highlight.create",
    entityId: highlightId,
    documentId: vars.documentId,
    baseDocVersion: vars.baseDocVersion ?? doc?.version ?? 1,
    input: vars.input,
  });
  return { highlight: optimisticHighlight, mutationId: record.mutationId };
}

function buildPatchedHighlight(
  existing: DocumentHighlight,
  patch: UpdateDocumentHighlightInput,
  nowIso: string,
): DocumentHighlight {
  let resolvedAt = existing.resolvedAt;
  if (patch.resolvedAt !== undefined) resolvedAt = patch.resolvedAt;
  else if (patch.status === "resolved") resolvedAt = nowIso;
  else if (patch.status === "open") resolvedAt = null;

  let resolvedByType = existing.resolvedByType;
  if (patch.resolvedByType !== undefined) resolvedByType = patch.resolvedByType;
  else if (patch.status === "resolved") resolvedByType = "human";
  else if (patch.status === "open") resolvedByType = null;

  return {
    ...existing,
    ...(patch.color !== undefined ? { color: patch.color } : {}),
    ...(patch.noteMarkdown !== undefined ? { noteMarkdown: patch.noteMarkdown } : {}),
    ...(patch.bindingId !== undefined ? { bindingId: patch.bindingId } : {}),
    ...(patch.anchorStatus !== undefined ? { anchorStatus: patch.anchorStatus } : {}),
    status: patch.status ?? existing.status,
    resolvedAt,
    resolvedByType,
    updatedAt: nowIso,
  };
}

async function runPatchHighlight(
  deps: HighlightRunnerDeps,
  vars: LocalFirstPatchHighlightInput,
): Promise<LocalFirstPatchHighlightResult> {
  const { syncCtx, client, queryClient } = deps;
  if (!syncCtx?.engine) {
    const updated = await requireInkadeClient(client).highlights.update(vars.highlightId, vars.patch);
    await Promise.all(
      inkadeInvalidations.highlightChanged(queryClient, {
        documentId: vars.documentId,
        highlightId: vars.highlightId,
      }),
    );
    return { highlight: updated, mutationId: null };
  }

  const replicaStore = syncCtx.replicaStore;
  const existingEntity = replicaStore
    ? await replicaStore.getEntity<DocumentHighlight>("document_highlight", vars.highlightId)
    : null;
  const cachedList =
    queryClient.getQueryData<readonly DocumentHighlight[]>(
      inkadeQueryKeys.highlights(vars.documentId),
    ) ?? [];
  const existingHighlight =
    (existingEntity && isPlainRecord(existingEntity.data)
      ? (existingEntity.data as DocumentHighlight)
      : undefined) ??
    cachedList.find((h) => h.id === vars.highlightId) ??
    null;

  const nowIso = new Date().toISOString();
  const updatedHighlight = existingHighlight
    ? buildPatchedHighlight(existingHighlight, vars.patch, nowIso)
    : null;

  if (updatedHighlight) {
    if (replicaStore) {
      await replicaStore.applyEntriesMonotonic([
        buildReplicaEntityRecord("document_highlight", vars.highlightId, updatedHighlight, {
          existing: existingEntity,
          documentId: vars.documentId,
          version: null,
          updatedAt: nowIso,
        }),
      ]);
      queryClient.setQueryData(
        inkadeQueryKeys.highlights(vars.documentId),
        await readReplicaHighlights(replicaStore, vars.documentId),
      );
    } else {
      queryClient.setQueryData<readonly DocumentHighlight[]>(
        inkadeQueryKeys.highlights(vars.documentId),
        cachedList.map((item) => (item.id === vars.highlightId ? updatedHighlight : item)),
      );
    }
  }

  const record = await syncCtx.engine.enqueueMutation({
    kind: "highlight.patch",
    entityId: vars.highlightId,
    documentId: vars.documentId,
    patch: vars.patch,
  });
  return { highlight: updatedHighlight, mutationId: record.mutationId };
}

async function runRemoveHighlight(
  deps: HighlightRunnerDeps,
  vars: LocalFirstDeleteHighlightInput,
): Promise<{ readonly mutationId: string | null }> {
  const { syncCtx, client, queryClient } = deps;
  if (!syncCtx?.engine) {
    await requireInkadeClient(client).highlights.delete(vars.highlightId);
    await Promise.all(
      inkadeInvalidations.highlightChanged(queryClient, {
        documentId: vars.documentId,
        highlightId: vars.highlightId,
      }),
    );
    return { mutationId: null };
  }

  const replicaStore = syncCtx.replicaStore;
  if (replicaStore) {
    await replicaStore.deleteEntity("document_highlight", vars.highlightId);
    queryClient.setQueryData(
      inkadeQueryKeys.highlights(vars.documentId),
      await readReplicaHighlights(replicaStore, vars.documentId),
    );
  } else {
    queryClient.setQueryData<readonly DocumentHighlight[]>(
      inkadeQueryKeys.highlights(vars.documentId),
      (prev) => (prev ?? []).filter((h) => h.id !== vars.highlightId),
    );
  }
  queryClient.removeQueries({ queryKey: inkadeQueryKeys.highlightComments(vars.highlightId) });

  const record = await syncCtx.engine.enqueueMutation({
    kind: "highlight.delete",
    entityId: vars.highlightId,
    documentId: vars.documentId,
  });
  return { mutationId: record.mutationId };
}

/**
 * Local-first highlight & comment mutations updating `LocalReplicaStore`, `QueryClient`,
 * and `SyncEngine` outbox (with deterministic IDs and direct `InkadeClient` fallback).
 */
export function useLocalFirstHighlightMutations(): UseLocalFirstHighlightMutationsResult {
  const syncCtx = useOptionalSyncEngine();
  const sdkCtx = useOptionalInkadeSdkContext();
  const queryClient = useQueryClient();
  const deps: HighlightRunnerDeps = { syncCtx, client: sdkCtx?.client ?? null, queryClient };

  const create = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstCreateHighlightInput) => runCreateHighlight(deps, vars),
  });
  const patch = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstPatchHighlightInput) => runPatchHighlight(deps, vars),
  });
  const remove = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstDeleteHighlightInput) => runRemoveHighlight(deps, vars),
  });
  const createComment = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstCreateHighlightCommentInput) =>
      runCreateHighlightComment(deps, vars),
  });
  const deleteComment = useMutation({
    networkMode: "always",
    mutationFn: (vars: LocalFirstDeleteHighlightCommentInput) =>
      runDeleteHighlightComment(deps, vars),
  });

  return { create, patch, remove, createComment, deleteComment };
}
