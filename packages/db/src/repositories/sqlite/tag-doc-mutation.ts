import { and, eq, inArray, sql } from "drizzle-orm";
import {
  asDocumentId,
  asSavedViewId,
  ID_PREFIXES,
  isPrefixedId,
  markdownToPlainText,
  parseDocumentOnceCached,
  type DocumentId,
  type SavedViewId,
} from "@inkade/core";
import { documentTags, documentTasks, documents, outlineNodes, savedViews } from "../../schema/sqlite.ts";
import type { SyncChangeRecordInput } from "../ports/sync.port.ts";
import { chunkIdsForInArray, upsertFtsEntrySync, type SqliteRepoContext } from "./helpers.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";
import { rewriteInlineTagInMarkdown, rewriteSavedViewFilterJson } from "./tag-rewrite.ts";

interface RecordedTagRewriteSyncContext {
  readonly key: string;
  readonly entityKeys: ReadonlySet<string>;
}

const recentRewriteSyncKeys = new WeakMap<SqliteRepoContext, RecordedTagRewriteSyncContext>();

function makeRewriteSyncContextKey(workspaceId: string, ts: string): string {
  return `${workspaceId}\0${ts}`;
}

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
  const entityKeys = new Set<string>();
  for (const entry of syncEntries) {
    if (entry.entityType === "document" || entry.entityType === "outline_node") {
      entityKeys.add(`${entry.entityType}:${entry.entityId}`);
    }
  }
  recentRewriteSyncKeys.set(ctx, {
    key: makeRewriteSyncContextKey(workspaceId, ts),
    entityKeys,
  });
  return affectedDocumentIds;
}

interface ChangedTaskSyncCandidate {
  readonly docId: string;
  readonly sourceEngine: "outline" | "markdown";
  readonly blockKey: string;
  readonly docSpaceId: string;
  readonly docKind: string;
  readonly docVisibility: string;
  readonly docTrashedAt: string | null;
}

function collectTaskSyncEntries(
  ctx: SqliteRepoContext,
  changedTasks: readonly ChangedTaskSyncCandidate[],
  alreadyRecordedKeys: ReadonlySet<string> | undefined,
  ts: string,
): SyncChangeRecordInput[] {
  const outlineNodeIds = changedTasks
    .filter((t) => t.sourceEngine === "outline" && isPrefixedId(ID_PREFIXES.outlineNode, t.blockKey))
    .map((t) => t.blockKey);
  const deletedNodeIds = new Set<string>();
  for (const chunk of chunkIdsForInArray([...new Set(outlineNodeIds)])) {
    const nodeRows = ctx.db
      .select({ id: outlineNodes.id, deletedAt: outlineNodes.deletedAt })
      .from(outlineNodes)
      .where(inArray(outlineNodes.id, chunk))
      .all();
    for (const nodeRow of nodeRows) {
      if (nodeRow.deletedAt !== null) deletedNodeIds.add(nodeRow.id);
    }
  }

  const emittedKeys = new Set<string>();
  const syncEntries: SyncChangeRecordInput[] = [];
  for (const item of changedTasks) {
    if (item.docTrashedAt !== null || item.docVisibility === "system_hidden") continue;
    const isOutlineTask =
      item.sourceEngine === "outline" && isPrefixedId(ID_PREFIXES.outlineNode, item.blockKey);
    if (isOutlineTask) {
      if (deletedNodeIds.has(item.blockKey)) continue;
      const key = `outline_node:${item.blockKey}`;
      if (alreadyRecordedKeys?.has(key) || emittedKeys.has(key)) continue;
      emittedKeys.add(key);
      syncEntries.push({
        entityType: "outline_node",
        entityId: item.blockKey,
        op: "put",
        documentId: item.docId,
        spaceId: item.docSpaceId,
        kind: item.docKind,
        visibility: item.docVisibility,
        occurredAt: ts,
      });
      continue;
    }
    if (item.sourceEngine === "markdown") {
      const key = `document:${item.docId}`;
      if (alreadyRecordedKeys?.has(key) || emittedKeys.has(key)) continue;
      emittedKeys.add(key);
      syncEntries.push({
        entityType: "document",
        entityId: item.docId,
        op: "put",
        documentId: item.docId,
        spaceId: item.docSpaceId,
        kind: item.docKind,
        visibility: item.docVisibility,
        occurredAt: ts,
      });
    }
  }
  return syncEntries;
}

export function rewriteDocumentTaskTagsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  sourceTag: string,
  targetTag: string | null,
  ts: string,
): boolean {
  const recent = recentRewriteSyncKeys.get(ctx);
  const alreadyRecordedKeys =
    recent?.key === makeRewriteSyncContextKey(workspaceId, ts) ? recent.entityKeys : undefined;
  if (recent) recentRewriteSyncKeys.delete(ctx);

  const rows = ctx.db
    .select({
      id: documentTasks.id,
      docId: documentTasks.docId,
      sourceEngine: documentTasks.sourceEngine,
      blockKey: documentTasks.blockKey,
      tagsJson: documentTasks.tagsJson,
      docSpaceId: documents.spaceId,
      docKind: documents.kind,
      docVisibility: documents.visibility,
      docTrashedAt: documents.trashedAt,
    })
    .from(documentTasks)
    .innerJoin(documents, eq(documentTasks.docId, documents.id))
    .where(eq(documentTasks.workspaceId, workspaceId))
    .all();

  const changedTasks: ChangedTaskSyncCandidate[] = [];
  for (const row of rows) {
    if (!row.tagsJson.includes(sourceTag)) continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(row.tagsJson);
    } catch {
      /* ignore malformed tags_json */
      continue;
    }
    if (!Array.isArray(parsed)) continue;
    const res = rewriteTagArray(parsed, sourceTag, targetTag);
    if (!res.changed) continue;
    ctx.db
      .update(documentTasks)
      .set({ tagsJson: JSON.stringify(res.nextTags), updatedAt: ts })
      .where(eq(documentTasks.id, row.id))
      .run();
    changedTasks.push({
      docId: row.docId,
      sourceEngine: row.sourceEngine,
      blockKey: row.blockKey,
      docSpaceId: row.docSpaceId,
      docKind: row.docKind,
      docVisibility: row.docVisibility,
      docTrashedAt: row.docTrashedAt,
    });
  }

  if (changedTasks.length > 0) {
    const syncEntries = collectTaskSyncEntries(ctx, changedTasks, alreadyRecordedKeys, ts);
    if (syncEntries.length > 0) {
      recordSyncChangeSync(ctx.sqlite, workspaceId, syncEntries);
    }
  }
  return changedTasks.length > 0;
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
