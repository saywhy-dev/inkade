import { and, eq, sql } from "drizzle-orm";
import {
  asDocumentId,
  asSavedViewId,
  markdownToPlainText,
  parseDocumentOnceCached,
  type DocumentId,
  type SavedViewId,
} from "@inkade/core";
import { documentTags, documentTasks, documents, outlineNodes, savedViews } from "../../schema/sqlite.ts";
import type { SyncChangeRecordInput } from "../ports/sync.port.ts";
import { upsertFtsEntrySync, type SqliteRepoContext } from "./helpers.ts";
import { rewriteInlineTagInMarkdown, rewriteSavedViewFilterJson } from "./tag-rewrite.ts";

function rewriteTaggedOutlineNodesSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  doc: typeof documents.$inferSelect,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
  syncEntries: SyncChangeRecordInput[],
): void {
  const activeNodes = ctx.db
    .select()
    .from(outlineNodes)
    .where(and(eq(outlineNodes.documentId, doc.id), sql`${outlineNodes.deletedAt} IS NULL`))
    .all();

  for (const node of activeNodes) {
    const nextContent = rewriteInlineTagInMarkdown(node.contentMarkdown, sourceTag, targetTag);
    const nextNote = rewriteInlineTagInMarkdown(node.noteMarkdown, sourceTag, targetTag);
    if (nextContent === node.contentMarkdown && nextNote === node.noteMarkdown) continue;

    const nextContentText = markdownToPlainText(nextContent);
    const nextNoteText = markdownToPlainText(nextNote);
    ctx.db
      .update(outlineNodes)
      .set({
        contentMarkdown: nextContent,
        contentText: nextContentText,
        noteMarkdown: nextNote,
        noteText: nextNoteText,
        updatedAt: ts,
      })
      .where(eq(outlineNodes.id, node.id))
      .run();

    if (doc.trashedAt !== null) continue;
    upsertFtsEntrySync(ctx.sqlite, {
      entityKey: `nod:${node.id}`,
      workspaceId,
      entityType: "outline_node",
      documentId: doc.id,
      nodeId: node.id,
      spaceId: doc.spaceId,
      kind: doc.kind,
      title: doc.title,
      body: [nextContentText, nextNoteText].filter((s) => s.length > 0).join(" "),
    });
    syncEntries.push({
      entityType: "outline_node",
      entityId: node.id,
      op: "put",
      documentId: doc.id,
      spaceId: doc.spaceId,
      kind: doc.kind,
      visibility: doc.visibility,
      occurredAt: ts,
    });
  }
}

export function rewriteTaggedDocumentsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
  syncEntries: SyncChangeRecordInput[],
): DocumentId[] {
  const docs = ctx.db
    .select({ doc: documents })
    .from(documents)
    .innerJoin(documentTags, eq(documentTags.documentId, documents.id))
    .where(and(eq(documents.workspaceId, workspaceId), eq(documentTags.tag, sourceTag)))
    .all();

  const affectedDocumentIds: DocumentId[] = [];
  for (const { doc } of docs) {
    ctx.db
      .delete(documentTags)
      .where(and(eq(documentTags.documentId, doc.id), eq(documentTags.tag, sourceTag)))
      .run();
    if (targetTag !== null) {
      ctx.db
        .insert(documentTags)
        .values({ documentId: doc.id, tag: targetTag })
        .onConflictDoNothing()
        .run();
    }

    if (doc.kind === "outline") {
      rewriteTaggedOutlineNodesSync(ctx, workspaceId, doc, sourceTag, targetTag, ts, syncEntries);
    }

    const nextMd = rewriteInlineTagInMarkdown(doc.contentMarkdown, sourceTag, targetTag);
    const parsedNext = nextMd !== doc.contentMarkdown ? parseDocumentOnceCached(nextMd) : null;
    const nextText = parsedNext ? parsedNext.plainText : doc.contentText;
    const nextExcerpt = parsedNext ? parsedNext.excerpt : doc.excerpt;

    ctx.db
      .update(documents)
      .set({
        contentMarkdown: nextMd,
        contentText: nextText,
        excerpt: nextExcerpt,
        version: doc.version + 1,
        updatedAt: ts,
      })
      .where(eq(documents.id, doc.id))
      .run();

    if (doc.trashedAt === null) {
      upsertFtsEntrySync(ctx.sqlite, {
        entityKey: `doc:${doc.id}`,
        workspaceId,
        entityType: "document",
        documentId: doc.id,
        nodeId: null,
        spaceId: doc.spaceId,
        kind: doc.kind,
        title: doc.title,
        body: nextText,
      });
      syncEntries.push({
        entityType: "document",
        entityId: doc.id,
        op: "put",
        documentId: doc.id,
        spaceId: doc.spaceId,
        kind: doc.kind,
        visibility: doc.visibility,
        occurredAt: ts,
      });
    }
    affectedDocumentIds.push(asDocumentId(doc.id));
  }
  return affectedDocumentIds;
}

export function rewriteDocumentTaskTagsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
): boolean {
  const rows = ctx.db
    .select({ id: documentTasks.id, tagsJson: documentTasks.tagsJson })
    .from(documentTasks)
    .where(eq(documentTasks.workspaceId, workspaceId))
    .all();

  let anyChanged = false;
  for (const row of rows) {
    if (!row.tagsJson.includes(sourceTag)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.tagsJson);
    } catch {
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    const res = rewriteTagArray(parsed, sourceTag, targetTag);
    if (!res.changed) continue;
    anyChanged = true;
    ctx.db
      .update(documentTasks)
      .set({ tagsJson: JSON.stringify(res.nextTags), updatedAt: ts })
      .where(eq(documentTasks.id, row.id))
      .run();
  }
  return anyChanged;
}

function rewriteTagArray(
  items: readonly unknown[],
  sourceTag: string,
  targetTag: string | null,
): { readonly changed: boolean; readonly nextTags: string[] } {
  let changed = false;
  const seen = new Set<string>();
  const nextTags: string[] = [];
  for (const item of items) {
    if (typeof item !== "string") continue;
    if (item === sourceTag) {
      changed = true;
      if (targetTag !== null && !seen.has(targetTag)) {
        seen.add(targetTag);
        nextTags.push(targetTag);
      }
    } else if (!seen.has(item)) {
      seen.add(item);
      nextTags.push(item);
    }
  }
  return { changed, nextTags };
}

export function rewriteSavedViewsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
  syncEntries: SyncChangeRecordInput[],
): SavedViewId[] {
  const rows = ctx.db
    .select({ id: savedViews.id, filterJson: savedViews.filterJson })
    .from(savedViews)
    .where(eq(savedViews.workspaceId, workspaceId))
    .all();

  const updatedIds: SavedViewId[] = [];
  for (const row of rows) {
    const res = rewriteSavedViewFilterJson(row.filterJson, sourceTag, targetTag);
    if (!res.changed) continue;
    ctx.db
      .update(savedViews)
      .set({ filterJson: res.nextJson, updatedAt: ts })
      .where(eq(savedViews.id, row.id))
      .run();
    syncEntries.push({
      entityType: "saved_view",
      entityId: row.id,
      op: "put",
      occurredAt: ts,
    });
    updatedIds.push(asSavedViewId(row.id));
  }
  return updatedIds;
}
