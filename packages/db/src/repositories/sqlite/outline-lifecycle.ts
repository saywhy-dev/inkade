import { and, eq, inArray, isNull } from "drizzle-orm";
import { InkadeError, slotForScheduledStartMin, type OutlineNode, type UpdateOutlineNodeInput } from "@inkade/core";
import { adeThreadBindings, documentLinks, documents, outlineNodes } from "../../schema/sqlite.ts";
import type { OutlineNodeMutationOptions } from "../ports/outline.port.ts";
import { chunkIdsForInArray, nowIso, type SqliteRepoContext } from "./helpers.ts";
import { mapOutlineNodeRow } from "./mappers/index.ts";
import {
  collectOutlineSubtreeIdsSync,
  recordOutlineOrTouchDocSync,
  requireActiveDocSync,
  requireActiveNodeSync,
} from "./outline-helpers.ts";
import { ensureOutlineBaselineRevisionSync } from "./revision-helpers.ts";
import { deleteOutlineNodeTasksSync, upsertOutlineNodeTaskSync } from "./task-sync-helpers.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";

/**
 * Tracks mirror links unbound during soft-delete so revision restore within the
 * same process can re-attach them cleanly.
 */
export class UnboundMirrorTracker {
  private static readonly MAX_ENTRIES = 10_000;
  private readonly links = new Map<string, Set<string>>();

  remember(sourceNodeId: string, mirrorNodeId: string): void {
    if (this.links.size >= UnboundMirrorTracker.MAX_ENTRIES) {
      const oldest = this.links.keys().next().value;
      if (oldest !== undefined) this.links.delete(oldest);
    }
    const pending = this.links.get(sourceNodeId) ?? new Set<string>();
    pending.add(mirrorNodeId);
    this.links.set(sourceNodeId, pending);
  }

  reattachSync(ctx: SqliteRepoContext, sourceNodeId: string, ts: string): (() => void) | null {
    const pending = this.links.get(sourceNodeId);
    if (!pending) return null;
    for (const mirrorNodeId of pending) {
      ctx.db
        .update(outlineNodes)
        .set({ mirrorOfNodeId: sourceNodeId, updatedAt: ts })
        .where(
          and(
            eq(outlineNodes.id, mirrorNodeId),
            isNull(outlineNodes.deletedAt),
            isNull(outlineNodes.mirrorOfNodeId),
          ),
        )
        .run();
    }
    return () => {
      this.links.delete(sourceNodeId);
    };
  }
}

export function softDeleteOutlineNodeSync(
  ctx: SqliteRepoContext,
  mirrors: UnboundMirrorTracker,
  workspaceId: string,
  documentId: string,
  nodeId: string,
  options?: OutlineNodeMutationOptions,
): readonly OutlineNode[] {
  const doc = requireActiveDocSync(ctx, workspaceId, documentId);
  const allNodes = ctx.db
    .select()
    .from(outlineNodes)
    .where(and(eq(outlineNodes.documentId, documentId), isNull(outlineNodes.deletedAt)))
    .all();
  const nodeMap = new Map(allNodes.map((n) => [n.id, n]));
  if (!nodeMap.has(nodeId)) {
    throw new InkadeError("NOT_FOUND", `Outline node "${nodeId}" not found`);
  }

  const subtreeIds = collectOutlineSubtreeIdsSync(allNodes, nodeId);
  const ts = options?.timestamp ?? nowIso();
  const shouldRecordRevision = options?.recordRevision !== false;
  if (shouldRecordRevision && doc.kind === "outline") {
    ensureOutlineBaselineRevisionSync(ctx.db, doc, ts);
  }
  for (const chunk of chunkIdsForInArray(subtreeIds)) {
    ctx.db
      .update(outlineNodes)
      .set({ deletedAt: ts, updatedAt: ts })
      .where(inArray(outlineNodes.id, chunk))
      .run();
  }

  // Mirrors pointing into the deleted subtree would dangle; unbind them so live nodes stay valid.
  const pendingUnbinds: Array<{ sourceNodeId: string; mirrorNodeId: string }> = [];
  for (const chunk of chunkIdsForInArray(subtreeIds)) {
    const affected = ctx.db
      .select({ id: outlineNodes.id, mirrorOfNodeId: outlineNodes.mirrorOfNodeId })
      .from(outlineNodes)
      .where(and(inArray(outlineNodes.mirrorOfNodeId, chunk), isNull(outlineNodes.deletedAt)))
      .all();
    if (affected.length === 0) continue;
    const affectedIds: string[] = [];
    for (const row of affected) {
      affectedIds.push(row.id);
      if (row.mirrorOfNodeId) {
        pendingUnbinds.push({ sourceNodeId: row.mirrorOfNodeId, mirrorNodeId: row.id });
      }
    }
    for (const idChunk of chunkIdsForInArray(affectedIds)) {
      ctx.db
        .update(outlineNodes)
        .set({ mirrorOfNodeId: null, updatedAt: ts })
        .where(inArray(outlineNodes.id, idChunk))
        .run();
    }
  }
  for (const id of subtreeIds) {
    ctx.sqlite.query("DELETE FROM search_fts WHERE entity_key = ?").run(`nod:${id}`);
    ctx.db.delete(documentLinks).where(eq(documentLinks.sourceNodeId, id)).run();
  }
  deleteOutlineNodeTasksSync(ctx, subtreeIds);
  if (shouldRecordRevision) {
    recordOutlineOrTouchDocSync(
      ctx,
      doc,
      options?.actorType ?? "human",
      options?.actorId ?? null,
      `Deleted outline subtree (${subtreeIds.length} nodes)`,
      ts,
      options?.actorType !== undefined,
      { batchId: options?.batchId, executionMode: options?.executionMode },
    );
  }
  // Record process-local mirror tombstones only after every throwable TX step succeeded.
  for (const entry of pendingUnbinds) {
    mirrors.remember(entry.sourceNodeId, entry.mirrorNodeId);
  }
  // `ade_thread_bindings.node_id` has ON DELETE SET NULL, but soft delete never fires it. Unbind
  // every binding that pointed into the deleted subtree inside this same transaction so clients
  // never observe a dangling node reference, and sync the unbound bindings to replicas.
  // Revision rollbacks pass `preserveBindingNodeIds` for nodes that will immediately be restored
  // inside the same transaction so surviving node bindings are preserved intact.
  const preserveBindingIds = options?.preserveBindingNodeIds;
  const bindingDetachNodeIds = preserveBindingIds
    ? subtreeIds.filter((id) => !preserveBindingIds.has(id))
    : subtreeIds;
  const unboundBindingIds: string[] = [];
  for (const chunk of chunkIdsForInArray(bindingDetachNodeIds)) {
    const affected = ctx.db
      .select({ id: adeThreadBindings.id })
      .from(adeThreadBindings)
      .where(
        and(
          eq(adeThreadBindings.workspaceId, workspaceId),
          inArray(adeThreadBindings.nodeId, chunk),
        ),
      )
      .all();
    if (affected.length === 0) continue;
    for (const row of affected) unboundBindingIds.push(row.id);
    ctx.db
      .update(adeThreadBindings)
      .set({ nodeId: null, lastSyncedAt: ts })
      .where(
        and(
          eq(adeThreadBindings.workspaceId, workspaceId),
          inArray(adeThreadBindings.nodeId, chunk),
        ),
      )
      .run();
  }

  recordSyncChangeSync(
    ctx.sqlite,
    workspaceId,
    subtreeIds.map((id) => ({
      entityType: "outline_node" as const,
      entityId: id,
      op: "del" as const,
      documentId: doc.id,
      spaceId: doc.spaceId,
      kind: doc.kind,
      visibility: doc.visibility,
      occurredAt: ts,
    })),
  );
  if (unboundBindingIds.length > 0) {
    recordSyncChangeSync(
      ctx.sqlite,
      workspaceId,
      unboundBindingIds.map((id) => ({
        entityType: "thread_binding" as const,
        entityId: id,
        op: "put" as const,
        documentId: doc.id,
        spaceId: doc.spaceId,
        kind: doc.kind,
        visibility: doc.visibility,
        occurredAt: ts,
      })),
    );
  }
  return subtreeIds
    .map((id) => nodeMap.get(id))
    .filter((n): n is typeof outlineNodes.$inferSelect => n !== undefined)
    .map((n) => mapOutlineNodeRow({ ...n, deletedAt: ts, updatedAt: ts }));
}

export function upsertOutlineNodeFromSnapshotSync(
  ctx: SqliteRepoContext,
  mirrors: UnboundMirrorTracker,
  documentId: string,
  snap: OutlineNode,
  computed: {
    readonly contentText: string;
    readonly noteMarkdown: string;
    readonly noteText: string;
    readonly updatedAt: string;
  },
): void {
  const existing = ctx.db
    .select({ id: outlineNodes.id })
    .from(outlineNodes)
    .where(and(eq(outlineNodes.documentId, documentId), eq(outlineNodes.id, snap.id)))
    .get();
  const baseFields = {
    parentNodeId: snap.parentNodeId,
    orderKey: snap.orderKey,
    contentMarkdown: snap.contentMarkdown,
    contentText: computed.contentText,
    noteMarkdown: computed.noteMarkdown,
    noteText: computed.noteText,
    checked: snap.checked,
    collapsed: snap.collapsed,
    sourceBindingId: snap.sourceBindingId,
    sourceDocId: snap.sourceDocId ?? null,
    sourceHighlightId: snap.sourceHighlightId ?? null,
    mirrorOfNodeId: snap.mirrorOfNodeId ?? null,
    rolledOverToDocId: snap.rolledOverToDocId ?? null,
    taskPriority: snap.priority ?? null,
    taskScheduledDate: snap.scheduledDate ?? null,
    taskScheduledSlot: snap.scheduledSlot ?? null,
    taskScheduledStartMin: snap.scheduledStartMin ?? null,
    taskDueDate: snap.dueDate ?? null,
    taskDurationMin: snap.durationMin ?? null,
    taskRecurrenceRule: snap.recurrenceRule ?? null,
    taskCompletedAt: snap.completedAt ?? null,
    taskSpawnedNextNodeId: snap.spawnedNextNodeId ?? null,
    deletedAt: null,
    updatedAt: computed.updatedAt,
  };
  if (existing) {
    ctx.db.update(outlineNodes).set(baseFields).where(eq(outlineNodes.id, snap.id)).run();
  } else {
    ctx.db
      .insert(outlineNodes)
      .values({
        ...baseFields,
        id: snap.id,
        documentId,
        authorType: snap.authorType,
        authorId: snap.authorId,
        createdAt: snap.createdAt || computed.updatedAt,
      })
      .run();
  }
  const clearReattachedMirrors = mirrors.reattachSync(ctx, snap.id, computed.updatedAt);
  const docRow = ctx.db
    .select({
      id: documents.id,
      workspaceId: documents.workspaceId,
      spaceId: documents.spaceId,
      kind: documents.kind,
      visibility: documents.visibility,
      trashedAt: documents.trashedAt,
    })
    .from(documents)
    .where(eq(documents.id, documentId))
    .get();
  if (docRow) {
    const nodeRow = requireActiveNodeSync(ctx, documentId, snap.id);
    upsertOutlineNodeTaskSync(ctx, docRow.workspaceId, docRow, nodeRow);
    if (docRow.trashedAt === null) {
      recordSyncChangeSync(ctx.sqlite, docRow.workspaceId, [
        {
          entityType: "outline_node",
          entityId: snap.id,
          op: "put",
          documentId: docRow.id,
          spaceId: docRow.spaceId,
          kind: docRow.kind,
          visibility: docRow.visibility,
          occurredAt: computed.updatedAt,
        },
      ]);
    }
  }
  clearReattachedMirrors?.();
}

export function resolveTaskCompletedAt(
  checkedPatch: boolean | null | undefined,
  currentChecked: boolean | null,
  currentCompletedAt: string | null,
  ts: string,
): string | null {
  if (checkedPatch === undefined) return currentCompletedAt;
  if (checkedPatch !== true) return null;
  return currentChecked === true ? (currentCompletedAt ?? ts) : ts;
}

export function resolveTaskScheduleFields(
  input: UpdateOutlineNodeInput,
  current: typeof outlineNodes.$inferSelect,
  becomingTaskInDaily: boolean,
  dailyDate: string | null,
): {
  readonly scheduledDate: string | null;
  readonly scheduledSlot: OutlineNode["scheduledSlot"];
  readonly scheduledStartMin: number | null;
} {
  let scheduledDate = current.taskScheduledDate;
  if (input.scheduledDate !== undefined) {
    scheduledDate = input.scheduledDate;
  } else if (becomingTaskInDaily) {
    scheduledDate = dailyDate;
  }

  let scheduledStartMin = current.taskScheduledStartMin;
  if (input.scheduledStartMin !== undefined) {
    scheduledStartMin = input.scheduledStartMin;
  } else if (input.scheduledDate === null) {
    scheduledStartMin = null;
  }

  let scheduledSlot: OutlineNode["scheduledSlot"] = current.taskScheduledSlot;
  if (input.scheduledSlot !== undefined) {
    scheduledSlot = input.scheduledSlot;
  } else if (input.scheduledStartMin !== undefined && input.scheduledStartMin !== null) {
    scheduledSlot = slotForScheduledStartMin(input.scheduledStartMin);
  } else if (input.scheduledStartMin === null || input.scheduledDate === null) {
    scheduledSlot = null;
  }

  return { scheduledDate, scheduledSlot, scheduledStartMin };
}
