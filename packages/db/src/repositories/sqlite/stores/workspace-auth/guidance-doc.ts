import { and, eq } from "drizzle-orm";
import { computeGuidanceContentHash, CONTENT_TRUST_TIERS, DOCUMENT_KINDS, InkadeError } from "@inkade/core";
import { documents } from "../../../../schema/sqlite.ts";
import type { SqliteRepoContext } from "../../helpers/common.ts";

const GUIDANCE_HASH_HEX_RE = /^[0-9a-f]{64}$/;

/**
 * Validates that a space/project `guidanceDocId` points at an active, owner-attested `article`
 * whose `owner_attested_hash` still matches its title + Markdown body digest.
 */
export function assertValidGuidanceDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  guidanceDocId: string | null | undefined,
): void {
  if (!guidanceDocId) return;
  const doc = ctx.db
    .select({
      id: documents.id,
      kind: documents.kind,
      title: documents.title,
      contentMarkdown: documents.contentMarkdown,
      trustTier: documents.trustTier,
      ownerAttestedAt: documents.ownerAttestedAt,
      ownerAttestedHash: documents.ownerAttestedHash,
      trashedAt: documents.trashedAt,
    })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, guidanceDocId)))
    .get();
  if (!doc) throw new InkadeError("NOT_FOUND", `Document "${guidanceDocId}" not found`);
  const normalizedHash = doc.ownerAttestedHash?.trim().toLowerCase() ?? "";
  if (
    doc.trashedAt !== null ||
    doc.kind !== DOCUMENT_KINDS.byKey.Article ||
    doc.trustTier !== CONTENT_TRUST_TIERS.byKey.OwnerAuthored ||
    !doc.ownerAttestedAt ||
    doc.ownerAttestedAt.trim().length === 0 ||
    !GUIDANCE_HASH_HEX_RE.test(normalizedHash) ||
    normalizedHash !== computeGuidanceContentHash(doc.title, doc.contentMarkdown)
  ) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Guidance document "${guidanceDocId}" must be an active, owner_authored, owner-attested article`,
    );
  }
}
