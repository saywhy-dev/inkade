import { and, desc, eq, isNull } from "drizzle-orm";
import {
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type DocumentArtifact,
  type DocumentArtifactId,
  type DocumentArtifactSummary,
  type DocumentId,
} from "@inkade/core";
import { documentArtifacts } from "../../schema/sqlite.ts";
import type {
  CreateDocumentArtifactRepoInput,
  UpdateDocumentArtifactRepoPatch,
} from "../ports/attachment.port.ts";
import { nowIso, type SqliteRepoContext } from "./helpers/index.ts";
import { mapDocumentArtifactRow, mapDocumentArtifactSummaryRow } from "./mappers/assets.ts";
import { lookupDocumentMetaForSync, recordSyncChangeSync } from "./sync-tracker.ts";

export function createDocumentArtifactSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  input: CreateDocumentArtifactRepoInput,
): DocumentArtifact {
  const id = input.id ?? createId(ID_PREFIXES.documentArtifact);
  const ts = nowIso();
  const row: typeof documentArtifacts.$inferSelect = {
    id,
    workspaceId,
    documentId: input.documentId,
    title: input.title,
    htmlSource: input.htmlSource,
    capabilitiesJson: JSON.stringify(input.capabilities ?? {}),
    sourcesJson: JSON.stringify(input.sources ?? []),
    fallbackMarkdown: input.fallbackMarkdown,
    heightPx: input.heightPx,
    sha256: input.sha256,
    version: 1,
    createdAt: ts,
    updatedAt: ts,
    deletedAt: null,
  };
  ctx.db.insert(documentArtifacts).values(row).run();
  const docMeta = lookupDocumentMetaForSync(ctx.sqlite, workspaceId, input.documentId);
  if (docMeta && docMeta.trashedAt === null) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "document_artifact",
        entityId: row.id,
        op: "put",
        scopeRootType: "document",
        scopeRootId: input.documentId,
        spaceId: docMeta.spaceId ? asSpaceId(docMeta.spaceId) : null,
        entitySubtype: docMeta.kind,
        visibility: docMeta.visibility,
        occurredAt: ts,
      },
    ]);
  }
  return mapDocumentArtifactRow(row);
}

export function getDocumentArtifactByIdSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  artifactId: DocumentArtifactId | string,
  options?: { readonly includeDeleted?: boolean | undefined },
): DocumentArtifact | null {
  const conds = [
    eq(documentArtifacts.workspaceId, workspaceId),
    eq(documentArtifacts.id, artifactId),
  ];
  if (!options?.includeDeleted) conds.push(isNull(documentArtifacts.deletedAt));
  const row = ctx.db.select().from(documentArtifacts).where(and(...conds)).get();
  return row ? mapDocumentArtifactRow(row) : null;
}

export function listDocumentArtifactsByDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: DocumentId | string,
  options?: { readonly includeDeleted?: boolean | undefined },
): readonly DocumentArtifactSummary[] {
  const conds = [
    eq(documentArtifacts.workspaceId, workspaceId),
    eq(documentArtifacts.documentId, documentId),
  ];
  if (!options?.includeDeleted) conds.push(isNull(documentArtifacts.deletedAt));
  const rows = ctx.db
    .select({
      id: documentArtifacts.id,
      workspaceId: documentArtifacts.workspaceId,
      documentId: documentArtifacts.documentId,
      title: documentArtifacts.title,
      capabilitiesJson: documentArtifacts.capabilitiesJson,
      sourcesJson: documentArtifacts.sourcesJson,
      fallbackMarkdown: documentArtifacts.fallbackMarkdown,
      heightPx: documentArtifacts.heightPx,
      sha256: documentArtifacts.sha256,
      version: documentArtifacts.version,
      createdAt: documentArtifacts.createdAt,
      updatedAt: documentArtifacts.updatedAt,
    })
    .from(documentArtifacts)
    .where(and(...conds))
    .orderBy(desc(documentArtifacts.updatedAt))
    .all();
  return rows.map(mapDocumentArtifactSummaryRow);
}

export function updateDocumentArtifactSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  artifactId: DocumentArtifactId | string,
  patch: UpdateDocumentArtifactRepoPatch,
): DocumentArtifact {
  const existing = ctx.db
    .select()
    .from(documentArtifacts)
    .where(
      and(
        eq(documentArtifacts.workspaceId, workspaceId),
        eq(documentArtifacts.id, artifactId),
        isNull(documentArtifacts.deletedAt),
      ),
    )
    .get();
  if (!existing) throw new InkadeError("NOT_FOUND", `Document artifact "${artifactId}" not found`);

  const ts = patch.updatedAt ?? nowIso();
  const next: typeof documentArtifacts.$inferSelect = {
    ...existing,
    title: patch.title !== undefined ? patch.title : existing.title,
    htmlSource: patch.htmlSource !== undefined ? patch.htmlSource : existing.htmlSource,
    capabilitiesJson:
      patch.capabilities !== undefined ? JSON.stringify(patch.capabilities) : existing.capabilitiesJson,
    sourcesJson:
      patch.sources !== undefined ? JSON.stringify(patch.sources) : existing.sourcesJson,
    fallbackMarkdown:
      patch.fallbackMarkdown !== undefined ? patch.fallbackMarkdown : existing.fallbackMarkdown,
    heightPx: patch.heightPx !== undefined ? patch.heightPx : existing.heightPx,
    sha256: patch.sha256 !== undefined ? patch.sha256 : existing.sha256,
    version: patch.version !== undefined ? patch.version : existing.version + 1,
    updatedAt: ts,
  };
  ctx.db
    .update(documentArtifacts)
    .set({
      title: next.title,
      htmlSource: next.htmlSource,
      capabilitiesJson: next.capabilitiesJson,
      sourcesJson: next.sourcesJson,
      fallbackMarkdown: next.fallbackMarkdown,
      heightPx: next.heightPx,
      sha256: next.sha256,
      version: next.version,
      updatedAt: next.updatedAt,
    })
    .where(eq(documentArtifacts.id, existing.id))
    .run();
  const docMeta = lookupDocumentMetaForSync(ctx.sqlite, workspaceId, existing.documentId);
  if (docMeta && docMeta.trashedAt === null) {
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "document_artifact",
        entityId: existing.id,
        op: "put",
        scopeRootType: "document",
        scopeRootId: existing.documentId,
        spaceId: docMeta.spaceId ? asSpaceId(docMeta.spaceId) : null,
        entitySubtype: docMeta.kind,
        visibility: docMeta.visibility,
        occurredAt: ts,
      },
    ]);
  }
  return mapDocumentArtifactRow(next);
}

export function softDeleteDocumentArtifactSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  artifactId: DocumentArtifactId | string,
): DocumentArtifact {
  const existing = ctx.db
    .select()
    .from(documentArtifacts)
    .where(
      and(
        eq(documentArtifacts.workspaceId, workspaceId),
        eq(documentArtifacts.id, artifactId),
        isNull(documentArtifacts.deletedAt),
      ),
    )
    .get();
  if (!existing) throw new InkadeError("NOT_FOUND", `Document artifact "${artifactId}" not found`);

  const ts = nowIso();
  const next: typeof documentArtifacts.$inferSelect = {
    ...existing,
    deletedAt: ts,
    updatedAt: ts,
  };
  ctx.db
    .update(documentArtifacts)
    .set({ deletedAt: ts, updatedAt: ts })
    .where(eq(documentArtifacts.id, existing.id))
    .run();
  const docMeta = lookupDocumentMetaForSync(ctx.sqlite, workspaceId, existing.documentId);
  recordSyncChangeSync(ctx.sqlite, workspaceId, [
    {
      entityType: "document_artifact",
      entityId: existing.id,
      op: "del",
      scopeRootType: "document",
      scopeRootId: existing.documentId,
      spaceId: docMeta?.spaceId ? asSpaceId(docMeta.spaceId) : null,
      occurredAt: ts,
    },
  ]);
  return mapDocumentArtifactRow(next);
}
