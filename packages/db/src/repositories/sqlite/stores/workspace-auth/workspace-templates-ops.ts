import { and, asc, desc, eq } from "drizzle-orm";
import {
  createId,
  DOCUMENT_KINDS,
  ID_PREFIXES,
  InkadeError,
  type CreateDocumentTemplateInput,
  type DocumentKind,
  type DocumentTemplate,
  type TemplateId,
  type UpdateDocumentTemplateInput,
  CORE_ENTITY_TYPES,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import { documentTemplates } from "../../../../schema/sqlite.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapTemplateRow } from "../../mappers/index.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

export function listDocumentTemplatesOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  kind?: DocumentKind,
): Promise<readonly DocumentTemplate[]> {
  return syncToPromise(() => {
    const conditions = [eq(documentTemplates.workspaceId, workspaceId)];
    if (kind) {
      conditions.push(eq(documentTemplates.kind, kind));
    }
    const rows = ctx.db
      .select()
      .from(documentTemplates)
      .where(and(...conditions))
      .orderBy(desc(documentTemplates.isDefaultDaily), asc(documentTemplates.name))
      .all();
    return rows.map(mapTemplateRow);
  });
}

export function getDocumentTemplateByIdOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  templateId: TemplateId | string,
): Promise<DocumentTemplate | null> {
  return syncToPromise(() => {
    const row = ctx.db
      .select()
      .from(documentTemplates)
      .where(
        and(eq(documentTemplates.workspaceId, workspaceId), eq(documentTemplates.id, templateId)),
      )
      .get();
    return row ? mapTemplateRow(row) : null;
  });
}

export function getDefaultDailyTemplateOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
): Promise<DocumentTemplate | null> {
  return syncToPromise(() => {
    const row = ctx.db
      .select()
      .from(documentTemplates)
      .where(
        and(
          eq(documentTemplates.workspaceId, workspaceId),
          eq(documentTemplates.kind, "outline"),
          eq(documentTemplates.isDefaultDaily, true),
        ),
      )
      .get();
    return row ? mapTemplateRow(row) : null;
  });
}

export function createDocumentTemplateOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  input: CreateDocumentTemplateInput,
  options?: { readonly id?: string | undefined },
): Promise<DocumentTemplate> {
  return ctx.tx.runAtomic(() => {
    const ts = nowIso();
    if (input.isDefaultDaily && input.kind === DOCUMENT_KINDS.byKey.Outline) {
      ctx.db
        .update(documentTemplates)
        .set({ isDefaultDaily: false, updatedAt: ts })
        .where(eq(documentTemplates.workspaceId, workspaceId))
        .run();
    }
    const id = options?.id ?? createId(ID_PREFIXES.template);
    const row: typeof documentTemplates.$inferSelect = {
      id,
      workspaceId,
      name: input.name,
      kind: input.kind,
      description: input.description ?? "",
      contentMarkdown: input.contentMarkdown ?? "",
      isDefaultDaily: Boolean(input.isDefaultDaily),
      createdAt: ts,
      updatedAt: ts,
    };
    ctx.db.insert(documentTemplates).values(row).run();
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: CORE_ENTITY_TYPES.byKey.DocumentTemplate,
        entityId: row.id,
        op: SYNC_CHANGELOG_OPS.byKey.Put,
        scopeRootType: CORE_ENTITY_TYPES.byKey.Workspace,
        scopeRootId: workspaceId,
        occurredAt: ts,
      },
    ]);
    return mapTemplateRow(row);
  });
}

export function updateDocumentTemplateOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  templateId: TemplateId | string,
  input: UpdateDocumentTemplateInput,
): Promise<DocumentTemplate> {
  return ctx.tx.runAtomic(() => {
    const current = ctx.db
      .select()
      .from(documentTemplates)
      .where(
        and(eq(documentTemplates.workspaceId, workspaceId), eq(documentTemplates.id, templateId)),
      )
      .get();
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Document template "${templateId}" not found`);
    }

    const ts = nowIso();
    const nextKind = input.kind ?? current.kind;
    const nextDefault = input.isDefaultDaily ?? current.isDefaultDaily;
    if (nextDefault && nextKind === DOCUMENT_KINDS.byKey.Outline) {
      ctx.db
        .update(documentTemplates)
        .set({ isDefaultDaily: false, updatedAt: ts })
        .where(eq(documentTemplates.workspaceId, workspaceId))
        .run();
    }

    ctx.db
      .update(documentTemplates)
      .set({
        name: input.name ?? current.name,
        kind: nextKind,
        description: input.description ?? current.description,
        contentMarkdown: input.contentMarkdown ?? current.contentMarkdown,
        isDefaultDaily: nextDefault,
        updatedAt: ts,
      })
      .where(eq(documentTemplates.id, templateId))
      .run();

    const updated = ctx.db
      .select()
      .from(documentTemplates)
      .where(eq(documentTemplates.id, templateId))
      .get();
    if (!updated) {
      throw new InkadeError("INTERNAL_ERROR", "Failed to read updated template");
    }
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: CORE_ENTITY_TYPES.byKey.DocumentTemplate,
        entityId: updated.id,
        op: SYNC_CHANGELOG_OPS.byKey.Put,
        scopeRootType: CORE_ENTITY_TYPES.byKey.Workspace,
        scopeRootId: workspaceId,
        occurredAt: ts,
      },
    ]);
    return mapTemplateRow(updated);
  });
}

export function deleteDocumentTemplateOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  templateId: TemplateId | string,
): Promise<void> {
  return ctx.tx.runAtomic(() => {
    const existing = ctx.db
      .select({ id: documentTemplates.id })
      .from(documentTemplates)
      .where(
        and(eq(documentTemplates.workspaceId, workspaceId), eq(documentTemplates.id, templateId)),
      )
      .get();
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Document template "${templateId}" not found`);
    }
    ctx.db.delete(documentTemplates).where(eq(documentTemplates.id, templateId)).run();
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: CORE_ENTITY_TYPES.byKey.DocumentTemplate,
        entityId: templateId,
        op: SYNC_CHANGELOG_OPS.byKey.Del,
        scopeRootType: CORE_ENTITY_TYPES.byKey.Workspace,
        scopeRootId: workspaceId,
      },
    ]);
  });
}
