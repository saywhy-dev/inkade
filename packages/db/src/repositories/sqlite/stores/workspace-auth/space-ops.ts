import { and, asc, count, desc, eq, isNull, ne, or } from "drizzle-orm";
import {
  ADE_THREAD_STATUSES,
  asSpaceId,
  createId,
  ID_PREFIXES,
  InkadeError,
  slugifyTitle,
  WORKFLOW_STATE_CATEGORIES,
  type CreateSpaceInput,
  type Space,
  type SpaceId,
  type SpaceSummaryResponse,
  type SyncChangelogOp,
  type UpdateSpaceInput,
  type WorkspaceId,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import {
  adeThreadBindings, documents, entityComments, objects, projects, spaces, tasks, workflowStates,
} from "../../../../schema/sqlite.ts";

const DOCUMENT_SUMMARY_COLUMNS = {
  id: documents.id,
  workspaceId: documents.workspaceId,
  spaceId: documents.spaceId,
  kind: documents.kind,
  visibility: documents.visibility,
  trustTier: documents.trustTier,
  ownerAttestedAt: documents.ownerAttestedAt,
  ownerAttestedBy: documents.ownerAttestedBy,
  ownerAttestedHash: documents.ownerAttestedHash,
  title: documents.title,
  icon: documents.icon,
  docStatus: documents.docStatus,
  slug: documents.slug,
  dailyDate: documents.dailyDate,
  excerpt: documents.excerpt,
  sourceUrl: documents.sourceUrl,
  sourceMetaJson: documents.sourceMetaJson,
  propertiesJson: documents.propertiesJson,
  version: documents.version,
  pinned: documents.pinned,
  unreadAgentUpdate: documents.unreadAgentUpdate,
  lastEditedByType: documents.lastEditedByType,
  trashedAt: documents.trashedAt,
  trashGeneration: documents.trashGeneration,
  createdAt: documents.createdAt,
  updatedAt: documents.updatedAt,
} as const;
import { hydrateDocumentRowsSync } from "../prose-tree/document-hydrate.ts";
import {
  deleteObjectRootSync, syncObjectRootTrashStateSync, upsertObjectRootSync,
} from "../../helpers/objects-root.ts";
import { assertValidGuidanceDocumentSync } from "./guidance-doc.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/index.ts";
import { mapDocumentSummaryRow } from "../../mappers/documents.ts";
import { mapSpaceRow } from "../../mappers/workspace.ts";
import { buildEntityScopeConditions, type EntityScopePushdownFilter } from "../../scope-pushdown.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";
import type { CreateWorkspaceAuthStoreOptions, ListSpacesOptions } from "../workspace-auth.store.ts";

function assertSpaceCycleSync(ctx: SqliteRepoContext, workspaceId: string, spaceId: string, newParentId: string | null): void {
  if (newParentId === null) return;
  if (newParentId === spaceId) throw new InkadeError("INVALID_PARENT_CYCLE", "A space cannot be its own parent");
  const allRows = ctx.db.select({ id: spaces.id, parentId: spaces.parentId }).from(spaces)
    .where(eq(spaces.workspaceId, workspaceId)).all();
  const parentMap = new Map<string, string | null>(allRows.map((r) => [r.id, r.parentId]));
  if (!parentMap.has(newParentId)) throw new InkadeError("NOT_FOUND", `Parent space "${newParentId}" not found`);
  const visited = new Set<string>([spaceId]);
  let cursor: string | null = newParentId;
  while (cursor !== null) {
    if (visited.has(cursor)) {
      throw new InkadeError("INVALID_PARENT_CYCLE", `Setting parent "${newParentId}" creates a cycle under space "${spaceId}"`);
    }
    visited.add(cursor);
    cursor = parentMap.get(cursor) ?? null;
  }
}

function assertGuidanceDocValidSync(ctx: SqliteRepoContext, workspaceId: string, guidanceDocId: string | null | undefined): void {
  assertValidGuidanceDocumentSync(ctx, workspaceId, guidanceDocId);
}

function emitSpaceSync(ctx: SqliteRepoContext, workspaceId: string, spaceId: SpaceId, op: SyncChangelogOp, ts?: string): void {
  recordSyncChangeSync(ctx.sqlite, workspaceId, [{
    entityType: CORE_ENTITY_TYPES.byKey.Space, entityId: spaceId, op, scopeRootType: CORE_ENTITY_TYPES.byKey.Space, scopeRootId: spaceId, spaceId,
    ...(ts ? { occurredAt: ts } : {}),
  }]);
}

function collectActiveSubtreeSpaceIdsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  rootSpaceId: SpaceId,
): SpaceId[] {
  const rows = ctx.db
    .select({ id: spaces.id, parentId: spaces.parentId, archivedAt: spaces.archivedAt })
    .from(spaces)
    .where(eq(spaces.workspaceId, workspaceId))
    .all();
  const childrenByParent = new Map<string, SpaceId[]>();
  for (const row of rows) {
    if (row.parentId === null || row.archivedAt !== null) continue;
    const list = childrenByParent.get(row.parentId);
    if (list) list.push(asSpaceId(row.id));
    else childrenByParent.set(row.parentId, [asSpaceId(row.id)]);
  }
  const visited = new Set<SpaceId>([rootSpaceId]);
  const queue: SpaceId[] = [rootSpaceId];
  while (queue.length > 0) {
    const current = queue.pop();
    if (!current) continue;
    for (const childId of childrenByParent.get(current) ?? []) {
      if (!visited.has(childId)) {
        visited.add(childId);
        queue.push(childId);
      }
    }
  }
  return [...visited];
}

function computeSpaceSummarySync(
  ctx: SqliteRepoContext, workspaceId: WorkspaceId, spaceId: SpaceId, scope?: EntityScopePushdownFilter,
): SpaceSummaryResponse {
  const space = ctx.db.select({ id: spaces.id }).from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
  if (!space) throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);

  const subtreeSpaceIds = collectActiveSubtreeSpaceIdsSync(ctx, workspaceId, spaceId);
  const scopedSpaceIds = scope?.spaceIds;
  const authorizedSubtreeSpaceIds = scopedSpaceIds
    ? subtreeSpaceIds.filter((id) => scopedSpaceIds.includes(id))
    : subtreeSpaceIds;
  const subtreeDocFilter: EntityScopePushdownFilter = {
    ...scope,
    spaceId: undefined,
    spaceIds: authorizedSubtreeSpaceIds,
  };
  const docConds = buildEntityScopeConditions(workspaceId, ["document"], subtreeDocFilter, {
    workspaceCol: documents.workspaceId, spaceIdCol: documents.spaceId, entityIdCol: documents.id,
    fixedEntityType: CORE_ENTITY_TYPES.byKey.Document, entitySubtypeCol: documents.kind, trashedAtCol: documents.trashedAt,
    visibilityCol: documents.visibility, trustTierCol: documents.trustTier, allowedVisibilities: ["user"],
  });
  const docCount = docConds
    ? Number(ctx.db.select({ c: count(documents.id) }).from(documents).where(and(...docConds)).get()?.c ?? 0)
    : 0;
  const directDocConds = buildEntityScopeConditions(workspaceId, ["document"], { ...scope, spaceId }, {
    workspaceCol: documents.workspaceId, spaceIdCol: documents.spaceId, entityIdCol: documents.id,
    fixedEntityType: CORE_ENTITY_TYPES.byKey.Document, entitySubtypeCol: documents.kind, trashedAtCol: documents.trashedAt,
    visibilityCol: documents.visibility, trustTierCol: documents.trustTier, allowedVisibilities: ["user"],
  });
  const directDocumentCount = directDocConds
    ? Number(ctx.db.select({ c: count(documents.id) }).from(documents).where(and(...directDocConds)).get()?.c ?? 0)
    : 0;
  const pinnedRows = docConds
    ? ctx.db.select(DOCUMENT_SUMMARY_COLUMNS).from(documents).where(and(...docConds, eq(documents.pinned, true)))
        .orderBy(desc(documents.updatedAt), asc(documents.id)).limit(50).all()
    : [];

  const taskConds = buildEntityScopeConditions(workspaceId, ["task"], { ...scope, spaceId, includeTrashed: false }, {
    workspaceCol: tasks.workspaceId, spaceIdCol: tasks.spaceId, entityIdCol: tasks.id,
    fixedEntityType: CORE_ENTITY_TYPES.byKey.Task, entitySubtypeCol: tasks.sourceKind, trashedAtCol: tasks.trashedAt, trustTierCol: tasks.trustTier,
  });
  let openTaskCount = 0;
  let completedTaskCount = 0;
  if (taskConds) {
    const taskRows = ctx.db.select({ category: workflowStates.category, cnt: count(tasks.id) })
      .from(tasks).innerJoin(workflowStates, eq(tasks.statusId, workflowStates.id))
      .where(and(...taskConds)).groupBy(workflowStates.category).all();
    for (const r of taskRows) {
      if (r.category === WORKFLOW_STATE_CATEGORIES.byKey.Completed) completedTaskCount += Number(r.cnt);
      else if (r.category !== WORKFLOW_STATE_CATEGORIES.byKey.Canceled) openTaskCount += Number(r.cnt);
    }
  }

  const threadConds = buildEntityScopeConditions(
    workspaceId,
    ["*"],
    { ...scope, spaceId },
    {
      workspaceCol: adeThreadBindings.workspaceId,
      spaceIdCol: adeThreadBindings.spaceId,
      entityTypeCol: adeThreadBindings.targetType,
      entityIdCol: adeThreadBindings.targetId,
    },
  );
  let activeThreadCount = 0;
  let waitingThreadCount = 0;
  if (threadConds) {
    const threadRows = ctx.db
      .select({ status: adeThreadBindings.status, cnt: count(adeThreadBindings.id) })
      .from(adeThreadBindings)
      .where(and(...threadConds, isNull(adeThreadBindings.releasedAt)))
      .groupBy(adeThreadBindings.status)
      .all();
    for (const r of threadRows) {
      if (r.status === ADE_THREAD_STATUSES.byKey.Queued || r.status === ADE_THREAD_STATUSES.byKey.Running) activeThreadCount += Number(r.cnt);
      else if (r.status === ADE_THREAD_STATUSES.byKey.WaitingInput) waitingThreadCount += Number(r.cnt);
    }
  }

  const commentConds = buildEntityScopeConditions(
    workspaceId,
    ["*"],
    { ...scope, spaceId },
    {
      workspaceCol: entityComments.workspaceId,
      spaceIdCol: entityComments.spaceId,
      entityTypeCol: entityComments.targetType,
      entityIdCol: entityComments.targetId,
      trustTierCol: entityComments.trustTier,
    },
  );
  const openCommentCount = commentConds
    ? Number(
        ctx.db
          .select({ cnt: count(entityComments.id) })
          .from(entityComments)
          .where(
            and(
              ...commentConds,
              isNull(entityComments.deletedAt),
              isNull(entityComments.parentId),
              eq(entityComments.status, "open"),
            ),
          )
          .get()?.cnt ?? 0,
      )
    : 0;

  return {
    spaceId, documentCount: docCount, directDocumentCount, openTaskCount, completedTaskCount,
    activeThreadCount, waitingThreadCount, openCommentCount,
    pinnedDocuments: hydrateDocumentRowsSync(ctx, pinnedRows, mapDocumentSummaryRow),
  };
}

interface SpaceBlockersSnapshot {
  readonly documentIds: readonly string[];
  readonly projectIds: readonly string[];
  readonly taskIds: readonly string[];
  readonly objectIds: readonly { readonly typeId: string; readonly id: string }[];
  readonly childSpaceIds: readonly string[];
}

function collectSpaceBlockersSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  spaceId: SpaceId,
): SpaceBlockersSnapshot {
  const documentIds = ctx.db
    .select({ id: documents.id })
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.spaceId, spaceId)))
    .all()
    .map((row) => row.id);
  const projectIds = ctx.db
    .select({ id: projects.id })
    .from(projects)
    .where(and(eq(projects.workspaceId, workspaceId), eq(projects.spaceId, spaceId)))
    .all()
    .map((row) => row.id);
  const taskIds = ctx.db
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.spaceId, spaceId)))
    .all()
    .map((row) => row.id);
  const objectIds = ctx.db
    .select({ typeId: objects.typeId, id: objects.id })
    .from(objects)
    .where(
      and(
        eq(objects.workspaceId, workspaceId),
        eq(objects.spaceId, spaceId),
        or(ne(objects.typeId, "space"), ne(objects.id, spaceId)),
      ),
    )
    .all();
  const childSpaceIds = ctx.db
    .select({ id: spaces.id })
    .from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.parentId, spaceId)))
    .all()
    .map((row) => row.id);
  return { documentIds, projectIds, taskIds, objectIds, childSpaceIds };
}

function hasSpaceBlockersSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  spaceId: SpaceId,
): boolean {
  const blockers = collectSpaceBlockersSync(ctx, workspaceId, spaceId);
  return (
    blockers.documentIds.length > 0 ||
    blockers.projectIds.length > 0 ||
    blockers.taskIds.length > 0 ||
    blockers.objectIds.length > 0 ||
    blockers.childSpaceIds.length > 0
  );
}

export function createSpaceOps(ctx: SqliteRepoContext, authOptions?: CreateWorkspaceAuthStoreOptions) {
  return {

  listSpaces(workspaceId: WorkspaceId, options?: ListSpacesOptions): Promise<readonly Space[]> {
    return syncToPromise(() => {
      const conds = [eq(spaces.workspaceId, workspaceId)];
      if (!options?.includeArchived) conds.push(isNull(spaces.archivedAt));
      return ctx.db.select().from(spaces).where(and(...conds))
        .orderBy(asc(spaces.sortOrder), asc(spaces.createdAt)).all().map(mapSpaceRow);
    });
  },

  getSpaceById(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<Space | null> {
    return syncToPromise(() => {
      const row = ctx.db.select().from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
      return row ? mapSpaceRow(row) : null;
    });
  },

  /** Global PK probe across workspaces so importers can remap colliding exported space ids. */
  spaceIdExists(spaceId: string): Promise<boolean> {
    return syncToPromise(() =>
      Boolean(ctx.db.select({ id: spaces.id }).from(spaces).where(eq(spaces.id, spaceId)).get()),
    );
  },

  createSpace(workspaceId: WorkspaceId, input: CreateSpaceInput, options?: { readonly id?: SpaceId | undefined }): Promise<Space> {
    return ctx.tx.runAtomic(() => {
      const parentId = input.parentId ?? null;
      if (parentId !== null) {
        const parent = ctx.db.select({ id: spaces.id }).from(spaces)
          .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, parentId))).get();
        if (!parent) throw new InkadeError("NOT_FOUND", `Parent space "${parentId}" not found`);
      }
      assertGuidanceDocValidSync(ctx, workspaceId, input.guidanceDocId);

      const ts = nowIso();
      const baseSlug = slugifyTitle(input.slug ?? input.name);
      let slug = baseSlug;
      let counter = 2;
      while (ctx.db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.slug, slug))).get()) {
        slug = `${baseSlug}-${counter}`;
        counter++;
      }

      const id = options?.id ?? createId(ID_PREFIXES.space);
      const row: typeof spaces.$inferSelect = {
        id, workspaceId, parentId, slug, name: input.name, icon: input.icon ?? null,
        color: input.color ?? null, defaultKind: input.defaultKind ?? null,
        guidanceDocId: input.guidanceDocId ?? null, sortOrder: input.sortOrder ?? 0,
        archivedAt: null, createdAt: ts, updatedAt: ts,
      };
      ctx.db.insert(spaces).values(row).run();
      const spaceId = asSpaceId(row.id);
      upsertObjectRootSync(ctx.db, { workspaceId, entityType: CORE_ENTITY_TYPES.byKey.Space, entityId: row.id, spaceId, trashedAt: null });
      emitSpaceSync(ctx, workspaceId, spaceId, "put", ts);
      authOptions?.onSpacesMutated?.(workspaceId);
      return mapSpaceRow(row);
    });
  },

  updateSpace(workspaceId: WorkspaceId, spaceId: SpaceId, input: UpdateSpaceInput): Promise<Space> {
    return ctx.tx.runAtomic(() => {
      const current = ctx.db.select().from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
      if (!current) throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);

      if (input.parentId !== undefined) assertSpaceCycleSync(ctx, workspaceId, spaceId, input.parentId);
      if (input.guidanceDocId !== undefined) assertGuidanceDocValidSync(ctx, workspaceId, input.guidanceDocId);
      if (input.slug !== undefined && input.slug !== current.slug) {
        const conflict = ctx.db.select({ id: spaces.id }).from(spaces)
          .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.slug, input.slug))).get();
        if (conflict && conflict.id !== spaceId) throw new InkadeError("CONFLICT", `Space slug "${input.slug}" already exists`);
      }

      const updated: typeof spaces.$inferSelect = {
        ...current,
        parentId: input.parentId !== undefined ? input.parentId : current.parentId,
        name: input.name ?? current.name,
        slug: input.slug ?? current.slug,
        icon: input.icon !== undefined ? input.icon : current.icon,
        color: input.color !== undefined ? input.color : current.color,
        defaultKind: input.defaultKind !== undefined ? input.defaultKind : current.defaultKind,
        guidanceDocId: input.guidanceDocId !== undefined ? input.guidanceDocId : current.guidanceDocId,
        sortOrder: input.sortOrder ?? current.sortOrder,
        updatedAt: nowIso(),
      };
      ctx.db.update(spaces).set({
        parentId: updated.parentId, name: updated.name, slug: updated.slug,
        icon: updated.icon, color: updated.color, defaultKind: updated.defaultKind,
        guidanceDocId: updated.guidanceDocId, sortOrder: updated.sortOrder, updatedAt: updated.updatedAt,
      }).where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).run();
      emitSpaceSync(ctx, workspaceId, asSpaceId(updated.id), "put", updated.updatedAt);
      authOptions?.onSpacesMutated?.(workspaceId);
      return mapSpaceRow(updated);
    });
  },

  archiveSpace(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<Space> {
    return ctx.tx.runAtomic(() => {
      const current = ctx.db.select().from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
      if (!current) throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
      const ts = nowIso();
      ctx.db.update(spaces).set({ archivedAt: ts, updatedAt: ts })
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).run();
      syncObjectRootTrashStateSync(ctx.db, workspaceId, "space", spaceId, ts, undefined, { updatedAt: ts });
      emitSpaceSync(ctx, workspaceId, spaceId, "put", ts);
      authOptions?.onSpacesMutated?.(workspaceId);
      return mapSpaceRow({ ...current, archivedAt: ts, updatedAt: ts });
    });
  },

  listSpaceBlockers(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<SpaceBlockersSnapshot> {
    return syncToPromise(() => collectSpaceBlockersSync(ctx, workspaceId, spaceId));
  },

  isSpaceEmpty(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<boolean> {
    return syncToPromise(() => {
      const existing = ctx.db.select({ id: spaces.id }).from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
      if (!existing) return false;
      return !hasSpaceBlockersSync(ctx, workspaceId, spaceId);
    });
  },

  deleteSpaceIfEmpty(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<boolean> {
    return ctx.tx.runAtomic(() => {
      const existing = ctx.db.select({ id: spaces.id }).from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
      if (!existing) return false;
      if (hasSpaceBlockersSync(ctx, workspaceId, spaceId)) return false;

      ctx.db.delete(spaces).where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).run();
      deleteObjectRootSync(ctx.db, workspaceId, "space", spaceId);
      emitSpaceSync(ctx, workspaceId, spaceId, "del");
      authOptions?.onSpacesMutated?.(workspaceId);
      return true;
    });
  },

  getSpaceSummary(workspaceId: WorkspaceId, spaceId: SpaceId, scope?: EntityScopePushdownFilter): Promise<SpaceSummaryResponse> {
    return syncToPromise(() => computeSpaceSummarySync(ctx, workspaceId, spaceId, scope));
  },
  };
}
