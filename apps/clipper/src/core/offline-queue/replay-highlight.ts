import { formatMarkdownBlockquote } from "@inkade/clipper-core/utils";
import { ID_PREFIXES, isPrefixedId, COMMENT_ANCHOR_KINDS, CORE_ENTITY_TYPES, DOCUMENT_KINDS } from "@inkade/core/pure";
import type {
  DocumentId,
  EntityCommentId,
  SyncMutationEnvelope,
  SyncMutationOp,
} from "@inkade/core";
import { type InkadeClient } from "@inkade/sdk";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { lookupClipState } from "../connection.ts";
import { stripSyncMetaFromPayload } from "../offline-action-registry.ts";
import {
  buildClipperSyncEnvelope,
  createClipperDocumentId,
  createClipperCommentId,
  createClipperMutationId,
  prepareSyncOpWithBlobChunking,
} from "../sync-protocol.ts";
import { buildQueuedSyncMeta } from "./metadata.ts";
import { resolveReplaySpace } from "./replay-shared.ts";
import type { PreparedSyncReplayEntry, ReplayPrepState } from "./types.ts";

type SyncMeta = Awaited<ReturnType<typeof buildQueuedSyncMeta>>;
type HighlightPayload = Extract<ClipperOfflineQueueItem, { readonly kind: "save-highlight" }>["payload"];

async function resolveHighlightTargetDoc(
  client: InkadeClient,
  itemWithMeta: ClipperOfflineQueueItem,
  syncMeta: SyncMeta,
  hlPayload: HighlightPayload,
  state: ReplayPrepState,
  envelopes: SyncMutationEnvelope[],
  companionMutationIds: string[],
): Promise<{ readonly docId: DocumentId; readonly baseVersion: number; readonly dependsOn: readonly string[] | undefined }> {
  if (hlPayload.existingDocumentId) {
    return { docId: hlPayload.existingDocumentId, baseVersion: syncMeta.baseVersion ?? 1, dependsOn: undefined };
  }
  const batchDoc = state.createdByUrl.get(hlPayload.url);
  if (batchDoc) {
    return { docId: batchDoc.documentId, baseVersion: 1, dependsOn: [batchDoc.mutationId] };
  }
  const existingServer =
    typeof client.clips?.lookup === "function"
      ? await lookupClipState(client, hlPayload.url)
      : { found: false, document: null };
  if (existingServer.document) {
    return { docId: existingServer.document.id, baseVersion: existingServer.document.version, dependsOn: undefined };
  }
  return createHighlightCompanionClip(client, itemWithMeta, syncMeta, hlPayload, state, envelopes, companionMutationIds);
}

async function createHighlightCompanionClip(
  client: InkadeClient,
  itemWithMeta: ClipperOfflineQueueItem,
  syncMeta: SyncMeta,
  hlPayload: HighlightPayload,
  state: ReplayPrepState,
  envelopes: SyncMutationEnvelope[],
  companionMutationIds: string[],
): Promise<{ readonly docId: DocumentId; readonly baseVersion: number; readonly dependsOn: readonly string[] }> {
  const spaceId = await resolveReplaySpace(client, state, hlPayload.spaceId);
  const clipDocId = syncMeta.documentId ?? createClipperDocumentId();
  const clipMutId = syncMeta.dailyNodeMutationId ?? createClipperMutationId();
  const rawClipMarkdown = hlPayload.extracted
    ? hlPayload.extracted.markdown
    : formatMarkdownBlockquote(hlPayload.anchor.quote);
  const clipTitle = hlPayload.title?.trim() || hlPayload.extracted?.title || hlPayload.url;
  const clipOp: SyncMutationOp = {
    op: "object.upsert",
    entityType: "document",
    entityId: clipDocId,
    payload: {
      spaceId,
      kind: DOCUMENT_KINDS.byKey.Clip,
      title: clipTitle,
      contentMarkdown: rawClipMarkdown,
      tags: [...(hlPayload.tags ?? [])],
      sourceUrl: hlPayload.url,
      sourceMeta: hlPayload.extracted
        ? { ...hlPayload.extracted.meta, extractor: `extension-${hlPayload.extracted.extractor}` }
        : { extractor: "extension-highlight" },
      pinned: false,
    },
  };
  const wireClipOp = await prepareSyncOpWithBlobChunking(client, clipOp, state.uploadedBlobShas);
  companionMutationIds.push(clipMutId);
  envelopes.push(
    buildClipperSyncEnvelope({
      mutationId: clipMutId,
      clientId: syncMeta.clientId,
      clientSeq: syncMeta.clientSeq,
      createdAt: itemWithMeta.createdAt,
      op: wireClipOp,
    }),
  );
  state.createdByUrl.set(hlPayload.url, { documentId: clipDocId, mutationId: clipMutId });
  return { docId: clipDocId, baseVersion: 1, dependsOn: [clipMutId] };
}

export async function prepareHighlightEntry(
  client: InkadeClient,
  itemWithMeta: ClipperOfflineQueueItem,
  syncMeta: SyncMeta,
  state: ReplayPrepState,
): Promise<PreparedSyncReplayEntry> {
  const hlPayload = stripSyncMetaFromPayload<HighlightPayload>(
    (itemWithMeta as Extract<ClipperOfflineQueueItem, { readonly kind: "save-highlight" }>).payload,
  );
  const commentId: EntityCommentId = isPrefixedId(ID_PREFIXES.entityComment, syncMeta.entityId)
    ? syncMeta.entityId
    : createClipperCommentId();
  const envelopes: SyncMutationEnvelope[] = [];
  const companionMutationIds: string[] = [];
  const { docId, dependsOn } = await resolveHighlightTargetDoc(
    client,
    itemWithMeta,
    syncMeta,
    hlPayload,
    state,
    envelopes,
    companionMutationIds,
  );

  const hlOp: SyncMutationOp = {
    op: "relation.mutate",
    relation: "entity_comment",
    action: "create",
    entityId: commentId,
    targetType: CORE_ENTITY_TYPES.byKey.Document,
    targetId: docId,
    ...(hlPayload.spaceId ? { spaceId: hlPayload.spaceId } : {}),
    input: {
      targetType: CORE_ENTITY_TYPES.byKey.Document,
      targetId: docId,
      anchorKind: COMMENT_ANCHOR_KINDS.byKey.TextQuote,
      anchor: {
        quote: hlPayload.anchor.quote,
        prefixContext: hlPayload.anchor.prefixContext ?? "",
        suffixContext: hlPayload.anchor.suffixContext ?? "",
      },
      color: hlPayload.color ?? "amber",
      bodyMarkdown: hlPayload.bodyMarkdown ?? "",
    },
  };
  envelopes.push(
    buildClipperSyncEnvelope({
      mutationId: syncMeta.mutationId,
      clientId: syncMeta.clientId,
      clientSeq: syncMeta.clientSeq + (companionMutationIds.length > 0 ? 1 : 0),
      createdAt: itemWithMeta.createdAt,
      dependsOn,
      op: hlOp,
    }),
  );

  return {
    item: itemWithMeta,
    syncMeta,
    primaryMutationId: syncMeta.mutationId,
    companionMutationIds,
    envelopes,
    docId,
    preparedImages: [],
  };
}
