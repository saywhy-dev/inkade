import { InkadeError, type AttachmentId, type AttachmentRecord } from "@inkade/core";
import type {
  AttachmentRepo,
  DocumentRepo,
  SearchFtsRepo,
  SpaceRepo,
  TransactionRunner,
} from "@inkade/db";
import { buildAttachmentDownloadUrl } from "../lib/internal-asset-urls.ts";
import type { Principal } from "../types.ts";
import {
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  hasScopeAccess,
} from "./scope-guard.ts";

const UPLOADING_HALF_STATE_WINDOW_MS = 15 * 60 * 1000;
const UPLOADING_HALF_STATE_MAX_DOCS = 16;

function isTokenBoundaryChar(ch: string | undefined): boolean {
  if (!ch) return true;
  const code = ch.charCodeAt(0);
  const isDigit = code >= 48 && code <= 57;
  const isUpper = code >= 65 && code <= 90;
  const isLower = code >= 97 && code <= 122;
  return !isDigit && !isUpper && !isLower && ch !== "_" && ch !== "-";
}

function containsAttachmentIdToken(text: string, attachmentId: string): boolean {
  let idx = text.indexOf(attachmentId);
  while (idx !== -1) {
    const before = idx > 0 ? text[idx - 1] : undefined;
    const after = text[idx + attachmentId.length];
    if (isTokenBoundaryChar(before) && isTokenBoundaryChar(after)) return true;
    idx = text.indexOf(attachmentId, idx + attachmentId.length);
  }
  return false;
}

/** Detects recent readable documents referencing an attachment ID that is still uploading. */
export async function isAttachmentReferencedByRecentReadableDocument(
  deps: { readonly documentRepo: DocumentRepo; readonly spaceRepo: SpaceRepo },
  principal: Principal,
  attachmentId: AttachmentId,
): Promise<boolean> {
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  const pushdown = buildEntityScopePushdown(principal, allSpaces, "document");
  if (pushdown.isEmpty) return false;

  const cutoffMs = Date.now() - UPLOADING_HALF_STATE_WINDOW_MS;
  const downloadUrl = buildAttachmentDownloadUrl(attachmentId);
  const docs = await deps.documentRepo.listDocumentSummaries(principal.workspaceId, {
    spaceIds: pushdown.filter.spaceIds,
    allowedEntityTypes: pushdown.filter.allowedEntityTypes,
    tagAllowlist: pushdown.filter.tagAllowlist,
    allowedTrustTiers: pushdown.filter.allowedTrustTiers,
    includeTrashed: false,
    includeSystem: false,
    limit: UPLOADING_HALF_STATE_MAX_DOCS,
    offset: 0,
  });

  for (const summary of docs) {
    if (summary.visibility === "system_hidden" || summary.trashedAt !== null) continue;
    const createdMs = Date.parse(summary.createdAt);
    if (!Number.isFinite(createdMs) || createdMs <= cutoffMs) continue;
    if (
      !hasScopeAccess(
        principal.scope,
        "read",
        { entityType: "document", spaceId: summary.spaceId, tags: summary.tags },
        allSpaces,
      )
    ) {
      continue;
    }
    const fullDoc = await deps.documentRepo.getDocumentById(principal.workspaceId, summary.id);
    if (!fullDoc || fullDoc.trashedAt !== null) continue;
    if (
      fullDoc.contentMarkdown.includes(downloadUrl) ||
      containsAttachmentIdToken(fullDoc.contentMarkdown, attachmentId)
    ) {
      return true;
    }
  }
  return false;
}

export interface OrphanCleanupOutcome {
  readonly deletedCount: number;
  readonly freedBytes: number;
  readonly deletedIds: readonly AttachmentId[];
  readonly skippedCount: number;
  readonly skippedIds: readonly AttachmentId[];
}

export interface AttachmentOrphanGcContext {
  readonly tx: TransactionRunner;
  readonly attachmentRepo: AttachmentRepo;
  readonly searchFtsRepo?: SearchFtsRepo | undefined;
  readonly nowIso: () => string;
  readonly draftLeaseExpiryIso: () => string;
  readonly isUnrestrictedAdmin: (principal: Principal) => boolean;
  readonly resolvePrincipalActorKey: (principal: Principal) => string;
  readonly assertNonEmptyWritePrincipal: (principal: Principal, action: string) => void;
  readonly findAuthorizedOrphanCandidates: (
    principal: Principal,
    nowIso: string,
    attachmentIds?: readonly AttachmentId[],
  ) => Promise<readonly AttachmentRecord[]>;
  readonly deleteBlobsByStorageKeys: (storageKeys: readonly string[]) => Promise<void>;
}

/**
 * Explicitly renews the draft lease of an unclaimed upload. Reclaimed or already-claimed
 * attachments cannot be renewed.
 */
export async function renewAttachmentDraftLease(
  ctx: AttachmentOrphanGcContext,
  principal: Principal,
  attachmentId: AttachmentId,
): Promise<AttachmentRecord> {
  ctx.assertNonEmptyWritePrincipal(principal, "renew attachment draft lease");
  const existing = await ctx.attachmentRepo.getAttachmentById(principal.workspaceId, attachmentId);
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`, {
      attachmentStatus: "reclaimed",
    });
  }
  const actorKey = ctx.resolvePrincipalActorKey(principal);
  if (!ctx.isUnrestrictedAdmin(principal) && existing.uploadedByActorKey !== actorKey) {
    throw new InkadeError("FORBIDDEN", `Attachment "${attachmentId}" belongs to another actor`);
  }
  const renewed = await ctx.attachmentRepo.renewDraftLease(
    principal.workspaceId,
    attachmentId,
    ctx.draftLeaseExpiryIso(),
  );
  if (!renewed) {
    throw new InkadeError(
      "CONFLICT",
      `Attachment "${attachmentId}" is already claimed or no longer holds a draft lease`,
      { attachmentStatus: "claimed" },
    );
  }
  return renewed;
}

/**
 * Two-phase transactional orphan reclamation: re-verifies candidates inside the write tx before
 * tombstoning, then removes backing blobs and FTS fragments after commit.
 */
export async function executeTransactionalOrphanCleanup(
  ctx: AttachmentOrphanGcContext,
  principal: Principal,
  attachmentIds?: readonly AttachmentId[],
): Promise<OrphanCleanupOutcome> {
  const nowIso = ctx.nowIso();
  const requestedIds = attachmentIds ? [...new Set(attachmentIds)] : undefined;
  const candidates = await ctx.findAuthorizedOrphanCandidates(principal, nowIso, requestedIds);
  const candidateIds = candidates.map((candidate) => candidate.id);

  const reclaimed =
    candidateIds.length === 0
      ? []
      : await ctx.tx.runInTx(() =>
          ctx.attachmentRepo.reclaimOrphanCandidates(principal.workspaceId, nowIso, candidateIds),
        );

  const deletedIds: AttachmentId[] = [];
  let freedBytes = 0;
  for (const attachment of reclaimed) {
    await ctx.deleteBlobsByStorageKeys([attachment.storageKey]);
    await ctx.searchFtsRepo?.deleteFtsByEntityKeyPrefix(`att:${attachment.id}:`);
    deletedIds.push(attachment.id);
    freedBytes += attachment.byteSize;
  }

  const deletedIdSet = new Set(deletedIds);
  const skippedIds = (requestedIds ?? candidateIds).filter((id) => !deletedIdSet.has(id));
  return {
    deletedCount: deletedIds.length,
    freedBytes,
    deletedIds,
    skippedCount: skippedIds.length,
    skippedIds,
  };
}
