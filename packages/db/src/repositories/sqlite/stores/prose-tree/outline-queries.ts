import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  type DocumentId,
  type OutlineNode,
} from "@inkade/core";
import { documents, outlineNodes } from "../../../../schema/sqlite.ts";
import type {
  ListOutlineNodesOptions,
  SearchOutlineNodesOptions,
  WorkspaceMirrorNodePair,
  WorkspaceOutlineNodeMatch,
} from "./types.ts";
import { chunkIdsForInArray, toSqlLikePattern, type SqliteRepoContext } from "../../helpers/index.ts";
import { mapOutlineNodeRow } from "../../mappers/documents.ts";
import { buildEntityScopeConditions } from "../../scope-pushdown.ts";

function toWorkspaceMatch(row: {
  readonly node: typeof outlineNodes.$inferSelect;
  readonly documentId: string;
  readonly documentTitle: string;
  readonly spaceId: string;
  readonly documentKind: WorkspaceOutlineNodeMatch["documentKind"];
}): WorkspaceOutlineNodeMatch {
  return {
    node: mapOutlineNodeRow(row.node),
    documentId: asDocumentId(row.documentId),
    documentTitle: row.documentTitle,
    spaceId: asSpaceId(row.spaceId),
    documentKind: row.documentKind,
  };
}

export function listOutlineNodesSync(
  ctx: SqliteRepoContext,
  documentId: string,
  options?: ListOutlineNodesOptions,
): readonly OutlineNode[] {
  const conds = [eq(outlineNodes.documentId, documentId)];
  if (!options?.includeDeleted) conds.push(isNull(outlineNodes.deletedAt));
  const rows = ctx.db
    .select()
    .from(outlineNodes)
    .where(and(...conds))
    .orderBy(asc(outlineNodes.orderKey), asc(outlineNodes.id))
    .all();
  if (rows.length === 0) return [];

  const targetIds = new Set<string>();
  for (const row of rows) {
    targetIds.add(row.id);
    if (row.mirrorOfNodeId) targetIds.add(row.mirrorOfNodeId);
  }

  const mirrorCountByCanonicalId = new Map<string, number>();
  for (const chunk of chunkIdsForInArray([...targetIds])) {
    const counts = ctx.db
      .select({ targetId: outlineNodes.mirrorOfNodeId, cnt: sql<number>`count(*)` })
      .from(outlineNodes)
      .innerJoin(documents, eq(documents.id, outlineNodes.documentId))
      .where(and(isNull(outlineNodes.deletedAt), isNull(documents.trashedAt), inArray(outlineNodes.mirrorOfNodeId, chunk)))
      .groupBy(outlineNodes.mirrorOfNodeId)
      .all();
    for (const entry of counts) {
      if (entry.targetId) mirrorCountByCanonicalId.set(entry.targetId, Number(entry.cnt));
    }
  }

  return rows.map((row) => {
    const mapped = mapOutlineNodeRow(row);
    const canonicalId = row.mirrorOfNodeId ?? row.id;
    const mirrorCount = mirrorCountByCanonicalId.get(canonicalId) ?? 0;
    return mirrorCount > 0 ? { ...mapped, mirrorCount } : mapped;
  });
}

export function findOutlineNodeByIdInWorkspaceSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  nodeId: string,
): WorkspaceOutlineNodeMatch | null {
  const row = ctx.db
    .select({
      node: outlineNodes,
      documentId: documents.id,
      documentTitle: documents.title,
      spaceId: documents.spaceId,
      documentKind: documents.kind,
    })
    .from(outlineNodes)
    .innerJoin(documents, eq(outlineNodes.documentId, documents.id))
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        isNull(documents.trashedAt),
        eq(outlineNodes.id, nodeId),
        isNull(outlineNodes.deletedAt),
      ),
    )
    .get();
  return row ? toWorkspaceMatch(row) : null;
}

export function listMirrorNodesOfSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceNodeId: string,
): readonly WorkspaceOutlineNodeMatch[] {
  const rows = ctx.db
    .select({
      node: outlineNodes,
      documentId: documents.id,
      documentTitle: documents.title,
      spaceId: documents.spaceId,
      documentKind: documents.kind,
    })
    .from(outlineNodes)
    .innerJoin(documents, eq(outlineNodes.documentId, documents.id))
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        isNull(documents.trashedAt),
        eq(outlineNodes.mirrorOfNodeId, sourceNodeId),
        isNull(outlineNodes.deletedAt),
      ),
    )
    .all();
  return rows.map(toWorkspaceMatch);
}

export function searchOutlineNodesSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  query: string,
  options?: SearchOutlineNodesOptions,
): readonly WorkspaceOutlineNodeMatch[] {
  const conds = buildEntityScopeConditions(
    workspaceId,
    ["document", "outline_node"],
    {
      spaceIds: options?.spaceIds,
      entitySubtypes: options?.entitySubtypes,
      allowedEntityTypes: options?.allowedEntityTypes,
      tagAllowlist: options?.tagAllowlist,
      includeSystem: options?.includeSystem,
      allowedTrustTiers: options?.allowedTrustTiers,
    },
    {
      workspaceCol: documents.workspaceId,
      spaceIdCol: documents.spaceId,
      entityIdCol: documents.id,
      entitySubtypeCol: documents.kind,
      trashedAtCol: documents.trashedAt,
      visibilityCol: documents.visibility,
      trustTierCol: documents.trustTier,
      extraConditions: [isNull(outlineNodes.deletedAt)],
    },
  );
  if (!conds) return [];

  const limit = Math.min(Math.max(options?.limit ?? 20, 1), 100);
  const cleanQ = query.trim().toLowerCase();
  if (cleanQ) {
    const pattern = toSqlLikePattern(query.trim());
    conds.push(
      sql`(${outlineNodes.contentText} LIKE ${pattern} ESCAPE '\\' OR ${outlineNodes.contentMarkdown} LIKE ${pattern} ESCAPE '\\' OR ${documents.title} LIKE ${pattern} ESCAPE '\\' OR ${outlineNodes.id} LIKE ${pattern} ESCAPE '\\')`,
    );
  }

  const rows = ctx.db
    .select({
      node: outlineNodes,
      documentId: documents.id,
      documentTitle: documents.title,
      spaceId: documents.spaceId,
      documentKind: documents.kind,
    })
    .from(outlineNodes)
    .innerJoin(documents, eq(outlineNodes.documentId, documents.id))
    .where(and(...conds))
    .limit(limit)
    .all();

  const matches: WorkspaceOutlineNodeMatch[] = [];
  for (const row of rows) {
    if (
      cleanQ &&
      !row.node.contentText.toLowerCase().includes(cleanQ) &&
      !row.node.contentMarkdown.toLowerCase().includes(cleanQ) &&
      !row.documentTitle.toLowerCase().includes(cleanQ) &&
      !row.node.id.toLowerCase().includes(cleanQ)
    ) {
      continue;
    }
    matches.push(toWorkspaceMatch(row));
    if (matches.length >= limit) break;
  }
  return matches;
}

export function listWorkspaceMirrorNodePairsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
): readonly WorkspaceMirrorNodePair[] {
  const mirrorRows = ctx.db
    .select({
      mirrorDocumentId: outlineNodes.documentId,
      mirrorOfNodeId: outlineNodes.mirrorOfNodeId,
    })
    .from(outlineNodes)
    .innerJoin(documents, eq(outlineNodes.documentId, documents.id))
    .where(
      and(
        eq(documents.workspaceId, workspaceId),
        isNull(documents.trashedAt),
        isNull(outlineNodes.deletedAt),
        isNotNull(outlineNodes.mirrorOfNodeId),
      ),
    )
    .all();
  if (mirrorRows.length === 0) return [];

  const targetNodeIds = [
    ...new Set(
      mirrorRows
        .map((r) => r.mirrorOfNodeId)
        .filter((id): id is string => typeof id === "string" && id.length > 0),
    ),
  ];
  if (targetNodeIds.length === 0) return [];

  const targetRows = chunkIdsForInArray(targetNodeIds).flatMap((chunk) =>
    ctx.db
      .select({ nodeId: outlineNodes.id, documentId: outlineNodes.documentId })
      .from(outlineNodes)
      .innerJoin(documents, eq(outlineNodes.documentId, documents.id))
      .where(
        and(
          eq(documents.workspaceId, workspaceId),
          isNull(documents.trashedAt),
          isNull(outlineNodes.deletedAt),
          inArray(outlineNodes.id, chunk),
        ),
      )
      .all(),
  );

  const docByNodeId = new Map(targetRows.map((row) => [row.nodeId, row.documentId]));
  const seen = new Set<string>();
  const pairs: WorkspaceMirrorNodePair[] = [];
  for (const row of mirrorRows) {
    if (!row.mirrorOfNodeId) continue;
    const targetDocId = docByNodeId.get(row.mirrorOfNodeId);
    if (!targetDocId || targetDocId === row.mirrorDocumentId) continue;
    const key = `${row.mirrorDocumentId}|${targetDocId}|${row.mirrorOfNodeId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pairs.push({
      mirrorDocumentId: asDocumentId(row.mirrorDocumentId),
      targetDocumentId: asDocumentId(targetDocId),
      mirrorOfNodeId: asOutlineNodeId(row.mirrorOfNodeId),
    });
  }
  return pairs;
}

export function findDocumentIdByNodeIdSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  nodeId: string,
): DocumentId | null {
  const node = ctx.db
    .select({ documentId: outlineNodes.documentId })
    .from(outlineNodes)
    .where(eq(outlineNodes.id, nodeId))
    .get();
  if (!node) return null;
  const doc = ctx.db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, node.documentId)))
    .get();
  return doc ? asDocumentId(doc.id) : null;
}
