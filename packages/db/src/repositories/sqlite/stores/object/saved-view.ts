import { and, asc, eq } from "drizzle-orm";
import { asSpaceId, createId, ID_PREFIXES, InkadeError, LIBRARY_VIEW_MODES, SAVED_VIEW_DISPLAY_MODES, SAVED_VIEW_TARGETS, type CreateSavedViewInput, type OpenEntityType, type SavedView, type SavedViewDisplayMode, type SavedViewId, type UpdateSavedViewInput, type WorkspaceId, CORE_ENTITY_TYPES, SYNC_CHANGELOG_OPS } from "@inkade/core";
import { savedViews } from "../../../../schema/sqlite.ts";
import type { ListSavedViewsOptions } from "../object.store.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapSavedViewRow } from "../../mappers/workspace.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

function encodeNullableJsonPatch<T>(
  patch: T | null | undefined,
  currentJson: string | null,
): string | null {
  if (patch === undefined) return currentJson;
  return patch === null ? null : JSON.stringify(patch);
}

function resolveTargetEntityType(input: CreateSavedViewInput): OpenEntityType {
  if (input.targetEntityType) return input.targetEntityType;
  if (input.filter?.targetEntityType) return input.filter.targetEntityType;
  if (input.filter?.target === SAVED_VIEW_TARGETS.byKey.Tasks) return CORE_ENTITY_TYPES.byKey.Task;
  if (input.filter?.target === SAVED_VIEW_TARGETS.byKey.Projects) return CORE_ENTITY_TYPES.byKey.Project;
  return CORE_ENTITY_TYPES.byKey.Document;
}

function resolveDisplayMode(input: CreateSavedViewInput): SavedViewDisplayMode {
  if (input.displayMode) return input.displayMode;
  if (input.filter?.viewMode === LIBRARY_VIEW_MODES.byKey.Table || input.filter?.viewMode === LIBRARY_VIEW_MODES.byKey.Board) {
    return input.filter.viewMode;
  }
  return SAVED_VIEW_DISPLAY_MODES.byKey.Grid;
}

export function createSavedViewStore(ctx: SqliteRepoContext) {
  return {
    listSavedViews(
      workspaceId: WorkspaceId,
      options?: ListSavedViewsOptions,
    ): Promise<readonly SavedView[]> {
      return syncToPromise(() => {
        const conds = [eq(savedViews.workspaceId, workspaceId)];
        if (options?.targetEntityType) {
          conds.push(eq(savedViews.targetEntityType, options.targetEntityType));
        }
        return ctx.db
          .select()
          .from(savedViews)
          .where(and(...conds))
          .orderBy(asc(savedViews.sortOrder), asc(savedViews.createdAt), asc(savedViews.id))
          .all()
          .map(mapSavedViewRow);
      });
    },

    getSavedViewById(
      workspaceId: WorkspaceId,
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
    },

    createSavedView(
      workspaceId: WorkspaceId,
      input: CreateSavedViewInput,
      options?: { readonly id?: SavedViewId | string | undefined },
    ): Promise<SavedView> {
      return ctx.tx.runAtomic(() => {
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
        ctx.db.insert(savedViews).values(row).run();
        const filterSpaceId = input.filter?.spaceId ?? input.filter?.taskFilter?.spaceId;
        recordSyncChangeSync(
          ctx.sqlite,
          workspaceId,
          [
            {
              entityType: CORE_ENTITY_TYPES.byKey.SavedView,
              entityId: row.id,
              op: SYNC_CHANGELOG_OPS.byKey.Put,
              scopeRootType: CORE_ENTITY_TYPES.byKey.SavedView,
              scopeRootId: row.id,
              spaceId: filterSpaceId ? asSpaceId(filterSpaceId) : null,
              occurredAt: ts,
            },
          ],
          ts,
        );
        return mapSavedViewRow(row);
      });
    },

    updateSavedView(
      workspaceId: WorkspaceId,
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
        ctx.db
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
        const filterSpaceId = mapped.filter.spaceId ?? mapped.filter.taskFilter?.spaceId;
        recordSyncChangeSync(
          ctx.sqlite,
          workspaceId,
          [
            {
              entityType: CORE_ENTITY_TYPES.byKey.SavedView,
              entityId: mapped.id,
              op: SYNC_CHANGELOG_OPS.byKey.Put,
              scopeRootType: CORE_ENTITY_TYPES.byKey.SavedView,
              scopeRootId: mapped.id,
              spaceId: filterSpaceId ? asSpaceId(filterSpaceId) : null,
              occurredAt: ts,
            },
          ],
          ts,
        );
        return mapped;
      });
    },

    deleteSavedView(workspaceId: WorkspaceId, viewId: SavedViewId | string): Promise<void> {
      return ctx.tx.runAtomic(() => {
        const existing = ctx.db
          .select({ id: savedViews.id })
          .from(savedViews)
          .where(and(eq(savedViews.workspaceId, workspaceId), eq(savedViews.id, viewId)))
          .get();
        if (!existing) {
        throw new InkadeError("NOT_FOUND", `Saved view "${viewId}" not found`);
        }
        const ts = nowIso();
        ctx.db
          .delete(savedViews)
          .where(and(eq(savedViews.workspaceId, workspaceId), eq(savedViews.id, viewId)))
          .run();
        recordSyncChangeSync(
          ctx.sqlite,
          workspaceId,
          [
            {
              entityType: CORE_ENTITY_TYPES.byKey.SavedView,
              entityId: viewId,
              op: SYNC_CHANGELOG_OPS.byKey.Del,
              scopeRootType: CORE_ENTITY_TYPES.byKey.SavedView,
              scopeRootId: viewId,
              occurredAt: ts,
            },
          ],
          ts,
        );
      });
    }
  };
}
