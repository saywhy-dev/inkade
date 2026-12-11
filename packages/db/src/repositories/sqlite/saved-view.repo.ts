import { and, asc, eq } from "drizzle-orm";
import {
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type CreateSavedViewInput,
  type EntityType,
  type SavedView,
  type SavedViewDisplayMode,
  type SavedViewId,
  type UpdateSavedViewInput,
  type WorkspaceId,
} from "@inkade/core";
import { savedViews } from "../../schema/sqlite.ts";
import type { ListSavedViewsOptions, SavedViewRepo } from "../ports/saved-view.port.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapSavedViewRow } from "./mappers/workspace.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

function encodeNullableJsonPatch<T>(
  patch: T | null | undefined,
  currentJson: string | null,
): string | null {
  if (patch === undefined) return currentJson;
  return patch === null ? null : JSON.stringify(patch);
}

function resolveTargetEntityType(input: CreateSavedViewInput): EntityType {
  if (input.targetEntityType) return input.targetEntityType;
  if (input.filter?.targetEntityType) return input.filter.targetEntityType;
  if (input.filter?.target === "tasks") return "task";
  if (input.filter?.target === "projects") return "project";
  return "document";
}

function resolveDisplayMode(input: CreateSavedViewInput): SavedViewDisplayMode {
  if (input.displayMode) return input.displayMode;
  if (input.filter?.viewMode === "table" || input.filter?.viewMode === "board") {
    return input.filter.viewMode;
  }
  return "grid";
}

export class SqliteSavedViewRepo implements SavedViewRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listSavedViews(
    workspaceId: WorkspaceId,
    options?: ListSavedViewsOptions,
  ): Promise<readonly SavedView[]> {
    return syncToPromise(() => {
      const conds = [eq(savedViews.workspaceId, workspaceId)];
      if (options?.targetEntityType) {
        conds.push(eq(savedViews.targetEntityType, options.targetEntityType));
      }
      return this.ctx.db
        .select()
        .from(savedViews)
        .where(and(...conds))
        .orderBy(asc(savedViews.sortOrder), asc(savedViews.createdAt), asc(savedViews.id))
        .all()
        .map(mapSavedViewRow);
    });
  }

  getSavedViewById(
    workspaceId: WorkspaceId,
    viewId: SavedViewId | string,
  ): Promise<SavedView | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(savedViews)
        .where(and(eq(savedViews.workspaceId, workspaceId), eq(savedViews.id, viewId)))
        .get();
      return row ? mapSavedViewRow(row) : null;
    });
  }

  createSavedView(
    workspaceId: WorkspaceId,
    input: CreateSavedViewInput,
    options?: { readonly id?: SavedViewId | string | undefined },
  ): Promise<SavedView> {
    return this.ctx.tx.runAtomic(() => {
      const id = options?.id ?? createId(ID_PREFIXES.savedView);
      const ts = nowIso();
      const row: typeof savedViews.$inferSelect = {
        id,
        workspaceId,
        targetEntityType: resolveTargetEntityType(input),
        name: input.name.trim(),
        icon: input.icon ?? null,
        color: input.color ?? null,
        filterJson: JSON.stringify(input.filter ?? {}),
        displayMode: resolveDisplayMode(input),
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
      this.ctx.db.insert(savedViews).values(row).run();
      recordSyncChangeSync(
        this.ctx.sqlite,
        workspaceId,
        [
          {
            entityType: "saved_view",
            entityId: row.id,
            op: "put",
            scopeRootType: "saved_view",
            scopeRootId: row.id,
            spaceId:
              (input.filter?.spaceId ?? input.filter?.taskFilter?.spaceId)
                ? asSpaceId((input.filter?.spaceId ?? input.filter?.taskFilter?.spaceId)!)
                : null,
            occurredAt: ts,
          },
        ],
        ts,
      );
      return mapSavedViewRow(row);
    });
  }

  updateSavedView(
    workspaceId: WorkspaceId,
    viewId: SavedViewId | string,
    input: UpdateSavedViewInput,
  ): Promise<SavedView> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db
        .select()
        .from(savedViews)
        .where(and(eq(savedViews.workspaceId, workspaceId), eq(savedViews.id, viewId)))
        .get();
      if (!current) {
        throw new InkadeError("NOT_FOUND", `Saved view "${viewId}" not found`);
      }

      const ts = nowIso();
      const nextRow: typeof savedViews.$inferSelect = {
        ...current,
        targetEntityType: input.targetEntityType ?? current.targetEntityType,
        name: input.name !== undefined ? input.name.trim() : current.name,
        icon: input.icon !== undefined ? input.icon : current.icon,
        color: input.color !== undefined ? input.color : current.color,
        filterJson: input.filter ? JSON.stringify(input.filter) : current.filterJson,
        displayMode: input.displayMode ?? current.displayMode,
        groupByField: input.groupByField !== undefined ? input.groupByField : current.groupByField,
        visibleColumnsJson: encodeNullableJsonPatch(
          input.visibleColumns,
          current.visibleColumnsJson,
        ),
        columnWidthsJson: encodeNullableJsonPatch(input.columnWidths, current.columnWidthsJson),
        sortRulesJson: encodeNullableJsonPatch(input.sortRules, current.sortRulesJson),
        sortOrder: input.sortOrder ?? current.sortOrder,
        updatedAt: ts,
      };
      this.ctx.db
        .update(savedViews)
        .set({
          targetEntityType: nextRow.targetEntityType,
          name: nextRow.name,
          icon: nextRow.icon,
          color: nextRow.color,
          filterJson: nextRow.filterJson,
          displayMode: nextRow.displayMode,
          groupByField: nextRow.groupByField,
          visibleColumnsJson: nextRow.visibleColumnsJson,
          columnWidthsJson: nextRow.columnWidthsJson,
          sortRulesJson: nextRow.sortRulesJson,
          sortOrder: nextRow.sortOrder,
          updatedAt: ts,
        })
        .where(eq(savedViews.id, viewId))
        .run();

      const mapped = mapSavedViewRow(nextRow);
      recordSyncChangeSync(
        this.ctx.sqlite,
        workspaceId,
        [
          {
            entityType: "saved_view",
            entityId: mapped.id,
            op: "put",
            scopeRootType: "saved_view",
            scopeRootId: mapped.id,
            spaceId:
              (mapped.filter.spaceId ?? mapped.filter.taskFilter?.spaceId)
                ? asSpaceId((mapped.filter.spaceId ?? mapped.filter.taskFilter?.spaceId)!)
                : null,
            occurredAt: ts,
          },
        ],
        ts,
      );
      return mapped;
    });
  }

  deleteSavedView(workspaceId: WorkspaceId, viewId: SavedViewId | string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select({ id: savedViews.id })
        .from(savedViews)
        .where(and(eq(savedViews.workspaceId, workspaceId), eq(savedViews.id, viewId)))
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `Saved view "${viewId}" not found`);
      }
      const ts = nowIso();
      this.ctx.db
        .delete(savedViews)
        .where(and(eq(savedViews.workspaceId, workspaceId), eq(savedViews.id, viewId)))
        .run();
      recordSyncChangeSync(
        this.ctx.sqlite,
        workspaceId,
        [
          {
            entityType: "saved_view",
            entityId: viewId,
            op: "del",
            scopeRootType: "saved_view",
            scopeRootId: viewId,
            occurredAt: ts,
          },
        ],
        ts,
      );
    });
  }
}

export function createSqliteSavedViewRepo(ctx: SqliteRepoContext): SavedViewRepo {
  return new SqliteSavedViewRepo(ctx);
}
