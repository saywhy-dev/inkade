import { and, eq, inArray } from "drizzle-orm";
import {
  asDocumentId,
  asEntityChunkId,
  asSpaceId,
  asWorkspaceId,
  createId,
  ID_PREFIXES,
  type ChunkEmbeddingRecord,
  type ContentTrustTier,
  type DocumentId,
  type DocumentKind,
  type EntityChunkDraft,
  type EntityChunkId,
  type EntityChunkRecord,
  type EntityRef,
  type OpenEntityType,
  type SpaceId,
  type WorkspaceId,
} from "@inkade/core";
import { entityChunks } from "../../../../schema/sqlite.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/index.ts";
import {
  decodeFloat32TypedVector,
  decodeFloat32Vector,
  encodeFloat32Vector,
  mapEntityChunkRow,
} from "../../mappers/entities.ts";
import { buildSqlEntityScopePushdown } from "../../scope-pushdown.ts";
import type {
  EntityChunkVectorRow,
  ListDocumentIdsMissingChunksOrEmbeddingsOptions,
  ListEntityChunksOptions,
  ListEntityChunkVectorsFilter,
} from "../search-rag.store.ts";

export interface EntityChunkVectorTypedRow {
  readonly chunkId: EntityChunkId;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly spaceId: SpaceId;
  readonly kind: DocumentKind | null;
  readonly trustTier: ContentTrustTier;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly updatedAt: string;
  readonly vector: Float32Array;
}

export interface ListEntityChunkVectorsTypedFilter extends ListEntityChunkVectorsFilter {
  readonly kind?: DocumentKind | undefined;
  readonly dimensions?: number | undefined;
}

export interface AuthorizedVectorEntityKeysResult {
  readonly entityKeys: readonly string[];
  readonly dimensions: number | null;
}

export interface CountEntityChunkVectorsFilter {
  readonly modelKey: string;
  readonly dimensions: number;
  readonly includeSystem?: boolean | undefined;
}

interface RawChunkVectorRow {
  readonly chunkId: string;
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly scopeRootType: OpenEntityType;
  readonly scopeRootId: string;
  readonly spaceId: string;
  readonly trustTier: ContentTrustTier;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly vectorBlob: Uint8Array;
}

interface RawChunkVectorTypedRow extends RawChunkVectorRow {
  readonly kind: DocumentKind | null;
  readonly updatedAt: string;
}

interface RawAuthorizedVectorEntityRow {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
  readonly dimensions: number;
}

interface RawMissingDocumentIdRow {
  readonly documentId: string;
}

interface RawChunkEmbeddingRow {
  readonly chunkId: string;
  readonly workspaceId: string;
  readonly modelKey: string;
  readonly dimensions: number;
  readonly vectorBlob: Uint8Array;
  readonly updatedAt: string;
}

const CHUNK_DOC_VISIBILITY_JOINS = `LEFT JOIN outline_nodes ec_on ON ec.entity_type = 'outline_node' AND ec_on.id = ec.entity_id LEFT JOIN documents d ON d.id = CASE WHEN ec.entity_type = 'document' THEN ec.entity_id WHEN ec.scope_root_type = 'document' THEN ec.scope_root_id WHEN ec.entity_type = 'outline_node' THEN ec_on.document_id ELSE NULL END`;

function appendChunkVisibilityAndIds(whereClauses: string[], params: Array<string | number>, includeSystem: boolean | undefined, entityIds: readonly string[] | undefined): void {
  if (!includeSystem) {
    whereClauses.push(
      "(d.id IS NULL OR d.visibility = 'user')",
      "(NOT (ec.entity_type >= 'custom:' AND ec.entity_type < 'custom;') OR er.visibility = 'user')",
      "(NOT (ec.entity_type >= 'custom:' AND ec.entity_type < 'custom;') OR er.trashed_at IS NULL)",
    );
  }
  if (entityIds && entityIds.length > 0) {
    whereClauses.push(`ec.entity_id IN (${entityIds.map(() => "?").join(", ")})`);
    params.push(...entityIds);
  }
}

function hasChunkMetadataDiff(
  prev: typeof entityChunks.$inferSelect,
  draft: EntityChunkDraft,
  spaceId: SpaceId,
  trashedAt: string | null,
): boolean {
  return (
    prev.spaceId !== spaceId ||
    prev.scopeRootType !== draft.scopeRootType ||
    prev.scopeRootId !== draft.scopeRootId ||
    prev.headingPath !== (draft.headingPath ?? null) ||
    prev.snippet !== draft.snippet ||
    prev.tokenCount !== draft.tokenCount ||
    prev.trustTier !== draft.trustTier ||
    prev.trashedAt !== trashedAt
  );
}

function buildVectorFilterClause(
  workspaceId: WorkspaceId,
  filter: ListEntityChunkVectorsTypedFilter,
): { readonly whereClauses: string[]; readonly params: Array<string | number> } | null {
  if (filter.entityIds !== undefined && filter.entityIds.length === 0) return null;
  const whereClauses: string[] = [
    "ce.workspace_id = ?",
    "ec.workspace_id = ?",
    "ec.trashed_at IS NULL",
    "er.trashed_at IS NULL",
    "(d.id IS NULL OR d.trashed_at IS NULL)",
  ];
  const params: Array<string | number> = [workspaceId, workspaceId];
  if (filter.modelKey) {
    whereClauses.push("ce.model_key = ?");
    params.push(filter.modelKey);
  }
  if (filter.dimensions !== undefined) {
    whereClauses.push("ce.dimensions = ?");
    params.push(Math.max(1, Math.floor(filter.dimensions)));
  }
  appendChunkVisibilityAndIds(whereClauses, params, filter.includeSystem, filter.entityIds);
  if (filter.kind) {
    whereClauses.push("d.kind = ?");
    params.push(filter.kind);
  }
  if (filter.projectId) {
    whereClauses.push(
      `(ec.scope_root_type = 'project' AND ec.scope_root_id = ?
        OR (ec.entity_type = 'project' AND ec.entity_id = ?)
        OR EXISTS (SELECT 1 FROM tasks t WHERE ec.entity_type = 'task' AND t.id = ec.entity_id AND t.project_id = ?)
        OR EXISTS (SELECT 1 FROM search_index si WHERE si.entity_type = ec.entity_type AND si.entity_id = ec.entity_id AND si.project_id = ?))`,
    );
    params.push(filter.projectId, filter.projectId, filter.projectId, filter.projectId);
  }

  const entityTypes = filter.entityTypes && filter.entityTypes.length > 0 ? filter.entityTypes : (["*"] as const);
  const scopeOk = buildSqlEntityScopePushdown(
    whereClauses,
    params,
    entityTypes,
    {
      spaceIds: filter.spaceIds,
      allowedEntityTypes: filter.allowedEntityTypes,
      allowedTrustTiers: filter.allowedTrustTiers,
      tagAllowlist: filter.tagAllowlist,
      tag: filter.tag,
    },
    {
      workspaceIdExpr: "ec.workspace_id",
      entityIdExpr: "ec.entity_id",
      spaceIdCol: "ec.space_id",
      entityTypeCol: "ec.entity_type",
      trustTierCol: "ec.trust_tier",
    },
  );
  if (!scopeOk) return null;
  return { whereClauses, params };
}

function appendVectorKeysetPaging(
  whereClauses: string[],
  params: Array<string | number>,
  filter: ListEntityChunkVectorsFilter,
): { readonly orderSql: string; readonly limitSql: string } {
  const isPaged = filter.limit !== undefined || filter.afterChunkId !== undefined;
  if (filter.afterChunkId) {
    whereClauses.push("ce.chunk_id > ?");
    params.push(filter.afterChunkId);
  }
  const orderSql = isPaged ? "ORDER BY ce.chunk_id ASC" : "";
  let limitSql = "";
  if (filter.limit !== undefined) {
    limitSql = "LIMIT ?";
    params.push(Math.max(1, Math.min(Math.floor(filter.limit), 2_000)));
  }
  return { orderSql, limitSql };
}

export function createRagIndexOps(ctx: SqliteRepoContext) {
  return {

  replaceEntityChunks(
    workspaceId: WorkspaceId,
    spaceId: SpaceId,
    target: EntityRef,
    chunks: readonly EntityChunkDraft[],
    options?: { readonly trashedAt?: string | null | undefined },
  ): Promise<readonly EntityChunkRecord[]> {
    return ctx.tx.runAtomic(() => {
      const trashedAt = options?.trashedAt ?? null;
      const existing = ctx.db
        .select()
        .from(entityChunks)
        .where(
          and(
            eq(entityChunks.workspaceId, workspaceId),
            eq(entityChunks.entityType, target.entityType),
            eq(entityChunks.entityId, target.entityId),
          ),
        )
        .orderBy(entityChunks.chunkIndex)
        .all();

      const existingByIdx = new Map(existing.map((r) => [r.chunkIndex, r]));
      const unchanged =
        existing.length === chunks.length &&
        chunks.every((d, i) => {
          const cur = existing[i];
          return cur && cur.chunkIndex === d.chunkIndex && cur.contentHash === d.contentHash && !hasChunkMetadataDiff(cur, d, spaceId, trashedAt);
        });
      if (unchanged) return existing.map(mapEntityChunkRow);

      const dropOverflowIds = existing.filter((r) => r.chunkIndex >= chunks.length).map((r) => r.id);
      if (dropOverflowIds.length > 0) ctx.db.delete(entityChunks).where(inArray(entityChunks.id, dropOverflowIds)).run();

      const ts = nowIso();
      const keptIds = new Set<string>();
      const results: EntityChunkRecord[] = [];
      const insertChunkStmt = ctx.sqlite.prepare(
        `INSERT INTO entity_chunks (
           id, workspace_id, space_id, scope_root_type, scope_root_id,
           entity_type, entity_id, chunk_index, heading_path, token_count,
           snippet, content_text, content_hash, trust_tier, trashed_at, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      );
      const updateChunkStmt = ctx.sqlite.prepare(
        `UPDATE entity_chunks
         SET space_id = ?, scope_root_type = ?, scope_root_id = ?, heading_path = ?,
             token_count = ?, snippet = ?, trust_tier = ?, trashed_at = ?, updated_at = ?
         WHERE id = ?`,
      );
      const deleteChunkStmt = ctx.sqlite.prepare("DELETE FROM entity_chunks WHERE id = ?");

      try {
        for (const draft of chunks) {
          const prev = existingByIdx.get(draft.chunkIndex);
          if (prev && prev.contentHash === draft.contentHash) {
            const headingPath = draft.headingPath ?? null;
            const changed = hasChunkMetadataDiff(prev, draft, spaceId, trashedAt);
            if (changed) {
              updateChunkStmt.run(
                spaceId,
                draft.scopeRootType,
                draft.scopeRootId,
                headingPath,
                draft.tokenCount,
                draft.snippet,
                draft.trustTier,
                trashedAt,
                ts,
                prev.id,
              );
            }
            const row: typeof entityChunks.$inferSelect = changed
              ? {
                  ...prev,
                  spaceId,
                  scopeRootType: draft.scopeRootType,
                  scopeRootId: draft.scopeRootId,
                  headingPath,
                  tokenCount: draft.tokenCount,
                  snippet: draft.snippet,
                  trustTier: draft.trustTier,
                  trashedAt,
                  updatedAt: ts,
                }
              : prev;
            keptIds.add(prev.id);
            results.push(mapEntityChunkRow(row));
            continue;
          }

          if (prev) deleteChunkStmt.run(prev.id);
          const headingPath = draft.headingPath ?? null;
          const inserted: typeof entityChunks.$inferSelect = {
            id: createId(ID_PREFIXES.entityChunk),
            workspaceId,
            spaceId,
            scopeRootType: draft.scopeRootType,
            scopeRootId: draft.scopeRootId,
            entityType: target.entityType,
            entityId: target.entityId,
            chunkIndex: draft.chunkIndex,
            headingPath,
            tokenCount: draft.tokenCount,
            snippet: draft.snippet,
            contentText: draft.contentText,
            contentHash: draft.contentHash,
            trustTier: draft.trustTier,
            trashedAt,
            updatedAt: ts,
          };
          insertChunkStmt.run(
            inserted.id,
            inserted.workspaceId,
            inserted.spaceId,
            inserted.scopeRootType,
            inserted.scopeRootId,
            inserted.entityType,
            inserted.entityId,
            inserted.chunkIndex,
            inserted.headingPath,
            inserted.tokenCount,
            inserted.snippet,
            inserted.contentText,
            inserted.contentHash,
            inserted.trustTier,
            inserted.trashedAt,
            inserted.updatedAt,
          );
          keptIds.add(inserted.id);
          results.push(mapEntityChunkRow(inserted));
        }
      } finally {
        insertChunkStmt.finalize();
        updateChunkStmt.finalize();
        deleteChunkStmt.finalize();
      }

      const staleIds = existing.filter((r) => !keptIds.has(r.id)).map((r) => r.id);
      if (staleIds.length > 0) ctx.db.delete(entityChunks).where(inArray(entityChunks.id, staleIds)).run();
      return results;
    });
  },

  listEntityChunks(
    workspaceId: WorkspaceId,
    options: ListEntityChunksOptions = {},
  ): Promise<readonly EntityChunkRecord[]> {
    return syncToPromise(() => {
      if (options.entityIds !== undefined && options.entityIds.length === 0) return [];
      const whereClauses: string[] = ["ec.workspace_id = ?", "ec.trashed_at IS NULL", "er.trashed_at IS NULL"];
      const params: Array<string | number> = [workspaceId];
      if (options.entityId) {
        whereClauses.push("ec.entity_id = ?");
        params.push(options.entityId);
      }
      appendChunkVisibilityAndIds(whereClauses, params, options.includeSystem, options.entityIds);

      const entityTypes = options.entityType ? [options.entityType] : (["*"] as const);
      const scopeOk = buildSqlEntityScopePushdown(
        whereClauses,
        params,
        entityTypes,
        { spaceIds: options.spaceIds, allowedEntityTypes: options.allowedEntityTypes, allowedTrustTiers: options.allowedTrustTiers, tagAllowlist: options.tagAllowlist },
        { workspaceIdExpr: "ec.workspace_id", entityIdExpr: "ec.entity_id", spaceIdCol: "ec.space_id", entityTypeCol: "ec.entity_type", trustTierCol: "ec.trust_tier" },
      );
      if (!scopeOk) return [];

      const isPaged = options.limit !== undefined || options.afterChunkId !== undefined;
      if (options.afterChunkId) {
        whereClauses.push("ec.id > ?");
        params.push(options.afterChunkId);
      }
      const orderSql = isPaged
        ? "ORDER BY ec.id ASC"
        : "ORDER BY ec.entity_type ASC, ec.entity_id ASC, ec.chunk_index ASC";
      let limitSql = "";
      if (options.limit !== undefined) {
        limitSql = "LIMIT ?";
        params.push(Math.max(1, Math.min(Math.floor(options.limit), 2_000)));
      }

      const rows = ctx.sqlite
        .query<typeof entityChunks.$inferSelect, Array<string | number>>(
          `SELECT ec.id, ec.workspace_id AS workspaceId, ec.space_id AS spaceId,
                  ec.scope_root_type AS scopeRootType, ec.scope_root_id AS scopeRootId,
                  ec.entity_type AS entityType, ec.entity_id AS entityId,
                  ec.chunk_index AS chunkIndex, ec.heading_path AS headingPath,
                  ec.token_count AS tokenCount, ec.snippet, ec.content_text AS contentText,
                  ec.content_hash AS contentHash, ec.trust_tier AS trustTier,
                  ec.trashed_at AS trashedAt, ec.updated_at AS updatedAt
           FROM entity_chunks ec
           INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
           ${CHUNK_DOC_VISIBILITY_JOINS}
           WHERE ${whereClauses.join(" AND ")}
           ${orderSql}
           ${limitSql}`,
        )
        .all(...params);
      return rows.map(mapEntityChunkRow);
    });
  },

  listDocumentIdsMissingChunksOrEmbeddings(
    workspaceId: WorkspaceId,
    modelKey: string | null,
    options: ListDocumentIdsMissingChunksOrEmbeddingsOptions = {},
  ): Promise<readonly DocumentId[]> {
    return syncToPromise(() => {
      const whereClauses: string[] = [
        "d.workspace_id = ?",
        "d.trashed_at IS NULL",
        "d.visibility = 'user'",
        // Legitimately chunkless empty non-outline documents always re-index to zero chunks;
        // exclude them so startup repair does not reschedule them forever.
        "NOT (d.kind <> 'outline' AND trim(d.title) = '' AND trim(d.content_markdown) = '' AND trim(d.content_text) = '')",
      ];
      const params: Array<string | number> = [workspaceId];
      if (options.afterDocumentId) {
        whereClauses.push("d.id > ?");
        params.push(options.afterDocumentId);
      }
      const missingChunkCondition = `NOT EXISTS (
        SELECT 1 FROM entity_chunks ec
        INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
        WHERE ec.workspace_id = d.workspace_id
          AND ec.entity_type = 'document'
          AND ec.entity_id = d.id
          AND ec.trashed_at IS NULL
          AND er.trashed_at IS NULL
      )`;
      if (modelKey === null) {
        whereClauses.push(missingChunkCondition);
      } else {
        whereClauses.push(`(${missingChunkCondition} OR EXISTS (
          SELECT 1 FROM entity_chunks ec
          INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
          WHERE ec.workspace_id = d.workspace_id
            AND ec.entity_type = 'document'
            AND ec.entity_id = d.id
            AND ec.trashed_at IS NULL
            AND er.trashed_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM chunk_embeddings ce
              WHERE ce.chunk_id = ec.id
                AND ce.workspace_id = ec.workspace_id
                AND ce.model_key = ?
            )
        ))`);
        params.push(modelKey);
      }
      let limitSql = "";
      if (options.limit !== undefined) {
        limitSql = "LIMIT ?";
        params.push(Math.max(1, Math.min(Math.floor(options.limit), 2_000)));
      }
      const rows = ctx.sqlite
        .query<RawMissingDocumentIdRow, Array<string | number>>(
          `SELECT d.id AS documentId
           FROM documents d
           WHERE ${whereClauses.join(" AND ")}
           ORDER BY d.id ASC
           ${limitSql}`,
        )
        .all(...params);
      return rows.map((row) => asDocumentId(row.documentId));
    });
  },

  getEntityChunksByIds(
    workspaceId: WorkspaceId,
    chunkIds: readonly EntityChunkId[],
  ): Promise<ReadonlyMap<EntityChunkId, EntityChunkRecord>> {
    return syncToPromise(() => {
      const result = new Map<EntityChunkId, EntityChunkRecord>();
      if (chunkIds.length === 0) return result;
      const uniqueIds = [...new Set(chunkIds)];
      const BATCH_SIZE = 500;
      for (let offset = 0; offset < uniqueIds.length; offset += BATCH_SIZE) {
        const batch = uniqueIds.slice(offset, offset + BATCH_SIZE);
        const placeholders = batch.map(() => "?").join(", ");
        const rows = ctx.sqlite
          .query<typeof entityChunks.$inferSelect, Array<string | number>>(
            `SELECT ec.id, ec.workspace_id AS workspaceId, ec.space_id AS spaceId,
                    ec.scope_root_type AS scopeRootType, ec.scope_root_id AS scopeRootId,
                    ec.entity_type AS entityType, ec.entity_id AS entityId,
                    ec.chunk_index AS chunkIndex, ec.heading_path AS headingPath,
                    ec.token_count AS tokenCount, ec.snippet, ec.content_text AS contentText,
                    ec.content_hash AS contentHash, ec.trust_tier AS trustTier,
                    ec.trashed_at AS trashedAt, ec.updated_at AS updatedAt
             FROM entity_chunks ec
             INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
             WHERE ec.workspace_id = ? AND ec.id IN (${placeholders}) AND ec.trashed_at IS NULL AND er.trashed_at IS NULL`,
          )
          .all(workspaceId, ...batch);
        for (const row of rows) {
          const mapped = mapEntityChunkRow(row);
          result.set(mapped.id, mapped);
        }
      }
      return result;
    });
  },

  deleteEntityChunks(workspaceId: WorkspaceId, target: EntityRef): Promise<void> {
    return ctx.tx.runAtomic(() => {
      ctx.db
        .delete(entityChunks)
        .where(and(eq(entityChunks.workspaceId, workspaceId), eq(entityChunks.entityType, target.entityType), eq(entityChunks.entityId, target.entityId)))
        .run();
    });
  },

  listChunkEmbeddings(
    workspaceId: WorkspaceId,
    modelKey: string,
    options?: {
      readonly entityType?: OpenEntityType | undefined;
      readonly entityIds?: readonly string[] | undefined;
      readonly chunkIds?: readonly EntityChunkId[] | undefined;
      readonly includeSystem?: boolean | undefined;
    },
  ): Promise<readonly ChunkEmbeddingRecord[]> {
    return syncToPromise(() => {
      if (options?.entityIds !== undefined && options.entityIds.length === 0) return [];
      if (options?.chunkIds !== undefined && options.chunkIds.length === 0) return [];
      const queryBatch = (chunkBatch?: readonly string[]): RawChunkEmbeddingRow[] => {
        const driveByEntity =
          !(chunkBatch && chunkBatch.length > 0) &&
          options?.entityIds !== undefined &&
          options.entityIds.length > 0;
        if (driveByEntity) {
          const whereClauses: string[] = [
            "ec.workspace_id = ?",
            "ec.trashed_at IS NULL",
            "er.trashed_at IS NULL",
          ];
          const params: Array<string | number> = [modelKey, workspaceId, workspaceId];
          if (options.entityType) {
            whereClauses.push("ec.entity_type = ?");
            params.push(options.entityType);
          }
          appendChunkVisibilityAndIds(whereClauses, params, options.includeSystem, options.entityIds);
          return ctx.sqlite
            .query<RawChunkEmbeddingRow, Array<string | number>>(
              `SELECT ce.chunk_id AS chunkId, ce.workspace_id AS workspaceId, ce.model_key AS modelKey,
                      ce.dimensions, ce.vector_blob AS vectorBlob, ce.updated_at AS updatedAt
               FROM entity_chunks ec
               CROSS JOIN chunk_embeddings ce ON ce.chunk_id = ec.id AND ce.model_key = ? AND ce.workspace_id = ?
               INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
               ${CHUNK_DOC_VISIBILITY_JOINS} WHERE ${whereClauses.join(" AND ")}`,
            )
            .all(...params);
        }

        const whereClauses: string[] = [
          "ce.workspace_id = ?",
          "ec.workspace_id = ?",
          "ce.model_key = ?",
          "ec.trashed_at IS NULL",
          "er.trashed_at IS NULL",
        ];
        const params: Array<string | number> = [workspaceId, workspaceId, modelKey];
        if (options?.entityType) {
          whereClauses.push("ec.entity_type = ?");
          params.push(options.entityType);
        }
        if (chunkBatch && chunkBatch.length > 0) {
          whereClauses.push(`ce.chunk_id IN (${chunkBatch.map(() => "?").join(", ")})`);
          params.push(...chunkBatch);
        }
        appendChunkVisibilityAndIds(whereClauses, params, options?.includeSystem, options?.entityIds);
        return ctx.sqlite
          .query<RawChunkEmbeddingRow, Array<string | number>>(
            `SELECT ce.chunk_id AS chunkId, ce.workspace_id AS workspaceId, ce.model_key AS modelKey,
                    ce.dimensions, ce.vector_blob AS vectorBlob, ce.updated_at AS updatedAt
             FROM chunk_embeddings ce
             INNER JOIN entity_chunks ec ON ec.id = ce.chunk_id
             INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
             ${CHUNK_DOC_VISIBILITY_JOINS} WHERE ${whereClauses.join(" AND ")}`,
          )
          .all(...params);
      };
      const rows: RawChunkEmbeddingRow[] = [];
      if (options?.chunkIds && options.chunkIds.length > 0) {
        const uniqueChunkIds = [...new Set(options.chunkIds)];
        const BATCH_SIZE = 500;
        for (let offset = 0; offset < uniqueChunkIds.length; offset += BATCH_SIZE) {
          rows.push(...queryBatch(uniqueChunkIds.slice(offset, offset + BATCH_SIZE)));
        }
      } else {
        rows.push(...queryBatch());
      }
      return rows.map((row) => ({
        chunkId: asEntityChunkId(row.chunkId), workspaceId: asWorkspaceId(row.workspaceId), modelKey: row.modelKey,
        dimensions: Number(row.dimensions), vector: decodeFloat32Vector(row.vectorBlob), updatedAt: row.updatedAt,
      }));
    });
  },

  listAuthorizedVectorEntityKeys(
    workspaceId: WorkspaceId,
    filter: ListEntityChunkVectorsTypedFilter,
  ): Promise<AuthorizedVectorEntityKeysResult> {
    return syncToPromise(() => {
      const built = buildVectorFilterClause(workspaceId, filter);
      if (!built) return { entityKeys: [], dimensions: null };
      const rows = ctx.sqlite
        .query<RawAuthorizedVectorEntityRow, Array<string | number>>(
          `SELECT ec.entity_type AS entityType, ec.entity_id AS entityId,
                  MAX(ce.dimensions) AS dimensions
           FROM chunk_embeddings ce
           INNER JOIN entity_chunks ec ON ec.id = ce.chunk_id
           INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
           ${CHUNK_DOC_VISIBILITY_JOINS}
           WHERE ${built.whereClauses.join(" AND ")}
           GROUP BY ec.entity_type, ec.entity_id
           ORDER BY ec.entity_type ASC, ec.entity_id ASC`,
        )
        .all(...built.params);
      const entityKeys: string[] = [];
      let dimensions: number | null = null;
      for (const row of rows) {
        entityKeys.push(`${row.entityType}:${row.entityId}`);
        const dim = Number(row.dimensions);
        if (Number.isFinite(dim) && dim > 0 && (dimensions === null || dim > dimensions)) {
          dimensions = dim;
        }
      }
      return { entityKeys, dimensions };
    });
  },

  countEntityChunkVectors(
    workspaceId: WorkspaceId,
    filter: CountEntityChunkVectorsFilter,
  ): Promise<number> {
    return syncToPromise(() => {
      const whereClauses: string[] = [
        "ce.workspace_id = ?",
        "ec.workspace_id = ?",
        "ce.model_key = ?",
        "ce.dimensions = ?",
        "ec.trashed_at IS NULL",
        "er.trashed_at IS NULL",
        "(d.id IS NULL OR d.trashed_at IS NULL)",
      ];
      const params: Array<string | number> = [
        workspaceId,
        workspaceId,
        filter.modelKey,
        Math.max(1, Math.floor(filter.dimensions)),
      ];
      appendChunkVisibilityAndIds(whereClauses, params, filter.includeSystem, undefined);
      const row = ctx.sqlite
        .query<{ readonly total: number }, Array<string | number>>(
          `SELECT COUNT(*) AS total
           FROM chunk_embeddings ce
           INNER JOIN entity_chunks ec ON ec.id = ce.chunk_id
           INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
           ${CHUNK_DOC_VISIBILITY_JOINS}
           WHERE ${whereClauses.join(" AND ")}`,
        )
        .get(...params);
      return Number(row?.total ?? 0);
    });
  },

  listEntityChunkVectorsTyped(
    workspaceId: WorkspaceId,
    filter: ListEntityChunkVectorsTypedFilter,
  ): Promise<readonly EntityChunkVectorTypedRow[]> {
    return syncToPromise(() => {
      const built = buildVectorFilterClause(workspaceId, filter);
      if (!built) return [];
      const { orderSql, limitSql } = appendVectorKeysetPaging(built.whereClauses, built.params, filter);
      const rows = ctx.sqlite
        .query<RawChunkVectorTypedRow, Array<string | number>>(
          `SELECT ce.chunk_id AS chunkId, ec.entity_type AS entityType, ec.entity_id AS entityId,
                  ec.scope_root_type AS scopeRootType, ec.scope_root_id AS scopeRootId,
                  ec.space_id AS spaceId, d.kind AS kind, ec.trust_tier AS trustTier,
                  ce.model_key AS modelKey, ce.dimensions, ec.updated_at AS updatedAt,
                  ce.vector_blob AS vectorBlob
           FROM chunk_embeddings ce
           INNER JOIN entity_chunks ec ON ec.id = ce.chunk_id
           INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
           ${CHUNK_DOC_VISIBILITY_JOINS}
           WHERE ${built.whereClauses.join(" AND ")}
           ${orderSql}
           ${limitSql}`,
        )
        .all(...built.params);

      return rows.map((row) => ({
        chunkId: asEntityChunkId(row.chunkId),
        entityType: row.entityType,
        entityId: row.entityId,
        scopeRootType: row.scopeRootType,
        scopeRootId: row.scopeRootId,
        spaceId: asSpaceId(row.spaceId),
        kind: row.kind ?? null,
        trustTier: row.trustTier,
        modelKey: row.modelKey,
        dimensions: Number(row.dimensions),
        updatedAt: row.updatedAt,
        vector: decodeFloat32TypedVector(row.vectorBlob),
      }));
    });
  },

  listEntityChunkVectors(
    workspaceId: WorkspaceId,
    filter: ListEntityChunkVectorsFilter,
  ): Promise<readonly EntityChunkVectorRow[]> {
    return syncToPromise(() => {
      const built = buildVectorFilterClause(workspaceId, filter);
      if (!built) return [];
      const { orderSql, limitSql } = appendVectorKeysetPaging(built.whereClauses, built.params, filter);
      const rows = ctx.sqlite
        .query<RawChunkVectorRow, Array<string | number>>(
          `SELECT ce.chunk_id AS chunkId, ec.entity_type AS entityType, ec.entity_id AS entityId,
                  ec.scope_root_type AS scopeRootType, ec.scope_root_id AS scopeRootId,
                  ec.space_id AS spaceId, ec.trust_tier AS trustTier,
                  ce.model_key AS modelKey, ce.dimensions, ce.vector_blob AS vectorBlob
           FROM chunk_embeddings ce
           INNER JOIN entity_chunks ec ON ec.id = ce.chunk_id
           INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
           ${CHUNK_DOC_VISIBILITY_JOINS}
           WHERE ${built.whereClauses.join(" AND ")}
           ${orderSql}
           ${limitSql}`,
        )
        .all(...built.params);

      return rows.map((row) => ({
        chunkId: asEntityChunkId(row.chunkId),
        entityType: row.entityType,
        entityId: row.entityId,
        scopeRootType: row.scopeRootType,
        scopeRootId: row.scopeRootId,
        spaceId: asSpaceId(row.spaceId),
        trustTier: row.trustTier,
        modelKey: row.modelKey,
        dimensions: Number(row.dimensions),
        vector: decodeFloat32Vector(row.vectorBlob),
      }));
    });
  },

  upsertChunkEmbeddings(
    workspaceId: WorkspaceId,
    items: readonly { readonly chunkId: EntityChunkId; readonly modelKey: string; readonly dimensions: number; readonly vector: readonly number[] }[],
  ): Promise<void> {
    if (items.length === 0) return Promise.resolve();
    return ctx.tx.runAtomic(() => {
      const ts = nowIso();
      const stmt = ctx.sqlite.prepare(
        `INSERT INTO chunk_embeddings (chunk_id, workspace_id, model_key, dimensions, vector_blob, updated_at)
         SELECT ?, ?, ?, ?, ?, ?
         WHERE EXISTS (
           SELECT 1 FROM entity_chunks ec
           WHERE ec.id = ? AND ec.workspace_id = ?
         )
         ON CONFLICT(chunk_id, model_key) DO UPDATE SET
           workspace_id = excluded.workspace_id,
           dimensions = excluded.dimensions,
           vector_blob = excluded.vector_blob,
           updated_at = excluded.updated_at`,
      );
      try {
        for (const item of items) {
          const vectorBlob = encodeFloat32Vector(item.vector);
          stmt.run(
            item.chunkId,
            workspaceId,
            item.modelKey,
            item.dimensions,
            vectorBlob,
            ts,
            item.chunkId,
            workspaceId,
          );
        }
      } finally {
        stmt.finalize();
      }
    });
  },

  getEmbeddingIndexStats(
    workspaceId: WorkspaceId,
    modelKey: string,
  ): Promise<{
    readonly totalChunks: number;
    readonly indexedChunks: number;
    readonly indexedEntities: number;
    readonly dimensions: number | null;
    readonly lastIndexedAt: string | null;
  }> {
    return syncToPromise(() => {
      const chunkStats = ctx.sqlite
        .query<{ total_chunks: number }, [string]>(
          `SELECT COUNT(*) AS total_chunks
           FROM entity_chunks ec
           INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
           WHERE ec.workspace_id = ? AND ec.trashed_at IS NULL AND er.trashed_at IS NULL`,
        )
        .get(workspaceId);

      const embStats = ctx.sqlite
        .query<{ indexed_chunks: number; indexed_entities: number; dimensions: number | null; last_indexed_at: string | null }, [string, string]>(
          `SELECT COUNT(ce.chunk_id) AS indexed_chunks,
                  COUNT(DISTINCT ec.entity_type || ':' || ec.entity_id) AS indexed_entities,
                  MAX(ce.dimensions) AS dimensions,
                  MAX(ce.updated_at) AS last_indexed_at
           FROM chunk_embeddings ce
           INNER JOIN entity_chunks ec ON ec.id = ce.chunk_id
           INNER JOIN objects er ON er.type_id = ec.entity_type AND er.id = ec.entity_id
           WHERE ce.workspace_id = ? AND ce.model_key = ? AND ec.trashed_at IS NULL AND er.trashed_at IS NULL`,
        )
        .get(workspaceId, modelKey);

      return {
        totalChunks: chunkStats?.total_chunks ?? 0,
        indexedChunks: embStats?.indexed_chunks ?? 0,
        indexedEntities: embStats?.indexed_entities ?? 0,
        dimensions: embStats?.dimensions ?? null,
        lastIndexedAt: embStats?.last_indexed_at ?? null,
      };
    });
  },
  };
}
