import { createHash } from "node:crypto";
import { and, eq, isNull } from "drizzle-orm";
import { InkadeError, type DocumentId, type WorkspaceId } from "@inkade/core";
import {
  documentSeedIdentities,
  documents,
  entityTags,
  outlineNodes,
} from "../../schema/sqlite.ts";
import type { DocumentSeedFingerprint, DocumentSeedIdentity } from "../ports/document.port.ts";
import { nowIso, type SqliteRepoContext } from "./helpers/index.ts";

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/**
 * Fingerprints exactly the canonical document/tag/outline state accessible to a user edit.
 * `version` already increments on every metadata or content write, so any ordinary edit,
 * including a title, tag, outline node or body change, permanently invalidates the seed identity.
 */
export function computeDocumentSeedFingerprintSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): DocumentSeedFingerprint {
  const doc = ctx.db
    .select()
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .get();
  if (!doc) {
    throw new InkadeError("NOT_FOUND", `Document "${documentId}" not found`);
  }

  const tags = ctx.db
    .select({ tagKey: entityTags.tagKey })
    .from(entityTags)
    .where(
      and(
        eq(entityTags.workspaceId, workspaceId),
        eq(entityTags.entityType, "document"),
        eq(entityTags.entityId, documentId),
        isNull(entityTags.deletedAt),
      ),
    )
    .all()
    .map((row) => row.tagKey)
    .sort();

  const contentCanonical = {
    title: doc.title,
    icon: doc.icon,
    kind: doc.kind,
    slug: doc.slug,
    spaceId: doc.spaceId,
    dailyDate: doc.dailyDate,
    docStatus: doc.docStatus,
    visibility: doc.visibility,
    trustTier: doc.trustTier,
    contentMarkdown: doc.contentMarkdown,
    contentText: doc.contentText,
    excerpt: doc.excerpt,
    sourceUrl: doc.sourceUrl,
    sourceMetaJson: doc.sourceMetaJson,
    propertiesJson: doc.propertiesJson,
    version: doc.version,
    pinned: doc.pinned,
    unreadAgentUpdate: doc.unreadAgentUpdate,
    trashedAt: doc.trashedAt,
    tags,
  };

  const outlineCanonical = ctx.db
    .select()
    .from(outlineNodes)
    .where(eq(outlineNodes.documentId, documentId))
    .all()
    .filter((node) => node.deletedAt === null)
    .sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id))
    .map((node) => ({
      id: node.id,
      parentNodeId: node.parentNodeId,
      orderKey: node.orderKey,
      contentMarkdown: node.contentMarkdown,
      contentText: node.contentText,
      noteMarkdown: node.noteMarkdown,
      noteText: node.noteText,
      checked: node.checked,
      collapsed: node.collapsed,
      authorType: node.authorType,
      authorId: node.authorId,
      sourceBindingId: node.sourceBindingId,
      mirrorOfNodeId: node.mirrorOfNodeId,
      rolledOverToDocId: node.rolledOverToDocId,
      embeddedEntityType: node.embeddedEntityType,
      embeddedEntityId: node.embeddedEntityId,
    }));

  return {
    contentSha256: sha256Hex(JSON.stringify(contentCanonical)),
    outlineSha256: sha256Hex(JSON.stringify(outlineCanonical)),
  };
}

export function recordDocumentSeedIdentitySync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
  input: { readonly seedKey: string; readonly seedVersion?: number | undefined },
): DocumentSeedIdentity {
  const fingerprint = computeDocumentSeedFingerprintSync(ctx, workspaceId, documentId);
  const createdAt = nowIso();
  ctx.db
    .insert(documentSeedIdentities)
    .values({
      documentId,
      workspaceId,
      seedKey: input.seedKey,
      seedVersion: input.seedVersion ?? 1,
      originalContentSha256: fingerprint.contentSha256,
      originalOutlineSha256: fingerprint.outlineSha256,
      createdAt,
    })
    .onConflictDoUpdate({
      target: documentSeedIdentities.documentId,
      set: {
        seedKey: input.seedKey,
        seedVersion: input.seedVersion ?? 1,
        originalContentSha256: fingerprint.contentSha256,
        originalOutlineSha256: fingerprint.outlineSha256,
      },
    })
    .run();
  return {
    documentId: documentId as DocumentId,
    workspaceId: workspaceId as WorkspaceId,
    seedKey: input.seedKey,
    seedVersion: input.seedVersion ?? 1,
    ...fingerprint,
    createdAt,
  };
}

export function listDocumentSeedIdentitiesSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
): readonly DocumentSeedIdentity[] {
  return ctx.db
    .select()
    .from(documentSeedIdentities)
    .where(eq(documentSeedIdentities.workspaceId, workspaceId))
    .all()
    .map((row) => ({
      documentId: row.documentId as DocumentId,
      workspaceId: row.workspaceId as WorkspaceId,
      seedKey: row.seedKey,
      seedVersion: row.seedVersion,
      contentSha256: row.originalContentSha256,
      outlineSha256: row.originalOutlineSha256,
      createdAt: row.createdAt,
    }));
}

export function matchesDocumentSeedFingerprintSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): boolean {
  const identity = ctx.db
    .select()
    .from(documentSeedIdentities)
    .where(
      and(
        eq(documentSeedIdentities.workspaceId, workspaceId),
        eq(documentSeedIdentities.documentId, documentId),
      ),
    )
    .get();
  if (!identity) return false;
  const current = computeDocumentSeedFingerprintSync(ctx, workspaceId, documentId);
  return (
    current.contentSha256 === identity.originalContentSha256 &&
    current.outlineSha256 === identity.originalOutlineSha256
  );
}
