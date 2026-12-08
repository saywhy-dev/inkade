import type { QueryClient } from "@tanstack/react-query";
import {
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  type DocumentHighlight,
  type DocumentId,
  type HighlightComment,
  type HighlightCommentId,
  type HighlightId,
} from "@inkade/core";
import type { StoredSyncEntity } from "@inkade/sync-engine";
import type { HighlightCommentsResponse, InkadeClient } from "../../client.ts";
import { inkadeInvalidations } from "../../query-invalidations.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { requireInkadeClient } from "../replica/replica-fallback.ts";
import { buildReplicaEntityRecord, readReplicaHighlights } from "../replica/replica-readers.ts";
import type { SyncEngineContextValue } from "../sync-provider.tsx";
import { resolveWorkspaceId } from "./sync-hook-helpers.ts";

export interface LocalFirstCreateHighlightCommentInput {
  readonly highlightId: HighlightId;
  readonly documentId: DocumentId;
  readonly bodyMarkdown: string;
  readonly id?: HighlightCommentId | undefined;
  readonly authorName?: string | undefined;
}

export interface LocalFirstHighlightCommentResult {
  readonly comment: HighlightComment;
  readonly mutationId: string | null;
}

export interface LocalFirstDeleteHighlightCommentInput {
  readonly commentId: HighlightCommentId;
  readonly highlightId: HighlightId;
  readonly documentId: DocumentId;
}

export interface HighlightRunnerDeps {
  readonly syncCtx: SyncEngineContextValue | null;
  readonly client: InkadeClient | null;
  readonly queryClient: QueryClient;
}

export async function runCreateHighlightComment(
  deps: HighlightRunnerDeps,
  vars: LocalFirstCreateHighlightCommentInput,
): Promise<LocalFirstHighlightCommentResult> {
  const { syncCtx, client, queryClient } = deps;
  if (!syncCtx?.engine) {
    const res = await requireInkadeClient(client).highlights.addComment(vars.highlightId, {
      bodyMarkdown: vars.bodyMarkdown,
      ...(vars.authorName !== undefined ? { authorName: vars.authorName } : {}),
    });
    await Promise.all(
      inkadeInvalidations.highlightChanged(queryClient, {
        documentId: vars.documentId,
        highlightId: vars.highlightId,
      }),
    );
    return { comment: res.comment, mutationId: null };
  }

  const replicaStore = syncCtx.replicaStore;
  const commentId = vars.id ?? createClientDeterministicId(ID_PREFIXES.highlightComment);
  const workspaceId = await resolveWorkspaceId(replicaStore, queryClient);
  const nowIso = new Date().toISOString();

  const optimisticComment: HighlightComment = {
    id: commentId,
    workspaceId,
    highlightId: vars.highlightId,
    documentId: vars.documentId,
    authorType: "human",
    authorId: null,
    authorName: vars.authorName ?? "You",
    bodyMarkdown: vars.bodyMarkdown,
    sentToAgentAt: null,
    wakeEventId: null,
    createdAt: nowIso,
  };

  if (replicaStore) {
    const hlEntity = await replicaStore.getEntity<DocumentHighlight>(
      "document_highlight",
      vars.highlightId,
    );
    const entries: StoredSyncEntity[] = [
      buildReplicaEntityRecord("highlight_comment", commentId, optimisticComment, {
        spaceId: hlEntity?.spaceId ?? null,
        documentId: vars.documentId,
        version: null,
        updatedAt: nowIso,
      }),
    ];
    if (hlEntity && isPlainRecord(hlEntity.data)) {
      const nextHl: DocumentHighlight = {
        ...hlEntity.data,
        commentCount: (hlEntity.data.commentCount ?? 0) + 1,
        updatedAt: nowIso,
      };
      entries.push(
        buildReplicaEntityRecord("document_highlight", vars.highlightId, nextHl, {
          existing: hlEntity,
          documentId: vars.documentId,
          version: null,
          updatedAt: nowIso,
        }),
      );
    }
    await replicaStore.applyEntriesMonotonic(entries);
    queryClient.setQueryData(
      inkadeQueryKeys.highlights(vars.documentId),
      await readReplicaHighlights(replicaStore, vars.documentId),
    );
  }

  queryClient.setQueryData<HighlightCommentsResponse | undefined>(
    inkadeQueryKeys.highlightComments(vars.highlightId),
    (prev) => (prev ? { ...prev, comments: [...prev.comments, optimisticComment] } : prev),
  );

  const record = await syncCtx.engine.enqueueMutation({
    kind: "highlight_comment.create",
    entityId: commentId,
    highlightId: vars.highlightId,
    documentId: vars.documentId,
    bodyMarkdown: vars.bodyMarkdown,
  });
  return { comment: optimisticComment, mutationId: record.mutationId };
}

export async function runDeleteHighlightComment(
  deps: HighlightRunnerDeps,
  vars: LocalFirstDeleteHighlightCommentInput,
): Promise<{ readonly mutationId: string | null }> {
  const { syncCtx, queryClient } = deps;
  if (!syncCtx?.engine) {
    throw new Error("Direct highlight comment deletion requires an active SyncEngine instance");
  }

  const replicaStore = syncCtx.replicaStore;
  if (replicaStore) {
    await replicaStore.deleteEntity("highlight_comment", vars.commentId);
    const hlEntity = await replicaStore.getEntity<DocumentHighlight>(
      "document_highlight",
      vars.highlightId,
    );
    if (hlEntity && isPlainRecord(hlEntity.data)) {
      const nowIso = new Date().toISOString();
      await replicaStore.applyEntriesMonotonic([
        buildReplicaEntityRecord(
          "document_highlight",
          vars.highlightId,
          {
            ...hlEntity.data,
            commentCount: Math.max(0, (hlEntity.data.commentCount ?? 1) - 1),
            updatedAt: nowIso,
          },
          { existing: hlEntity, documentId: vars.documentId, version: null, updatedAt: nowIso },
        ),
      ]);
    }
    queryClient.setQueryData(
      inkadeQueryKeys.highlights(vars.documentId),
      await readReplicaHighlights(replicaStore, vars.documentId),
    );
  }

  queryClient.setQueryData<HighlightCommentsResponse | undefined>(
    inkadeQueryKeys.highlightComments(vars.highlightId),
    (prev) =>
      prev ? { ...prev, comments: prev.comments.filter((c) => c.id !== vars.commentId) } : prev,
  );

  const record = await syncCtx.engine.enqueueMutation({
    kind: "highlight_comment.delete",
    entityId: vars.commentId,
    highlightId: vars.highlightId,
    documentId: vars.documentId,
  });
  return { mutationId: record.mutationId };
}
