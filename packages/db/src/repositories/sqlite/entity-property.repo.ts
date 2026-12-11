import { and, desc, eq, gte, isNotNull, isNull, lte, type SQL } from "drizzle-orm";
import {
  asSpaceId,
  asWorkspaceId,
  createId,
  extractEntityPropertyIndexRows,
  ID_PREFIXES,
  InkadeError,
  jsonRecordSchema,
  parseJsonWithSchema,
  resolveEffectivePropertySchema,
  type EntityPropertyIndexRow,
  type EntityPropertySchema,
  type EntityRef,
  type EntityType,
  type PropertyFieldDefinition,
  type PropertySchemaScopeType,
  type SpaceId,
  type SyncEntityType,
  type WorkspaceId,
} from "@inkade/core";
import { documents, entityPropertyIndex, entityPropertySchemas, entityRoots, projects, spaces, tasks, workspaces } from "../../schema/sqlite.ts";
import type { EntityPropertyRepo, QueryEntityPropertyFilter, UpsertEntityPropertySchemaRepoInput } from "../ports/entity.port.ts";
import { chunkIdsForInArray, nowIso, syncToPromise, type SqliteRepoContext } from "./helpers/index.ts";
import { mapEntityPropertyIndexRow, mapEntityPropertySchemaRow } from "./mappers/entities.ts";
import { buildEntityScopeConditions } from "./scope-pushdown.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

function buildSpaceChain(spaceId: string, spaceById: ReadonlyMap<string, typeof spaces.$inferSelect>): string[] {
  const chain: string[] = [];
  const visited = new Set<string>();
  let cur: string | null = spaceId;
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    chain.push(cur);
    cur = spaceById.get(cur)?.parentId ?? null;
  }
  return chain.reverse();
}

function resolveSchemaSyncScopeRoot(
  id: string,
  scopeType: PropertySchemaScopeType,
  scopeId: string | null,
): { readonly scopeRootType: SyncEntityType; readonly scopeRootId: string } {
  if (scopeType === "space" && scopeId) return { scopeRootType: "space", scopeRootId: scopeId };
  if (scopeType === "project" && scopeId) return { scopeRootType: "project", scopeRootId: scopeId };
  return { scopeRootType: "entity_property_schema", scopeRootId: id };
}

function resolveEntitySchemaFields(
  schemaRows: readonly EntityPropertySchema[],
  spaceById: ReadonlyMap<string, typeof spaces.$inferSelect>,
  entityType: EntityType,
  spaceId: string,
  projectId?: string | null,
): { readonly fields: readonly PropertyFieldDefinition[]; readonly schemaVersion: number } {
  const matching = schemaRows.filter((s) => s.entityType === entityType);
  const wsLayer = matching.find((s) => s.scopeType === "workspace");
  const spaceLayers = buildSpaceChain(spaceId, spaceById)
    .map((sid) => matching.find((s) => s.scopeType === "space" && s.scopeId === sid))
    .filter((s): s is EntityPropertySchema => Boolean(s));
  const projLayer = projectId ? matching.find((s) => s.scopeType === "project" && s.scopeId === projectId) : undefined;
  return {
    fields: resolveEffectivePropertySchema({ workspace: wsLayer, spaceChain: spaceLayers, project: projLayer }),
    schemaVersion: Math.max(1, wsLayer?.schemaVersion ?? 1, ...spaceLayers.map((s) => s.schemaVersion), projLayer?.schemaVersion ?? 1),
  };
}

function buildPropertyFilterConditions(workspaceId: WorkspaceId, filter: QueryEntityPropertyFilter): SQL[] | null {
  const conds: SQL[] = [
    eq(entityPropertyIndex.workspaceId, workspaceId),
    eq(entityPropertyIndex.entityType, filter.entityType),
    eq(entityPropertyIndex.fieldKey, filter.fieldKey),
  ];
  if (filter.valueText !== undefined) conds.push(eq(entityPropertyIndex.valueText, filter.valueText));
  if (filter.valueNumIntMin !== undefined) conds.push(gte(entityPropertyIndex.valueNumInt, filter.valueNumIntMin));
  if (filter.valueNumIntMax !== undefined) conds.push(lte(entityPropertyIndex.valueNumInt, filter.valueNumIntMax));
  if (filter.valueDateFrom !== undefined) conds.push(gte(entityPropertyIndex.valueDate, filter.valueDateFrom));
  if (filter.valueDateTo !== undefined) conds.push(lte(entityPropertyIndex.valueDate, filter.valueDateTo));
  if (filter.valueBool !== undefined) conds.push(eq(entityPropertyIndex.valueBool, filter.valueBool));

  if (filter.scope?.trashedOnly) conds.push(isNotNull(entityRoots.trashedAt));
  else if (!filter.scope?.includeTrashed) conds.push(isNull(entityRoots.trashedAt));

  if (filter.scope || filter.entityType === "document") {
    const entityCols =
      filter.entityType === "document"
        ? {
            entitySubtypeCol: documents.kind,
            visibilityCol: documents.visibility,
            trustTierCol: documents.trustTier,
          }
        : filter.entityType === "task"
          ? {
              entitySubtypeCol: tasks.sourceKind,
              trustTierCol: tasks.trustTier,
            }
          : {};
    const scopeConds = buildEntityScopeConditions(workspaceId, [filter.entityType], filter.scope, {
      workspaceCol: entityPropertyIndex.workspaceId,
      entityIdCol: entityPropertyIndex.entityId,
      fixedEntityType: filter.entityType,
      spaceIdCol: entityPropertyIndex.spaceId,
      ...entityCols,
    });
    if (!scopeConds) return null;
    conds.push(...scopeConds);
  }
  return conds;
}

export class SqliteEntityPropertyRepo implements EntityPropertyRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listPropertySchemas(workspaceId: WorkspaceId, entityType?: EntityType): Promise<readonly EntityPropertySchema[]> {
    return syncToPromise(() => {
      const conds: SQL[] = [eq(entityPropertySchemas.workspaceId, workspaceId)];
      if (entityType) conds.push(eq(entityPropertySchemas.entityType, entityType));
      return this.ctx.db.select().from(entityPropertySchemas).where(and(...conds)).orderBy(desc(entityPropertySchemas.updatedAt)).all().map(mapEntityPropertySchemaRow);
    });
  }

  getPropertySchema(
    workspaceId: WorkspaceId,
    target: { readonly entityType: EntityType; readonly scopeType: PropertySchemaScopeType; readonly scopeId?: string | null | undefined },
  ): Promise<EntityPropertySchema | null> {
    return syncToPromise(() => {
      const scopeId = target.scopeType === "workspace" ? null : (target.scopeId?.trim() ?? "");
      if (target.scopeType !== "workspace" && !scopeId) return null;
      const row = this.ctx.db
        .select()
        .from(entityPropertySchemas)
        .where(and(eq(entityPropertySchemas.workspaceId, workspaceId), eq(entityPropertySchemas.entityType, target.entityType), eq(entityPropertySchemas.scopeType, target.scopeType), scopeId === null ? isNull(entityPropertySchemas.scopeId) : eq(entityPropertySchemas.scopeId, scopeId)))
        .get();
      return row ? mapEntityPropertySchemaRow(row) : null;
    });
  }

  upsertPropertySchema(workspaceId: WorkspaceId, input: UpsertEntityPropertySchemaRepoInput): Promise<EntityPropertySchema> {
    return this.ctx.tx.runAtomic(() => {
      const scopeId = input.scopeType === "workspace" ? null : (input.scopeId?.trim() ?? "");
      if (input.scopeType !== "workspace" && !scopeId) throw new InkadeError("VALIDATION_ERROR", `scopeId is required when scopeType is "${input.scopeType}"`);
      let resolvedSpaceId: SpaceId | null = input.spaceId ?? null;
      if (input.spaceId === undefined && scopeId) {
        if (input.scopeType === "space") {
          resolvedSpaceId = asSpaceId(scopeId);
        } else if (input.scopeType === "project") {
          const proj = this.ctx.db
            .select({ spaceId: projects.spaceId })
            .from(projects)
            .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, scopeId)))
            .get();
          if (!proj) throw new InkadeError("NOT_FOUND", `Project "${scopeId}" not found`);
          resolvedSpaceId = asSpaceId(proj.spaceId);
        }
      }

      const existing = this.ctx.db
        .select()
        .from(entityPropertySchemas)
        .where(and(eq(entityPropertySchemas.workspaceId, workspaceId), eq(entityPropertySchemas.entityType, input.entityType), eq(entityPropertySchemas.scopeType, input.scopeType), scopeId === null ? isNull(entityPropertySchemas.scopeId) : eq(entityPropertySchemas.scopeId, scopeId)))
        .get();

      const ts = nowIso();
      const fieldsJson = JSON.stringify(input.fields);
      let persisted: typeof entityPropertySchemas.$inferSelect;
      if (existing) {
        persisted = this.ctx.db
          .update(entityPropertySchemas)
          .set({ spaceId: resolvedSpaceId, fieldsJson, schemaVersion: existing.schemaVersion + 1, updatedAt: ts })
          .where(eq(entityPropertySchemas.id, existing.id))
          .returning()
          .get()!;
      } else {
        persisted = { id: input.id ?? createId(ID_PREFIXES.entityPropertySchema), workspaceId, spaceId: resolvedSpaceId, entityType: input.entityType, scopeType: input.scopeType, scopeId, fieldsJson, schemaVersion: 1, updatedAt: ts };
        this.ctx.db.insert(entityPropertySchemas).values(persisted).run();
      }

      const root = resolveSchemaSyncScopeRoot(persisted.id, input.scopeType, scopeId);
      recordSyncChangeSync(
        this.ctx.sqlite,
        workspaceId,
        [{ entityType: "entity_property_schema", entityId: persisted.id, op: "put", scopeRootType: root.scopeRootType, scopeRootId: root.scopeRootId, spaceId: resolvedSpaceId, entitySubtype: input.entityType, occurredAt: ts }],
        ts,
      );
      return mapEntityPropertySchemaRow(persisted);
    });
  }

  private writeEntityPropertyRowsSync(workspaceId: WorkspaceId, spaceId: SpaceId, target: EntityRef, rows: readonly EntityPropertyIndexRow[]): void {
    this.ctx.db
      .delete(entityPropertyIndex)
      .where(and(eq(entityPropertyIndex.workspaceId, workspaceId), eq(entityPropertyIndex.entityType, target.entityType), eq(entityPropertyIndex.entityId, target.entityId)))
      .run();
    if (rows.length === 0) return;

    const mapped = rows.map((row) => ({
      workspaceId,
      spaceId,
      entityType: target.entityType,
      entityId: target.entityId,
      fieldKey: row.fieldKey,
      valueIndex: row.valueIndex,
      valueText: row.valueText,
      valueNum: row.valueNum,
      valueNumInt: row.valueNumInt,
      valueDate: row.valueDate,
      valueBool: row.valueBool,
      schemaVersion: row.schemaVersion,
      updatedAt: row.updatedAt,
    }));
    for (const chunk of chunkIdsForInArray(mapped.map((_, i) => String(i)))) {
      this.ctx.db.insert(entityPropertyIndex).values(chunk.map((idxStr) => mapped[Number(idxStr)]!)).run();
    }
  }

  replaceEntityProperties(workspaceId: WorkspaceId, spaceId: SpaceId, target: EntityRef, rows: readonly EntityPropertyIndexRow[]): Promise<void> {
    return this.ctx.tx.runAtomic(() => this.writeEntityPropertyRowsSync(workspaceId, spaceId, target, rows));
  }

  queryPropertyIndex(workspaceId: WorkspaceId, filter: QueryEntityPropertyFilter): Promise<readonly EntityPropertyIndexRow[]> {
    return syncToPromise(() => {
      const conds = buildPropertyFilterConditions(workspaceId, filter);
      if (!conds) return [];
      return this.ctx.db
        .select({ epi: entityPropertyIndex })
        .from(entityPropertyIndex)
        .innerJoin(entityRoots, and(eq(entityRoots.entityType, entityPropertyIndex.entityType), eq(entityRoots.entityId, entityPropertyIndex.entityId)))
        .leftJoin(documents, and(eq(entityPropertyIndex.entityType, "document"), eq(documents.id, entityPropertyIndex.entityId)))
        .leftJoin(tasks, and(eq(entityPropertyIndex.entityType, "task"), eq(tasks.id, entityPropertyIndex.entityId)))
        .where(and(...conds))
        .all()
        .map((row) => mapEntityPropertyIndexRow(row.epi));
    });
  }

  private reindexWorkspaceSync(workspaceId: WorkspaceId): number {
    const schemaRows = this.ctx.db.select().from(entityPropertySchemas).where(eq(entityPropertySchemas.workspaceId, workspaceId)).all().map(mapEntityPropertySchemaRow);
    const spaceById = new Map(this.ctx.db.select().from(spaces).where(eq(spaces.workspaceId, workspaceId)).all().map((s) => [s.id, s]));

    let totalIndexed = 0;
    const indexEntity = (entityType: EntityType, entityId: string, spaceId: string, rawPropsJson: string | null, updatedAt: string, projectId?: string | null): void => {
      const target: EntityRef = { entityType, entityId };
      const parsedProps = rawPropsJson ? parseJsonWithSchema(rawPropsJson, jsonRecordSchema, null) : null;
      if (!parsedProps) {
        this.writeEntityPropertyRowsSync(workspaceId, asSpaceId(spaceId), target, []);
        return;
      }
      const { fields, schemaVersion } = resolveEntitySchemaFields(schemaRows, spaceById, entityType, spaceId, projectId);
      const rows = extractEntityPropertyIndexRows({ workspaceId, spaceId: asSpaceId(spaceId), entityType, entityId, schemaVersion, updatedAt, properties: parsedProps, fields });
      this.writeEntityPropertyRowsSync(workspaceId, asSpaceId(spaceId), target, rows);
      totalIndexed += rows.length;
    };

    for (const { doc } of this.ctx.db.select({ doc: documents }).from(documents).innerJoin(entityRoots, and(eq(entityRoots.entityType, "document"), eq(entityRoots.entityId, documents.id))).where(and(eq(documents.workspaceId, workspaceId), isNull(documents.trashedAt))).all()) {
      indexEntity("document", doc.id, doc.spaceId, doc.propertiesJson, doc.updatedAt);
    }
    for (const { task } of this.ctx.db.select({ task: tasks }).from(tasks).innerJoin(entityRoots, and(eq(entityRoots.entityType, "task"), eq(entityRoots.entityId, tasks.id))).where(and(eq(tasks.workspaceId, workspaceId), isNull(tasks.trashedAt))).all()) {
      indexEntity("task", task.id, task.spaceId, task.propertiesJson, task.updatedAt, task.projectId);
    }
    for (const { project } of this.ctx.db.select({ project: projects }).from(projects).innerJoin(entityRoots, and(eq(entityRoots.entityType, "project"), eq(entityRoots.entityId, projects.id))).where(and(eq(projects.workspaceId, workspaceId), isNull(projects.archivedAt))).all()) {
      indexEntity("project", project.id, project.spaceId, project.propertiesJson, project.updatedAt, project.id);
    }
    return totalIndexed;
  }

  reindexAllProperties(workspaceId?: WorkspaceId): Promise<number> {
    return this.ctx.tx.runAtomic(() => {
      if (workspaceId) return this.reindexWorkspaceSync(workspaceId);
      return this.ctx.db.select({ id: workspaces.id }).from(workspaces).all().reduce((sum, row) => sum + this.reindexWorkspaceSync(asWorkspaceId(row.id)), 0);
    });
  }
}

export function createSqliteEntityPropertyRepo(ctx: SqliteRepoContext): EntityPropertyRepo {
  return new SqliteEntityPropertyRepo(ctx);
}
