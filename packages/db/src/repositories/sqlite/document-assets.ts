import { and, desc, eq, inArray } from "drizzle-orm";
import {
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type AssetKind,
  type DocumentAsset,
  type DocumentAssetId,
  type DocumentId,
} from "@inkade/core";
import { attachments, documentAssets } from "../../schema/sqlite.ts";
import type {
  CreateDocumentAssetInput,
  UpdateDocumentAssetPatch,
} from "../ports/attachment.port.ts";
import { nowIso, type SqliteRepoContext } from "./helpers/index.ts";
import { mapDocumentAssetRow } from "./mappers/assets.ts";
import { lookupDocumentMetaForSync, recordSyncChangeSync } from "./sync-tracker.ts";

function hydrateDocumentAssetRowSync(
  ctx: SqliteRepoContext,
  row: typeof documentAssets.$inferSelect | undefined,
): DocumentAsset | null {
  if (!row) return null;
  const att = ctx.db.select().from(attachments).where(eq(attachments.id, row.attachmentId)).get();
  return mapDocumentAssetRow(row, att ?? null);
}

export function createDocumentAssetSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  input: CreateDocumentAssetInput,
): DocumentAsset {
  const att = ctx.db
    .select()
    .from(attachments)
    .where(and(eq(attachments.workspaceId, workspaceId), eq(attachments.id, input.attachmentId)))
    .get();
  if (!att) throw new InkadeError("NOT_FOUND", `Attachment "${input.attachmentId}" not found`);

  const id = input.id ?? createId(ID_PREFIXES.documentAsset);
  const ts = nowIso();
  const row: typeof documentAssets.$inferSelect = {
    id,
    workspaceId,
    attachmentId: input.attachmentId,
    companionDocumentId: input.companionDocumentId ?? null,
    assetKind: input.assetKind,
    pageCount: input.pageCount ?? 0,
    annotationsJson: JSON.stringify(input.annotations ?? []),
    extractedPagesJson: JSON.stringify(input.extractedPages ?? []),
    createdAt: ts,
    updatedAt: ts,
  };
  ctx.db.insert(documentAssets).values(row).run();
  const docMeta = row.companionDocumentId
    ? lookupDocumentMetaForSync(ctx.sqlite, workspaceId, row.companionDocumentId)
    : null;
  if (!row.companionDocumentId || (docMeta && docMeta.trashedAt === null)) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "document_asset",
        entityId: row.id,
        op: "put",
        scopeRootType: row.companionDocumentId ? "document" : "document_asset",
        scopeRootId: row.companionDocumentId ?? row.id,
        spaceId: docMeta?.spaceId ? asSpaceId(docMeta.spaceId) : null,
        entitySubtype: docMeta?.kind ?? null,
        visibility: docMeta?.visibility ?? null,
        occurredAt: ts,
      },
    ]);
  }
  return mapDocumentAssetRow(row, att);
}

export function getDocumentAssetByIdSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  assetId: DocumentAssetId | string,
): DocumentAsset | null {
  const row = ctx.db
    .select()
    .from(documentAssets)
    .where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.id, assetId)))
    .get();
  return hydrateDocumentAssetRowSync(ctx, row);
}

export function getDocumentAssetByDocumentIdSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: DocumentId | string,
): DocumentAsset | null {
  const row = ctx.db
    .select()
    .from(documentAssets)
    .where(
      and(
        eq(documentAssets.workspaceId, workspaceId),
        eq(documentAssets.companionDocumentId, documentId),
      ),
    )
    .orderBy(desc(documentAssets.updatedAt))
    .get();
  return hydrateDocumentAssetRowSync(ctx, row);
}

export function listDocumentAssetsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  options?: { readonly assetKind?: AssetKind | undefined },
): readonly DocumentAsset[] {
  const conds = [eq(documentAssets.workspaceId, workspaceId)];
  if (options?.assetKind) conds.push(eq(documentAssets.assetKind, options.assetKind));
  const rows = ctx.db
    .select()
    .from(documentAssets)
    .where(and(...conds))
    .orderBy(desc(documentAssets.updatedAt))
    .all();
  if (rows.length === 0) return [];
  const attIds = [...new Set(rows.map((r) => r.attachmentId))];
  const attMap = new Map(
    ctx.db
      .select()
      .from(attachments)
      .where(inArray(attachments.id, attIds))
      .all()
      .map((a) => [a.id, a]),
  );
  return rows.map((row) => mapDocumentAssetRow(row, attMap.get(row.attachmentId) ?? null));
}

export function updateDocumentAssetSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  assetId: DocumentAssetId | string,
  patch: UpdateDocumentAssetPatch,
): DocumentAsset {
  const existing = ctx.db
    .select()
    .from(documentAssets)
    .where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.id, assetId)))
    .get();
  if (!existing) throw new InkadeError("NOT_FOUND", `Document asset "${assetId}" not found`);

  const ts = nowIso();
  const next: typeof documentAssets.$inferSelect = {
    ...existing,
    companionDocumentId:
      patch.companionDocumentId !== undefined
        ? patch.companionDocumentId
        : existing.companionDocumentId,
    pageCount: patch.pageCount !== undefined ? patch.pageCount : existing.pageCount,
    annotationsJson:
      patch.annotations !== undefined ? JSON.stringify(patch.annotations) : existing.annotationsJson,
    extractedPagesJson:
      patch.extractedPages !== undefined
        ? JSON.stringify(patch.extractedPages)
        : existing.extractedPagesJson,
    updatedAt: ts,
  };
  ctx.db
    .update(documentAssets)
    .set({
      companionDocumentId: next.companionDocumentId,
      pageCount: next.pageCount,
      annotationsJson: next.annotationsJson,
      extractedPagesJson: next.extractedPagesJson,
      updatedAt: next.updatedAt,
    })
    .where(eq(documentAssets.id, existing.id))
    .run();
  const docMeta = next.companionDocumentId
    ? lookupDocumentMetaForSync(ctx.sqlite, workspaceId, next.companionDocumentId)
    : null;
  if (!next.companionDocumentId || (docMeta && docMeta.trashedAt === null)) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "document_asset",
        entityId: existing.id,
        op: "put",
        scopeRootType: next.companionDocumentId ? "document" : "document_asset",
        scopeRootId: next.companionDocumentId ?? existing.id,
        spaceId: docMeta?.spaceId ? asSpaceId(docMeta.spaceId) : null,
        entitySubtype: docMeta?.kind ?? null,
        visibility: docMeta?.visibility ?? null,
        occurredAt: ts,
      },
    ]);
  }
  const hydrated = hydrateDocumentAssetRowSync(ctx, next);
  if (!hydrated) throw new InkadeError("NOT_FOUND", `Document asset "${assetId}" not found`);
  return hydrated;
}

export function deleteDocumentAssetSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  assetId: DocumentAssetId | string,
): void {
  const existing = ctx.db
    .select({ id: documentAssets.id, companionDocumentId: documentAssets.companionDocumentId })
    .from(documentAssets)
    .where(and(eq(documentAssets.workspaceId, workspaceId), eq(documentAssets.id, assetId)))
    .get();
  if (!existing) throw new InkadeError("NOT_FOUND", `Document asset "${assetId}" not found`);
  const docMeta = existing.companionDocumentId
    ? lookupDocumentMetaForSync(ctx.sqlite, workspaceId, existing.companionDocumentId)
    : null;
  ctx.db.delete(documentAssets).where(eq(documentAssets.id, existing.id)).run();
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "document_asset",
      entityId: existing.id,
      op: "del",
      scopeRootType: existing.companionDocumentId ? "document" : "document_asset",
      scopeRootId: existing.companionDocumentId ?? existing.id,
      spaceId: docMeta?.spaceId ? asSpaceId(docMeta.spaceId) : null,
    },
  ]);
}
