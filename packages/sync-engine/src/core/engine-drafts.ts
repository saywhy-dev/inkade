import {
  asDocumentId,
  createClientDeterministicId,
  ID_PREFIXES,
  isPlainRecord,
  sha256Hex,
  type DocumentId,
  type SyncMutationOp,
} from "@inkade/core";
import type { OutboxMutationRecord } from "../types/index.ts";
import { buildAliasMap } from "./alias-rewriter.ts";
import { extractReferencedAttachmentIds } from "./attachment-refs.ts";
import { enqueueWithCompaction } from "./compactor.ts";
import { extractErrorMessage } from "./engine-helpers.ts";
import type { EngineTimerController } from "./engine-timers.ts";
import type {
  EnqueueDraftContentInput,
  EngineRuntimeContext,
  PendingDraftEntry,
  StageOfflineAttachmentInput,
  StageOfflineAttachmentResult,
} from "./engine-types.ts";

export async function enqueueSingleMutationForContext(
  ctx: EngineRuntimeContext,
  input: {
    readonly op: SyncMutationOp;
    readonly groupId?: string | undefined;
    readonly requestId?: string | undefined;
  },
): Promise<OutboxMutationRecord> {
  const nowIso = ctx.nowIso();
  const nowMs = ctx.now();
  if (!ctx.state.isLeader && ctx.tabRpcForwarder) {
    return ctx.tabRpcForwarder.enqueueMutation({
      clientId: ctx.clientId,
      op: input.op,
      groupId: input.groupId,
      nowIso,
      nowMs,
      requestId: input.requestId,
    });
  }
  return enqueueWithCompaction(ctx.outboxStore, {
    clientId: ctx.clientId,
    op: input.op,
    nowIso,
    nowMs,
    groupId: input.groupId,
  });
}

export function bufferLocalDraftContent(
  ctx: EngineRuntimeContext,
  pendingLocalDrafts: Map<DocumentId, PendingDraftEntry>,
  timers: EngineTimerController,
  input: EnqueueDraftContentInput,
): void {
  const prev = pendingLocalDrafts.get(input.documentId);
  const extracted = extractReferencedAttachmentIds(input.contentMarkdown);
  const mergedRefs = [
    ...new Set([
      ...(prev?.referencedAttachmentIds ?? []),
      ...(input.referencedAttachmentIds ?? []),
      ...extracted,
    ]),
  ];
  pendingLocalDrafts.set(input.documentId, {
    documentId: input.documentId,
    baseVersion: prev ? prev.baseVersion : input.baseVersion,
    ...(prev?.baseContentSha256 !== undefined || input.baseContentSha256 !== undefined
      ? { baseContentSha256: prev?.baseContentSha256 ?? input.baseContentSha256 }
      : {}),
    contentMarkdown: input.contentMarkdown,
    referencedAttachmentIds: mergedRefs,
  });

  timers.clearDraftTimer();

  if (ctx.localDebounceMs <= 0) {
    void ctx.flushLocalDraftsNow().catch((err) => {
      void ctx.recordDiagnostic(
        "error",
        "storage",
        `Draft flush failed: ${extractErrorMessage(err)}`,
      );
    });
    return;
  }

  timers.draftDebounceTimer = setTimeout(() => {
    timers.draftDebounceTimer = null;
    void ctx.flushLocalDraftsNow().catch((err) => {
      void ctx.recordDiagnostic(
        "error",
        "storage",
        `Debounced draft flush failed: ${extractErrorMessage(err)}`,
      );
    });
  }, ctx.localDebounceMs);
}

async function resolveDraftBaseContentSha256(
  ctx: EngineRuntimeContext,
  draft: PendingDraftEntry,
): Promise<string> {
  if (draft.baseContentSha256 && draft.baseContentSha256.length > 0) {
    return draft.baseContentSha256;
  }
  const existing = await ctx.replicaStore.getEntity<Record<string, unknown>>(
    "document",
    draft.documentId,
  );
  if (
    existing?.oversize === true &&
    isPlainRecord(existing.data) &&
    typeof existing.data.contentMarkdown === "string"
  ) {
    return sha256Hex(existing.data.contentMarkdown);
  }
  if (typeof existing?.contentSha256 === "string" && existing.contentSha256.length > 0) {
    return existing.contentSha256;
  }
  if (existing && isPlainRecord(existing.data)) {
    if (typeof existing.data.contentSha256 === "string" && existing.data.contentSha256.length > 0) {
      return existing.data.contentSha256;
    }
    if (typeof existing.data.contentMarkdown === "string") {
      return sha256Hex(existing.data.contentMarkdown);
    }
  }
  return sha256Hex("");
}

export async function drainLocalDraftsToOutbox(
  ctx: EngineRuntimeContext,
  pendingLocalDrafts: Map<DocumentId, PendingDraftEntry>,
  timers: EngineTimerController,
): Promise<void> {
  timers.clearDraftTimer();
  if (pendingLocalDrafts.size === 0) {
    return;
  }
  const entries = [...pendingLocalDrafts.entries()];

  await ctx.serializeOutboxOp(async () => {
    for (const [documentId, draft] of entries) {
      const baseContentSha256 = await resolveDraftBaseContentSha256(ctx, draft);
      await enqueueSingleMutationForContext(ctx, {
        op: {
          op: "prose.patch",
          documentId: draft.documentId,
          baseVersion: draft.baseVersion,
          baseContentSha256,
          contentMarkdown: draft.contentMarkdown,
          contentSha256: sha256Hex(draft.contentMarkdown),
          referencedAttachmentIds: [...draft.referencedAttachmentIds],
        },
      });
      // Delete only after the durable outbox write succeeded; a newer draft buffered while this
      // write was in flight keeps its own map entry and is drained on the next flush.
      if (pendingLocalDrafts.get(documentId) === draft) {
        pendingLocalDrafts.delete(documentId);
      }
    }
  });

  await ctx.refreshState();
  ctx.schedulePushOrPoke();
}

export async function stageOfflineAttachmentToOutbox(
  ctx: EngineRuntimeContext,
  input: StageOfflineAttachmentInput,
): Promise<StageOfflineAttachmentResult> {
  const attachmentId = createClientDeterministicId(ID_PREFIXES.attachment);
  const sha256 = sha256Hex(input.bytes);
  const aliases = buildAliasMap(await ctx.outboxStore.listAliases());
  const resolvedDocId =
    input.documentId !== null
      ? asDocumentId(aliases.get(input.documentId) ?? input.documentId)
      : null;
  const copy = new Uint8Array(input.bytes.byteLength);
  copy.set(input.bytes);

  await ctx.outboxStore.putPendingBlob({
    attachmentId,
    documentId: resolvedDocId,
    filename: input.filename,
    mimeType: input.mimeType,
    byteSize: copy.byteLength,
    sha256,
    bytes: copy,
    status: "pending_upload",
    createdAt: ctx.nowIso(),
    orphanedAt: null,
  });
  await ctx.refreshState();
  ctx.schedulePushOrPoke();

  return {
    attachmentId,
    downloadUrl: `/api/v1/attachments/${attachmentId}/download`,
    sha256,
  };
}
