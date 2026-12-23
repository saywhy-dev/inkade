import { and, eq, isNull, ne, sql } from "drizzle-orm";
import {
  asSpaceId,
  asWorkspaceId,
  CORE_ENTITY_TYPES,
  CUSTOM_TYPE_RANGE_LOWER,
  CUSTOM_TYPE_RANGE_UPPER,
  DOCUMENT_KINDS,
  DOCUMENT_VISIBILITIES,
  isCustomEntityType,
  jsonRecordSchema,
  markdownToPlainText,
  normalizeTagKey,
  parseDocumentOnceCached,
  parseJsonWithSchema,
  type EntityRef,
  type OpenEntityType,
  type SavedViewId,
  type SyncChangelogOp,
  SYNC_CHANGELOG_OPS,
} from "@inkade/core";
import { documents, entityPropertyIndex, entityTags, objects, outlineNodes, projects, tasks } from "../../../../schema/sqlite.ts";
import type { SyncChangeRecordInput } from "../sync-audit/types.ts";
import { unbindGuidanceRefsForDocumentSync } from "../../helpers/guidance-unbind.ts";
import { syncObjectRootTitleTrustSync } from "../../helpers/objects-root.ts";
import {
  upsertDocumentSearchIndexEntrySync,
  upsertSearchIndexAndFtsSync,
} from "../../helpers/fts.ts";
import type { SqliteRepoContext } from "../../helpers/common.ts";
import { lowerTagKeySql, lowerValueTextSql } from "../../helpers/query-index-expressions.ts";
import { rewriteInlineTagInMarkdown, rewriteWorkspaceTagConfigSitesSync } from "./tag-rewrite.ts";

function toSyncRoot(entityType: EntityRef["entityType"]): OpenEntityType | null {
  return entityType === CORE_ENTITY_TYPES.byKey.EntityPropertyIndex ? null : entityType;
}

function loadHiddenEntityKeysSync(ctx: SqliteRepoContext, workspaceId: string): Set<string> {
  const hidden = new Set<string>();
  const hiddenObjectRows = ctx.sqlite
    .query<{ type_id: string; id: string }, [string]>(
      "SELECT type_id, id FROM objects WHERE workspace_id = ? AND visibility != 'user'",
    )
    .all(workspaceId);
  const hiddenDocIds = new Set<string>();
  for (const row of hiddenObjectRows) {
    hidden.add(`${row.type_id}:${row.id}`);
    if (row.type_id === CORE_ENTITY_TYPES.byKey.Document) hiddenDocIds.add(row.id);
  }
  const hiddenDocRows = ctx.sqlite
    .query<{ id: string }, [string]>(
      "SELECT id FROM documents WHERE workspace_id = ? AND visibility != 'user'",
    )
    .all(workspaceId);
  for (const row of hiddenDocRows) {
    hidden.add(`${CORE_ENTITY_TYPES.byKey.Document}:${row.id}`);
    hiddenDocIds.add(row.id);
  }
  if (hiddenDocIds.size > 0) {
    const docIdList = [...hiddenDocIds];
    for (let offset = 0; offset < docIdList.length; offset += 400) {
      const chunk = docIdList.slice(offset, offset + 400);
      const placeholders = chunk.map(() => "?").join(", ");
      const nodeRows = ctx.sqlite
        .query<{ id: string }, string[]>(
          `SELECT id FROM outline_nodes WHERE document_id IN (${placeholders})`,
        )
        .all(...chunk);
      for (const nodeRow of nodeRows) {
        hidden.add(`${CORE_ENTITY_TYPES.byKey.OutlineNode}:${nodeRow.id}`);
      }
    }
  }
  return hidden;
}

function rewriteEntityTagRowsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
  syncEntries: SyncChangeRecordInput[],
  hiddenEntityKeys: ReadonlySet<string>,
): EntityRef[] {
  const sourceKey = normalizeTagKey(sourceTag);
  if (!sourceKey) return [];
  const targetKey = targetTag === null ? null : normalizeTagKey(targetTag);

  const sourceRows = ctx.db
    .select()
    .from(entityTags)
    .where(
      and(
        eq(entityTags.workspaceId, workspaceId),
        sql`${lowerTagKeySql()} = ${sourceKey}`,
        isNull(entityTags.deletedAt),
      ),
    )
    .all()
    .sort((a, b) => {
      if (targetTag === null) return 0;
      const aExact = a.tagKey === targetTag ? 0 : 1;
      const bExact = b.tagKey === targetTag ? 0 : 1;
      return aExact - bExact;
    });

  const affected: EntityRef[] = [];
  const seenKey = new Set<string>();
  const keptTargetEntities = new Set<string>();

  for (const row of sourceRows) {
    const key = `${row.entityType}:${row.entityId}`;
    if (hiddenEntityKeys.has(key)) continue;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      affected.push({ entityType: row.entityType, entityId: row.entityId });
    }
    const scopeRootType = toSyncRoot(row.entityType);
    const pushSync = (op: SyncChangelogOp): void => {
      if (scopeRootType) {
        syncEntries.push({
          entityType: CORE_ENTITY_TYPES.byKey.EntityTag,
          entityId: row.id,
          op,
          scopeRootType,
          scopeRootId: row.entityId,
          spaceId: asSpaceId(row.spaceId),
          occurredAt: ts,
        });
      }
    };

    if (targetTag === null || targetKey === null) {
      ctx.db.update(entityTags).set({ deletedAt: ts }).where(eq(entityTags.id, row.id)).run();
      pushSync("del");
      continue;
    }

    const dup = ctx.db
      .select({ id: entityTags.id })
      .from(entityTags)
      .where(
        and(
          eq(entityTags.workspaceId, workspaceId),
          eq(entityTags.entityType, row.entityType),
          eq(entityTags.entityId, row.entityId),
          sql`${lowerTagKeySql()} = ${targetKey}`,
          ne(entityTags.id, row.id),
          isNull(entityTags.deletedAt),
        ),
      )
      .get();

    if (keptTargetEntities.has(key) || (dup && row.tagKey !== targetTag)) {
      ctx.db.update(entityTags).set({ deletedAt: ts }).where(eq(entityTags.id, row.id)).run();
      pushSync("del");
    } else {
      keptTargetEntities.add(key);
      if (row.tagKey !== targetTag) {
        ctx.db.update(entityTags).set({ tagKey: targetTag }).where(eq(entityTags.id, row.id)).run();
        pushSync("put");
      }
    }
  }
  return affected;
}

function rewriteOutlineNodesForDocSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  doc: typeof documents.$inferSelect,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
  syncEntries: SyncChangeRecordInput[],
): void {
  const nodes = ctx.db.select().from(outlineNodes).where(and(eq(outlineNodes.documentId, doc.id), isNull(outlineNodes.deletedAt))).all();
  for (const node of nodes) {
    const nextContent = rewriteInlineTagInMarkdown(node.contentMarkdown, sourceTag, targetTag);
    const nextNote = rewriteInlineTagInMarkdown(node.noteMarkdown, sourceTag, targetTag);
    if (nextContent === node.contentMarkdown && nextNote === node.noteMarkdown) continue;

    const nextContentText = markdownToPlainText(nextContent);
    const nextNoteText = markdownToPlainText(nextNote);
    ctx.db
      .update(outlineNodes)
      .set({ contentMarkdown: nextContent, contentText: nextContentText, noteMarkdown: nextNote, noteText: nextNoteText, updatedAt: ts })
      .where(eq(outlineNodes.id, node.id))
      .run();

    if (doc.trashedAt !== null) continue;
    if (doc.visibility !== DOCUMENT_VISIBILITIES.byKey.SystemHidden) {
      upsertSearchIndexAndFtsSync(ctx.sqlite, {
        entityKey: `nod:${node.id}`,
        workspaceId,
        entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
        entitySubtype: doc.kind,
        entityId: node.id,
        scopeRootId: doc.id,
        spaceId: doc.spaceId,
        trustTier: doc.trustTier,
        trashedAt: null,
        updatedAt: ts,
        title: doc.title,
        body: [nextContentText, nextNoteText].filter((s) => s.length > 0).join(" "),
      });
    }
    syncEntries.push({
      entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
      entityId: node.id,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: doc.id,
      spaceId: asSpaceId(doc.spaceId),
      entitySubtype: doc.kind,
      visibility: doc.visibility,
      occurredAt: ts,
    });
  }
}

function rewriteTaggedDocumentBodiesSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  affected: readonly EntityRef[],
  sourceTag: string,
  targetTag: string | null,
  ts: string,
  syncEntries: SyncChangeRecordInput[],
): void {
  for (const docId of affected.filter((e) => e.entityType === CORE_ENTITY_TYPES.byKey.Document).map((e) => e.entityId)) {
    const doc = ctx.db.select().from(documents).where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, docId))).get();
    if (!doc || doc.visibility !== DOCUMENT_VISIBILITIES.byKey.User) continue;
    if (doc.kind === DOCUMENT_KINDS.byKey.Outline) rewriteOutlineNodesForDocSync(ctx, workspaceId, doc, sourceTag, targetTag, ts, syncEntries);

    const nextMd = rewriteInlineTagInMarkdown(doc.contentMarkdown, sourceTag, targetTag);
    const parsed = nextMd !== doc.contentMarkdown ? parseDocumentOnceCached(nextMd) : null;
    const nextText = parsed ? parsed.plainText : doc.contentText;
    const nextExcerpt = parsed ? parsed.excerpt : doc.excerpt;

    if (nextMd !== doc.contentMarkdown) {
      if (doc.ownerAttestedHash !== null) {
        unbindGuidanceRefsForDocumentSync(ctx, workspaceId, doc.id, ts);
      }
      ctx.db
        .update(documents)
        .set({ contentMarkdown: nextMd, contentText: nextText, excerpt: nextExcerpt, version: doc.version + 1, updatedAt: ts })
        .where(eq(documents.id, doc.id))
        .run();
      const postDoc = ctx.db
        .select({
          ownerAttestedAt: documents.ownerAttestedAt,
          ownerAttestedBy: documents.ownerAttestedBy,
          ownerAttestedHash: documents.ownerAttestedHash,
        })
        .from(documents)
        .where(eq(documents.id, doc.id))
        .get();
      syncObjectRootTitleTrustSync(
        ctx.db,
        asWorkspaceId(workspaceId),
        CORE_ENTITY_TYPES.byKey.Document,
        doc.id,
        {
          summary: nextExcerpt,
          version: doc.version + 1,
          ownerAttestedAt: postDoc ? postDoc.ownerAttestedAt : doc.ownerAttestedAt,
          ownerAttestedBy: postDoc ? postDoc.ownerAttestedBy : doc.ownerAttestedBy,
          ownerAttestedHash: postDoc ? postDoc.ownerAttestedHash : doc.ownerAttestedHash,
        },
        ts,
      );
    }
    if (doc.trashedAt !== null) continue;
    if (nextMd !== doc.contentMarkdown) {
      upsertDocumentSearchIndexEntrySync(ctx.sqlite, {
        entityKey: `doc:${doc.id}`,
        workspaceId,
        entitySubtype: doc.kind,
        entityId: doc.id,
        scopeRootId: doc.id,
        spaceId: doc.spaceId,
        trustTier: doc.trustTier,
        trashedAt: null,
        updatedAt: ts,
        version: doc.version + 1,
        title: doc.title,
        body: doc.kind === DOCUMENT_KINDS.byKey.Outline ? "" : nextText,
        isOutline: doc.kind === DOCUMENT_KINDS.byKey.Outline,
      });
    }
    syncEntries.push({
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entityId: doc.id,
      op: SYNC_CHANGELOG_OPS.byKey.Put,
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: doc.id,
      spaceId: asSpaceId(doc.spaceId),
      entitySubtype: doc.kind,
      visibility: doc.visibility,
      occurredAt: ts,
    });
  }
}

function rewriteTaggedTasksAndProjectsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  affected: readonly EntityRef[],
  sourceTag: string,
  targetTag: string | null,
  ts: string,
  syncEntries: SyncChangeRecordInput[],
): void {
  for (const taskId of affected.filter((e) => e.entityType === CORE_ENTITY_TYPES.byKey.Task).map((e) => e.entityId)) {
    const task = ctx.db.select().from(tasks).where(and(eq(tasks.workspaceId, workspaceId), eq(tasks.id, taskId))).get();
    if (!task) continue;
    const nextMd = rewriteInlineTagInMarkdown(task.descriptionMarkdown, sourceTag, targetTag);
    const nextText = nextMd !== task.descriptionMarkdown ? markdownToPlainText(nextMd) : task.descriptionText;
    if (nextMd !== task.descriptionMarkdown) {
      ctx.db
        .update(tasks)
        .set({ descriptionMarkdown: nextMd, descriptionText: nextText, version: task.version + 1, updatedAt: ts })
        .where(eq(tasks.id, task.id))
        .run();
      syncObjectRootTitleTrustSync(
        ctx.db,
        asWorkspaceId(workspaceId),
        CORE_ENTITY_TYPES.byKey.Task,
        task.id,
        { summary: nextText, version: task.version + 1 },
        ts,
      );
      if (task.trashedAt === null) {
        upsertSearchIndexAndFtsSync(ctx.sqlite, {
          entityKey: `tsk:${task.id}`,
          workspaceId,
          entityType: CORE_ENTITY_TYPES.byKey.Task,
          entitySubtype: null,
          entityId: task.id,
          scopeRootId: task.id,
          projectId: task.projectId,
          spaceId: task.spaceId,
          trustTier: task.trustTier,
          trashedAt: null,
          updatedAt: ts,
          title: task.title,
          body: nextText,
        });
      }
    }
    if (task.trashedAt === null) {
      syncEntries.push({ entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.Task, scopeRootId: task.id, spaceId: asSpaceId(task.spaceId), occurredAt: ts });
    }
  }

  for (const projId of affected.filter((e) => e.entityType === CORE_ENTITY_TYPES.byKey.Project).map((e) => e.entityId)) {
    const proj = ctx.db
      .select({ id: projects.id, spaceId: projects.spaceId, archivedAt: projects.archivedAt })
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projId)))
      .get();
    if (proj && proj.archivedAt === null) {
      syncEntries.push({ entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: proj.id, op: SYNC_CHANGELOG_OPS.byKey.Put, scopeRootType: CORE_ENTITY_TYPES.byKey.Project, scopeRootId: proj.id, spaceId: asSpaceId(proj.spaceId), occurredAt: ts });
    }
  }
}

const CUSTOM_TAG_LIST_SPLIT_RE = /[,，]/;

function customTagFieldContainsKey(raw: unknown, sourceKey: string): boolean {
  if (typeof raw === "string") {
    if (CUSTOM_TAG_LIST_SPLIT_RE.test(raw)) {
      return raw.split(CUSTOM_TAG_LIST_SPLIT_RE).some((part) => normalizeTagKey(part.trim()) === sourceKey);
    }
    return normalizeTagKey(raw) === sourceKey;
  }
  if (Array.isArray(raw) && raw.every((item): item is string => typeof item === "string")) {
    return raw.some((item) => normalizeTagKey(item.trim()) === sourceKey);
  }
  return false;
}

function rewriteTagStringList(
  items: readonly string[],
  sourceKey: string,
  targetTag: string | null,
  targetKey: string | null,
): { readonly changed: boolean; readonly nextItems: string[] } {
  if (!items.some((item) => normalizeTagKey(item.trim()) === sourceKey)) {
    return { changed: false, nextItems: [...items] };
  }
  let changed = false;
  const seenKeys = new Set<string>();
  const nextItems: string[] = [];
  for (const item of items) {
    const trimmed = item.trim();
    if (!trimmed) {
      changed = true;
      continue;
    }
    const itemKey = normalizeTagKey(trimmed);
    if (itemKey === sourceKey) {
      if (targetTag !== null && targetKey !== null) {
        if (trimmed !== targetTag) changed = true;
        if (!seenKeys.has(targetKey)) {
          seenKeys.add(targetKey);
          nextItems.push(targetTag);
        } else {
          changed = true;
        }
      } else {
        changed = true;
      }
      continue;
    }
    if (itemKey && !seenKeys.has(itemKey)) {
      seenKeys.add(itemKey);
      nextItems.push(trimmed);
    } else if (itemKey) {
      changed = true;
    }
  }
  return { changed, nextItems };
}

function rewriteCustomTagFieldValue(
  raw: unknown,
  sourceKey: string,
  targetTag: string | null,
  targetKey: string | null,
): { readonly changed: boolean; readonly remove: boolean; readonly nextValue: unknown } {
  if (!customTagFieldContainsKey(raw, sourceKey)) {
    return { changed: false, remove: false, nextValue: raw };
  }
  if (typeof raw === "string") {
    if (CUSTOM_TAG_LIST_SPLIT_RE.test(raw)) {
      const res = rewriteTagStringList(raw.split(CUSTOM_TAG_LIST_SPLIT_RE), sourceKey, targetTag, targetKey);
      if (!res.changed) return { changed: false, remove: false, nextValue: raw };
      return { changed: true, remove: res.nextItems.length === 0, nextValue: res.nextItems.join(", ") };
    }
    if (normalizeTagKey(raw) !== sourceKey) return { changed: false, remove: false, nextValue: raw };
    if (targetTag === null) return { changed: true, remove: true, nextValue: undefined };
    return { changed: raw !== targetTag, remove: false, nextValue: targetTag };
  }
  if (Array.isArray(raw) && raw.every((item): item is string => typeof item === "string")) {
    const res = rewriteTagStringList(raw, sourceKey, targetTag, targetKey);
    if (!res.changed) return { changed: false, remove: false, nextValue: raw };
    return { changed: true, remove: res.nextItems.length === 0, nextValue: res.nextItems };
  }
  return { changed: false, remove: false, nextValue: raw };
}

function collectCustomTagCandidateFieldsByObjectId(
  epiRows: readonly { readonly entityType: string; readonly entityId: string; readonly fieldKey: string }[],
): Map<string, Set<string>> {
  const fieldsByObjectId = new Map<string, Set<string>>();
  for (const row of epiRows) {
    if (!isCustomEntityType(row.entityType)) continue;
    const fields = fieldsByObjectId.get(row.entityId) ?? new Set<string>();
    fields.add(row.fieldKey);
    fieldsByObjectId.set(row.entityId, fields);
  }
  return fieldsByObjectId;
}

/**
 * Lists IDs of user-visible `custom:*` objects whose `data_json` tag fields match `sourceKey`.
 * Shared between `countOutOfScopeTaggedEntities` and `rewriteCustomObjectTagValuesSync` so scope
 * authorization and mutation target the exact same custom object set (fail-closed).
 */
export function listMatchingCustomObjectTagIdsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceKey: string,
): string[] {
  if (!sourceKey) return [];
  const epiRows = ctx.db
    .select({
      entityType: entityPropertyIndex.entityType,
      entityId: entityPropertyIndex.entityId,
      fieldKey: entityPropertyIndex.fieldKey,
    })
    .from(entityPropertyIndex)
    .where(
      and(
        eq(entityPropertyIndex.workspaceId, workspaceId),
        sql`${entityPropertyIndex.entityType} >= ${CUSTOM_TYPE_RANGE_LOWER} AND ${entityPropertyIndex.entityType} < ${CUSTOM_TYPE_RANGE_UPPER}`,
        sql`${lowerValueTextSql()} = ${sourceKey}`,
      ),
    )
    .all();
  const fieldsByObjectId = collectCustomTagCandidateFieldsByObjectId(epiRows);
  const customRows = ctx.db
    .select({
      id: objects.id,
      typeId: objects.typeId,
      dataJson: objects.dataJson,
    })
    .from(objects)
    .where(
      and(
        eq(objects.workspaceId, workspaceId),
        isNull(objects.deletedAt),
        eq(objects.visibility, DOCUMENT_VISIBILITIES.byKey.User),
        sql`${objects.typeId} >= ${CUSTOM_TYPE_RANGE_LOWER} AND ${objects.typeId} < ${CUSTOM_TYPE_RANGE_UPPER}`,
      ),
    )
    .all();

  const matchedIds: string[] = [];
  for (const obj of customRows) {
    if (!isCustomEntityType(obj.typeId) || !obj.dataJson.toLowerCase().includes(sourceKey)) continue;
    const data = parseJsonWithSchema(obj.dataJson, jsonRecordSchema, null);
    if (!data) continue;
    const candidateKeys = new Set<string>(fieldsByObjectId.get(obj.id));
    if (Object.prototype.hasOwnProperty.call(data, "tags")) candidateKeys.add("tags");
    for (const key of candidateKeys) {
      if (Object.prototype.hasOwnProperty.call(data, key) && customTagFieldContainsKey(data[key], sourceKey)) {
        matchedIds.push(obj.id);
        break;
      }
    }
  }
  return matchedIds;
}

function rewriteCustomObjectTagValuesSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceTag: string,
  targetTag: string | null,
  epiRows: readonly (typeof entityPropertyIndex.$inferSelect)[],
  ts: string,
  affectedEntities: EntityRef[],
  syncEntries: SyncChangeRecordInput[],
): void {
  const sourceKey = normalizeTagKey(sourceTag);
  if (!sourceKey) return;
  const targetKey = targetTag === null ? null : normalizeTagKey(targetTag);

  const fieldsByObjectId = collectCustomTagCandidateFieldsByObjectId(epiRows);

  const customRows = ctx.db
    .select()
    .from(objects)
    .where(
      and(
        eq(objects.workspaceId, workspaceId),
        isNull(objects.deletedAt),
        eq(objects.visibility, DOCUMENT_VISIBILITIES.byKey.User),
        sql`${objects.typeId} >= ${CUSTOM_TYPE_RANGE_LOWER} AND ${objects.typeId} < ${CUSTOM_TYPE_RANGE_UPPER}`,
      ),
    )
    .all();

  const seenAffected = new Set(affectedEntities.map((e) => `${e.entityType}:${e.entityId}`));
  for (const obj of customRows) {
    if (!isCustomEntityType(obj.typeId) || !obj.dataJson.toLowerCase().includes(sourceKey)) continue;
    const data = parseJsonWithSchema(obj.dataJson, jsonRecordSchema, null);
    if (!data) continue;
    const indexedFields = fieldsByObjectId.get(obj.id);
    const candidateKeys = new Set<string>(indexedFields);
    if (Object.prototype.hasOwnProperty.call(data, "tags")) candidateKeys.add("tags");
    if (candidateKeys.size === 0) continue;

    let changed = false;
    for (const key of candidateKeys) {
      if (!Object.prototype.hasOwnProperty.call(data, key)) continue;
      const rewritten = rewriteCustomTagFieldValue(data[key], sourceKey, targetTag, targetKey);
      if (!rewritten.changed) continue;
      changed = true;
      if (rewritten.remove) delete data[key];
      else data[key] = rewritten.nextValue;
    }
    if (!changed) continue;

    const nextDataJson = JSON.stringify(data);
    ctx.db
      .update(objects)
      .set({
        dataJson: nextDataJson,
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        version: obj.version + 1,
        updatedAt: ts,
      })
      .where(and(eq(objects.workspaceId, workspaceId), eq(objects.typeId, obj.typeId), eq(objects.id, obj.id)))
      .run();

    const refKey = `${obj.typeId}:${obj.id}`;
    if (!seenAffected.has(refKey)) {
      seenAffected.add(refKey);
      affectedEntities.push({ entityType: obj.typeId, entityId: obj.id });
    }
    if (obj.trashedAt === null && obj.visibility === DOCUMENT_VISIBILITIES.byKey.User) {
      const hasSearchEntry = ctx.sqlite
        .query("SELECT 1 FROM search_index WHERE workspace_id = ? AND entity_type = ? AND entity_id = ?")
        .get(workspaceId, obj.typeId, obj.id);
      if (hasSearchEntry && obj.spaceId !== null) {
        upsertSearchIndexAndFtsSync(ctx.sqlite, {
          entityKey: `obj:${obj.id}`,
          workspaceId,
          entityType: obj.typeId,
          entitySubtype: obj.typeId,
          entityId: obj.id,
          scopeRootId: obj.id,
          spaceId: obj.spaceId,
          trustTier: obj.trustTier,
          trashedAt: null,
          updatedAt: ts,
          title: obj.title,
          body: `${obj.summary}\n${nextDataJson}`,
        });
      }
      syncEntries.push({
        entityType: obj.typeId,
        entityId: obj.id,
        op: SYNC_CHANGELOG_OPS.byKey.Put,
        scopeRootType: obj.typeId,
        scopeRootId: obj.id,
        spaceId: obj.spaceId ? asSpaceId(obj.spaceId) : null,
        visibility: obj.visibility,
        occurredAt: ts,
      });
    }
  }
}

function rewriteEntityPropertyTagValuesSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
  affectedEntities: EntityRef[],
  syncEntries: SyncChangeRecordInput[],
  hiddenEntityKeys: ReadonlySet<string>,
): void {
  const sourceKey = normalizeTagKey(sourceTag);
  if (!sourceKey) return;
  const targetKey = targetTag === null ? null : normalizeTagKey(targetTag);

  const epiRows = ctx.db
    .select()
    .from(entityPropertyIndex)
    .where(
      and(
        eq(entityPropertyIndex.workspaceId, workspaceId),
        sql`${lowerValueTextSql()} = ${sourceKey}`,
      ),
    )
    .all()
    .filter((row) => !hiddenEntityKeys.has(`${row.entityType}:${row.entityId}`))
    .sort((a, b) => {
      if (targetTag === null) return 0;
      const aExact = a.valueText === targetTag ? 0 : 1;
      const bExact = b.valueText === targetTag ? 0 : 1;
      return aExact - bExact;
    });
  rewriteCustomObjectTagValuesSync(
    ctx,
    workspaceId,
    sourceTag,
    targetTag,
    epiRows,
    ts,
    affectedEntities,
    syncEntries,
  );
  const keptFieldEntities = new Set<string>();
  for (const row of epiRows) {
    const fieldEntityKey = `${row.entityType}:${row.entityId}:${row.fieldKey}`;
    const rowPkCond = and(
      eq(entityPropertyIndex.workspaceId, workspaceId),
      eq(entityPropertyIndex.entityType, row.entityType),
      eq(entityPropertyIndex.entityId, row.entityId),
      eq(entityPropertyIndex.fieldKey, row.fieldKey),
      eq(entityPropertyIndex.valueIndex, row.valueIndex),
    );
    const dup =
      targetKey !== null &&
      Boolean(
        ctx.db
          .select({ valueIndex: entityPropertyIndex.valueIndex })
          .from(entityPropertyIndex)
          .where(
            and(
              eq(entityPropertyIndex.workspaceId, workspaceId),
              eq(entityPropertyIndex.entityType, row.entityType),
              eq(entityPropertyIndex.entityId, row.entityId),
              eq(entityPropertyIndex.fieldKey, row.fieldKey),
              sql`${lowerValueTextSql()} = ${targetKey}`,
              ne(entityPropertyIndex.valueIndex, row.valueIndex),
            ),
          )
          .get(),
      );
    if (
      targetTag === null ||
      keptFieldEntities.has(fieldEntityKey) ||
      (dup && row.valueText !== targetTag)
    ) {
      ctx.db.delete(entityPropertyIndex).where(rowPkCond).run();
    } else {
      keptFieldEntities.add(fieldEntityKey);
      if (row.valueText !== targetTag) {
        ctx.db.update(entityPropertyIndex).set({ valueText: targetTag, updatedAt: ts }).where(rowPkCond).run();
      }
    }
  }
}

export function rewriteAllTagReferenceSitesSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
  syncEntries: SyncChangeRecordInput[],
): { readonly affectedEntities: EntityRef[]; readonly updatedSavedViewIds: SavedViewId[] } {
  const hiddenEntityKeys = loadHiddenEntityKeysSync(ctx, workspaceId);
  const affectedEntities = rewriteEntityTagRowsSync(
    ctx,
    workspaceId,
    sourceTag,
    targetTag,
    ts,
    syncEntries,
    hiddenEntityKeys,
  );
  rewriteTaggedDocumentBodiesSync(ctx, workspaceId, affectedEntities, sourceTag, targetTag, ts, syncEntries);
  rewriteTaggedTasksAndProjectsSync(ctx, workspaceId, affectedEntities, sourceTag, targetTag, ts, syncEntries);
  rewriteEntityPropertyTagValuesSync(
    ctx,
    workspaceId,
    sourceTag,
    targetTag,
    ts,
    affectedEntities,
    syncEntries,
    hiddenEntityKeys,
  );
  const updatedSavedViewIds = rewriteWorkspaceTagConfigSitesSync(ctx, workspaceId, sourceTag, targetTag, ts, syncEntries);
  return { affectedEntities, updatedSavedViewIds };
}
