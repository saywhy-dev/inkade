import {
  asSpaceId,
  asWorkspaceId,
  CORE_ENTITY_TYPES,
  extractEntityPropertyIndexRows,
  isOpenEntityType,
  PROPERTY_SCHEMA_SCOPE_TYPES,
  resolveEffectivePropertySchema,
  stripTagPrefix,
  type OpenEntityType,
  type PropertyFieldDefinition,
  type PropertySchemaScopeType,
} from "@inkade/core";
import type { ReplicaQueryEntity, SqliteBatchStatement, SqliteExecutor } from "../types/index.ts";
import {
  mapReplicaEntityRow,
  SELECT_REPLICA_ENTITY_COLUMNS,
  type ReplicaEntityRow,
} from "./replica-mappers.ts";
import { isSqlitePlainRecord, parseJsonUnknown, runSqliteBatchInTx } from "./tx.ts";

interface ParsedSchemaEntry {
  readonly entityType: string;
  readonly scopeType: PropertySchemaScopeType;
  readonly scopeId: string | null;
  readonly schemaVersion: number;
  readonly fields: readonly PropertyFieldDefinition[];
}

function readStringField(record: Record<string, unknown>, key: string): string | null {
  const val = record[key];
  return typeof val === "string" ? val : null;
}

function readBooleanBool(val: boolean | null | undefined): number | null {
  if (val === null || val === undefined) return null;
  return val ? 1 : 0;
}

export function extractReplicaEntityProperties(
  entry: Pick<ReplicaQueryEntity, "entityType" | "data">,
): Readonly<Record<string, unknown>> | null {
  if (!isSqlitePlainRecord(entry.data)) return null;
  const props = entry.data["properties"];
  if (isSqlitePlainRecord(props)) return props;
  if (entry.entityType.startsWith("custom:") && isSqlitePlainRecord(entry.data["data"])) {
    return entry.data["data"];
  }
  return null;
}

function parseRowDataRecord(row: Record<string, unknown>): Record<string, unknown> | null {
  const rawJson = row["data_json"];
  if (typeof rawJson !== "string") return null;
  const parsed = parseJsonUnknown(rawJson);
  return isSqlitePlainRecord(parsed) ? parsed : null;
}

function parseSchemaEntryFromData(data: Record<string, unknown>): ParsedSchemaEntry | null {
  if (data["deletedAt"] !== null && data["deletedAt"] !== undefined) {
    return null;
  }
  const entityType = readStringField(data, "entityType");
  const scopeTypeRaw = readStringField(data, "scopeType");
  const rawFields = data["fields"];
  if (
    !entityType ||
    (scopeTypeRaw !== "workspace" &&
      scopeTypeRaw !== "space" &&
      scopeTypeRaw !== "project" &&
      scopeTypeRaw !== "template") ||
    !Array.isArray(rawFields)
  ) {
    return null;
  }
  const fields = rawFields.filter(
    (f): f is PropertyFieldDefinition =>
      isSqlitePlainRecord(f) && typeof f["key"] === "string" && typeof f["type"] === "string",
  );
  const rawVersion = data["schemaVersion"];
  const schemaVersion = typeof rawVersion === "number" && Number.isFinite(rawVersion) ? rawVersion : 1;
  return {
    entityType,
    scopeType: scopeTypeRaw,
    scopeId: readStringField(data, "scopeId"),
    schemaVersion,
    fields,
  };
}

export interface ReplicaSchemaCatalog {
  readonly schemas: readonly ParsedSchemaEntry[];
  readonly spaceParentById: ReadonlyMap<string, string | null>;
}

export const REPLICA_SCHEMA_CATALOG_QUERIES = [
  "SELECT data_json FROM local_replica_entities WHERE entity_type = 'entity_property_schema'",
  "SELECT entity_id, data_json FROM local_replica_entities WHERE entity_type = 'space'",
] as const;

export function buildReplicaSchemaCatalog(
  schemaRows: readonly Record<string, unknown>[],
  spaceRows: readonly Record<string, unknown>[],
): ReplicaSchemaCatalog {
  const schemas: ParsedSchemaEntry[] = [];
  for (const row of schemaRows) {
    const data = parseRowDataRecord(row);
    if (!data) continue;
    const parsed = parseSchemaEntryFromData(data);
    if (parsed) schemas.push(parsed);
  }

  const spaceParentById = new Map<string, string | null>();
  for (const row of spaceRows) {
    const entityId = row["entity_id"];
    if (typeof entityId !== "string") continue;
    const data = parseRowDataRecord(row);
    const parentId = data ? readStringField(data, "parentId") : null;
    spaceParentById.set(entityId, parentId);
  }

  return { schemas, spaceParentById };
}

export async function loadReplicaSchemaCatalogInTx(
  tx: SqliteExecutor,
): Promise<ReplicaSchemaCatalog> {
  const [schemaRows, spaceRows] = await Promise.all([
    tx.all<Record<string, unknown>>(REPLICA_SCHEMA_CATALOG_QUERIES[0]),
    tx.all<Record<string, unknown>>(REPLICA_SCHEMA_CATALOG_QUERIES[1]),
  ]);
  return buildReplicaSchemaCatalog(schemaRows, spaceRows);
}

function buildReplicaSpaceChain(
  spaceId: string | null,
  spaceParentById: ReadonlyMap<string, string | null>,
): string[] {
  if (!spaceId) return [];
  const chain: string[] = [];
  const visited = new Set<string>();
  let cur: string | null = spaceId;
  while (cur && !visited.has(cur)) {
    visited.add(cur);
    chain.push(cur);
    cur = spaceParentById.get(cur) ?? null;
  }
  return chain.reverse();
}

function collectDescendantSpaceIds(
  spaceParentById: ReadonlyMap<string, string | null>,
  rootSpaceIds: ReadonlySet<string>,
): Set<string> {
  const childrenByParent = new Map<string, string[]>();
  for (const [id, parentId] of spaceParentById.entries()) {
    if (!parentId) continue;
    const list = childrenByParent.get(parentId) ?? [];
    list.push(id);
    childrenByParent.set(parentId, list);
  }

  const affected = new Set<string>();
  const queue = [...rootSpaceIds];
  while (queue.length > 0) {
    const cur = queue.shift();
    if (!cur || affected.has(cur)) continue;
    affected.add(cur);
    for (const childId of childrenByParent.get(cur) ?? []) {
      if (!affected.has(childId)) queue.push(childId);
    }
  }
  return affected;
}

export function buildRebuildEntityPropertyIndexStatements(
  entry: ReplicaQueryEntity,
  catalog: ReplicaSchemaCatalog,
): SqliteBatchStatement[] {
  const stmts: SqliteBatchStatement[] = [
    {
      kind: "run",
      sql: "DELETE FROM local_replica_property_index WHERE entity_key = ?",
      params: [entry.key],
    },
  ];

  const properties = extractReplicaEntityProperties(entry);
  if (!properties || Object.keys(properties).length === 0) return stmts;

  const matching = catalog.schemas.filter((s) => s.entityType === entry.entityType);
  if (matching.length === 0) return stmts;

  const wsLayer = matching.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Workspace);
  const spaceChainIds = buildReplicaSpaceChain(entry.spaceId, catalog.spaceParentById);
  const spaceLayers = spaceChainIds
    .map((sid) => matching.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Space && s.scopeId === sid))
    .filter((s): s is ParsedSchemaEntry => Boolean(s));
  const projectId = isSqlitePlainRecord(entry.data)
    ? readStringField(entry.data, "projectId")
    : null;
  const projLayer = projectId
    ? matching.find((s) => s.scopeType === PROPERTY_SCHEMA_SCOPE_TYPES.byKey.Project && s.scopeId === projectId)
    : undefined;

  const fields = resolveEffectivePropertySchema({
    workspace: wsLayer?.fields,
    spaceChain: spaceLayers.map((l) => l.fields),
    project: projLayer?.fields,
  });
  if (fields.length === 0) return stmts;

  const schemaVersion = Math.max(
    1,
    wsLayer?.schemaVersion ?? 1,
    ...spaceLayers.map((l) => l.schemaVersion),
    projLayer?.schemaVersion ?? 1,
  );

  const rows = extractEntityPropertyIndexRows({
    workspaceId: asWorkspaceId("ws_replica"),
    spaceId: asSpaceId(entry.spaceId ?? "spc_none"),
    entityType: entry.entityType,
    entityId: entry.entityId,
    schemaVersion,
    updatedAt: entry.updatedAt,
    properties,
    fields,
  });

  for (const row of rows) {
    stmts.push({
      kind: "run",
      sql: `INSERT INTO local_replica_property_index (
         entity_key, entity_type, entity_id, space_id, field_key, value_index,
         value_text, value_num_int, value_date, value_bool, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      params: [
        entry.key,
        entry.entityType,
        entry.entityId,
        entry.spaceId,
        row.fieldKey,
        row.valueIndex,
        row.valueText,
        row.valueNumInt,
        row.valueDate,
        readBooleanBool(row.valueBool),
        row.updatedAt,
      ],
    });
  }
  return stmts;
}

export async function rebuildEntityPropertyIndexInTx(
  tx: SqliteExecutor,
  entry: ReplicaQueryEntity,
  catalog: ReplicaSchemaCatalog,
): Promise<void> {
  await runSqliteBatchInTx(tx, buildRebuildEntityPropertyIndexStatements(entry, catalog));
}

export function buildSyncReplicaEntityTagsStatements(
  entry: ReplicaQueryEntity,
): SqliteBatchStatement[] {
  const stmts: SqliteBatchStatement[] = [
    {
      kind: "run",
      sql: "DELETE FROM local_replica_tags WHERE source_entity_key = ?",
      params: [entry.key],
    },
  ];
  if (!isSqlitePlainRecord(entry.data)) return stmts;

  if (entry.entityType === CORE_ENTITY_TYPES.byKey.EntityTag) {
    if (entry.data["deletedAt"] !== null && entry.data["deletedAt"] !== undefined) {
      return stmts;
    }
    const targetType = readStringField(entry.data, "entityType");
    const targetId = readStringField(entry.data, "entityId");
    const rawTagKey = readStringField(entry.data, "tagKey");
    const cleanTag = rawTagKey ? stripTagPrefix(rawTagKey).trim() : "";
    if (!targetType || !targetId || !cleanTag) return stmts;
    stmts.push({
      kind: "run",
      sql: `INSERT OR REPLACE INTO local_replica_tags (entity_type, entity_id, tag_key, source_entity_key)
       VALUES (?, ?, ?, ?)`,
      params: [targetType, targetId, cleanTag, entry.key],
    });
    return stmts;
  }

  const rawTags = entry.data["tags"];
  if (!Array.isArray(rawTags)) return stmts;
  for (const raw of rawTags) {
    if (typeof raw !== "string") continue;
    const clean = stripTagPrefix(raw).trim();
    if (!clean) continue;
    stmts.push({
      kind: "run",
      sql: `INSERT OR IGNORE INTO local_replica_tags (entity_type, entity_id, tag_key, source_entity_key)
       VALUES (?, ?, ?, ?)`,
      params: [entry.entityType, entry.entityId, clean, entry.key],
    });
  }
  return stmts;
}

export async function syncReplicaEntityTagsInTx(
  tx: SqliteExecutor,
  entry: ReplicaQueryEntity,
): Promise<void> {
  await runSqliteBatchInTx(tx, buildSyncReplicaEntityTagsStatements(entry));
}

export async function deletePropertyAndTagIndexesForKeysInTx(
  tx: SqliteExecutor,
  keys: readonly string[],
): Promise<void> {
  if (keys.length === 0) return;
  const stmts: SqliteBatchStatement[] = [];
  for (let offset = 0; offset < keys.length; offset += 400) {
    const chunk = keys.slice(offset, offset + 400);
    if (chunk.length === 0) continue;
    const placeholders = chunk.map(() => "?").join(", ");
    stmts.push(
      {
        kind: "run",
        sql: `DELETE FROM local_replica_property_index WHERE entity_key IN (${placeholders})`,
        params: chunk,
      },
      {
        kind: "run",
        sql: `DELETE FROM local_replica_tags WHERE source_entity_key IN (${placeholders})`,
        params: chunk,
      },
    );
    for (const key of chunk) {
      const sep = key.lastIndexOf(":");
      if (sep <= 0) continue;
      const eType = key.slice(0, sep);
      const eId = key.slice(sep + 1);
      if (eType === "entity_tag") continue;
      stmts.push({
        kind: "run",
        sql: "DELETE FROM local_replica_tags WHERE entity_type = ? AND entity_id = ?",
        params: [eType, eId],
      });
    }
  }
  await runSqliteBatchInTx(tx, stmts);
}

export async function reconcileSchemaAndSpaceDriftInTx(
  tx: SqliteExecutor,
  touchedSchemaTargetTypes: ReadonlySet<string>,
  touchedSpaceIds: ReadonlySet<string>,
  alreadyReindexedKeys: ReadonlySet<string>,
): Promise<void> {
  if (touchedSchemaTargetTypes.size === 0 && touchedSpaceIds.size === 0) {
    return;
  }

  const catalog = await loadReplicaSchemaCatalogInTx(tx);
  const candidatesByKey = new Map<string, ReplicaEntityRow>();

  if (touchedSchemaTargetTypes.size > 0) {
    if (touchedSchemaTargetTypes.has("*")) {
      const rows = await tx.all<ReplicaEntityRow>(
        `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS} FROM local_replica_entities
         WHERE entity_type NOT IN ('space', 'entity_property_schema', 'entity_tag', 'entity_link', 'outline_node')`,
      );
      for (const row of rows) candidatesByKey.set(row.entity_key, row);
    } else {
      const types = [...touchedSchemaTargetTypes];
      const placeholders = types.map(() => "?").join(", ");
      const rows = await tx.all<ReplicaEntityRow>(
        `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS} FROM local_replica_entities
         WHERE entity_type IN (${placeholders})`,
        types,
      );
      for (const row of rows) candidatesByKey.set(row.entity_key, row);
    }
  }

  if (touchedSpaceIds.size > 0) {
    const affectedSpaces = collectDescendantSpaceIds(catalog.spaceParentById, touchedSpaceIds);
    const spaceList = [...affectedSpaces];
    for (let offset = 0; offset < spaceList.length; offset += 400) {
      const chunk = spaceList.slice(offset, offset + 400);
      const placeholders = chunk.map(() => "?").join(", ");
      const rows = await tx.all<ReplicaEntityRow>(
        `SELECT ${SELECT_REPLICA_ENTITY_COLUMNS} FROM local_replica_entities
         WHERE space_id IN (${placeholders})
           AND entity_type NOT IN ('space', 'entity_property_schema', 'entity_tag', 'entity_link', 'outline_node')`,
        chunk,
      );
      for (const row of rows) candidatesByKey.set(row.entity_key, row);
    }
  }

  const batchStmts: SqliteBatchStatement[] = [];
  for (const row of candidatesByKey.values()) {
    if (alreadyReindexedKeys.has(row.entity_key)) continue;
    batchStmts.push(...buildRebuildEntityPropertyIndexStatements(mapReplicaEntityRow(row), catalog));
  }
  await runSqliteBatchInTx(tx, batchStmts);
}

export function extractSchemaTargetEntityType(entry: ReplicaQueryEntity): OpenEntityType | "*" {
  if (isSqlitePlainRecord(entry.data)) {
    const raw = entry.data["entityType"];
    if (typeof raw === "string" && isOpenEntityType(raw)) {
      return raw;
    }
  }
  return "*";
}
