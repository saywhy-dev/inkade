import { and, eq, inArray } from "drizzle-orm";
import {
  asOutlineNodeId,
  markdownToPlainText,
  slotForScheduledStartMin,
  type CreateOutlineNodeInput,
  type DocumentId,
  type MoveOutlineNodeInput,
  type OutlineNode,
  type UpdateOutlineNodeInput,
} from "@inkade/core";
import { outlineNodes } from "../../schema/sqlite.ts";
import type {
  IndexedDocumentTaskRow,
  ListDocumentTasksFilter,
  ListOutlineNodesOptions,
  OutlineCreateNodeOptions,
  OutlineNodeMutationOptions,
  OutlineRepo,
  SearchOutlineNodesOptions,
  WorkspaceMirrorNodePair,
  WorkspaceOutlineNodeMatch,
} from "../ports/outline.port.ts";
import { chunkIdsForInArray, nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapOutlineNodeRow } from "./mappers/index.ts";
import { recordSyncChangeSync } from "./sync-tracker.ts";
import {
  assertOutlineCycleSync,
  insertOutlineNodeRowSync,
  recordOutlineOrTouchDocSync,
  requireActiveDocSync,
  requireActiveNodeSync,
  resolveOutlineOrderKeySync,
  syncOutlineNodeContentEffectsSync,
  updateOutlineNodeRowSync,
} from "./outline-helpers.ts";
import {
  resolveTaskCompletedAt,
  resolveTaskScheduleFields,
  softDeleteOutlineNodeSync,
  UnboundMirrorTracker,
  upsertOutlineNodeFromSnapshotSync,
} from "./outline-lifecycle.ts";
import {
  findDocumentIdByNodeIdSync,
  findOutlineNodeByIdInWorkspaceSync,
  listMirrorNodesOfSync,
  listOutlineNodesSync,
  listWorkspaceMirrorNodePairsSync,
  searchOutlineNodesSync,
} from "./outline-queries.ts";
import { ensureOutlineBaselineRevisionSync } from "./revision-helpers.ts";
import {
  getDocumentTaskByIdSync,
  listDocumentTasksSync,
} from "./task-sync-helpers.ts";

export class SqliteOutlineRepo implements OutlineRepo {
  private readonly unboundMirrors = new UnboundMirrorTracker();

  constructor(private readonly ctx: SqliteRepoContext) {}

  listOutlineNodes(documentId: string, options?: ListOutlineNodesOptions): Promise<readonly OutlineNode[]> {
    return syncToPromise(() => listOutlineNodesSync(this.ctx, documentId, options));
  }

  getOutlineNodeById(documentId: string, nodeId: string): Promise<OutlineNode | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(outlineNodes)
        .where(and(eq(outlineNodes.documentId, documentId), eq(outlineNodes.id, nodeId)))
        .get();
      return row ? mapOutlineNodeRow(row) : null;
    });
  }

  findDocumentIdByNodeId(workspaceId: string, nodeId: string): Promise<DocumentId | null> {
    return syncToPromise(() => findDocumentIdByNodeIdSync(this.ctx, workspaceId, nodeId));
  }

  createOutlineNode(
    workspaceId: string,
    input: CreateOutlineNodeInput,
    options?: OutlineCreateNodeOptions,
  ): Promise<OutlineNode> {
    return this.ctx.tx.runAtomic(() => {
      const doc = requireActiveDocSync(this.ctx, workspaceId, input.documentId);
      const parentNodeId = input.parentNodeId ?? null;
      if (parentNodeId !== null) requireActiveNodeSync(this.ctx, input.documentId, parentNodeId);
      const orderKey = resolveOutlineOrderKeySync(this.ctx, input.documentId, parentNodeId, {
        afterNodeId: input.afterNodeId,
        beforeNodeId: input.beforeNodeId,
        explicitOrderKey: input.orderKey,
      });
      const ts = options?.timestamp ?? nowIso();
      const shouldRecordRevision = options?.recordRevision !== false;
      if (shouldRecordRevision && doc.kind === "outline") ensureOutlineBaselineRevisionSync(this.ctx.db, doc, ts);

      const contentText = markdownToPlainText(input.contentMarkdown);
      const noteMarkdown = input.noteMarkdown ?? "";
      const noteText = noteMarkdown ? markdownToPlainText(noteMarkdown) : "";
      const scheduledDate =
        input.scheduledDate !== undefined
          ? input.scheduledDate
          : input.checked !== null && input.checked !== undefined
            ? doc.dailyDate
            : null;
      const scheduledSlot =
        input.scheduledSlot !== undefined
          ? input.scheduledSlot
          : input.scheduledStartMin !== undefined && input.scheduledStartMin !== null
            ? slotForScheduledStartMin(input.scheduledStartMin)
            : null;

      const node = insertOutlineNodeRowSync(this.ctx, {
        id: options?.id ? asOutlineNodeId(options.id) : undefined,
        documentId: input.documentId,
        parentNodeId,
        orderKey,
        contentMarkdown: input.contentMarkdown,
        contentText,
        noteMarkdown,
        noteText,
        checked: input.checked ?? null,
        collapsed: input.collapsed ?? false,
        authorType: input.authorType ?? "human",
        authorId: input.authorId ?? null,
        sourceBindingId: input.sourceBindingId ?? null,
        sourceDocId: input.sourceDocId ?? null,
        sourceHighlightId: input.sourceHighlightId ?? null,
        mirrorOfNodeId: input.mirrorOfNodeId ?? null,
        priority: input.priority ?? null,
        scheduledDate,
        scheduledSlot,
        scheduledStartMin: input.scheduledStartMin ?? null,
        dueDate: input.dueDate ?? null,
        durationMin: input.durationMin ?? null,
        recurrenceRule: input.recurrenceRule ?? null,
        completedAt: input.checked === true ? ts : null,
        ts,
      });
      syncOutlineNodeContentEffectsSync(this.ctx, {
        workspaceId,
        doc,
        nodeId: node.id,
        contentMarkdown: input.contentMarkdown,
        contentText,
        noteMarkdown,
        noteText,
      });
      if (shouldRecordRevision) {
        recordOutlineOrTouchDocSync(
          this.ctx,
          doc,
          node.authorType,
          node.authorId,
          "Added outline node",
          ts,
          true,
          { batchId: options?.batchId, executionMode: options?.executionMode },
        );
      }
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "outline_node",
          entityId: node.id,
          op: "put",
          documentId: doc.id,
          spaceId: doc.spaceId,
          kind: doc.kind,
          visibility: doc.visibility,
          occurredAt: ts,
        },
      ]);
      return node;
    });
  }

  updateOutlineNode(
    workspaceId: string,
    documentId: string,
    nodeId: string,
    input: UpdateOutlineNodeInput,
    options?: OutlineNodeMutationOptions,
  ): Promise<OutlineNode> {
    return this.ctx.tx.runAtomic(() => {
      const doc = requireActiveDocSync(this.ctx, workspaceId, documentId);
      const current = requireActiveNodeSync(this.ctx, documentId, nodeId);
      const ts = options?.timestamp ?? nowIso();
      const shouldRecordRevision = options?.recordRevision !== false;
      if (shouldRecordRevision && doc.kind === "outline") ensureOutlineBaselineRevisionSync(this.ctx.db, doc, ts);

      const nextMd = input.contentMarkdown ?? current.contentMarkdown;
      const mdChanged = input.contentMarkdown !== undefined && nextMd !== current.contentMarkdown;
      const nextText = mdChanged ? markdownToPlainText(nextMd) : current.contentText;
      const nextNote = input.noteMarkdown ?? current.noteMarkdown;
      const noteChanged = input.noteMarkdown !== undefined && nextNote !== current.noteMarkdown;
      const nextNoteText = noteChanged ? (nextNote ? markdownToPlainText(nextNote) : "") : current.noteText;
      const nextCompletedAt = resolveTaskCompletedAt(input.checked, current.checked, current.taskCompletedAt, ts);
      const becomingTaskInDaily =
        current.checked === null &&
        input.checked !== undefined &&
        input.checked !== null &&
        input.scheduledDate === undefined &&
        current.taskScheduledDate === null &&
        doc.dailyDate !== null;
      const schedule = resolveTaskScheduleFields(input, current, becomingTaskInDaily, doc.dailyDate);

      const updated = updateOutlineNodeRowSync(this.ctx, documentId, nodeId, {
        contentMarkdown: nextMd,
        contentText: nextText,
        noteMarkdown: nextNote,
        noteText: nextNoteText,
        checked: input.checked !== undefined ? input.checked : current.checked,
        collapsed: input.collapsed ?? current.collapsed,
        sourceBindingId: input.sourceBindingId !== undefined ? input.sourceBindingId : current.sourceBindingId,
        mirrorOfNodeId: input.mirrorOfNodeId !== undefined ? input.mirrorOfNodeId : current.mirrorOfNodeId,
        rolledOverToDocId: input.rolledOverToDocId !== undefined ? input.rolledOverToDocId : current.rolledOverToDocId,
        priority: input.priority !== undefined ? input.priority : current.taskPriority,
        scheduledDate: schedule.scheduledDate,
        scheduledSlot: schedule.scheduledSlot,
        scheduledStartMin: schedule.scheduledStartMin,
        dueDate: input.dueDate !== undefined ? input.dueDate : current.taskDueDate,
        durationMin: input.durationMin !== undefined ? input.durationMin : current.taskDurationMin,
        recurrenceRule: input.recurrenceRule !== undefined ? input.recurrenceRule : current.taskRecurrenceRule,
        completedAt: nextCompletedAt,
        spawnedNextNodeId: input.spawnedNextNodeId !== undefined ? input.spawnedNextNodeId : current.taskSpawnedNextNodeId,
        updatedAt: ts,
      });

      if (mdChanged || noteChanged) {
        syncOutlineNodeContentEffectsSync(this.ctx, {
          workspaceId, doc, nodeId, contentMarkdown: nextMd, contentText: nextText, noteMarkdown: nextNote, noteText: nextNoteText,
        });
      }
      if (shouldRecordRevision) {
        recordOutlineOrTouchDocSync(
          this.ctx, doc, options?.actorType ?? "human", options?.actorId ?? null,
          "Updated outline node", ts, options?.actorType !== undefined,
          { batchId: options?.batchId, executionMode: options?.executionMode },
        );
      }
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "outline_node",
          entityId: updated.id,
          op: "put",
          documentId: doc.id,
          spaceId: doc.spaceId,
          kind: doc.kind,
          visibility: doc.visibility,
          occurredAt: ts,
        },
      ]);
      return updated;
    });
  }

  moveOutlineNode(
    workspaceId: string,
    documentId: string,
    nodeId: string,
    input: MoveOutlineNodeInput,
    options?: OutlineNodeMutationOptions,
  ): Promise<OutlineNode> {
    return this.ctx.tx.runAtomic(() => {
      const doc = requireActiveDocSync(this.ctx, workspaceId, documentId);
      requireActiveNodeSync(this.ctx, documentId, nodeId);
      assertOutlineCycleSync(this.ctx, documentId, nodeId, input.parentNodeId);
      const nextOrderKey = resolveOutlineOrderKeySync(this.ctx, documentId, input.parentNodeId, {
        excludeNodeId: nodeId, afterNodeId: input.afterNodeId, beforeNodeId: input.beforeNodeId, explicitOrderKey: input.orderKey,
      });
      const ts = options?.timestamp ?? nowIso();
      const shouldRecordRevision = options?.recordRevision !== false;
      if (shouldRecordRevision && doc.kind === "outline") ensureOutlineBaselineRevisionSync(this.ctx.db, doc, ts);
      this.ctx.db
        .update(outlineNodes)
        .set({ parentNodeId: input.parentNodeId, orderKey: nextOrderKey, updatedAt: ts })
        .where(and(eq(outlineNodes.documentId, documentId), eq(outlineNodes.id, nodeId)))
        .run();
      if (shouldRecordRevision) {
        recordOutlineOrTouchDocSync(
          this.ctx, doc, options?.actorType ?? "human", options?.actorId ?? null,
          "Moved outline node", ts, options?.actorType !== undefined,
          { batchId: options?.batchId, executionMode: options?.executionMode },
        );
      }
      recordSyncChangeSync(this.ctx.sqlite, workspaceId, [
        {
          entityType: "outline_node",
          entityId: nodeId,
          op: "put",
          documentId: doc.id,
          spaceId: doc.spaceId,
          kind: doc.kind,
          visibility: doc.visibility,
          occurredAt: ts,
        },
      ]);
      return mapOutlineNodeRow(requireActiveNodeSync(this.ctx, documentId, nodeId));
    });
  }

  softDeleteOutlineNode(
    workspaceId: string,
    documentId: string,
    nodeId: string,
    options?: OutlineNodeMutationOptions,
  ): Promise<readonly OutlineNode[]> {
    return this.ctx.tx.runAtomic(() =>
      softDeleteOutlineNodeSync(this.ctx, this.unboundMirrors, workspaceId, documentId, nodeId, options),
    );
  }

  markNodesRolledOver(nodeIds: readonly string[], toDocumentId: string, updatedAt: string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      if (nodeIds.length === 0) return;
      for (const chunk of chunkIdsForInArray([...nodeIds])) {
        this.ctx.db.update(outlineNodes).set({ rolledOverToDocId: toDocumentId, updatedAt }).where(inArray(outlineNodes.id, chunk)).run();
        const rows = this.ctx.sqlite
          .query<
            { id: string; document_id: string; workspace_id: string; space_id: string; kind: string; visibility: string },
            string[]
          >(
            `SELECT n.id, n.document_id, d.workspace_id, d.space_id, d.kind, d.visibility
             FROM outline_nodes n INNER JOIN documents d ON d.id = n.document_id
             WHERE n.id IN (${chunk.map(() => "?").join(", ")})`,
          )
          .all(...chunk);
        for (const r of rows) {
          recordSyncChangeSync(this.ctx.sqlite, r.workspace_id, [
            {
              entityType: "outline_node",
              entityId: r.id,
              op: "put",
              documentId: r.document_id,
              spaceId: r.space_id,
              kind: r.kind,
              visibility: r.visibility,
              occurredAt: updatedAt,
            },
          ]);
        }
      }
    });
  }

  upsertOutlineNodeFromSnapshot(
    documentId: string,
    snap: OutlineNode,
    computed: { readonly contentText: string; readonly noteMarkdown: string; readonly noteText: string; readonly updatedAt: string },
  ): Promise<void> {
    return this.ctx.tx.runAtomic(() =>
      upsertOutlineNodeFromSnapshotSync(this.ctx, this.unboundMirrors, documentId, snap, computed),
    );
  }

  listDocumentTasks(
    workspaceId: string,
    filter?: ListDocumentTasksFilter,
  ): Promise<readonly IndexedDocumentTaskRow[]> {
    return syncToPromise(() => listDocumentTasksSync(this.ctx, workspaceId, filter));
  }

  getDocumentTaskById(workspaceId: string, taskId: string): Promise<IndexedDocumentTaskRow | null> {
    return syncToPromise(() => getDocumentTaskByIdSync(this.ctx, workspaceId, taskId));
  }

  findOutlineNodeByIdInWorkspace(
    workspaceId: string,
    nodeId: string,
  ): Promise<WorkspaceOutlineNodeMatch | null> {
    return syncToPromise(() => findOutlineNodeByIdInWorkspaceSync(this.ctx, workspaceId, nodeId));
  }

  listMirrorNodesOf(
    workspaceId: string,
    sourceNodeId: string,
  ): Promise<readonly WorkspaceOutlineNodeMatch[]> {
    return syncToPromise(() => listMirrorNodesOfSync(this.ctx, workspaceId, sourceNodeId));
  }

  searchOutlineNodes(
    workspaceId: string,
    query: string,
    options?: SearchOutlineNodesOptions,
  ): Promise<readonly WorkspaceOutlineNodeMatch[]> {
    return syncToPromise(() => searchOutlineNodesSync(this.ctx, workspaceId, query, options));
  }

  listWorkspaceMirrorNodePairs(workspaceId: string): Promise<readonly WorkspaceMirrorNodePair[]> {
    return syncToPromise(() => listWorkspaceMirrorNodePairsSync(this.ctx, workspaceId));
  }
}
