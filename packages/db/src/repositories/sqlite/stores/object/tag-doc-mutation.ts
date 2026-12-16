import { and, eq, isNull } from "drizzle-orm";
import {
  asSpaceId,
  markdownToPlainText,
  parseDocumentOnceCached,
  type EntityRef,
  type OpenEntityType,
  type SavedViewId,
} from "@inkade/core";
import { documents, entityPropertyIndex, entityTags, outlineNodes, projects, tasks } from "../../../../schema/sqlite.ts";
import type { SyncChangeRecordInput } from "../object.store.ts";
import { unbindGuidanceRefsForDocumentSync } from "./document-guidance.ts";
import { upsertSearchIndexAndFtsSync } from "../../helpers/fts.ts";
import type { SqliteRepoContext } from "../../helpers/common.ts";
import { rewriteInlineTagInMarkdown, rewriteWorkspaceTagConfigSitesSync } from "./tag-rewrite.ts";

function toSyncRoot(entityType: EntityRef["entityType"]): OpenEntityType | null {
  return entityType === "entity_property_index" ? null : entityType;
}

function rewriteEntityTagRowsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
  syncEntries: SyncChangeRecordInput[],
): EntityRef[] {
  const sourceRows = ctx.db
    .select()
    .from(entityTags)
    .where(and(eq(entityTags.workspaceId, workspaceId), eq(entityTags.tagKey, sourceTag), isNull(entityTags.deletedAt)))
    .all();

  const affected: EntityRef[] = [];
  const seenKey = new Set<string>();

  for (const row of sourceRows) {
    const key = `${row.entityType}:${row.entityId}`;
    if (!seenKey.has(key)) {
      seenKey.add(key);
      affected.push({ entityType: row.entityType, entityId: row.entityId });
    }
    const scopeRootType = toSyncRoot(row.entityType);
    const pushSync = (op: "put" | "del"): void => {
      if (scopeRootType) {
        syncEntries.push({
          entityType: "entity_tag",
          entityId: row.id,
          op,
          scopeRootType,
          scopeRootId: row.entityId,
          spaceId: asSpaceId(row.spaceId),
          occurredAt: ts,
        });
      }
    };

    if (targetTag === null) {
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
          eq(entityTags.tagKey, targetTag),
          isNull(entityTags.deletedAt),
        ),
      )
      .get();

    if (dup) {
      ctx.db.update(entityTags).set({ deletedAt: ts }).where(eq(entityTags.id, row.id)).run();
      pushSync("del");
    } else {
      ctx.db.update(entityTags).set({ tagKey: targetTag }).where(eq(entityTags.id, row.id)).run();
      pushSync("put");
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
    if (doc.visibility !== "system_hidden") {
      upsertSearchIndexAndFtsSync(ctx.sqlite, {
        entityKey: `nod:${node.id}`,
        workspaceId,
        entityType: "outline_node",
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
      entityType: "outline_node",
      entityId: node.id,
      op: "put",
      scopeRootType: "document",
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
  for (const docId of affected.filter((e) => e.entityType === "document").map((e) => e.entityId)) {
    const doc = ctx.db.select().from(documents).where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, docId))).get();
    if (!doc) continue;
    if (doc.kind === "outline") rewriteOutlineNodesForDocSync(ctx, workspaceId, doc, sourceTag, targetTag, ts, syncEntries);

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
    }
    if (doc.trashedAt !== null) continue;
    if (nextMd !== doc.contentMarkdown && doc.visibility !== "system_hidden") {
      upsertSearchIndexAndFtsSync(ctx.sqlite, {
        entityKey: `doc:${doc.id}`,
        workspaceId,
        entityType: "document",
        entitySubtype: doc.kind,
        entityId: doc.id,
        scopeRootId: doc.id,
        spaceId: doc.spaceId,
        trustTier: doc.trustTier,
        trashedAt: null,
        updatedAt: ts,
        title: doc.title,
        body: nextText,
      });
    }
    syncEntries.push({
      entityType: "document",
      entityId: doc.id,
      op: "put",
      scopeRootType: "document",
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
  for (const taskId of affected.filter((e) => e.entityType === "task").map((e) => e.entityId)) {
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
      if (task.trashedAt === null) {
        upsertSearchIndexAndFtsSync(ctx.sqlite, {
          entityKey: `tsk:${task.id}`,
          workspaceId,
          entityType: "task",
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
      syncEntries.push({ entityType: "task", entityId: task.id, op: "put", scopeRootType: "task", scopeRootId: task.id, spaceId: asSpaceId(task.spaceId), occurredAt: ts });
    }
  }

  for (const projId of affected.filter((e) => e.entityType === "project").map((e) => e.entityId)) {
    const proj = ctx.db
      .select({ id: projects.id, spaceId: projects.spaceId, archivedAt: projects.archivedAt })
      .from(projects)
      .where(and(eq(projects.workspaceId, workspaceId), eq(projects.id, projId)))
      .get();
    if (proj && proj.archivedAt === null) {
      syncEntries.push({ entityType: "project", entityId: proj.id, op: "put", scopeRootType: "project", scopeRootId: proj.id, spaceId: asSpaceId(proj.spaceId), occurredAt: ts });
    }
  }
}

function rewriteEntityPropertyTagValuesSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
): void {
  const epiRows = ctx.db
    .select()
    .from(entityPropertyIndex)
    .where(and(eq(entityPropertyIndex.workspaceId, workspaceId), eq(entityPropertyIndex.valueText, sourceTag)))
    .all();
  for (const row of epiRows) {
    const rowPkCond = and(
      eq(entityPropertyIndex.workspaceId, workspaceId),
      eq(entityPropertyIndex.entityType, row.entityType),
      eq(entityPropertyIndex.entityId, row.entityId),
      eq(entityPropertyIndex.fieldKey, row.fieldKey),
      eq(entityPropertyIndex.valueIndex, row.valueIndex),
    );
    const dup =
      targetTag !== null &&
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
              eq(entityPropertyIndex.valueText, targetTag),
            ),
          )
          .get(),
      );
    if (targetTag === null || dup) {
      ctx.db.delete(entityPropertyIndex).where(rowPkCond).run();
    } else {
      ctx.db.update(entityPropertyIndex).set({ valueText: targetTag, updatedAt: ts }).where(rowPkCond).run();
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
  const affectedEntities = rewriteEntityTagRowsSync(ctx, workspaceId, sourceTag, targetTag, ts, syncEntries);
  rewriteTaggedDocumentBodiesSync(ctx, workspaceId, affectedEntities, sourceTag, targetTag, ts, syncEntries);
  rewriteTaggedTasksAndProjectsSync(ctx, workspaceId, affectedEntities, sourceTag, targetTag, ts, syncEntries);
  rewriteEntityPropertyTagValuesSync(ctx, workspaceId, sourceTag, targetTag, ts);
  const updatedSavedViewIds = rewriteWorkspaceTagConfigSitesSync(ctx, workspaceId, sourceTag, targetTag, ts, syncEntries);
  return { affectedEntities, updatedSavedViewIds };
}
