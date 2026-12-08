import {
  asDocumentId,
  createClientDeterministicId,
  ID_PREFIXES,
  sha256Hex,
  type DocumentId,
} from "@inkade/core";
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

export async function drainLocalDraftsToOutbox(
  ctx: EngineRuntimeContext,
  pendingLocalDrafts: Map<DocumentId, PendingDraftEntry>,
  timers: EngineTimerController,
): Promise<void> {
  timers.clearDraftTimer();
  if (pendingLocalDrafts.size === 0) {
    return;
  }
  const entries = [...pendingLocalDrafts.values()];
  pendingLocalDrafts.clear();

  await ctx.serializeOutboxOp(async () => {
    for (const draft of entries) {
      await enqueueWithCompaction(ctx.outboxStore, {
        clientId: ctx.clientId,
        op: {
          kind: "document.update_content",
          entityId: draft.documentId,
          baseVersion: draft.baseVersion,
          contentMarkdown: draft.contentMarkdown,
          contentSha256: sha256Hex(draft.contentMarkdown),
          ...(draft.referencedAttachmentIds.length > 0
            ? { referencedAttachmentIds: draft.referencedAttachmentIds }
            : {}),
        },
        nowIso: ctx.nowIso(),
        nowMs: ctx.now(),
      });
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
