import { and, eq, isNull } from "drizzle-orm";
import { InkadeError, type AttachmentId, type WorkspaceId } from "@inkade/core";
import { attachments } from "../../schema/sqlite.ts";
import type { SqliteRepoContext } from "./helpers/index.ts";

/**
 * Single source of truth for the "draft upload lease -> atomic claim" hand-off (P0-06).
 *
 * Every path that turns an uploaded attachment into a referenced one (`entity_attachments`
 * binding, `document_assets` companion row, ...) must call this helper *inside* the write
 * transaction that creates the reference. The claim is a single guarded `UPDATE`:
 *
 * - `deleted_at IS NULL` fails closed when a concurrent orphan sweep already reclaimed the row,
 * - `draft_lease_expires_at = NULL` plus `claimed_at = <now>` marks the row as claimed, so the
 *   sweep (which only reclaims unclaimed rows with an expired or absent lease) can never pick it.
 *
 * SQLite serializes writers with `BEGIN IMMEDIATE`, so claim and sweep are strictly mutually
 * exclusive: whichever commits first wins, and the loser observes the committed state.
 */
export function claimAttachmentRowSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  attachmentId: AttachmentId,
  nowIso: string,
): typeof attachments.$inferSelect {
  const claimed = ctx.db
    .update(attachments)
    .set({ draftLeaseExpiresAt: null, claimedAt: nowIso })
    .where(
      and(
        eq(attachments.workspaceId, workspaceId),
        eq(attachments.id, attachmentId),
        isNull(attachments.deletedAt),
      ),
    )
    .returning()
    .get();
  if (claimed) return claimed;

  const existing = ctx.db
    .select({ deletedAt: attachments.deletedAt })
    .from(attachments)
    .where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, attachmentId)))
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
