import { and, desc, eq, gte, isNotNull, isNull, lte, sql, type SQL } from "drizzle-orm";
import { asSpaceId, asWorkspaceId, CORE_ENTITY_TYPES, createId, CUSTOM_TYPE_RANGE_LOWER, CUSTOM_TYPE_RANGE_UPPER, extractEntityPropertyIndexRows, ID_PREFIXES, InkadeError, isCustomEntityType, jsonRecordSchema, parseJsonWithSchema, PROPERTY_SCHEMA_SCOPE_TYPES, resolveEffectivePropertySchema, type EntityPropertyIndexRow, type EntityPropertySchema, type OpenEntityType, type PropertyFieldDefinition, type PropertySchemaScopeType, type SpaceId, type SyncEntityType, type WorkspaceId, SYNC_CHANGELOG_OPS } from "@inkade/core";
import { documents, entityPropertyIndex, entityPropertySchemas, objects, projects, spaces, tasks, workspaces } from "../../../../schema/sqlite.ts";
import type { QueryEntityPropertyFilter, UpsertEntityPropertySchemaRepoInput } from "../object.store.ts";

interface OpenEntityRef {
  readonly entityType: OpenEntityType;
  readonly entityId: string;
}
import { IN_ARRAY_CHUNK_SIZE, nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapEntityPropertyIndexRow, mapEntityPropertySchemaRow } from "../../mappers/entities.ts";
import { buildEntityScopeConditions } from "../../scope-pushdown.ts";
import { recordSyncChangeSync } from "../../sync-tracker.ts";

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
  if (scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && scopeId) return { scopeRootType: CORE_ENTITY_TYPES.byKey.Space, scopeRootId: scopeId };
  if (scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project && scopeId) return { scopeRootType: CORE_ENTITY_TYPES.byKey.Project, scopeRootId: scopeId };
  return { scopeRootType: CORE_ENTITY_TYPES.byKey.EntityPropertySchema, scopeRootId: id };
}

function resolveEntitySchemaFields(
  schemaRows: readonly EntityPropertySchema[],
  spaceById: ReadonlyMap<string, typeof spaces.$inferSelect>,
  entityType: OpenEntityType,
  spaceId: string,
  projectId?: string | null,
): { readonly fields: readonly PropertyFieldDefinition[]; readonly schemaVersion: number } {
  const matching = schemaRows.filter((s) => s.entityType === entityType);
  const wsLayer = matching.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace);
  const spaceLayers = buildSpaceChain(spaceId, spaceById)
    .map((sid) => matching.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId === sid))
    .filter((s): s is EntityPropertySchema => Boolean(s));
  const projLayer = projectId ? matching.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project && s.scopeId === projectId) : undefined;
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

  if (filter.scope?.trashedOnly) conds.push(isNotNull(objects.trashedAt));
  else if (!filter.scope?.includeTrashed) conds.push(isNull(objects.trashedAt));

  if (filter.scope || filter.entityType === CORE_ENTITY_TYPES.byKey.Document || filter.entityType.startsWith("custom:")) {
    const entityCols =
      filter.entityType.startsWith("custom:")
        ? {
            visibilityCol: objects.visibility,
            trustTierCol: objects.trustTier,
          }
        : filter.entityType === CORE_ENTITY_TYPES.byKey.Document
        ? {
            entitySubtypeCol: documents.kind,
            visibilityCol: documents.visibility,
            trustTierCol: documents.trustTier,
          }
        : filter.entityType === CORE_ENTITY_TYPES.byKey.Task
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

export function createEntityPropertyStore(ctx: SqliteRepoContext) {
  return {
    listPropertySchemas(workspaceId: WorkspaceId, entityType?: OpenEntityType): Promise<readonly EntityPropertySchema[]> {
      return syncToPromise(() => {
        const conds: SQL[] = [eq(entityPropertySchemas.workspaceId, workspaceId)];
        if (entityType) conds.push(eq(entityPropertySchemas.entityType, entityType));
        return ctx.db.select().from(entityPropertySchemas).where(and(...conds)).orderBy(desc(entityPropertySchemas.updatedAt)).all().map(mapEntityPropertySchemaRow);
      });
    },

    getPropertySchema(
      workspaceId: WorkspaceId,
      target: { readonly entityType: OpenEntityType; readonly scopeType: PropertySchemaScopeType; readonly scopeId?: string | null | undefined },
    ): Promise<EntityPropertySchema | null> {
      return syncToPromise(() => {
        const scopeId = target.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace ? null : (target.scopeId?.trim() ?? "");
        if (target.scopeType !== PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace && !scopeId) return null;
        const row = ctx.db
          .select()
          .from(entityPropertySchemas)
          .where(and(eq(entityPropertySchemas.workspaceId, workspaceId), eq(entityPropertySchemas.entityType, target.entityType), eq(entityPropertySchemas.scopeType, target.scopeType), scopeId === null ? isNull(entityPropertySchemas.scopeId) : eq(entityPropertySchemas.scopeId, scopeId)))
          .get();
        return row ? mapEntityPropertySchemaRow(row) : null;
      });
    },

    upsertPropertySchema(workspaceId: WorkspaceId, input: UpsertEntityPropertySchemaRepoInput): Promise<EntityPropertySchema> {
      return ctx.tx.runAtomic(() => {
        const scopeId = input.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace ? null : (input.scopeId?.trim() ?? "");
      if (input.scopeType !== PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace && !scopeId) throw new InkadeError("VALIDATION_ERROR", `scopeId is required when scopeType is "${input.scopeType}"`);
        let resolvedSpaceId: SpaceId | null = input.spaceId ?? null;
        if (input.spaceId === undefined && scopeId) {
          if (input.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space) {
            resolvedSpaceId = asSpaceId(scopeId);
          } else if (input.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project) {
            const proj = ctx.db
              .select({ spaceId: projects.spaceId })
              .from(projects)
              .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, scopeId)))
              .get();
          if (!proj) throw new InkadeError("NOT_FOUND", `Project "${scopeId}" not found`);
            resolvedSpaceId = asSpaceId(proj.spaceId);
          }
        }

        const existing = ctx.db
          .select()
          .from(entityPropertySchemas)
          .where(and(eq(entityPropertySchemas.workspaceId, workspaceId), eq(entityPropertySchemas.entityType, input.entityType), eq(entityPropertySchemas.scopeType, input.scopeType), scopeId === null ? isNull(entityPropertySchemas.scopeId) : eq(entityPropertySchemas.scopeId, scopeId)))
          .get();

        const ts = nowIso();
        const fieldsJson = JSON.stringify(input.fields);
        let persisted: typeof entityPropertySchemas.$inferSelect;
        if (existing) {
          const updated = ctx.db
            .update(entityPropertySchemas)
            .set({ spaceId: resolvedSpaceId, fieldsJson, schemaVersion: existing.schemaVersion + 1, updatedAt: ts })
            .where(eq(entityPropertySchemas.id, existing.id))
            .returning()
            .get();
          if (!updated) {
            throw new InkadeError(
              "NOT_FOUND",
              `Entity property schema "${existing.id}" not found after update`,
            );
          }
          persisted = updated;
        } else {
          persisted = { id: input.id ?? createId(ID_PREFIXES.entityPropertySchema), workspaceId, spaceId: resolvedSpaceId, entityType: input.entityType, scopeType: input.scopeType, scopeId, fieldsJson, schemaVersion: 1, updatedAt: ts };
          ctx.db.insert(entityPropertySchemas).values(persisted).run();
        }

        const root = resolveSchemaSyncScopeRoot(persisted.id, input.scopeType, scopeId);
        recordSyncChangeSync(
          ctx.sqlite,
          workspaceId,
          [{ entityType: CORE_ENTITY_TYPES.byKey.EntityPropertySchema, entityId: persisted.id, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: root.scopeRootType, scopeRootId: root.scopeRootId, spaceId: resolvedSpaceId, entitySubtype: input.entityType, occurredAt: ts }],
          ts,
        );
        return mapEntityPropertySchemaRow(persisted);
      });
    },

    replaceEntityProperties(workspaceId: WorkspaceId, spaceId: SpaceId, target: OpenEntityRef, rows: readonly EntityPropertyIndexRow[]): Promise<void> {
      return ctx.tx.runAtomic(() => writeEntityPropertyRowsSync(ctx, workspaceId, spaceId, target, rows));
    },

    queryPropertyIndex(workspaceId: WorkspaceId, filter: QueryEntityPropertyFilter): Promise<readonly EntityPropertyIndexRow[]> {
      return syncToPromise(() => {
        const conds = buildPropertyFilterConditions(workspaceId, filter);
        if (!conds) return [];
        return ctx.db
          .select({ epi: entityPropertyIndex })
          .from(entityPropertyIndex)
          .innerJoin(objects, and(eq(objects.typeId, entityPropertyIndex.entityType), eq(objects.id, entityPropertyIndex.entityId)))
          .leftJoin(documents, and(eq(entityPropertyIndex.entityType, "document"), eq(documents.id, entityPropertyIndex.entityId)))
          .leftJoin(tasks, and(eq(entityPropertyIndex.entityType, "task"), eq(tasks.id, entityPropertyIndex.entityId)))
          .where(and(...conds))
          .all()
          .map((row) => mapEntityPropertyIndexRow(row.epi));
      });
    },

    reindexAllProperties(workspaceId?: WorkspaceId): Promise<number> {
      return ctx.tx.runAtomic(() => {
        if (workspaceId) return reindexWorkspaceSync(ctx, workspaceId);
        return ctx.db.select({ id: workspaces.id }).from(workspaces).all().reduce((sum, row) => sum + reindexWorkspaceSync(ctx, asWorkspaceId(row.id)), 0);
      });
    }
  };
}


function writeEntityPropertyRowsSync(ctx: SqliteRepoContext, workspaceId: WorkspaceId, spaceId: SpaceId, target: OpenEntityRef, rows: readonly EntityPropertyIndexRow[]): void {
  ctx.db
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
  for (let start = 0; start < mapped.length; start += IN_ARRAY_CHUNK_SIZE) {
    ctx.db.insert(entityPropertyIndex).values(mapped.slice(start, start + IN_ARRAY_CHUNK_SIZE)).run();
  }
}

interface WorkspacePropertyIndexContext {
  readonly schemaRows: readonly EntityPropertySchema[];
  readonly spaceById: ReadonlyMap<string, typeof spaces.$inferSelect>;
}

function loadWorkspacePropertyIndexContext(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
): WorkspacePropertyIndexContext {
  const schemaRows = ctx.db
    .select()
    .from(entityPropertySchemas)
    .where(eq(entityPropertySchemas.workspaceId, workspaceId))
    .all()
    .map(mapEntityPropertySchemaRow);
  const spaceById = new Map(
    ctx.db
      .select()
      .from(spaces)
      .where(eq(spaces.workspaceId, workspaceId))
      .all()
      .map((s) => [s.id, s]),
  );
  return { schemaRows, spaceById };
}

function indexCustomObjectPropertiesWithContextSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  spaceId: SpaceId | null,
  entityType: OpenEntityType,
  entityId: string,
  data: Record<string, unknown>,
  updatedAt: string,
  preloaded?: WorkspacePropertyIndexContext,
): number {
  if (!spaceId) return 0;
  const { schemaRows, spaceById } = preloaded ?? loadWorkspacePropertyIndexContext(ctx, workspaceId);
  const { fields, schemaVersion } = resolveEntitySchemaFields(
    schemaRows,
    spaceById,
    entityType,
    spaceId,
  );
  const rows = extractEntityPropertyIndexRows({
    workspaceId,
    spaceId,
    entityType,
    entityId,
    schemaVersion,
    updatedAt,
    properties: data,
    fields,
  });
  writeEntityPropertyRowsSync(ctx, workspaceId, spaceId, { entityType, entityId }, rows);
  return rows.length;
}

/** Indexes a `custom:*` object's `data_json` through the same 4-scope property schema resolver. */
export function indexCustomObjectPropertiesSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  spaceId: SpaceId | null,
  entityType: OpenEntityType,
  entityId: string,
  data: Record<string, unknown>,
  updatedAt: string,
): number {
  return indexCustomObjectPropertiesWithContextSync(
    ctx,
    workspaceId,
    spaceId,
    entityType,
    entityId,
    data,
    updatedAt,
  );
}

function reindexWorkspaceSync(ctx: SqliteRepoContext, workspaceId: WorkspaceId): number {
  const preloaded = loadWorkspacePropertyIndexContext(ctx, workspaceId);
  const { schemaRows, spaceById } = preloaded;

  let totalIndexed = 0;
  const indexEntity = (entityType: OpenEntityType, entityId: string, spaceId: string, rawPropsJson: string | null, updatedAt: string, projectId?: string | null): void => {
    const target: OpenEntityRef = { entityType, entityId };
    const parsedProps = rawPropsJson ? parseJsonWithSchema(rawPropsJson, jsonRecordSchema, null) : null;
    if (!parsedProps) {
      writeEntityPropertyRowsSync(ctx, workspaceId, asSpaceId(spaceId), target, []);
      return;
    }
    const { fields, schemaVersion } = resolveEntitySchemaFields(schemaRows, spaceById, entityType, spaceId, projectId);
    const rows = extractEntityPropertyIndexRows({ workspaceId, spaceId: asSpaceId(spaceId), entityType, entityId, schemaVersion, updatedAt, properties: parsedProps, fields });
    writeEntityPropertyRowsSync(ctx, workspaceId, asSpaceId(spaceId), target, rows);
    totalIndexed += rows.length;
  };

  for (const { doc } of ctx.db.select({ doc: documents }).from(documents).innerJoin(objects, and(eq(objects.typeId, "document"), eq(objects.id, documents.id))).where(and(eq(documents.workspaceId, workspaceId), isNull(documents.trashedAt))).all()) {
    indexEntity("document", doc.id, doc.spaceId, doc.propertiesJson, doc.updatedAt);
  }
  for (const { task } of ctx.db.select({ task: tasks }).from(tasks).innerJoin(objects, and(eq(objects.typeId, "task"), eq(objects.id, tasks.id))).where(and(eq(tasks.workspaceId, workspaceId), isNull(tasks.trashedAt))).all()) {
    indexEntity("task", task.id, task.spaceId, task.propertiesJson, task.updatedAt, task.projectId);
  }
  for (const { project } of ctx.db.select({ project: projects }).from(projects).innerJoin(objects, and(eq(objects.typeId, "project"), eq(objects.id, projects.id))).where(and(eq(projects.workspaceId, workspaceId), isNull(projects.archivedAt))).all()) {
    indexEntity("project", project.id, project.spaceId, project.propertiesJson, project.updatedAt, project.id);
  }
  const customRows = ctx.db
    .select()
    .from(objects)
    .where(
      and(
        eq(objects.workspaceId, workspaceId),
        isNull(objects.deletedAt),
        sql`${objects.typeId} >= ${CUSTOM_TYPE_RANGE_LOWER} AND ${objects.typeId} < ${CUSTOM_TYPE_RANGE_UPPER}`,
      ),
    )
    .all();
  for (const obj of customRows) {
    if (!isCustomEntityType(obj.typeId)) continue;
    const data = parseJsonWithSchema(obj.dataJson, jsonRecordSchema, {});
    totalIndexed += indexCustomObjectPropertiesWithContextSync(
      ctx,
      workspaceId,
      obj.spaceId ? asSpaceId(obj.spaceId) : null,
      obj.typeId,
      obj.id,
      data,
      obj.updatedAt,
      preloaded,
    );
  }
  return totalIndexed;
}
