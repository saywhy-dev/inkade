import { and, asc, desc, eq } from "drizzle-orm";
import {
  createId,
  ID_PREFIXES,
  InkadeError,
  type CreateDocumentTemplateInput,
  type CreateSavedViewInput,
  type DocumentKind,
  type DocumentTemplate,
  type SavedView,
  type SavedViewId,
  type TemplateId,
  type UpdateDocumentTemplateInput,
  type UpdateSavedViewInput,
} from "@inkade/core";
import { documentTemplates, savedViews } from "../../schema/sqlite.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/common.ts";
import { mapSavedViewRow, mapTemplateRow } from "./mappers/index.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

function encodeNullableJsonPatch<T>(
  patch: T | null | undefined,
  currentJson: string | null,
): string | null {
  if (patch === undefined) return currentJson;
  return patch === null ? null : JSON.stringify(patch);
}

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
    if (input.isDefaultDaily && input.kind === "outline") {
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
        entityType: "document_template",
        entityId: row.id,
        op: "put",
        scopeRootType: "workspace",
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
    if (nextDefault && nextKind === "outline") {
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
        entityType: "document_template",
        entityId: updated.id,
        op: "put",
        scopeRootType: "workspace",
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
        entityType: "document_template",
        entityId: templateId,
        op: "del",
        scopeRootType: "workspace",
        scopeRootId: workspaceId,
      },
    ]);
  });
}

export function listSavedViewsOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
): Promise<readonly SavedView[]> {
  return syncToPromise(() => {
    const rows = ctx.db
      .select()
      .from(savedViews)
      .where(eq(savedViews.workspaceId, workspaceId))
      .orderBy(asc(savedViews.sortOrder), asc(savedViews.createdAt))
      .all();
    return rows.map(mapSavedViewRow);
  });
}

export function getSavedViewByIdOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  viewId: SavedViewId | string,
): Promise<SavedView | null> {
  return syncToPromise(() => {
    const row = ctx.db
      .select()
      .from(savedViews)
      .where(and(eq(savedViews.workspaceId, workspaceId), eq(savedViews.id, viewId)))
      .get();
    return row ? mapSavedViewRow(row) : null;
  });
}

export function createSavedViewOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  input: CreateSavedViewInput,
  options?: { readonly id?: string | undefined },
): Promise<SavedView> {
  return ctx.tx.runAtomic(() => {
    const id = options?.id ?? createId(ID_PREFIXES.savedView);
    const ts = nowIso();
    const fallbackMode =
      input.filter?.viewMode === "table" || input.filter?.viewMode === "board"
        ? input.filter.viewMode
        : "grid";
    const row: typeof savedViews.$inferSelect = {
      id,
      workspaceId,
      name: input.name,
      targetEntityType: input.targetEntityType ?? "document",
      icon: input.icon ?? null,
      color: input.color ?? null,
      filterJson: JSON.stringify(input.filter ?? {}),
      displayMode: input.displayMode ?? fallbackMode,
      groupByField: input.groupByField ?? null,
      visibleColumnsJson:
        input.visibleColumns !== undefined && input.visibleColumns !== null
          ? JSON.stringify(input.visibleColumns)
          : null,
      columnWidthsJson:
        input.columnWidths !== undefined && input.columnWidths !== null
          ? JSON.stringify(input.columnWidths)
          : null,
      sortRulesJson:
        input.sortRules !== undefined && input.sortRules !== null
          ? JSON.stringify(input.sortRules)
          : null,
      sortOrder: input.sortOrder ?? 0,
      createdAt: ts,
      updatedAt: ts,
    };
    ctx.db.insert(savedViews).values(row).run();
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "saved_view",
        entityId: row.id,
        op: "put",
        scopeRootType: "workspace",
        scopeRootId: workspaceId,
        occurredAt: ts,
      },
    ]);
    return mapSavedViewRow(row);
  });
}

export function updateSavedViewOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  viewId: SavedViewId | string,
  input: UpdateSavedViewInput,
): Promise<SavedView> {
  return ctx.tx.runAtomic(() => {
    const current = ctx.db
      .select()
      .from(savedViews)
      .where(and(eq(savedViews.workspaceId, workspaceId), eq(savedViews.id, viewId)))
      .get();
    if (!current) {
      throw new InkadeError("NOT_FOUND", `Saved view "${viewId}" not found`);
    }
    const ts = nowIso();
    ctx.db
      .update(savedViews)
      .set({
        name: input.name ?? current.name,
        icon: input.icon !== undefined ? input.icon : current.icon,
        color: input.color !== undefined ? input.color : current.color,
        filterJson: input.filter ? JSON.stringify(input.filter) : current.filterJson,
        displayMode: input.displayMode ?? current.displayMode,
        groupByField:
          input.groupByField !== undefined ? input.groupByField : current.groupByField,
        visibleColumnsJson: encodeNullableJsonPatch(
          input.visibleColumns,
          current.visibleColumnsJson,
        ),
        columnWidthsJson: encodeNullableJsonPatch(input.columnWidths, current.columnWidthsJson),
        sortRulesJson: encodeNullableJsonPatch(input.sortRules, current.sortRulesJson),
        sortOrder: input.sortOrder ?? current.sortOrder,
        updatedAt: ts,
      })
      .where(eq(savedViews.id, viewId))
      .run();

    const updated = ctx.db.select().from(savedViews).where(eq(savedViews.id, viewId)).get();
    if (!updated) {
      throw new InkadeError("INTERNAL_ERROR", "Failed to read updated saved view");
    }
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "saved_view",
        entityId: updated.id,
        op: "put",
        scopeRootType: "workspace",
        scopeRootId: workspaceId,
        occurredAt: ts,
      },
    ]);
    return mapSavedViewRow(updated);
  });
}

export function deleteSavedViewOp(
  ctx: SqliteRepoContext,
  workspaceId: string,
  viewId: SavedViewId | string,
): Promise<void> {
  return ctx.tx.runAtomic(() => {
    const existing = ctx.db
      .select({ id: savedViews.id })
      .from(savedViews)
      .where(and(eq(savedViews.workspaceId, workspaceId), eq(savedViews.id, viewId)))
      .get();
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Saved view "${viewId}" not found`);
    }
    ctx.db.delete(savedViews).where(eq(savedViews.id, viewId)).run();
    recordSyncChangeSync(ctx.sqlite, workspaceId, [
      {
        entityType: "saved_view",
        entityId: viewId,
        op: "del",
        scopeRootType: "workspace",
        scopeRootId: workspaceId,
      },
    ]);
  });
}
