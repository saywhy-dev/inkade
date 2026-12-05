import { and, asc, eq, inArray, isNotNull, isNull, sql, type SQL } from "drizzle-orm";
import {
  createId,
  extractMarkdownTasks,
  ID_PREFIXES,
  markdownToPlainText,
  type DocumentKind,
  type DocumentTaskRecord,
} from "@inkade/core";
import { documents, documentTasks, outlineNodes } from "../../schema/sqlite.ts";
import type {
  IndexedDocumentTaskRow,
  ListDocumentTasksFilter,
} from "../ports/outline.port.ts";
import { chunkIdsForInArray, loadTagsForDocumentsSync, type SqliteRepoContext } from "./helpers.ts";
import { mapDocumentTaskRow } from "./mappers.ts";

export function isDocRowIndexableForTasks(
  doc: Pick<typeof documents.$inferSelect, "visibility" | "trashedAt">,
): boolean {
  if (doc.trashedAt !== null) return false;
  return doc.visibility === "user" || doc.visibility === "tasks_inbox";
}

export function deleteDocumentTasksSync(ctx: SqliteRepoContext, documentId: string): void {
  ctx.db.delete(documentTasks).where(eq(documentTasks.docId, documentId)).run();
}

export function deleteOutlineNodeTasksSync(
  ctx: SqliteRepoContext,
  nodeIds: readonly string[],
): void {
  if (nodeIds.length === 0) return;
  for (const chunk of chunkIdsForInArray([...nodeIds])) {
    ctx.db.delete(documentTasks).where(inArray(documentTasks.id, chunk)).run();
  }
}

export function updateDocumentTasksMetadataSync(
  ctx: SqliteRepoContext,
  documentId: string,
  patch: { readonly spaceId?: string | undefined; readonly tagsJson?: string | undefined },
): void {
  if (patch.spaceId === undefined && patch.tagsJson === undefined) return;
  ctx.db
    .update(documentTasks)
    .set({
      ...(patch.spaceId !== undefined ? { spaceId: patch.spaceId } : {}),
      ...(patch.tagsJson !== undefined ? { tagsJson: patch.tagsJson } : {}),
    })
    .where(eq(documentTasks.docId, documentId))
    .run();
}

function buildOutlineTaskInsertRow(
  workspaceId: string,
  doc: Pick<typeof documents.$inferSelect, "id" | "spaceId">,
  node: typeof outlineNodes.$inferSelect,
  lineIndex: number,
  tagsJson: string,
): typeof documentTasks.$inferInsert {
  return {
    id: node.id,
    workspaceId,
    sourceEngine: "outline",
    docId: doc.id,
    blockKey: node.id,
    lineIndex,
    title: node.contentText || markdownToPlainText(node.contentMarkdown),
    completed: node.checked === true,
    priority: node.taskPriority,
    scheduledDate: node.taskScheduledDate,
    scheduledStartMin: node.taskScheduledStartMin,
    durationMin: node.taskDurationMin,
    dueDate: node.taskDueDate,
    recurrenceRule: node.taskRecurrenceRule,
    spaceId: doc.spaceId,
    tagsJson,
    updatedAt: node.updatedAt,
  };
}

function upsertDocumentTasksDiffSync(
  ctx: SqliteRepoContext,
  docId: string,
  desiredRows: readonly (typeof documentTasks.$inferInsert)[],
): void {
  if (desiredRows.length === 0) {
    deleteDocumentTasksSync(ctx, docId);
    return;
  }
  const existingIds = ctx.db
    .select({ id: documentTasks.id })
    .from(documentTasks)
    .where(eq(documentTasks.docId, docId))
    .all()
    .map((r) => r.id);
  const desiredIdSet = new Set(desiredRows.map((r) => r.id));
  const staleIds = existingIds.filter((id) => !desiredIdSet.has(id));
  if (staleIds.length > 0) {
    for (const chunk of chunkIdsForInArray(staleIds)) {
      ctx.db.delete(documentTasks).where(inArray(documentTasks.id, chunk)).run();
    }
  }
  for (const row of desiredRows) {
    ctx.db
      .insert(documentTasks)
      .values(row)
      .onConflictDoUpdate({
        target: documentTasks.id,
        set: {
          workspaceId: row.workspaceId,
          sourceEngine: row.sourceEngine,
          docId: row.docId,
          blockKey: row.blockKey,
          lineIndex: row.lineIndex,
          title: row.title,
          completed: row.completed,
          priority: row.priority,
          scheduledDate: row.scheduledDate,
          scheduledStartMin: row.scheduledStartMin,
          durationMin: row.durationMin,
          dueDate: row.dueDate,
          recurrenceRule: row.recurrenceRule,
          spaceId: row.spaceId,
          tagsJson: row.tagsJson,
          updatedAt: row.updatedAt,
        },
      })
      .run();
  }
}

export function upsertOutlineNodeTaskSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  doc: Pick<typeof documents.$inferSelect, "id" | "spaceId" | "visibility" | "trashedAt">,
  node: typeof outlineNodes.$inferSelect,
): void {
  if (!isDocRowIndexableForTasks(doc) || node.deletedAt !== null || node.checked === null) {
    ctx.db.delete(documentTasks).where(eq(documentTasks.id, node.id)).run();
    return;
  }
  const rankRow = ctx.sqlite
    .query<{ rank: number }, [string, string, string, string]>(
      `SELECT COUNT(*) AS rank FROM outline_nodes
       WHERE document_id = ? AND deleted_at IS NULL AND checked IS NOT NULL
         AND (order_key < ? OR (order_key = ? AND id < ?))`,
    )
    .get(doc.id, node.orderKey, node.orderKey, node.id);
  const tags = loadTagsForDocumentsSync(ctx.db, [doc.id]).get(doc.id) ?? [];
  const row = buildOutlineTaskInsertRow(
    workspaceId,
    doc,
    node,
    rankRow?.rank ?? 0,
    JSON.stringify(tags),
  );
  ctx.db
    .insert(documentTasks)
    .values(row)
    .onConflictDoUpdate({
      target: documentTasks.id,
      set: {
        lineIndex: row.lineIndex,
        title: row.title,
        completed: row.completed,
        priority: row.priority,
        scheduledDate: row.scheduledDate,
        scheduledStartMin: row.scheduledStartMin,
        durationMin: row.durationMin,
        dueDate: row.dueDate,
        recurrenceRule: row.recurrenceRule,
        spaceId: row.spaceId,
        tagsJson: row.tagsJson,
        updatedAt: row.updatedAt,
      },
    })
    .run();
}

export function syncDocumentTasksForDocumentSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  documentId: string,
): DocumentTaskRecord[] {
  const doc = ctx.db
    .select()
    .from(documents)
    .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, documentId)))
    .get();

  if (!doc || !isDocRowIndexableForTasks(doc)) {
    deleteDocumentTasksSync(ctx, documentId);
    return [];
  }

  const tags = loadTagsForDocumentsSync(ctx.db, [doc.id]).get(doc.id) ?? [];
  const tagsJson = JSON.stringify(tags);

  if (doc.kind === "outline") {
    const taskNodes = ctx.db
      .select()
      .from(outlineNodes)
      .where(
        and(
          eq(outlineNodes.documentId, doc.id),
          isNull(outlineNodes.deletedAt),
          isNotNull(outlineNodes.checked),
        ),
      )
      .orderBy(asc(outlineNodes.orderKey), asc(outlineNodes.id))
      .all();

    const rows = taskNodes.map((node, index) =>
      buildOutlineTaskInsertRow(workspaceId, doc, node, index, tagsJson),
    );
    upsertDocumentTasksDiffSync(ctx, doc.id, rows);
    return rows.map((r) => mapDocumentTaskRow(r as typeof documentTasks.$inferSelect));
  }

  const existingRows = ctx.db
    .select()
    .from(documentTasks)
    .where(eq(documentTasks.docId, doc.id))
    .all();
  const extracted = extractMarkdownTasks(doc.contentMarkdown);

  const usedExistingIds = new Set<string>();
  const existingByBlockKey = new Map(existingRows.map((r) => [r.blockKey, r]));
  // Several existing rows can share a lineIndex; queue them so each row is consumed at most once.
  const existingByLineIndex = new Map<number, (typeof documentTasks.$inferSelect)[]>();
  for (const r of existingRows) {
    if (r.lineIndex === null) continue;
    const queue = existingByLineIndex.get(r.lineIndex);
    if (queue) queue.push(r);
    else existingByLineIndex.set(r.lineIndex, [r]);
  }
  for (const queue of existingByLineIndex.values()) queue.sort((a, b) => a.id.localeCompare(b.id));

  const assignedIds: string[] = Array.from({ length: extracted.length }, () => "");
  for (let i = 0; i < extracted.length; i++) {
    const item = extracted[i]!;
    const exactMatch = existingByBlockKey.get(item.blockKey);
    if (exactMatch && !usedExistingIds.has(exactMatch.id)) {
      assignedIds[i] = exactMatch.id;
      usedExistingIds.add(exactMatch.id);
    }
  }
  for (let i = 0; i < extracted.length; i++) {
    if (assignedIds[i]) continue;
    const item = extracted[i]!;
    const queue = existingByLineIndex.get(item.lineIndex);
    let lineMatch: (typeof documentTasks.$inferSelect) | undefined;
    while (queue && queue.length > 0) {
      const candidate = queue.shift()!;
      if (!usedExistingIds.has(candidate.id)) {
        lineMatch = candidate;
        break;
      }
    }
    if (lineMatch) {
      assignedIds[i] = lineMatch.id;
      usedExistingIds.add(lineMatch.id);
    } else {
      assignedIds[i] = createId(ID_PREFIXES.documentTask);
    }
  }

  const mdRows: (typeof documentTasks.$inferInsert)[] = extracted.map((item, idx) => ({
    id: assignedIds[idx]!,
    workspaceId,
    sourceEngine: "markdown",
    docId: doc.id,
    blockKey: item.blockKey,
    lineIndex: item.lineIndex,
    title: item.title,
    completed: item.completed,
    priority: item.priority,
    scheduledDate: item.scheduledDate,
    scheduledStartMin: item.scheduledStartMin,
    durationMin: item.durationMin,
    dueDate: item.dueDate,
    recurrenceRule: item.recurrenceRule,
    spaceId: doc.spaceId,
    tagsJson,
    updatedAt: doc.updatedAt,
  }));

  upsertDocumentTasksDiffSync(ctx, doc.id, mdRows);
  return mdRows.map((r) => mapDocumentTaskRow(r as typeof documentTasks.$inferSelect));
}

export function listDocumentTasksSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  filter?: ListDocumentTasksFilter,
): IndexedDocumentTaskRow[] {
  if (filter?.spaceIds !== undefined && filter.spaceIds.length === 0) return [];
  if (filter?.allowedKinds !== undefined && filter.allowedKinds.length === 0) return [];

  const conds: SQL[] = [
    eq(documentTasks.workspaceId, workspaceId),
    isNull(documents.trashedAt),
    inArray(documents.visibility, ["user", "tasks_inbox"]),
  ];

  if (filter?.status === "open") {
    conds.push(eq(documentTasks.completed, false));
  } else if (filter?.status === "completed") {
    conds.push(eq(documentTasks.completed, true));
  }
  if (filter?.sourceEngine) {
    conds.push(eq(documentTasks.sourceEngine, filter.sourceEngine));
  }
  if (filter?.spaceId) {
    conds.push(eq(documentTasks.spaceId, filter.spaceId));
  }
  if (filter?.spaceIds && filter.spaceIds.length > 0) {
    conds.push(inArray(documentTasks.spaceId, [...filter.spaceIds]));
  }
  if (filter?.allowedKinds && filter.allowedKinds.length > 0) {
    conds.push(inArray(documents.kind, [...filter.allowedKinds]));
  }
  if (filter?.priority) {
    conds.push(eq(documentTasks.priority, filter.priority));
  }
  if (filter?.scheduledDate) {
    conds.push(eq(documentTasks.scheduledDate, filter.scheduledDate));
  }
  if (filter?.dueDate) {
    conds.push(eq(documentTasks.dueDate, filter.dueDate));
  }
  if (filter?.includeAnytime === false) {
    conds.push(isNotNull(documentTasks.scheduledDate));
  }
  if (filter?.tag) {
    conds.push(
      sql`EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = ${documentTasks.docId} AND dt.tag = ${filter.tag})`,
    );
  }
  if (filter?.tagAllowlist && filter.tagAllowlist.length > 0) {
    const allowedList = sql.join(
      filter.tagAllowlist.map((t) => sql`${t}`),
      sql`, `,
    );
    conds.push(
      sql`EXISTS (SELECT 1 FROM document_tags dt WHERE dt.document_id = ${documentTasks.docId} AND dt.tag IN (${allowedList}))`,
    );
  }

  let query = ctx.db
    .select({
      task: documentTasks,
      documentTitle: documents.title,
      documentKind: documents.kind,
      documentDailyDate: documents.dailyDate,
    })
    .from(documentTasks)
    .innerJoin(documents, eq(documentTasks.docId, documents.id))
    .where(and(...conds))
    .orderBy(
      asc(documentTasks.completed),
      asc(documentTasks.scheduledDate),
      asc(documentTasks.scheduledStartMin),
      asc(documentTasks.lineIndex),
      asc(documentTasks.id),
    )
    .$dynamic();

  if (filter?.limit !== undefined) {
    query = query.limit(filter.limit).offset(filter.offset ?? 0);
  }

  const rows = query.all();
  return rows.map((row) => ({
    task: mapDocumentTaskRow(row.task),
    documentTitle: row.documentTitle,
    documentKind: row.documentKind as DocumentKind,
    documentDailyDate: row.documentDailyDate,
  }));
}

export function getDocumentTaskByIdSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  taskId: string,
): IndexedDocumentTaskRow | null {
  const row = ctx.db
    .select({
      task: documentTasks,
      documentTitle: documents.title,
      documentKind: documents.kind,
      documentDailyDate: documents.dailyDate,
    })
    .from(documentTasks)
    .innerJoin(documents, eq(documentTasks.docId, documents.id))
    .where(
      and(
        eq(documentTasks.workspaceId, workspaceId),
        eq(documentTasks.id, taskId),
        isNull(documents.trashedAt),
      ),
    )
    .get();
  if (!row) return null;
  return {
    task: mapDocumentTaskRow(row.task),
    documentTitle: row.documentTitle,
    documentKind: row.documentKind as DocumentKind,
    documentDailyDate: row.documentDailyDate,
  };
}
