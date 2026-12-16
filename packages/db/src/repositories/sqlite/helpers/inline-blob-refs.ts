import { and, eq, inArray, isNull } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  type AttachmentId,
  type ObjectBlobRole,
  type OpenEntityType,
  type WorkspaceId,
} from "@inkade/core";
import { objectBlobs } from "../../../schema/sqlite.ts";
import { nowIso, type SqliteRepoContext } from "./common.ts";

/**
 * Authoritative in-transaction reconciliation of `source = 'inline_ref'` bindings (D5).
 *
 * The caller MUST have already authorized every candidate `att_*` id in its lock-free `prepare`
 * phase (cross-space/scope/ownership checks) and MUST call this inside its `withTx`. Unknown or
 * unauthorized ids are never bound here: the whitelist is the only input that can create rows.
 * `source = 'explicit'` bindings are never touched by this function.
 */
export interface ReconcileInlineBlobRefsInput {
  readonly workspaceId: WorkspaceId;
  readonly objectType: OpenEntityType;
  readonly objectId: string;
  /** Prepared, authorized `att_*` whitelist. */
  readonly authorizedBlobIds: readonly AttachmentId[];
  /** Comment inline refs bind to the parent object with `source_ref_id = comment.id`. */
  readonly sourceRefId?: string | undefined;
  readonly role?: ObjectBlobRole | undefined;
  readonly spaceId?: string | null | undefined;
  /** Only the caller's own draft lease may be cleared; other uploaders keep theirs. */
  readonly callerActorKey?: string | null | undefined;
  /** Fast-path hint from prepare: `text.includes("att_")`. */
  readonly hasBlobMarker?: boolean | undefined;
  readonly occurredAt?: string | undefined;
}

export interface ReconcileInlineBlobRefsResult {
  readonly added: number;
  readonly updated: number;
  readonly retired: number;
  readonly leasesCleared: number;
}

const EMPTY_RESULT: ReconcileInlineBlobRefsResult = {
  added: 0,
  updated: 0,
  retired: 0,
  leasesCleared: 0,
};

function chunk<T>(values: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < values.length; i += size) out.push([...values.slice(i, i + size)]);
  return out;
}

export function reconcileInlineBlobRefsSync(
  ctx: SqliteRepoContext,
  input: ReconcileInlineBlobRefsInput,
): ReconcileInlineBlobRefsResult {
  const authorized = [...new Set(input.authorizedBlobIds)];
  if (!authorized.length && input.hasBlobMarker !== true) return EMPTY_RESULT;

  const ts = input.occurredAt ?? nowIso();
  const sourceRefId = input.sourceRefId ?? "";
  const role = input.role ?? "inline";
  const activeConds = [
    eq(objectBlobs.workspaceId, input.workspaceId),
    eq(objectBlobs.objectType, input.objectType),
    eq(objectBlobs.objectId, input.objectId),
    eq(objectBlobs.source, "inline_ref"),
    eq(objectBlobs.sourceRefId, sourceRefId),
    isNull(objectBlobs.deletedAt),
  ];
  const existing = ctx.db.select().from(objectBlobs).where(and(...activeConds)).all();
  const existingByBlob = new Map(existing.map((row) => [row.blobId, row]));
  let added = 0;
  let updated = 0;
  let retired = 0;
  let leasesCleared = 0;

  if (authorized.length) {
    // Clear only the caller's draft lease. A concurrent re-upload by another actor keeps its lease.
    if (input.callerActorKey) {
      for (const ids of chunk(authorized, 500)) {
        const result = ctx.sqlite
          .query(
            `UPDATE blobs SET draft_lease_expires_at = NULL, lifecycle = 'live', updated_at = ?
             WHERE workspace_id = ? AND deleted_at IS NULL AND uploaded_by_actor_key = ?
               AND id IN (${ids.map(() => "?").join(",")})`,
          )
          .run(ts, input.workspaceId, input.callerActorKey, ...ids);
        leasesCleared += result.changes;
      }
    }

    for (const blobId of authorized) {
      const row = existingByBlob.get(blobId);
      if (!row) {
        ctx.db
          .insert(objectBlobs)
          .values({
            id: createId(ID_PREFIXES.entityAttachment),
            workspaceId: input.workspaceId,
            spaceId: input.spaceId ?? null,
            objectType: input.objectType,
            objectId: input.objectId,
            blobId,
            role,
            source: "inline_ref",
            sourceRefId,
            createdAt: ts,
            deletedAt: null,
          })
          .onConflictDoNothing()
          .run();
        added += 1;
        continue;
      }
      if (row.role !== role || (input.spaceId !== undefined && row.spaceId !== input.spaceId)) {
        ctx.db
          .update(objectBlobs)
          .set({
            role,
            ...(input.spaceId !== undefined ? { spaceId: input.spaceId } : {}),
          })
          .where(eq(objectBlobs.id, row.id))
          .run();
        updated += 1;
      }
    }
  }

  const keep = new Set<string>(authorized);
  const staleIds = existing.filter((row) => !keep.has(row.blobId)).map((row) => row.id);
  if (staleIds.length > 0) {
    for (const ids of chunk(staleIds, 500)) {
      ctx.db
        .update(objectBlobs)
        .set({ deletedAt: ts })
        .where(inArray(objectBlobs.id, ids))
        .run();
      retired += ids.length;
    }
  }

  // Touch nothing else: explicit bindings, leases of other actors, and physical bytes are untouched.
  return { added, updated, retired, leasesCleared };
}
