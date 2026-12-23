import { and, eq, inArray } from "drizzle-orm";
import {
  CORE_ENTITY_TYPES,
  InkadeError,
  type ContentTrustTier,
  type DocumentRecord,
  type DocumentTriageState,
  type EntityRef,
  type ObjectRecord,
  type OpenEntityType,
  type ProjectRecord,
  type SpaceId,
  type TaskRecord,
  type WorkspaceId,
} from "@inkade/core";
import { documentTriage, documents, objects, outlineNodes, projects, tasks } from "../../../../schema/sqlite.ts";
import { chunkIdsForInArray, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";
import { mapObjectRow } from "../../mappers/entities.ts";
import { mapDocumentRow } from "../../mappers/documents.ts";
import { withProjectedReadingMinutes } from "../prose-tree/document-helpers.ts";
import { mapProjectRow, mapTaskRow } from "../../mappers/work-items.ts";

/**
 * Canonical loaded polymorphic target shape consumed by 6-mouth scope evaluation and by
 * server-side authorization/target filtering. Structurally identical to the server's
 * `LoadedEntityTarget`, so `entity-target-auth` delegates directly to the store.
 */
export interface BatchLoadedEntityTarget {
  readonly target: EntityRef;
  readonly spaceId: SpaceId;
  readonly scopeEntityType: OpenEntityType;
  readonly entitySubtype?: string | undefined;
  readonly tags: readonly string[];
  readonly trustTier?: ContentTrustTier | undefined;
  readonly title: string;
  readonly trashed: boolean;
  readonly document?: DocumentRecord | undefined;
  readonly task?: TaskRecord | undefined;
  readonly project?: ProjectRecord | undefined;
  readonly object?: ObjectRecord | undefined;
}

function formatEntityRefKey(target: EntityRef): string {
  return `${target.entityType}:${target.entityId}`;
}

interface GroupedTargetIds {
  readonly documents: readonly string[];
  readonly outlineNodes: readonly string[];
  readonly tasks: readonly string[];
  readonly projects: readonly string[];
  readonly customById: ReadonlyMap<string, readonly string[]>;
}

/** Deduplicates by `${entityType}:${entityId}` and rejects unsupported polymorphic entity types. */
function groupTargetIds(targets: readonly EntityRef[]): GroupedTargetIds {
  const documentIds = new Set<string>();
  const outlineNodeIds = new Set<string>();
  const taskIds = new Set<string>();
  const projectIds = new Set<string>();
  const customById = new Map<string, Set<string>>();
  const seen = new Set<string>();

  for (const target of targets) {
    const key = formatEntityRefKey(target);
    if (seen.has(key)) continue;
    seen.add(key);
    switch (target.entityType) {
      case CORE_ENTITY_TYPES.byKey.Document:
        documentIds.add(target.entityId);
        break;
      case CORE_ENTITY_TYPES.byKey.OutlineNode:
        outlineNodeIds.add(target.entityId);
        break;
      case CORE_ENTITY_TYPES.byKey.Task:
        taskIds.add(target.entityId);
        break;
      case CORE_ENTITY_TYPES.byKey.Project:
        projectIds.add(target.entityId);
        break;
      default:
        if (target.entityType.startsWith("custom:")) {
          const ids = customById.get(target.entityType) ?? new Set<string>();
          ids.add(target.entityId);
          customById.set(target.entityType, ids);
          break;
        }
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Entity type "${target.entityType}" is not supported for thread/wake operations`,
        );
    }
  }

  return {
    documents: [...documentIds],
    outlineNodes: [...outlineNodeIds],
    tasks: [...taskIds],
    projects: [...projectIds],
    customById: new Map([...customById].map(([typeId, ids]) => [typeId, [...ids]] as const)),
  };
}

function mapTriageRow(row: typeof documentTriage.$inferSelect): DocumentTriageState {
  return {
    archived: Boolean(row.archived),
    snoozedUntil: row.snoozedUntil,
    markedUnread: Boolean(row.markedUnread),
    noteMarkdown: row.noteMarkdown ?? null,
  };
}

type OutlineNodeRow = typeof outlineNodes.$inferSelect;

/** Query 1: one chunked `IN (...)` scan of the requested outline nodes (no workspace column). */
function loadOutlineNodeRowsSync(
  ctx: SqliteRepoContext,
  nodeIds: readonly string[],
): Map<string, OutlineNodeRow> {
  const map = new Map<string, OutlineNodeRow>();
  for (const chunk of chunkIdsForInArray(nodeIds)) {
    for (const row of ctx.db
      .select()
      .from(outlineNodes)
      .where(inArray(outlineNodes.id, chunk))
      .all()) {
      map.set(row.id, row);
    }
  }
  return map;
}

interface DocumentRowWithTriage {
  readonly document: typeof documents.$inferSelect;
  readonly triage: DocumentTriageState | null;
}

/**
 * Query 2: one chunked `documents LEFT JOIN document_triage` scan covering both the requested
 * document targets and the parent documents of every requested outline node, so triage comes from
 * the same statement as the row (no separate triage query).
 */
function loadDocumentRowsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  documentIds: readonly string[],
): Map<string, DocumentRowWithTriage> {
  const map = new Map<string, DocumentRowWithTriage>();
  for (const chunk of chunkIdsForInArray(documentIds)) {
    const rows = ctx.db
      .select({ document: documents, triage: documentTriage })
      .from(documents)
      .leftJoin(documentTriage, eq(documentTriage.documentId, documents.id))
      .where(and(eq(documents.workspaceId, workspaceId), inArray(documents.id, chunk)))
      .all();
    for (const row of rows) {
      map.set(row.document.id, {
        document: row.document,
        triage: row.triage ? mapTriageRow(row.triage) : null,
      });
    }
  }
  return map;
}

/** Query 3: one chunked `IN (...)` scan of tasks (hydrated after tags are batched). */
function loadTaskRowsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  taskIds: readonly string[],
): Map<string, typeof tasks.$inferSelect> {
  const map = new Map<string, typeof tasks.$inferSelect>();
  for (const chunk of chunkIdsForInArray(taskIds)) {
    const rows = ctx.db
      .select()
      .from(tasks)
      .where(and(eq(tasks.workspaceId, workspaceId), inArray(tasks.id, chunk)))
      .all();
    for (const row of rows) {
      map.set(row.id, row);
    }
  }
  return map;
}

/** Query 4: one chunked `IN (...)` scan of projects. */
function loadProjectRecordsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  projectIds: readonly string[],
): Map<string, ProjectRecord> {
  const map = new Map<string, ProjectRecord>();
  for (const chunk of chunkIdsForInArray(projectIds)) {
    const rows = ctx.db
      .select()
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), inArray(projects.id, chunk)))
      .all();
    for (const row of rows) {
      map.set(row.id, mapProjectRow(row));
    }
  }
  return map;
}

interface BatchTagScanInput {
  readonly workspaceId: WorkspaceId;
  readonly documents: readonly string[];
  readonly tasks: readonly string[];
  readonly projects: readonly string[];
  readonly customById: ReadonlyMap<string, readonly string[]>;
}

/**
 * Query 5: ONE batched `entity_tags` statement covering documents, tasks and projects via
 * `OR`-ed `IN (...)` predicates, keyed `${entityType}:${entityId}` with rowid-ordered tags.
 */
function loadBatchTagMapSync(
  ctx: SqliteRepoContext,
  input: BatchTagScanInput,
): Map<string, string[]> {
  const map = new Map<string, string[]>();
  const predicates: string[] = [];
  const params: string[] = [input.workspaceId];
  const appendPredicates = (entityType: string, ids: readonly string[]): void => {
    for (const chunk of chunkIdsForInArray(ids)) {
      const placeholders = chunk.map(() => "?").join(",");
      predicates.push(`(et.entity_type = ? AND et.entity_id IN (${placeholders}))`);
      params.push(entityType, ...chunk);
    }
  };
  appendPredicates("document", input.documents);
  appendPredicates("task", input.tasks);
  appendPredicates("project", input.projects);
  for (const [typeId, ids] of input.customById) appendPredicates(typeId, ids);
  if (predicates.length === 0) return map;

  const rows = ctx.sqlite
    .query<{ entityType: string; entityId: string; tagKey: string }, string[]>(
      `SELECT et.entity_type AS entityType, et.entity_id AS entityId, et.tag_key AS tagKey
       FROM entity_tags et
       WHERE et.workspace_id = ? AND et.deleted_at IS NULL AND (${predicates.join(" OR ")})
       ORDER BY et.rowid`,
    )
    .all(...params);

  for (const row of rows) {
    const key = `${row.entityType}:${row.entityId}`;
    const list = map.get(key);
    if (list) list.push(row.tagKey);
    else map.set(key, [row.tagKey]);
  }
  return map;
}

function toDocumentTarget(document: DocumentRecord): BatchLoadedEntityTarget {
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: document.id },
    spaceId: document.spaceId,
    scopeEntityType: CORE_ENTITY_TYPES.byKey.Document,
    entitySubtype: document.kind,
    tags: document.tags,
    trustTier: document.trustTier,
    title: document.title,
    trashed: document.trashedAt !== null,
    document,
  };
}

function toOutlineNodeTarget(
  node: OutlineNodeRow,
  document: DocumentRecord,
): BatchLoadedEntityTarget {
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: node.id },
    spaceId: document.spaceId,
    scopeEntityType: CORE_ENTITY_TYPES.byKey.Document,
    entitySubtype: document.kind,
    tags: document.tags,
    trustTier: document.trustTier,
    title: node.contentText || document.title,
    trashed: node.deletedAt !== null || document.trashedAt !== null,
    document,
  };
}

function toTaskTarget(task: TaskRecord): BatchLoadedEntityTarget {
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id },
    spaceId: task.spaceId,
    scopeEntityType: CORE_ENTITY_TYPES.byKey.Task,
    tags: task.tags,
    trustTier: task.trustTier,
    title: task.title,
    trashed: task.trashedAt !== null,
    task,
  };
}

/** Query 5: loads every requested `custom:*` object payload in one chunked `IN (...)` scan. */
function loadCustomObjectRowsSync(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  customById: ReadonlyMap<string, readonly string[]>,
): Map<string, typeof objects.$inferSelect> {
  const map = new Map<string, typeof objects.$inferSelect>();
  const ids = [...new Set([...customById.values()].flat())];
  for (const chunk of chunkIdsForInArray(ids)) {
    for (const row of ctx.db
      .select()
      .from(objects)
      .where(and(eq(objects.workspaceId, workspaceId), inArray(objects.id, chunk)))
      .all()) {
      map.set(row.id, row);
    }
  }
  return map;
}

function toCustomObjectTarget(
  row: typeof objects.$inferSelect,
  tags: readonly string[],
): BatchLoadedEntityTarget {
  const object = mapObjectRow(row);
  return {
    target: { entityType: row.typeId, entityId: row.id },
    spaceId: row.spaceId as SpaceId,
    scopeEntityType: row.typeId,
    tags,
    trustTier: row.trustTier,
    title: row.title,
    trashed: row.trashedAt !== null || row.deletedAt !== null,
    object,
  };
}

function toProjectTarget(project: ProjectRecord, tags: readonly string[]): BatchLoadedEntityTarget {
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: project.id },
    spaceId: project.spaceId,
    scopeEntityType: CORE_ENTITY_TYPES.byKey.Project,
    tags,
    title: project.name,
    trashed: false,
    project,
  };
}

/**
 * Bounded polymorphic target loader. For up to 500 mixed `document` / `outline_node` / `task` /
 * `project` and `custom:*` references it executes exactly 6 SQL statements (outline_nodes →
 * documents LEFT JOIN document_triage → tasks → projects → objects → one batched `entity_tags` scan), chunked at
 * `IN_ARRAY_CHUNK_SIZE` so larger batches never hit SQLite's bound-parameter cap.
 */
export function createBatchTargetsStore(ctx: SqliteRepoContext) {
  return {
    batchLoadEntityTargets(
      workspaceId: WorkspaceId,
      targets: readonly EntityRef[],
    ): Promise<Map<string, BatchLoadedEntityTarget>> {
      return syncToPromise(() => loadGroupedTargets(ctx, workspaceId, targets));
    },
  };
}

function loadGroupedTargets(
  ctx: SqliteRepoContext,
  workspaceId: WorkspaceId,
  targets: readonly EntityRef[],
): Map<string, BatchLoadedEntityTarget> {
  const grouped = groupTargetIds(targets);
  const nodeById = loadOutlineNodeRowsSync(ctx, grouped.outlineNodes);
  const documentIds = [
    ...new Set([
      ...grouped.documents,
      ...new Set([...nodeById.values()].map((node) => node.documentId)),
    ]),
  ];

  const documentRowById = loadDocumentRowsSync(ctx, workspaceId, documentIds);
  const taskRowById = loadTaskRowsSync(ctx, workspaceId, grouped.tasks);
  const projectById = loadProjectRecordsSync(ctx, workspaceId, grouped.projects);
  const customById = loadCustomObjectRowsSync(ctx, workspaceId, grouped.customById);
  const tagsByKey = loadBatchTagMapSync(ctx, {
    workspaceId,
    documents: [...documentRowById.keys()],
    tasks: [...taskRowById.keys()],
    projects: [...projectById.keys()],
    customById: grouped.customById,
  });

  const loaded = new Map<string, BatchLoadedEntityTarget>();
  const documentById = new Map<string, DocumentRecord>();
  for (const [documentId, row] of documentRowById) {
    const document = withProjectedReadingMinutes(
      mapDocumentRow(
        row.document,
        tagsByKey.get(`document:${documentId}`) ?? [],
        row.triage,
      ),
    );
    documentById.set(documentId, document);
    loaded.set(`document:${documentId}`, toDocumentTarget(document));
  }
  for (const node of nodeById.values()) {
    const document = documentById.get(node.documentId);
    if (!document) continue;
    loaded.set(`outline_node:${node.id}`, toOutlineNodeTarget(node, document));
  }
  for (const [taskId, row] of taskRowById) {
    const task = mapTaskRow(row, tagsByKey.get(`task:${taskId}`) ?? []);
    loaded.set(`task:${taskId}`, toTaskTarget(task));
  }
  for (const project of projectById.values()) {
    loaded.set(
      `project:${project.id}`,
      toProjectTarget(project, tagsByKey.get(`project:${project.id}`) ?? []),
    );
  }
  for (const [objectId, row] of customById) {
    if (!row.spaceId) continue;
    loaded.set(
      `${row.typeId}:${objectId}`,
      toCustomObjectTarget(row, tagsByKey.get(`${row.typeId}:${objectId}`) ?? []),
    );
  }
  return loaded;
}
