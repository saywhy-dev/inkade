import {
  appendMarkdownTaskLine,
  asOutlineNodeId,
  classifyTaskBucket,
  computeNextRecurrenceDate,
  defaultStartMinForSlot,
  evaluateScopeAccess,
  InkadeError,
  isPrefixedId,
  parseIsoToLocalCalendarDate,
  parseQuickTaskSyntax,
  resolveAllowedSpaceIds,
  slotForScheduledStartMin,
  todayLocalDateString,
  updateMarkdownTaskLine,
  type AdeThreadBinding,
  type BatchUpdateTasksInput,
  type CreateTaskInput,
  type DocumentId,
  type DocumentRecord,
  type DocumentTaskRecord,
  type OutlineNode,
  type OutlineNodeId,
  type ParsedListTasksQuery,
  type RescheduleTaskInput,
  type Space,
  type TaskTargetId,
  type UpdateOutlineNodeInput,
  type UpdateTaskInput,
  type WorkspaceTaskItem,
  type WorkspaceTaskSubtask,
} from "@inkade/core";
import type {
  DocumentRepo,
  OutlineRepo,
  SpaceRepo,
  ThreadBindingRepo,
  TransactionRunner,
} from "@inkade/db";
import type { ExecutionContext } from "../application/execution-context.ts";
import type { Principal } from "../types.ts";
import type { DocumentService } from "./document-service.ts";
import type { OutlineService } from "./outline-service.ts";
import { assertScope, getAllWorkspaceSpaces, resolveOutlineNodeDocumentId } from "./scope-guard.ts";

export interface TaskServiceRepos {
  readonly tx?: TransactionRunner | undefined;
  readonly outlineRepo: OutlineRepo;
  readonly documentRepo: DocumentRepo;
  readonly spaceRepo: SpaceRepo;
  readonly threadBindingRepo?: ThreadBindingRepo | undefined;
}

export type ListTasksServiceQuery = {
  readonly [K in keyof ParsedListTasksQuery]?: ParsedListTasksQuery[K] | undefined;
};

export interface TaskMutationResult {
  readonly node: OutlineNode;
  readonly document?: DocumentRecord | undefined;
  readonly task?: DocumentTaskRecord | undefined;
  readonly spawnedNextNode?: OutlineNode | null | undefined;
  readonly deletedSpawnedNodeId?: OutlineNodeId | null | undefined;
}

function buildScopeFilter(principal: Principal, allSpaces: readonly Space[]) {
  const allowedSpaces = resolveAllowedSpaceIds(principal.scope, allSpaces);
  const spaceIds = allowedSpaces === "*" ? undefined : [...allowedSpaces];
  const allowedKinds = principal.scope.allowedKinds;
  const tagAllowlist = principal.scope.tagAllowlist;
  const isEmpty =
    (spaceIds !== undefined && spaceIds.length === 0) ||
    (allowedKinds !== undefined && allowedKinds.length === 0);
  return { spaceIds, allowedKinds, tagAllowlist, isEmpty };
}

function toMarkdownOutlineNode(task: DocumentTaskRecord): OutlineNode {
  return {
    id: asOutlineNodeId(task.id),
    documentId: task.docId,
    parentNodeId: null,
    orderKey: String(task.lineIndex ?? 0).padStart(6, "0"),
    contentMarkdown: task.title,
    contentText: task.title,
    noteMarkdown: "",
    noteText: "",
    checked: task.completed,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    ...(task.priority ? { priority: task.priority } : {}),
    ...(task.scheduledDate ? { scheduledDate: task.scheduledDate } : {}),
    ...(task.scheduledStartMin !== null
      ? {
          scheduledStartMin: task.scheduledStartMin,
          scheduledSlot: slotForScheduledStartMin(task.scheduledStartMin),
        }
      : {}),
    ...(task.durationMin !== null ? { durationMin: task.durationMin } : {}),
    ...(task.dueDate ? { dueDate: task.dueDate } : {}),
    ...(task.recurrenceRule ? { recurrenceRule: task.recurrenceRule } : {}),
    createdAt: task.updatedAt,
    updatedAt: task.updatedAt,
    deletedAt: null,
  };
}

export class TaskService {
  constructor(
    private readonly repos: TaskServiceRepos,
    private readonly outlineService: OutlineService,
    private readonly documentService: DocumentService,
  ) {}

  async listTasks(
    principal: Principal,
    query: ListTasksServiceQuery = {},
  ): Promise<readonly WorkspaceTaskItem[]> {
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);

    if (query.spaceId) {
      assertScope(
        principal.scope,
        "read",
        { spaceId: query.spaceId, resourceType: "space" },
        allSpaces,
      );
    }

    const filter = buildScopeFilter(principal, allSpaces);
    const [indexedRows, bindings] = await Promise.all([
      filter.isEmpty
        ? Promise.resolve([])
        : this.repos.outlineRepo.listDocumentTasks(principal.workspaceId, {
            status: query.status ?? "all",
            sourceEngine: query.sourceEngine,
            spaceId: query.spaceId,
            spaceIds: filter.spaceIds,
            allowedKinds: filter.allowedKinds,
            tag: query.tag,
            tagAllowlist: filter.tagAllowlist,
            priority: query.priority,
            scheduledDate: query.scheduledDate,
            dueDate: query.dueDate,
            includeAnytime: query.includeAnytime !== false,
          }),
      this.repos.threadBindingRepo
        ? this.repos.threadBindingRepo.listThreadBindings(principal.workspaceId)
        : Promise.resolve([] as readonly AdeThreadBinding[]),
    ]);

    const visibleRows = indexedRows.filter(
      (entry) =>
        evaluateScopeAccess(
          principal.scope,
          "read",
          {
            spaceId: entry.task.spaceId,
            kind: entry.documentKind,
            tags: entry.task.tags,
          },
          allSpaces,
        ).allowed,
    );

    const outlineDocIds = [
      ...new Set(
        visibleRows
          .filter((entry) => entry.task.sourceEngine === "outline")
          .map((entry) => entry.task.docId),
      ),
    ];
    const outlineNodesLists = await Promise.all(
      outlineDocIds.map(async (docId) => ({
        docId,
        nodes: await this.repos.outlineRepo.listOutlineNodes(docId),
      })),
    );
    const outlineNodeById = new Map<string, OutlineNode>();
    const subtasksByParent = new Map<OutlineNodeId, WorkspaceTaskSubtask[]>();
    for (const { nodes } of outlineNodesLists) {
      for (const candidate of nodes) {
        outlineNodeById.set(candidate.id, candidate);
        if (!candidate.parentNodeId || candidate.checked === null) continue;
        const sub: WorkspaceTaskSubtask = {
          id: candidate.id,
          contentMarkdown: candidate.contentMarkdown,
          contentText: candidate.contentText,
          checked: candidate.checked === true,
        };
        const list = subtasksByParent.get(candidate.parentNodeId);
        if (list) list.push(sub);
        else subtasksByParent.set(candidate.parentNodeId, [sub]);
      }
    }

    const bindingsByNodeId = new Map<OutlineNodeId, AdeThreadBinding[]>();
    for (const binding of bindings) {
      if (!binding.nodeId) continue;
      const list = bindingsByNodeId.get(binding.nodeId);
      if (list) list.push(binding);
      else bindingsByNodeId.set(binding.nodeId, [binding]);
    }

    const todayIso = todayLocalDateString();
    const priorityRank: Readonly<Record<string, number>> = {
      p1: 1,
      p2: 2,
      p3: 3,
      p4: 4,
      none: 5,
    };

    const items: WorkspaceTaskItem[] = [];

    for (const entry of visibleRows) {
      const { task } = entry;
      if (query.bucket) {
        const itemBucket = classifyTaskBucket(
          {
            checked: task.completed,
            scheduledDate: task.scheduledDate,
            dueDate: task.dueDate,
          },
          todayIso,
        );
        if (itemBucket !== query.bucket) continue;
      }

      if (task.sourceEngine === "outline") {
        const outlineNode = outlineNodeById.get(task.blockKey);
        if (!outlineNode) continue;
        const subtasks = subtasksByParent.get(outlineNode.id);
        items.push({
          taskId: task.id,
          sourceEngine: "outline",
          blockKey: task.blockKey,
          lineIndex: task.lineIndex,
          node: outlineNode,
          document: {
            id: task.docId,
            title: entry.documentTitle,
            kind: entry.documentKind,
            spaceId: task.spaceId,
            dailyDate: entry.documentDailyDate,
            tags: task.tags,
          },
          bindings: bindingsByNodeId.get(outlineNode.id) ?? [],
          ...(subtasks && subtasks.length > 0 ? { subtasks } : {}),
        });
        continue;
      }

      items.push({
        taskId: task.id,
        sourceEngine: "markdown",
        blockKey: task.blockKey,
        lineIndex: task.lineIndex,
        node: toMarkdownOutlineNode(task),
        document: {
          id: task.docId,
          title: entry.documentTitle,
          kind: entry.documentKind,
          spaceId: task.spaceId,
          dailyDate: entry.documentDailyDate,
          tags: task.tags,
        },
        bindings: [],
      });
    }

    items.sort((a, b) => {
      const schedA = a.node.scheduledDate ?? "9999-12-31";
      const schedB = b.node.scheduledDate ?? "9999-12-31";
      if (schedA !== schedB) return schedA.localeCompare(schedB);
      const startA = a.node.scheduledStartMin ?? 9999;
      const startB = b.node.scheduledStartMin ?? 9999;
      if (startA !== startB) return startA - startB;
      const rankA = priorityRank[a.node.priority ?? "none"] ?? 5;
      const rankB = priorityRank[b.node.priority ?? "none"] ?? 5;
      if (rankA !== rankB) return rankA - rankB;
      return a.node.orderKey.localeCompare(b.node.orderKey);
    });

    const offset = Math.max(query.offset ?? 0, 0);
    const limit = Math.min(Math.max(query.limit ?? 200, 1), 500);
    return items.slice(offset, offset + limit);
  }

  async createTask(
    principal: Principal,
    input: CreateTaskInput,
    ctx?: ExecutionContext,
  ): Promise<{
    readonly node: OutlineNode;
    readonly document: DocumentRecord;
    readonly task?: DocumentTaskRecord | undefined;
  }> {
    const rawText = (input.title ?? input.contentMarkdown ?? "").trim();
    if (!rawText) {
      throw new InkadeError("VALIDATION_ERROR", "Task title or contentMarkdown is required");
    }

    const useQuickSyntax = input.parseQuickSyntax !== false;
    const parsed = useQuickSyntax
      ? parseQuickTaskSyntax(rawText, parseIsoToLocalCalendarDate(input.referenceDate))
      : { title: rawText };

    const effectiveScheduledDate =
      input.scheduledDate !== undefined ? input.scheduledDate : (parsed.scheduledDate ?? null);
    const effectiveScheduledStartMin =
      input.scheduledStartMin !== undefined
        ? input.scheduledStartMin
        : parsed.scheduledStartMin !== undefined
          ? parsed.scheduledStartMin
          : input.scheduledSlot
            ? defaultStartMinForSlot(input.scheduledSlot)
            : parsed.scheduledSlot
              ? defaultStartMinForSlot(parsed.scheduledSlot)
              : null;
    const effectivePriority =
      input.priority !== undefined ? input.priority : (parsed.priority ?? null);
    const effectiveSlot =
      input.scheduledSlot !== undefined
        ? input.scheduledSlot
        : parsed.scheduledSlot !== undefined
          ? parsed.scheduledSlot
          : effectiveScheduledStartMin !== null
            ? slotForScheduledStartMin(effectiveScheduledStartMin)
            : null;
    const effectiveDuration =
      input.durationMin !== undefined ? input.durationMin : (parsed.durationMin ?? null);
    const effectiveDueDate =
      input.dueDate !== undefined ? input.dueDate : (parsed.dueDate ?? null);
    const effectiveRecurrence =
      input.recurrenceRule !== undefined ? input.recurrenceRule : (parsed.recurrenceRule ?? null);

    let targetDoc: DocumentRecord;
    if (input.documentId) {
      targetDoc = await this.documentService.getDocument(principal, input.documentId);
      const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
      assertScope(
        principal.scope,
        "append",
        { spaceId: targetDoc.spaceId, kind: targetDoc.kind, tags: targetDoc.tags },
        allSpaces,
      );

      if (targetDoc.kind !== "outline") {
        const { markdown, createdTask } = appendMarkdownTaskLine(targetDoc.contentMarkdown, {
          title: parsed.title,
          completed: false,
          priority: effectivePriority,
          scheduledDate: effectiveScheduledDate,
          scheduledStartMin: effectiveScheduledStartMin,
          durationMin: effectiveDuration,
          dueDate: effectiveDueDate,
          recurrenceRule: effectiveRecurrence,
        });

        const updatedDoc = await this.documentService.updateDocument(
          principal,
          targetDoc.id,
          {
            contentMarkdown: markdown,
            expectedVersion: targetDoc.version,
            changeSummary: "Added task via task board",
          },
          ctx,
        );

        const indexedList = await this.repos.outlineRepo.listDocumentTasks(principal.workspaceId, {
          sourceEngine: "markdown",
        });
        const indexed = indexedList.find(
          (row) => row.task.docId === updatedDoc.id && row.task.blockKey === createdTask.blockKey,
        );
        const virtualNode = indexed
          ? toMarkdownOutlineNode(indexed.task)
          : toMarkdownOutlineNode({
              id: `tsk_${createdTask.blockKey}` as DocumentTaskRecord["id"],
              workspaceId: principal.workspaceId,
              sourceEngine: "markdown",
              docId: updatedDoc.id,
              blockKey: createdTask.blockKey,
              lineIndex: createdTask.lineIndex,
              title: createdTask.title,
              completed: createdTask.completed,
              priority: createdTask.priority,
              scheduledDate: createdTask.scheduledDate,
              scheduledStartMin: createdTask.scheduledStartMin,
              durationMin: createdTask.durationMin,
              dueDate: createdTask.dueDate,
              recurrenceRule: createdTask.recurrenceRule,
              spaceId: updatedDoc.spaceId,
              tags: updatedDoc.tags,
              updatedAt: updatedDoc.updatedAt,
            });

        return {
          node: virtualNode,
          document: updatedDoc,
          ...(indexed ? { task: indexed.task } : {}),
        };
      }
    } else if (effectiveScheduledDate) {
      const daily = await this.outlineService.getOrCreateDailyOutline(
        principal,
        effectiveScheduledDate,
      );
      targetDoc = daily.document;
    } else {
      targetDoc = await this.documentService.getOrCreateTasksInboxDocument(
        principal,
        input.spaceId,
        ctx,
      );
    }

    const node = await this.outlineService.createNode(
      principal,
      {
        documentId: targetDoc.id,
        parentNodeId: input.parentNodeId ?? null,
        contentMarkdown: parsed.title,
        noteMarkdown: input.noteMarkdown,
        checked: false,
        collapsed: false,
        authorType: principal.kind === "token" ? "agent" : "human",
        authorId: principal.actorId,
        priority: effectivePriority,
        scheduledDate: effectiveScheduledDate,
        scheduledSlot: effectiveSlot,
        scheduledStartMin: effectiveScheduledStartMin,
        dueDate: effectiveDueDate,
        durationMin: effectiveDuration,
        recurrenceRule: effectiveRecurrence,
      },
      ctx,
    );

    return { node, document: targetDoc };
  }

  private buildMarkdownTaskPatchFields(input: UpdateTaskInput) {
    const nextCompleted = input.checked ?? input.completed;
    const nextTitle = input.title ?? input.contentMarkdown;
    let nextScheduledStartMin = input.scheduledStartMin;
    if (nextScheduledStartMin === undefined) {
      if (input.scheduledDate === null) {
        nextScheduledStartMin = null;
      } else if (input.scheduledSlot !== undefined) {
        nextScheduledStartMin = input.scheduledSlot
          ? defaultStartMinForSlot(input.scheduledSlot)
          : null;
      }
    }
    return {
      nextCompleted,
      patch: {
        ...(nextTitle !== undefined ? { title: nextTitle } : {}),
        ...(nextCompleted !== undefined ? { completed: nextCompleted } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.scheduledDate !== undefined ? { scheduledDate: input.scheduledDate } : {}),
        ...(nextScheduledStartMin !== undefined ? { scheduledStartMin: nextScheduledStartMin } : {}),
        ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
        ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
        ...(input.recurrenceRule !== undefined ? { recurrenceRule: input.recurrenceRule } : {}),
      },
    };
  }

  async updateTask(
    principal: Principal,
    taskId: TaskTargetId,
    input: UpdateTaskInput,
    ctx?: ExecutionContext,
  ): Promise<TaskMutationResult> {
    const indexed = await this.repos.outlineRepo.getDocumentTaskById(principal.workspaceId, taskId);
    if (!indexed) {
      if (isPrefixedId("nod", taskId)) {
        const res = await this.outlineService.updateNodeWithResult(
          principal,
          taskId,
          {
            ...(input.contentMarkdown !== undefined || input.title !== undefined
              ? { contentMarkdown: input.contentMarkdown ?? input.title }
              : {}),
            ...(input.noteMarkdown !== undefined ? { noteMarkdown: input.noteMarkdown } : {}),
            ...(input.checked !== undefined || input.completed !== undefined
              ? { checked: input.checked ?? input.completed }
              : {}),
            ...(input.priority !== undefined ? { priority: input.priority } : {}),
            ...(input.scheduledDate !== undefined ? { scheduledDate: input.scheduledDate } : {}),
            ...(input.scheduledSlot !== undefined ? { scheduledSlot: input.scheduledSlot } : {}),
            ...(input.scheduledStartMin !== undefined
              ? { scheduledStartMin: input.scheduledStartMin }
              : {}),
            ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
            ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
            ...(input.recurrenceRule !== undefined ? { recurrenceRule: input.recurrenceRule } : {}),
          },
          undefined,
          ctx,
        );
        return {
          node: res.node,
          ...(res.spawnedNextNode ? { spawnedNextNode: res.spawnedNextNode } : {}),
          ...(res.deletedSpawnedNodeId
            ? { deletedSpawnedNodeId: res.deletedSpawnedNodeId }
            : {}),
        };
      }
      throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
    }

    if (indexed.task.sourceEngine === "outline") {
      const nodeId = indexed.task.blockKey as OutlineNodeId;
      const res = await this.outlineService.updateNodeWithResult(
        principal,
        nodeId,
        {
          ...(input.contentMarkdown !== undefined || input.title !== undefined
            ? { contentMarkdown: input.contentMarkdown ?? input.title }
            : {}),
          ...(input.noteMarkdown !== undefined ? { noteMarkdown: input.noteMarkdown } : {}),
          ...(input.checked !== undefined || input.completed !== undefined
            ? { checked: input.checked ?? input.completed }
            : {}),
          ...(input.priority !== undefined ? { priority: input.priority } : {}),
          ...(input.scheduledDate !== undefined ? { scheduledDate: input.scheduledDate } : {}),
          ...(input.scheduledSlot !== undefined ? { scheduledSlot: input.scheduledSlot } : {}),
          ...(input.scheduledStartMin !== undefined
            ? { scheduledStartMin: input.scheduledStartMin }
            : {}),
          ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
          ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
          ...(input.recurrenceRule !== undefined ? { recurrenceRule: input.recurrenceRule } : {}),
        },
        indexed.task.docId,
        ctx,
      );
      const latest = await this.repos.outlineRepo.getDocumentTaskById(principal.workspaceId, nodeId);
      return {
        node: res.node,
        ...(latest ? { task: latest.task } : {}),
        ...(res.spawnedNextNode ? { spawnedNextNode: res.spawnedNextNode } : {}),
        ...(res.deletedSpawnedNodeId
          ? { deletedSpawnedNodeId: res.deletedSpawnedNodeId }
          : {}),
      };
    }

    const doc = await this.documentService.getDocument(principal, indexed.task.docId);
    const { nextCompleted, patch } = this.buildMarkdownTaskPatchFields(input);

    const patched = updateMarkdownTaskLine(
      doc.contentMarkdown,
      {
        blockKey: indexed.task.blockKey,
        lineIndex: indexed.task.lineIndex,
        title: indexed.task.title,
      },
      patch,
    );

    if (!patched) {
      throw new InkadeError(
        "CONFLICT",
        `Markdown task line "${indexed.task.title}" was modified or removed in source document`,
      );
    }

    let finalMarkdown = patched.markdown;
    if (nextCompleted === true && !indexed.task.completed && patched.updatedTask.recurrenceRule) {
      const nextDate = computeNextRecurrenceDate(
        patched.updatedTask.scheduledDate ?? todayLocalDateString(),
        patched.updatedTask.recurrenceRule,
      );
      finalMarkdown = appendMarkdownTaskLine(finalMarkdown, {
        title: patched.updatedTask.bodyMarkdown,
        completed: false,
        priority: patched.updatedTask.priority,
        scheduledDate: nextDate,
        scheduledStartMin: patched.updatedTask.scheduledStartMin,
        durationMin: patched.updatedTask.durationMin,
        dueDate: null,
        recurrenceRule: patched.updatedTask.recurrenceRule,
      }).markdown;
    }

    const updatedDoc = await this.documentService.updateDocument(
      principal,
      doc.id,
      {
        contentMarkdown: finalMarkdown,
        expectedVersion: doc.version,
        changeSummary: "Updated task via task board",
      },
      ctx,
    );

    const refreshedRows = await this.repos.outlineRepo.listDocumentTasks(principal.workspaceId, {
      sourceEngine: "markdown",
    });
    const refreshed =
      refreshedRows.find(
        (r) =>
          r.task.docId === doc.id &&
          (r.task.id === indexed.task.id || r.task.blockKey === patched.updatedTask.blockKey),
      ) ?? null;

    const finalTask = refreshed?.task ?? {
      ...indexed.task,
      title: patched.updatedTask.title,
      completed: patched.updatedTask.completed,
      priority: patched.updatedTask.priority,
      scheduledDate: patched.updatedTask.scheduledDate,
      scheduledStartMin: patched.updatedTask.scheduledStartMin,
      durationMin: patched.updatedTask.durationMin,
      dueDate: patched.updatedTask.dueDate,
      recurrenceRule: patched.updatedTask.recurrenceRule,
      lineIndex: patched.updatedTask.lineIndex,
      blockKey: patched.updatedTask.blockKey,
      updatedAt: updatedDoc.updatedAt,
    };

    return {
      node: toMarkdownOutlineNode(finalTask),
      document: updatedDoc,
      task: finalTask,
    };
  }

  async rescheduleTask(
    principal: Principal,
    input: RescheduleTaskInput,
    ctx?: ExecutionContext,
  ): Promise<TaskMutationResult> {
    return this.updateTask(
      principal,
      input.nodeId,
      {
        scheduledDate: input.scheduledDate,
        ...(input.scheduledSlot !== undefined ? { scheduledSlot: input.scheduledSlot } : {}),
        ...(input.scheduledStartMin !== undefined
          ? { scheduledStartMin: input.scheduledStartMin }
          : {}),
        ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
      },
      ctx,
    );
  }

  async batchUpdateTasks(
    principal: Principal,
    input: BatchUpdateTasksInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly updated: readonly OutlineNode[]; readonly spawned: readonly OutlineNode[] }> {
    const runBatch = async (): Promise<{
      readonly updated: readonly OutlineNode[];
      readonly spawned: readonly OutlineNode[];
    }> => {
      const uniqueIds = [...new Set(input.nodeIds)];
      const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);

      const outlineByDoc = new Map<DocumentId, OutlineNodeId[]>();
      const markdownByDoc = new Map<DocumentId, DocumentTaskRecord[]>();
      const verifiedDocs = new Set<DocumentId>();

      for (const id of uniqueIds) {
        const indexed = await this.repos.outlineRepo.getDocumentTaskById(principal.workspaceId, id);
        if (indexed && indexed.task.sourceEngine === "markdown") {
          if (!verifiedDocs.has(indexed.task.docId)) {
            const doc = await this.documentService.getDocument(principal, indexed.task.docId);
            assertScope(
              principal.scope,
              "write",
              { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
              allSpaces,
            );
            verifiedDocs.add(doc.id);
          }
          const bucket = markdownByDoc.get(indexed.task.docId) ?? [];
          bucket.push(indexed.task);
          markdownByDoc.set(indexed.task.docId, bucket);
        } else if (isPrefixedId("nod", id)) {
          const docId = await resolveOutlineNodeDocumentId(
            this.repos.outlineRepo,
            principal.workspaceId,
            id,
          );
          if (!verifiedDocs.has(docId)) {
            const doc = await this.documentService.getDocument(principal, docId);
            assertScope(
              principal.scope,
              "write",
              { spaceId: doc.spaceId, kind: doc.kind, tags: doc.tags },
              allSpaces,
            );
            verifiedDocs.add(docId);
          }
          const bucket = outlineByDoc.get(docId) ?? [];
          bucket.push(id);
          outlineByDoc.set(docId, bucket);
        } else {
          throw new InkadeError("NOT_FOUND", `Task "${id}" not found`);
        }
      }

      const outlinePatch: UpdateOutlineNodeInput = {
        ...(input.checked !== undefined ? { checked: input.checked } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.scheduledDate !== undefined ? { scheduledDate: input.scheduledDate } : {}),
        ...(input.scheduledSlot !== undefined ? { scheduledSlot: input.scheduledSlot } : {}),
        ...(input.scheduledStartMin !== undefined
          ? { scheduledStartMin: input.scheduledStartMin }
          : {}),
        ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
        ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
        ...(input.recurrenceRule !== undefined ? { recurrenceRule: input.recurrenceRule } : {}),
      };

      const updated: OutlineNode[] = [];
      const spawned: OutlineNode[] = [];

      for (const [docId, nodeIds] of outlineByDoc.entries()) {
        for (const nodeId of nodeIds) {
          const res = await this.outlineService.updateNodeWithResult(
            principal,
            nodeId,
            outlinePatch,
            docId,
            ctx,
          );
          updated.push(res.node);
          if (res.spawnedNextNode) {
            spawned.push(res.spawnedNextNode);
          }
        }
      }

      const { nextCompleted, patch: markdownPatch } = this.buildMarkdownTaskPatchFields({
        ...(input.checked !== undefined ? { checked: input.checked } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.scheduledDate !== undefined ? { scheduledDate: input.scheduledDate } : {}),
        ...(input.scheduledSlot !== undefined ? { scheduledSlot: input.scheduledSlot } : {}),
        ...(input.scheduledStartMin !== undefined
          ? { scheduledStartMin: input.scheduledStartMin }
          : {}),
        ...(input.dueDate !== undefined ? { dueDate: input.dueDate } : {}),
        ...(input.durationMin !== undefined ? { durationMin: input.durationMin } : {}),
        ...(input.recurrenceRule !== undefined ? { recurrenceRule: input.recurrenceRule } : {}),
      });

      for (const [docId, docTasks] of markdownByDoc.entries()) {
        const doc = await this.documentService.getDocument(principal, docId);
        let workingMarkdown = doc.contentMarkdown;
        const pendingNodes: Array<{
          readonly prevTask: DocumentTaskRecord;
          readonly patchedTask: NonNullable<ReturnType<typeof updateMarkdownTaskLine>>["updatedTask"];
        }> = [];

        for (const task of docTasks) {
          const patched = updateMarkdownTaskLine(
            workingMarkdown,
            {
              blockKey: task.blockKey,
              lineIndex: task.lineIndex,
              title: task.title,
            },
            markdownPatch,
          );
          if (!patched) {
            throw new InkadeError(
              "CONFLICT",
              `Markdown task line "${task.title}" was modified or removed in source document`,
            );
          }
          workingMarkdown = patched.markdown;
          if (nextCompleted === true && !task.completed && patched.updatedTask.recurrenceRule) {
            const nextDate = computeNextRecurrenceDate(
              patched.updatedTask.scheduledDate ?? todayLocalDateString(),
              patched.updatedTask.recurrenceRule,
            );
            workingMarkdown = appendMarkdownTaskLine(workingMarkdown, {
              title: patched.updatedTask.bodyMarkdown,
              completed: false,
              priority: patched.updatedTask.priority,
              scheduledDate: nextDate,
              scheduledStartMin: patched.updatedTask.scheduledStartMin,
              durationMin: patched.updatedTask.durationMin,
              dueDate: null,
              recurrenceRule: patched.updatedTask.recurrenceRule,
            }).markdown;
          }
          pendingNodes.push({ prevTask: task, patchedTask: patched.updatedTask });
        }

        const updatedDoc = await this.documentService.updateDocument(
          principal,
          docId,
          {
            contentMarkdown: workingMarkdown,
            expectedVersion: doc.version,
            changeSummary: "Batch updated tasks via task board",
          },
          ctx,
        );

        const refreshedRows = await this.repos.outlineRepo.listDocumentTasks(principal.workspaceId, {
          sourceEngine: "markdown",
        });
        for (const { prevTask, patchedTask } of pendingNodes) {
          const refreshed =
            refreshedRows.find(
              (r) =>
                r.task.docId === docId &&
                (r.task.id === prevTask.id || r.task.blockKey === patchedTask.blockKey),
            ) ?? null;
          const finalTask: DocumentTaskRecord = refreshed?.task ?? {
            ...prevTask,
            title: patchedTask.title,
            completed: patchedTask.completed,
            priority: patchedTask.priority,
            scheduledDate: patchedTask.scheduledDate,
            scheduledStartMin: patchedTask.scheduledStartMin,
            durationMin: patchedTask.durationMin,
            dueDate: patchedTask.dueDate,
            recurrenceRule: patchedTask.recurrenceRule,
            lineIndex: patchedTask.lineIndex,
            blockKey: patchedTask.blockKey,
            updatedAt: updatedDoc.updatedAt,
          };
          updated.push(toMarkdownOutlineNode(finalTask));
        }
      }

      return { updated, spawned };
    };

    return this.repos.tx ? this.repos.tx.runInTx(runBatch) : runBatch();
  }

  async upsertTask(
    principal: Principal,
    input: {
      readonly taskId?: TaskTargetId | undefined;
      readonly documentId?: DocumentId | undefined;
      readonly spaceId?: CreateTaskInput["spaceId"];
      readonly title?: string | undefined;
      readonly noteMarkdown?: string | undefined;
      readonly checked?: boolean | undefined;
      readonly priority?: CreateTaskInput["priority"];
      readonly scheduledDate?: string | null | undefined;
      readonly scheduledStartMin?: number | null | undefined;
      readonly scheduledSlot?: CreateTaskInput["scheduledSlot"];
      readonly dueDate?: string | null | undefined;
      readonly durationMin?: number | null | undefined;
      readonly recurrenceRule?: CreateTaskInput["recurrenceRule"];
    },
    ctx?: ExecutionContext,
  ): Promise<WorkspaceTaskItem | TaskMutationResult> {
    if (input.taskId) {
      return this.updateTask(
        principal,
        input.taskId,
        {
          title: input.title,
          noteMarkdown: input.noteMarkdown,
          checked: input.checked,
          priority: input.priority,
          scheduledDate: input.scheduledDate,
          scheduledStartMin: input.scheduledStartMin,
          scheduledSlot: input.scheduledSlot,
          dueDate: input.dueDate,
          durationMin: input.durationMin,
          recurrenceRule: input.recurrenceRule,
        },
        ctx,
      );
    }
    if (!input.title) {
      throw new InkadeError("VALIDATION_ERROR", "title is required when creating a task");
    }
    const created = await this.createTask(
      principal,
      {
        title: input.title,
        documentId: input.documentId,
        spaceId: input.spaceId,
        noteMarkdown: input.noteMarkdown,
        priority: input.priority,
        scheduledDate: input.scheduledDate,
        scheduledStartMin: input.scheduledStartMin,
        scheduledSlot: input.scheduledSlot,
        dueDate: input.dueDate,
        durationMin: input.durationMin,
        recurrenceRule: input.recurrenceRule,
        parseQuickSyntax: false,
      },
      ctx,
    );
    if (input.checked === true) {
      return this.updateTask(principal, created.node.id, { checked: true }, ctx);
    }
    return created;
  }
}
