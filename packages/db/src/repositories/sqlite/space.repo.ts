import { and, asc, count, desc, eq, isNull } from "drizzle-orm";
import {
  asSpaceId, createId, ID_PREFIXES, InkadeError, slugifyTitle,
  type CreateSpaceInput, type Space, type SpaceId, type SpaceSummaryResponse,
  type UpdateSpaceInput, type WorkspaceId,
} from "@inkade/core";
import {
  adeThreadBindings, documents, entityComments, projects, spaces, tasks, workflowStates,
} from "../../schema/sqlite.ts";
import type { ListSpacesOptions, SpaceRepo } from "../ports/space.port.ts";
import { DOCUMENT_SUMMARY_COLUMNS } from "./document-helpers.ts";
import { hydrateDocumentRowsSync } from "./document-repo-hydrate.ts";
import {
  deleteEntityRootSync, markEntityRootTrashedSync, registerEntityRootSync,
} from "./entity-root.repo.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapDocumentSummaryRow } from "./mappers/documents.ts";
import { mapSpaceRow } from "./mappers/workspace.ts";
import { buildEntityScopeConditions, type EntityScopePushdownFilter } from "./scope-pushdown.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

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
  if (!guidanceDocId) return;
  const doc = ctx.db
    .select({ id: documents.id, trustTier: documents.trustTier, ownerAttestedHash: documents.ownerAttestedHash, trashedAt: documents.trashedAt })
    .from(documents).where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, guidanceDocId))).get();
  if (!doc) throw new InkadeError("NOT_FOUND", `Document "${guidanceDocId}" not found`);
  if (doc.trashedAt !== null || doc.trustTier !== "owner_authored" || doc.ownerAttestedHash === null) {
    throw new InkadeError("VALIDATION_ERROR", `Guidance document "${guidanceDocId}" must be active, owner_authored, and owner-attested`);
  }
}

function emitSpaceSync(ctx: SqliteRepoContext, workspaceId: string, spaceId: SpaceId, op: "put" | "del", ts?: string): void {
  recordSyncChangeSync(ctx.sqlite, workspaceId, [{
    entityType: "space", entityId: spaceId, op, scopeRootType: "space", scopeRootId: spaceId, spaceId,
    ...(ts ? { occurredAt: ts } : {}),
  }]);
}

function computeSpaceSummarySync(
  ctx: SqliteRepoContext, workspaceId: WorkspaceId, spaceId: SpaceId, scope?: EntityScopePushdownFilter,
): SpaceSummaryResponse {
  const space = ctx.db.select({ id: spaces.id }).from(spaces)
    .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
  if (!space) throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);

  const docConds = buildEntityScopeConditions(workspaceId, ["document"], { ...scope, spaceId }, {
    workspaceCol: documents.workspaceId, spaceIdCol: documents.spaceId, entityIdCol: documents.id,
    fixedEntityType: "document", entitySubtypeCol: documents.kind, trashedAtCol: documents.trashedAt,
    visibilityCol: documents.visibility, trustTierCol: documents.trustTier, allowedVisibilities: ["user"],
  });
  const docCount = docConds
    ? Number(ctx.db.select({ c: count(documents.id) }).from(documents).where(and(...docConds)).get()?.c ?? 0)
    : 0;
  const pinnedRows = docConds
    ? ctx.db.select(DOCUMENT_SUMMARY_COLUMNS).from(documents).where(and(...docConds, eq(documents.pinned, true)))
        .orderBy(desc(documents.updatedAt), asc(documents.id)).limit(50).all()
    : [];

  const taskConds = buildEntityScopeConditions(workspaceId, ["task"], { ...scope, spaceId, includeTrashed: false }, {
    workspaceCol: tasks.workspaceId, spaceIdCol: tasks.spaceId, entityIdCol: tasks.id,
    fixedEntityType: "task", entitySubtypeCol: tasks.sourceKind, trashedAtCol: tasks.trashedAt, trustTierCol: tasks.trustTier,
  });
  let openTaskCount = 0;
  let completedTaskCount = 0;
  if (taskConds) {
    const taskRows = ctx.db.select({ category: workflowStates.category, cnt: count(tasks.id) })
      .from(tasks).innerJoin(workflowStates, eq(tasks.statusId, workflowStates.id))
      .where(and(...taskConds)).groupBy(workflowStates.category).all();
    for (const r of taskRows) {
      if (r.category === "completed") completedTaskCount += Number(r.cnt);
      else if (r.category !== "canceled") openTaskCount += Number(r.cnt);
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
      if (r.status === "queued" || r.status === "running") activeThreadCount += Number(r.cnt);
      else if (r.status === "waiting_input") waitingThreadCount += Number(r.cnt);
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
          .where(and(...commentConds, isNull(entityComments.deletedAt), eq(entityComments.status, "open")))
          .get()?.cnt ?? 0,
      )
    : 0;

  return {
    spaceId, documentCount: docCount, openTaskCount, completedTaskCount,
    activeThreadCount, waitingThreadCount, openCommentCount,
    pinnedDocuments: hydrateDocumentRowsSync(ctx, pinnedRows, mapDocumentSummaryRow),
  };
}

export class SqliteSpaceRepo implements SpaceRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listSpaces(workspaceId: WorkspaceId, options?: ListSpacesOptions): Promise<readonly Space[]> {
    return syncToPromise(() => {
      const conds = [eq(spaces.workspaceId, workspaceId)];
      if (!options?.includeArchived) conds.push(isNull(spaces.archivedAt));
      return this.ctx.db.select().from(spaces).where(and(...conds))
        .orderBy(asc(spaces.sortOrder), asc(spaces.createdAt)).all().map(mapSpaceRow);
    });
  }

  getSpaceById(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<Space | null> {
    return syncToPromise(() => {
      const row = this.ctx.db.select().from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
      return row ? mapSpaceRow(row) : null;
    });
  }

  createSpace(workspaceId: WorkspaceId, input: CreateSpaceInput, options?: { readonly id?: SpaceId | undefined }): Promise<Space> {
    return this.ctx.tx.runAtomic(() => {
      const parentId = input.parentId ?? null;
      if (parentId !== null) {
        const parent = this.ctx.db.select({ id: spaces.id }).from(spaces)
          .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, parentId))).get();
        if (!parent) throw new InkadeError("NOT_FOUND", `Parent space "${parentId}" not found`);
      }
      assertGuidanceDocValidSync(this.ctx, workspaceId, input.guidanceDocId);

      const ts = nowIso();
      const baseSlug = slugifyTitle(input.slug ?? input.name);
      let slug = baseSlug;
      let counter = 2;
      while (this.ctx.db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.slug, slug))).get()) {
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
      this.ctx.db.insert(spaces).values(row).run();
      const spaceId = asSpaceId(row.id);
      registerEntityRootSync(this.ctx.db, { workspaceId, entityType: "space", entityId: row.id, spaceId, trashedAt: null });
      emitSpaceSync(this.ctx, workspaceId, spaceId, "put", ts);
      return mapSpaceRow(row);
    });
  }

  updateSpace(workspaceId: WorkspaceId, spaceId: SpaceId, input: UpdateSpaceInput): Promise<Space> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db.select().from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
      if (!current) throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);

      if (input.parentId !== undefined) assertSpaceCycleSync(this.ctx, workspaceId, spaceId, input.parentId);
      if (input.guidanceDocId !== undefined) assertGuidanceDocValidSync(this.ctx, workspaceId, input.guidanceDocId);
      if (input.slug !== undefined && input.slug !== current.slug) {
        const conflict = this.ctx.db.select({ id: spaces.id }).from(spaces)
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
      this.ctx.db.update(spaces).set({
        parentId: updated.parentId, name: updated.name, slug: updated.slug,
        icon: updated.icon, color: updated.color, defaultKind: updated.defaultKind,
        guidanceDocId: updated.guidanceDocId, sortOrder: updated.sortOrder, updatedAt: updated.updatedAt,
      }).where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).run();
      emitSpaceSync(this.ctx, workspaceId, asSpaceId(updated.id), "put", updated.updatedAt);
      return mapSpaceRow(updated);
    });
  }

  archiveSpace(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<Space> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db.select().from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
      if (!current) throw new InkadeError("NOT_FOUND", `Space "${spaceId}" not found`);
      const ts = nowIso();
      this.ctx.db.update(spaces).set({ archivedAt: ts, updatedAt: ts })
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).run();
      markEntityRootTrashedSync(this.ctx.db, workspaceId, "space", spaceId, ts);
      emitSpaceSync(this.ctx, workspaceId, spaceId, "put", ts);
      return mapSpaceRow({ ...current, archivedAt: ts, updatedAt: ts });
    });
  }

  deleteSpaceIfEmpty(workspaceId: WorkspaceId, spaceId: SpaceId): Promise<boolean> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db.select({ id: spaces.id }).from(spaces)
        .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).get();
      if (!existing) return false;
      const blockers = [
        this.ctx.db.select({ id: documents.id }).from(documents).where(and(eq(documents.workspaceId, workspaceId), eq(documents.spaceId, spaceId))).get(),
        this.ctx.db.select({ id: projects.id }).from(projects).where(and(eq(projects.workspaceId, workspaceId), eq(projects.spaceId, spaceId))).get(),
        this.ctx.db.select({ id: tasks.id }).from(tasks).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.spaceId, spaceId))).get(),
        this.ctx.db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.parentId, spaceId))).get(),
      ];
      if (blockers.some(Boolean)) return false;

      this.ctx.db.delete(spaces).where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, spaceId))).run();
      deleteEntityRootSync(this.ctx.db, workspaceId, "space", spaceId);
      emitSpaceSync(this.ctx, workspaceId, spaceId, "del");
      return true;
    });
  }

  getSpaceSummary(workspaceId: WorkspaceId, spaceId: SpaceId, scope?: EntityScopePushdownFilter): Promise<SpaceSummaryResponse> {
    return syncToPromise(() => computeSpaceSummarySync(this.ctx, workspaceId, spaceId, scope));
  }
}

export function createSqliteSpaceRepo(ctx: SqliteRepoContext): SpaceRepo {
  return new SqliteSpaceRepo(ctx);
}
