import { and, eq, isNull } from "drizzle-orm";
import { InkadeError, type AttachmentId, type WorkspaceId } from "@inkade/core";
import { blobs } from "../../schema/sqlite.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";

/**
 * Single source of truth for the "draft upload lease -> atomic claim" hand-off (P0-06).
 *
 * Every path that turns an uploaded blob into a referenced one (`object_blobs` binding,
 * `document_assets` companion row, ...) must call this helper *inside* the write transaction
 * that creates the reference. The claim is a single guarded `UPDATE`:
 *
 * - `deleted_at IS NULL` fails closed when a concurrent orphan sweep already reclaimed the row,
 * - `draft_lease_expires_at = NULL` clears the lease, so the sweep (which only reclaims rows whose
 *   lease expired or was never granted) can never pick it. There is no shadow "claimed" column:
 *   the live reference itself plus the cleared lease are the only claim state.
 */
export function claimAttachmentRowSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  attachmentId: AttachmentId,
): typeof blobs.$inferSelect {
  const claimed = ctx.db
    .update(blobs)
    .set({ draftLeaseExpiresAt: null, lifecycle: "live", updatedAt: new Date().toISOString() })
    .where(
      and(
        eq(blobs.workspaceId, workspaceId),
        eq(blobs.id, attachmentId),
        isNull(blobs.deletedAt),
      ),
    )
    .returning()
    .get();
  if (claimed) return claimed;

  const existing = ctx.db
    .select({ deletedAt: blobs.deletedAt })
    .from(blobs)
    .where(and(eq(blobs.workspaceId, workspaceId), eq(blobs.id, attachmentId)))
    .get();
  if (!existing) {
    throw new InkadeError("NOT_FOUND", `Attachment "${attachmentId}" not found`, {
      attachmentStatus: "missing",
    });
  }
  throw new InkadeError(
    "CONFLICT",
    `Attachment "${attachmentId}" was reclaimed as an orphan and can no longer be claimed`,
    { attachmentStatus: "reclaimed", attachmentId },
  );
}
