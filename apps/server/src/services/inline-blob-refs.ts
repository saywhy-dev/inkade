import {
  INKADE_ERROR_CODES,
  InkadeError,
  type AttachmentId,
  type ObjectBlobRole,
  type OpenEntityType,
  type Space,
  type SpaceId,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import {
  assertCanBindExistingAttachment,
  type AttachmentBindingAuthDeps,
} from "./attachment-service.ts";
import { extractReferencedBlobIds } from "@inkade/core";
import { getAllWorkspaceSpaces } from "./scope-guard.ts";

export interface PreparedInlineBlobRefs {
  readonly authorizedBlobIds: readonly AttachmentId[];
  /** `text.includes("att_")` fast-path hint: false means no reconciliation is needed at all. */
  readonly hasBlobMarker: boolean;
}

/**
 * Lock-free `prepare`: every candidate `att_*` (from prose plus explicit wire IDs) is authorized
 * against current scope, ownership and liveness. Unauthorized or unknown IDs are silently dropped
 * from the whitelist — they never create bindings and never clear another uploader's lease.
 * `previousTexts` only flips the reconciliation marker so removed references are retired; their
 * IDs are never re-authorized from stale content.
 */
export async function prepareInlineBlobRefs(
  deps: Pick<InkadeDbKernel, "blob" | "object" | "proseTree" | "getCachedWorkspaceSpaces">,
  principal: Principal,
  texts: readonly string[],
  allSpaces: readonly Space[],
  explicitBlobIds: readonly AttachmentId[] = [],
  previousTexts: readonly string[] = [],
): Promise<PreparedInlineBlobRefs> {
  const candidates = new Set<AttachmentId>(explicitBlobIds);
  let hasBlobMarker = explicitBlobIds.length > 0;
  for (const text of texts) {
    if (typeof text !== "string") continue;
    if (!text.includes("att_")) continue;
    hasBlobMarker = true;
    for (const id of extractReferencedBlobIds(text)) candidates.add(id);
  }
  if (!hasBlobMarker && previousTexts.some((text) => typeof text === "string" && text.includes("att_"))) {
    hasBlobMarker = true;
  }
  if (candidates.size === 0) return { authorizedBlobIds: [], hasBlobMarker };

  const authorized: AttachmentId[] = [];
  for (const attachmentId of candidates) {
    try {
      const blob = await deps.blob.getAttachmentById(principal.workspaceId, attachmentId);
      if (!blob) continue;
      await assertCanBindExistingAttachment(
        deps as AttachmentBindingAuthDeps,
        principal,
        blob,
        allSpaces,
      );
      authorized.push(attachmentId);
    } catch (err) {
      if (
        err instanceof InkadeError &&
        (err.code === INKADE_ERROR_CODES.byKey.NotFound ||
          err.code === INKADE_ERROR_CODES.byKey.Forbidden)
      ) {
        // Unknown or out-of-scope attachment: strip from the whitelist without an existence oracle.
        continue;
      }
      // Database/infrastructure failures must abort the write instead of silently truncating the
      // whitelist (which would make reconcile retire existing inline bindings).
      throw err;
    }
  }
  return { authorizedBlobIds: authorized, hasBlobMarker };
}

/** `cover_blob_id` is fail-closed: an unauthorized/deleted cover is a 404, never a silent drop. */
export async function assertAuthorizedCoverBlob(
  deps: AttachmentBindingAuthDeps,
  principal: Principal,
  coverBlobId: AttachmentId | null | undefined,
  allSpaces: readonly Space[],
): Promise<void> {
  if (coverBlobId === null || coverBlobId === undefined) return;
  const blob = await deps.blob.getAttachmentById(principal.workspaceId, coverBlobId);
  if (!blob || blob.deletedAt !== null) {
    throw new InkadeError("NOT_FOUND", `Attachment "${coverBlobId}" not found`);
  }
  await assertCanBindExistingAttachment(deps, principal, blob, allSpaces);
}

export interface PreparedRestoreBlobRefs {
  readonly prepared: PreparedInlineBlobRefs;
  readonly coverBlobId: AttachmentId | null;
}

/**
 * Restore preflight (D4/D5): a preserved cover must still be live and authorized, otherwise it is
 * nulled before the restore commit. Inline refs are re-authorized exactly like a normal write.
 */
export async function prepareRestoreBlobRefs(
  deps: Pick<
    InkadeDbKernel,
    "blob" | "object" | "work" | "tx" | "proseTree" | "getCachedWorkspaceSpaces"
  >,
  principal: Principal,
  objectId: string,
  texts: readonly string[],
  options?: { readonly deferTombstoneClear?: boolean | undefined },
): Promise<PreparedRestoreBlobRefs> {
  const allSpaces = await getAllWorkspaceSpaces(deps, principal.workspaceId);
  const root = await deps.object.getObjectById(principal.workspaceId, objectId);
  let coverBlobId = root?.coverBlobId ?? null;
  if (coverBlobId) {
    const blob = await deps.blob.getAttachmentById(principal.workspaceId, coverBlobId, {
      includeDeleted: true,
    });
    if (!blob || blob.deletedAt !== null) {
      if (options?.deferTombstoneClear !== true) {
        await deps.tx.runInTx(() =>
          Promise.resolve(deps.blob.clearTombstonedCoverBlob(principal.workspaceId, coverBlobId!)),
        );
      }
      coverBlobId = null;
    } else {
      await assertAuthorizedCoverBlob(deps, principal, coverBlobId, allSpaces);
    }
  }
  const prepared = await prepareInlineBlobRefs(deps, principal, texts, allSpaces);
  return { prepared, coverBlobId };
}

export interface ApplyInlineBlobRefsInput {
  readonly workspaceId: Principal["workspaceId"];
  readonly objectType: OpenEntityType;
  readonly objectId: string;
  readonly prepared: PreparedInlineBlobRefs;
  /** Comment inline refs bind to the parent object with `source_ref_id = comment.id`. */
  readonly sourceRefId?: string | undefined;
  readonly role?: ObjectBlobRole | undefined;
  readonly spaceId?: SpaceId | null | undefined;
  /** Only this uploader's draft lease may be cleared; other actors keep theirs. */
  readonly callerActorKey?: string | null | undefined;
}

/**
 * In-transaction reconciliation. Re-verifies the prepared whitelist (a concurrent GC may have
 * tombstoned a row between `prepare` and `commit`), then delegates to the authoritative db-layer
 * reconciler. It upserts only `source = 'inline_ref'` rows, retires dropped ones for this
 * `source_ref_id` only, and never touches `explicit` bindings or another uploader's lease.
 */
export async function reconcileInlineBlobRefsInTx(
  kernel: Pick<InkadeDbKernel, "blob">,
  input: ApplyInlineBlobRefsInput,
): Promise<void> {
  if (!input.prepared.hasBlobMarker) return;
  const liveIds: AttachmentId[] = [];
  for (const id of input.prepared.authorizedBlobIds) {
    const blob = await kernel.blob.getAttachmentById(input.workspaceId, id);
    if (blob && blob.deletedAt === null) liveIds.push(id);
  }
  kernel.blob.reconcileInlineBlobRefs({
    workspaceId: input.workspaceId,
    objectType: input.objectType,
    objectId: input.objectId,
    authorizedBlobIds: liveIds,
    ...(input.sourceRefId !== undefined ? { sourceRefId: input.sourceRefId } : {}),
    ...(input.role !== undefined ? { role: input.role } : {}),
    ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
    ...(input.callerActorKey !== undefined ? { callerActorKey: input.callerActorKey } : {}),
    hasBlobMarker: true,
  });
}

export async function applyInlineBlobRefs(
  kernel: Pick<InkadeDbKernel, "blob" | "tx">,
  input: ApplyInlineBlobRefsInput,
): Promise<void> {
  if (!input.prepared.hasBlobMarker) return;
  await kernel.tx.runInTx(() => reconcileInlineBlobRefsInTx(kernel, input));
}
