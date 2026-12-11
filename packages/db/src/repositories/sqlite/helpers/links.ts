import type { Database } from "bun:sqlite";
import { and, eq } from "drizzle-orm";
import {
  createId,
  extractWikilinks,
  ID_PREFIXES,
  type EntityLinkRelationKind,
  type EntityType,
  type ExtractedWikilink,
} from "@inkade/core";
import type { InkadeSqliteDb } from "../../../client.ts";
import { entityLinks } from "../../../schema/sqlite.ts";
import { nowIso } from "./common.ts";

interface ResolvedDocTarget {
  readonly id: string;
  readonly spaceId: string;
}

function resolveTargetDocSync(
  sqlite: Database,
  workspaceId: string,
  srcSpaceId: string,
  targetSlugOrTitle: string,
  allowCrossSpace: boolean,
): ResolvedDocTarget | null {
  const normalized = targetSlugOrTitle.trim().toLowerCase();
  if (!normalized) return null;

  const sameSpaceSlug = sqlite
    .query<{ id: string; space_id: string }, [string, string, string]>(
      `SELECT id, space_id FROM documents
       WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL AND lower(slug) = ?
       ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(workspaceId, srcSpaceId, normalized);
  if (sameSpaceSlug) return { id: sameSpaceSlug.id, spaceId: sameSpaceSlug.space_id };

  const sameSpaceTitle = sqlite
    .query<{ id: string; space_id: string }, [string, string, string]>(
      `SELECT id, space_id FROM documents
       WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL AND lower(title) = ?
       ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(workspaceId, srcSpaceId, normalized);
  if (sameSpaceTitle) return { id: sameSpaceTitle.id, spaceId: sameSpaceTitle.space_id };

  if (!allowCrossSpace) return null;

  const workspaceSlug = sqlite
    .query<{ id: string; space_id: string }, [string, string]>(
      `SELECT id, space_id FROM documents
       WHERE workspace_id = ? AND trashed_at IS NULL AND lower(slug) = ?
       ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(workspaceId, normalized);
  if (workspaceSlug) return { id: workspaceSlug.id, spaceId: workspaceSlug.space_id };

  const workspaceTitle = sqlite
    .query<{ id: string; space_id: string }, [string, string]>(
      `SELECT id, space_id FROM documents
       WHERE workspace_id = ? AND trashed_at IS NULL AND lower(title) = ?
       ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(workspaceId, normalized);
  return workspaceTitle ? { id: workspaceTitle.id, spaceId: workspaceTitle.space_id } : null;
}

export interface ReplaceOutgoingEntityLinksParams {
  readonly workspaceId: string;
  readonly srcType: EntityType;
  readonly srcId: string;
  readonly srcSpaceId: string;
  readonly relationKind?: EntityLinkRelationKind | undefined;
  readonly extracted: readonly ExtractedWikilink[];
  readonly allowCrossSpace?: boolean | undefined;
}

export function replaceOutgoingEntityLinksSync(
  sqlite: Database,
  db: InkadeSqliteDb,
  params: ReplaceOutgoingEntityLinksParams,
): void {
  const relationKind: EntityLinkRelationKind = params.relationKind ?? "wikilink";
  db.delete(entityLinks)
    .where(
      and(
        eq(entityLinks.workspaceId, params.workspaceId),
        eq(entityLinks.srcType, params.srcType),
        eq(entityLinks.srcId, params.srcId),
        eq(entityLinks.relationKind, relationKind),
      ),
    )
    .run();

  if (params.extracted.length === 0) return;

  const ts = nowIso();
  const allowCrossSpace = params.allowCrossSpace ?? false;
  const rows = params.extracted.map((link) => {
    const resolved = resolveTargetDocSync(
      sqlite,
      params.workspaceId,
      params.srcSpaceId,
      link.targetSlugOrTitle,
      allowCrossSpace,
    );
    return {
      id: createId(ID_PREFIXES.link),
      workspaceId: params.workspaceId,
      srcType: params.srcType,
      srcId: params.srcId,
      srcSpaceId: params.srcSpaceId,
      dstType: "document" as const,
      dstId: resolved?.id ?? null,
      dstSpaceId: resolved?.spaceId ?? null,
      dstUnresolvedKey: link.targetSlugOrTitle,
      relationKind,
      anchorJson: JSON.stringify({
        anchorText: link.anchorText,
        contextSnippet: link.contextSnippet,
      }),
      reanchorStatus: "anchored" as const,
      version: 1,
      createdAt: ts,
      updatedAt: ts,
    };
  });
  db.insert(entityLinks).values(rows).run();
}

export function syncOutgoingEntityLinksSync(
  sqlite: Database,
  db: InkadeSqliteDb,
  params: Omit<ReplaceOutgoingEntityLinksParams, "extracted"> & { readonly markdown: string },
): void {
  replaceOutgoingEntityLinksSync(sqlite, db, {
    ...params,
    extracted: extractWikilinks(params.markdown),
  });
}

export interface ReResolvedEntityLinkRow {
  readonly id: string;
  readonly srcType: EntityType;
  readonly srcId: string;
  readonly srcSpaceId: string;
  readonly version: number;
}

/**
 * Re-resolves unresolved outgoing links exclusively within the same Space (`src_space_id = targetDoc.spaceId`)
 * so creating or renaming a document in another Space cannot leak its existence cross-Space.
 */
export function resolveSameSpacePendingLinksSync(
  sqlite: Database,
  workspaceId: string,
  targetDoc: {
    readonly id: string;
    readonly spaceId: string;
    readonly slug: string;
    readonly title: string;
  },
): ReResolvedEntityLinkRow[] {
  const normalizedSlug = targetDoc.slug.trim().toLowerCase();
  const normalizedTitle = targetDoc.title.trim().toLowerCase();
  if (!normalizedSlug && !normalizedTitle) return [];

  const ts = nowIso();
  if (normalizedSlug && normalizedTitle) {
    return sqlite
      .query<
        { id: string; src_type: EntityType; src_id: string; src_space_id: string; version: number },
        [string, string, string, string, string, string, string]
      >(
        `UPDATE entity_links
         SET dst_id = ?, dst_space_id = ?, version = version + 1, updated_at = ?
         WHERE workspace_id = ?
           AND src_space_id = ?
           AND dst_type = 'document'
           AND dst_id IS NULL
           AND (lower(dst_unresolved_key) = ? OR lower(dst_unresolved_key) = ?)
         RETURNING id, src_type, src_id, src_space_id, version`,
      )
      .all(
        targetDoc.id,
        targetDoc.spaceId,
        ts,
        workspaceId,
        targetDoc.spaceId,
        normalizedSlug,
        normalizedTitle,
      )
      .map((row) => ({
        id: row.id,
        srcType: row.src_type,
        srcId: row.src_id,
        srcSpaceId: row.src_space_id,
        version: row.version,
      }));
  }

  return sqlite
    .query<
      { id: string; src_type: EntityType; src_id: string; src_space_id: string; version: number },
      [string, string, string, string, string, string]
    >(
      `UPDATE entity_links
       SET dst_id = ?, dst_space_id = ?, version = version + 1, updated_at = ?
       WHERE workspace_id = ?
         AND src_space_id = ?
         AND dst_type = 'document'
         AND dst_id IS NULL
         AND lower(dst_unresolved_key) = ?
       RETURNING id, src_type, src_id, src_space_id, version`,
    )
    .all(
      targetDoc.id,
      targetDoc.spaceId,
      ts,
      workspaceId,
      targetDoc.spaceId,
      normalizedSlug || normalizedTitle,
    )
    .map((row) => ({
      id: row.id,
      srcType: row.src_type,
      srcId: row.src_id,
      srcSpaceId: row.src_space_id,
      version: row.version,
    }));
}
