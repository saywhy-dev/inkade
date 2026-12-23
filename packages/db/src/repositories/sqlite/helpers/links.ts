import type { Database } from "bun:sqlite";
import { and, asc, eq, inArray } from "drizzle-orm";
import {
  extractWikilinks,
  ID_PREFIXES,
  normalizeDocumentSlug,
  sha256Hex,
  type EntityLinkRelationKind,
  type OpenEntityType,
  type ExtractedWikilink,
  CORE_ENTITY_TYPES,
  ENTITY_LINK_REANCHOR_STATUSES,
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
  const normalizedSlug = (normalizeDocumentSlug(targetSlugOrTitle) ?? normalized).toLowerCase();

  const sameSpaceSlug = sqlite
    .query<{ id: string; space_id: string }, [string, string, string]>(
      `SELECT id, space_id FROM documents
       WHERE workspace_id = ? AND space_id = ? AND trashed_at IS NULL AND lower(slug) = ?
       ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(workspaceId, srcSpaceId, normalizedSlug);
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
    .get(workspaceId, normalizedSlug);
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
  readonly srcType: OpenEntityType;
  readonly srcId: string;
  readonly srcSpaceId: string;
  readonly relationKind?: EntityLinkRelationKind | undefined;
  readonly extracted: readonly ExtractedWikilink[];
  readonly allowCrossSpace?: boolean | undefined;
}

/**
 * Derives a workspace-independent link ID from the semantic slot identity only.
 * The workspace ID is deliberately absent so migrations produce identical IDs on both sides.
 */
function deriveOutgoingEntityLinkId(
  srcType: OpenEntityType,
  srcId: string,
  relationKind: EntityLinkRelationKind,
  normalizedTargetKey: string,
  anchorJson: string,
  occurrenceIndex: number,
): string {
  const digest = sha256Hex(
    `${srcType}\0${srcId}\0${relationKind}\0${normalizedTargetKey}\0${anchorJson}\0${occurrenceIndex}`,
  ).slice(0, 20);
  return `${ID_PREFIXES.link}_w_${digest}`;
}

type ExistingLinkRow = typeof entityLinks.$inferSelect;

interface PreparedOutgoingLink {
  readonly dstId: string | null;
  readonly dstSpaceId: string | null;
  readonly dstUnresolvedKey: string;
  readonly normalizedTarget: string;
  readonly anchorJson: string;
  readonly occurrenceIndex: number;
}

function sameOutgoingTarget(existing: ExistingLinkRow, prepared: PreparedOutgoingLink): boolean {
  return (
    existing.dstUnresolvedKey?.trim().toLowerCase() === prepared.normalizedTarget ||
    (existing.dstUnresolvedKey == null && prepared.dstId !== null && existing.dstId === prepared.dstId)
  );
}

function findPreferredExistingIndex(
  prepared: PreparedOutgoingLink,
  existing: readonly ExistingLinkRow[],
  idsByIdx: ReadonlyMap<string, number>,
  claimed: readonly boolean[],
  relationKind: EntityLinkRelationKind,
  srcType: OpenEntityType,
  srcId: string,
  requiresExactAnchor: boolean,
): number | null {
  const derivedId = deriveOutgoingEntityLinkId(
    srcType,
    srcId,
    relationKind,
    prepared.normalizedTarget,
    prepared.anchorJson,
    prepared.occurrenceIndex,
  );
  const idx = idsByIdx.get(derivedId);
  if (idx === undefined || claimed[idx]) return null;
  const candidate = existing[idx];
  if (!candidate || !sameOutgoingTarget(candidate, prepared)) {
    return null;
  }
  return !requiresExactAnchor || (candidate.anchorJson ?? "") === prepared.anchorJson
    ? idx
    : null;
}

export function replaceOutgoingEntityLinksSync(
  sqlite: Database,
  db: InkadeSqliteDb,
  params: ReplaceOutgoingEntityLinksParams,
): void {
  const relationKind: EntityLinkRelationKind = params.relationKind ?? "wikilink";
  const existing = db
    .select()
    .from(entityLinks)
    .where(
      and(
        eq(entityLinks.workspaceId, params.workspaceId),
        eq(entityLinks.srcType, params.srcType),
        eq(entityLinks.srcId, params.srcId),
        eq(entityLinks.relationKind, relationKind),
      ),
    )
    .orderBy(asc(entityLinks.createdAt), asc(entityLinks.id))
    .all();

  if (params.extracted.length === 0) {
    if (existing.length > 0) {
      db.delete(entityLinks)
        .where(and(eq(entityLinks.workspaceId, params.workspaceId), inArray(entityLinks.id, existing.map((row) => row.id))))
        .run();
    }
    return;
  }

  const ts = nowIso();
  const allowCrossSpace = params.allowCrossSpace ?? false;
  const occurrenceCounts = new Map<string, number>();
  const prepared: PreparedOutgoingLink[] = params.extracted.map((link) => {
    const normalizedTarget = link.targetSlugOrTitle.trim().toLowerCase();
    const resolved = resolveTargetDocSync(
      sqlite,
      params.workspaceId,
      params.srcSpaceId,
      link.targetSlugOrTitle,
      allowCrossSpace,
    );
    const anchorJson = JSON.stringify({
      anchorText: link.anchorText,
      contextSnippet: link.contextSnippet,
    });
    const occurrenceKey = `${normalizedTarget}\0${anchorJson}`;
    const occurrenceIndex = occurrenceCounts.get(occurrenceKey) ?? 0;
    occurrenceCounts.set(occurrenceKey, occurrenceIndex + 1);
    return {
      dstId: resolved?.id ?? null,
      dstSpaceId: resolved?.spaceId ?? null,
      dstUnresolvedKey: link.targetSlugOrTitle,
      normalizedTarget,
      anchorJson,
      occurrenceIndex,
    };
  });

  const idsByIdx = new Map(existing.map((row, idx) => [row.id, idx] as const));
  const claimed = existing.map(() => false);
  const matchedExistingIdx: Array<number | null> = prepared.map(() => null);
  const preferredArgs = [existing, idsByIdx, claimed, relationKind, params.srcType, params.srcId] as const;

  // Pass 1: exact target + anchor match, preferring the derived slot ID when still present.
  for (let i = 0; i < prepared.length; i += 1) {
    const preparedLink = prepared[i];
    if (!preparedLink) continue;
    let match = findPreferredExistingIndex(preparedLink, ...preferredArgs, true);
    if (match === null) {
      match = existing.findIndex(
        (row, idx) => !claimed[idx] && sameOutgoingTarget(row, preparedLink) && (row.anchorJson ?? "") === preparedLink.anchorJson,
      );
      if (match < 0) match = null;
    }
    if (match !== null) {
      matchedExistingIdx[i] = match;
      claimed[match] = true;
    }
  }

  // Pass 2: same target with a changed anchor keeps the slot's existing ID.
  for (let i = 0; i < prepared.length; i += 1) {
    if (matchedExistingIdx[i] !== null) continue;
    const preparedLink = prepared[i];
    if (!preparedLink) continue;
    let match = findPreferredExistingIndex(preparedLink, ...preferredArgs, false);
    if (match === null) {
      match = existing.findIndex((row, idx) => !claimed[idx] && sameOutgoingTarget(row, preparedLink));
      if (match < 0) match = null;
    }
    if (match !== null) {
      matchedExistingIdx[i] = match;
      claimed[match] = true;
    }
  }

  for (let i = 0; i < prepared.length; i += 1) {
    const idx = matchedExistingIdx[i];
    if (idx === null || idx === undefined) continue;
    const row = existing[idx];
    const preparedLink = prepared[i];
    if (!row || !preparedLink) continue;
    if (
      row.srcSpaceId !== params.srcSpaceId ||
      row.dstId !== preparedLink.dstId ||
      row.dstSpaceId !== preparedLink.dstSpaceId ||
      row.dstUnresolvedKey !== preparedLink.dstUnresolvedKey ||
      row.anchorJson !== preparedLink.anchorJson
    ) {
      db.update(entityLinks)
        .set({
          srcSpaceId: params.srcSpaceId,
          dstId: preparedLink.dstId,
          dstSpaceId: preparedLink.dstSpaceId,
          dstUnresolvedKey: preparedLink.dstUnresolvedKey,
          anchorJson: preparedLink.anchorJson,
          version: row.version + 1,
          updatedAt: ts,
        })
        .where(and(eq(entityLinks.workspaceId, params.workspaceId), eq(entityLinks.id, row.id)))
        .run();
    }
  }

  const staleIds = existing.filter((_, idx) => !claimed[idx]).map((row) => row.id);
  if (staleIds.length > 0) {
    db.delete(entityLinks)
      .where(and(eq(entityLinks.workspaceId, params.workspaceId), inArray(entityLinks.id, staleIds)))
      .run();
  }

  const hasLinkIdStmt = sqlite.query<{ ok: number }, [string]>(
    "SELECT 1 AS ok FROM entity_links WHERE id = ? LIMIT 1",
  );
  const pendingIds = new Set<string>();
  const insertRows: Array<typeof entityLinks.$inferInsert> = [];
  for (let i = 0; i < prepared.length; i += 1) {
    if (matchedExistingIdx[i] !== null) continue;
    const preparedLink = prepared[i];
    if (!preparedLink) continue;
    let occurrenceIndex = preparedLink.occurrenceIndex;
    let id = deriveOutgoingEntityLinkId(
      params.srcType,
      params.srcId,
      relationKind,
      preparedLink.normalizedTarget,
      preparedLink.anchorJson,
      occurrenceIndex,
    );
    while (pendingIds.has(id) || Boolean(hasLinkIdStmt.get(id))) {
      occurrenceIndex += 1;
      id = deriveOutgoingEntityLinkId(
        params.srcType,
        params.srcId,
        relationKind,
        preparedLink.normalizedTarget,
        preparedLink.anchorJson,
        occurrenceIndex,
      );
    }
    pendingIds.add(id);
    insertRows.push({
      id,
      workspaceId: params.workspaceId,
      srcType: params.srcType,
      srcId: params.srcId,
      srcSpaceId: params.srcSpaceId,
      dstType: CORE_ENTITY_TYPES.byKey.Document,
      dstId: preparedLink.dstId,
      dstSpaceId: preparedLink.dstSpaceId,
      dstUnresolvedKey: preparedLink.dstUnresolvedKey,
      relationKind,
      anchorJson: preparedLink.anchorJson,
      reanchorStatus: ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored,
      version: 1,
      createdAt: ts,
      updatedAt: ts,
    });
  }
  if (insertRows.length > 0) db.insert(entityLinks).values(insertRows).run();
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
  readonly srcType: OpenEntityType;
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
  const rawSlugLower = targetDoc.slug.trim().toLowerCase();
  const normalizedSlug = (normalizeDocumentSlug(targetDoc.slug) ?? rawSlugLower).toLowerCase();
  const normalizedTitle = targetDoc.title.trim().toLowerCase();
  if (!normalizedSlug && !normalizedTitle) return [];

  const ts = nowIso();
  if (normalizedSlug && normalizedTitle) {
    return sqlite
      .query<
        { id: string; src_type: OpenEntityType; src_id: string; src_space_id: string; version: number },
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
      { id: string; src_type: OpenEntityType; src_id: string; src_space_id: string; version: number },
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
