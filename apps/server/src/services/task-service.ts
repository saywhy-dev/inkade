import {
  appendMarkdownTaskLineSafe,
  asOutlineNodeId,
  classifyTaskBucket,
  computeNextRecurrenceDate,
  defaultStartMinForSlot,
  evaluateScopeAccess,
  extractMarkdownTasks,
  findMatchingMarkdownTask,
  InkadeError,
  isPrefixedId,
  parseIsoToLocalCalendarDate,
  parseQuickTaskSyntax,
  removeMarkdownTaskLine,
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
  type ExtractedMarkdownTask,
  type OutlineNode,
  type OutlineNodeId,
  type PaginatedTaskListResponse,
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
import {
  assertScope,
  getAllWorkspaceSpaces,
  loadAuthorizedDocument,
  resolveOutlineNodeDocumentId,
  type LoadAuthorizedDocumentDeps,
} from "./scope-guard.ts";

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

function toMarkdownOutlineNode(
  task: DocumentTaskRecord,
  bodyMarkdown?: string | null,
): OutlineNode {
  const canonicalMarkdown =
    bodyMarkdown && bodyMarkdown.trim().length > 0 ? bodyMarkdown : task.title;
  return {
    id: asOutlineNodeId(task.id),
    documentId: task.docId,
    parentNodeId: null,
    orderKey: String(task.lineIndex ?? 0).padStart(6, "0"),
    contentMarkdown: canonicalMarkdown,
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

function toOutlineNodePatch(input: UpdateTaskInput): UpdateOutlineNodeInput {
  return {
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
  };
}

function resolveTaskMutationFields(input: CreateTaskInput) {
  const rawText = (input.title ?? input.contentMarkdown ?? "").trim();
  if (!rawText) {
    throw new InkadeError("VALIDATION_ERROR", "Task title or contentMarkdown is required");
  }
  const useQuickSyntax = input.parseQuickSyntax !== false;
  const parsed = useQuickSyntax
    ? parseQuickTaskSyntax(rawText, parseIsoToLocalCalendarDate(input.referenceDate))
    : { title: rawText };

  const scheduledDate =
    input.scheduledDate !== undefined ? input.scheduledDate : (parsed.scheduledDate ?? null);
  const scheduledStartMin =
    input.scheduledStartMin !== undefined
      ? input.scheduledStartMin
      : parsed.scheduledStartMin !== undefined
        ? parsed.scheduledStartMin
        : input.scheduledSlot
          ? defaultStartMinForSlot(input.scheduledSlot)
          : parsed.scheduledSlot
            ? defaultStartMinForSlot(parsed.scheduledSlot)
            : null;
  const priority = input.priority !== undefined ? input.priority : (parsed.priority ?? null);
  const scheduledSlot =
    input.scheduledSlot !== undefined
      ? input.scheduledSlot
      : parsed.scheduledSlot !== undefined
        ? parsed.scheduledSlot
        : scheduledStartMin !== null
          ? slotForScheduledStartMin(scheduledStartMin)
          : null;
  const durationMin =
    input.durationMin !== undefined ? input.durationMin : (parsed.durationMin ?? null);
  const dueDate = input.dueDate !== undefined ? input.dueDate : (parsed.dueDate ?? null);
  const recurrenceRule =
    input.recurrenceRule !== undefined ? input.recurrenceRule : (parsed.recurrenceRule ?? null);

  return {
    title: parsed.title,
    priority,
    scheduledDate,
    scheduledSlot,
    scheduledStartMin,
    durationMin,
    dueDate,
    recurrenceRule,
  };
}

function buildMarkdownTaskPatch(input: UpdateTaskInput) {
  const nextCompleted = input.checked ?? input.completed;
  let nextScheduledStartMin = input.scheduledStartMin;
  if (nextScheduledStartMin === undefined) {
    if (input.scheduledDate === null) {
      nextScheduledStartMin = null;
    } else if (input.scheduledSlot !== undefined) {
      nextScheduledStartMin = input.scheduledSlot ? defaultStartMinForSlot(input.scheduledSlot) : null;
    }
  }
  return {
    nextCompleted,
    patch: {
      ...(input.contentMarkdown !== undefined ? { contentMarkdown: input.contentMarkdown } : {}),
      ...(input.title !== undefined ? { title: input.title } : {}),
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

function resolveMarkdownTaskNode(
  refreshedRows: Awaited<ReturnType<OutlineRepo["listDocumentTasks"]>>,
  updatedDoc: DocumentRecord,
  extracted: ExtractedMarkdownTask,
): { readonly node: OutlineNode; readonly task?: DocumentTaskRecord | undefined } {
  const indexed = refreshedRows.find(
    (row) => row.task.docId === updatedDoc.id && row.task.blockKey === extracted.blockKey,
  );
  if (indexed) {
    return {
      node: toMarkdownOutlineNode(indexed.task, extracted.bodyMarkdown),
      task: indexed.task,
    };
  }
  return {
    node: toMarkdownOutlineNode(
      {
        id: `tsk_${extracted.blockKey}` as DocumentTaskRecord["id"],
        workspaceId: updatedDoc.workspaceId,
        sourceEngine: "markdown",
        docId: updatedDoc.id,
        blockKey: extracted.blockKey,
        lineIndex: extracted.lineIndex,
        title: extracted.title,
        completed: extracted.completed,
        priority: extracted.priority,
        scheduledDate: extracted.scheduledDate,
        scheduledStartMin: extracted.scheduledStartMin,
        durationMin: extracted.durationMin,
        dueDate: extracted.dueDate,
        recurrenceRule: extracted.recurrenceRule,
        spaceId: updatedDoc.spaceId,
        tags: updatedDoc.tags,
        updatedAt: updatedDoc.updatedAt,
      },
      extracted.bodyMarkdown,
    ),
  };
}

function findExistingSpawnedMarkdownOccurrence(
  markdown: string,
  sourceTask: ExtractedMarkdownTask,
  nextDate: string,
): ExtractedMarkdownTask | null {
  const normalizedTitle = sourceTask.title.trim().toLowerCase();
  const normalizedBody = sourceTask.bodyMarkdown.trim().toLowerCase();
  const tasks = extractMarkdownTasks(markdown);
  for (let i = tasks.length - 1; i >= 0; i--) {
    const candidate = tasks[i]!;
    if (candidate.lineIndex === sourceTask.lineIndex) continue;
    if (candidate.scheduledDate !== nextDate) continue;
    if (candidate.recurrenceRule !== sourceTask.recurrenceRule) continue;
    const candidateTitle = candidate.title.trim().toLowerCase();
    const candidateBody = candidate.bodyMarkdown.trim().toLowerCase();
    if (
      (normalizedTitle.length > 0 && candidateTitle === normalizedTitle) ||
      (normalizedBody.length > 0 && candidateBody === normalizedBody)
    ) {
      return candidate;
    }
  }
  return null;
}

function findUneditedSpawnedMarkdownOccurrence(
  markdown: string,
  sourceTask: ExtractedMarkdownTask,
  nextDate: string,
): ExtractedMarkdownTask | null {
  const tasks = extractMarkdownTasks(markdown);
  for (let i = tasks.length - 1; i >= 0; i--) {
    const candidate = tasks[i]!;
    if (candidate.lineIndex === sourceTask.lineIndex) continue;
    if (candidate.completed !== false) continue;
    if (candidate.bodyMarkdown !== sourceTask.bodyMarkdown) continue;
    if (candidate.scheduledDate !== nextDate) continue;
    if (candidate.priority !== sourceTask.priority) continue;
    if (candidate.scheduledStartMin !== sourceTask.scheduledStartMin) continue;
    if (candidate.durationMin !== sourceTask.durationMin) continue;
    if (candidate.dueDate !== null) continue;
    if (candidate.recurrenceRule !== sourceTask.recurrenceRule) continue;
    return candidate;
  }
  return null;
}

function applyMarkdownTaskLinePatch(
  markdown: string,
  task: DocumentTaskRecord,
  patch: ReturnType<typeof buildMarkdownTaskPatch>["patch"],
  nextCompleted: boolean | undefined,
): {
  readonly markdown: string;
  readonly updatedTask: ExtractedMarkdownTask;
  readonly spawnedTask: ExtractedMarkdownTask | null;
  readonly deletedSpawnedTask: ExtractedMarkdownTask | null;
} {
  const patched = updateMarkdownTaskLine(
    markdown,
    { blockKey: task.blockKey, lineIndex: task.lineIndex, title: task.title },
    patch,
  );
  if (!patched) {
    throw new InkadeError(
      "CONFLICT",
      `Markdown task line "${task.title}" was modified or removed in source document`,
    );
  }

  let nextMarkdown = patched.markdown;
  let updatedTask = patched.updatedTask;
  let spawnedTask: ExtractedMarkdownTask | null = null;
  let deletedSpawnedTask: ExtractedMarkdownTask | null = null;

  if (nextCompleted === true && !task.completed && updatedTask.recurrenceRule) {
    const nextDate = computeNextRecurrenceDate(
      updatedTask.scheduledDate ?? todayLocalDateString(),
      updatedTask.recurrenceRule,
    );
    const existing = findExistingSpawnedMarkdownOccurrence(nextMarkdown, updatedTask, nextDate);
    if (!existing) {
      const appended = appendMarkdownTaskLineSafe(nextMarkdown, {
        title: updatedTask.bodyMarkdown,
        completed: false,
        priority: updatedTask.priority,
        scheduledDate: nextDate,
        scheduledStartMin: updatedTask.scheduledStartMin,
        durationMin: updatedTask.durationMin,
        dueDate: null,
        recurrenceRule: updatedTask.recurrenceRule,
      });
      if (!appended.createdTask) {
        throw new InkadeError(
          "VALIDATION_ERROR",
          `Unable to extract spawned recurring Markdown task "${updatedTask.title}"`,
        );
      }
      nextMarkdown = appended.markdown;
      spawnedTask = appended.createdTask;
    }
  } else if (nextCompleted === false && task.completed && updatedTask.recurrenceRule) {
    const nextDate = computeNextRecurrenceDate(
      updatedTask.scheduledDate ?? todayLocalDateString(),
      updatedTask.recurrenceRule,
    );
    const uneditedSpawned = findUneditedSpawnedMarkdownOccurrence(
      nextMarkdown,
      updatedTask,
      nextDate,
    );
    if (uneditedSpawned) {
      const removed = removeMarkdownTaskLine(nextMarkdown, {
        blockKey: uneditedSpawned.blockKey,
        lineIndex: uneditedSpawned.lineIndex,
      });
      if (removed) {
        nextMarkdown = removed.markdown;
        deletedSpawnedTask = removed.removedTask;
        if (uneditedSpawned.lineIndex < updatedTask.lineIndex) {
          const shiftedLineIndex = updatedTask.lineIndex - 1;
          updatedTask =
            extractMarkdownTasks(nextMarkdown).find((t) => t.lineIndex === shiftedLineIndex) ??
            updatedTask;
        }
      }
    }
  }

  return { markdown: nextMarkdown, updatedTask, spawnedTask, deletedSpawnedTask };
}

function resolveRefreshedMarkdownTask(
  refreshedRows: Awaited<ReturnType<OutlineRepo["listDocumentTasks"]>>,
  prevTask: DocumentTaskRecord,
  patchedTask: NonNullable<ReturnType<typeof updateMarkdownTaskLine>>["updatedTask"],
  updatedAt: string,
): DocumentTaskRecord {
  const refreshed =
    refreshedRows.find(
      (r) =>
        r.task.docId === prevTask.docId &&
        (r.task.id === prevTask.id || r.task.blockKey === patchedTask.blockKey),
    ) ?? null;
  return (
    refreshed?.task ?? {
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
      updatedAt,
    }
  );
}

const PRIORITY_RANK: Readonly<Record<string, number>> = {
  p1: 1,
  p2: 2,
  p3: 3,
  p4: 4,
  none: 5,
};

function sortWorkspaceTaskItems(items: WorkspaceTaskItem[]): void {
  items.sort((a, b) => {
    const schedA = a.node.scheduledDate ?? "9999-12-31";
    const schedB = b.node.scheduledDate ?? "9999-12-31";
    if (schedA !== schedB) return schedA.localeCompare(schedB);
    const startA = a.node.scheduledStartMin ?? 9999;
    const startB = b.node.scheduledStartMin ?? 9999;
    if (startA !== startB) return startA - startB;
    const rankA = PRIORITY_RANK[a.node.priority ?? "none"] ?? 5;
    const rankB = PRIORITY_RANK[b.node.priority ?? "none"] ?? 5;
    if (rankA !== rankB) return rankA - rankB;
    return a.node.orderKey.localeCompare(b.node.orderKey);
  });
}

export class TaskService {
  constructor(
    private readonly repos: TaskServiceRepos,
    private readonly outlineService: OutlineService,
    private readonly documentService: DocumentService,
  ) {}

  private get authDeps(): LoadAuthorizedDocumentDeps {
    return { documentRepo: this.repos.documentRepo, spaceRepo: this.repos.spaceRepo };
  }

  private async indexOutlineNodesAndSubtasks(
    workspaceId: string,
    visibleRows: Awaited<ReturnType<OutlineRepo["listDocumentTasks"]>>,
    bindings: readonly AdeThreadBinding[],
  ) {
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
    const markdownDocIds = [
      ...new Set(
        visibleRows
          .filter((entry) => entry.task.sourceEngine === "markdown")
          .map((entry) => entry.task.docId),
      ),
    ];
    const markdownTasksByDocId = new Map<string, readonly ExtractedMarkdownTask[]>();
    if (markdownDocIds.length > 0) {
      const docs = await Promise.all(
        markdownDocIds.map(async (docId) => ({
          docId,
          doc: await this.repos.documentRepo.getDocumentById(workspaceId, docId),
        })),
      );
      for (const { docId, doc } of docs) {
        if (doc?.contentMarkdown) {
          markdownTasksByDocId.set(docId, extractMarkdownTasks(doc.contentMarkdown));
        }
      }
    }

    const markdownBodyByTaskId = new Map<string, string>();
    for (const entry of visibleRows) {
      if (entry.task.sourceEngine !== "markdown") continue;
      const docTasks = markdownTasksByDocId.get(entry.task.docId);
      if (!docTasks) continue;
      const matched = findMatchingMarkdownTask(docTasks, {
        blockKey: entry.task.blockKey,
        lineIndex: entry.task.lineIndex,
        title: entry.task.title,
      });
      if (matched?.bodyMarkdown) {
        markdownBodyByTaskId.set(entry.task.id, matched.bodyMarkdown);
      }
    }

    return { outlineNodeById, subtasksByParent, bindingsByNodeId, markdownBodyByTaskId };
  }

  async listTasks(
    principal: Principal,
    query: ListTasksServiceQuery = {},
  ): Promise<readonly WorkspaceTaskItem[]> {
    const { tasks } = await this.listTasksPage(principal, query);
    return tasks;
  }

  async listTasksPage(
    principal: Principal,
    query: ListTasksServiceQuery = {},
  ): Promise<PaginatedTaskListResponse> {
    const allSpaces = await getAllWorkspaceSpaces(this.repos.spaceRepo, principal.workspaceId);
    if (query.spaceId) {
      assertScope(principal.scope, "read", { spaceId: query.spaceId, resourceType: "space" }, allSpaces);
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
          { spaceId: entry.task.spaceId, kind: entry.documentKind, tags: entry.task.tags },
          allSpaces,
        ).allowed,
    );

    const { outlineNodeById, subtasksByParent, bindingsByNodeId, markdownBodyByTaskId } =
      await this.indexOutlineNodesAndSubtasks(principal.workspaceId, visibleRows, bindings);

    const todayIso = todayLocalDateString();
    const items: WorkspaceTaskItem[] = [];
    for (const entry of visibleRows) {
      const { task } = entry;
      if (query.bucket) {
        const itemBucket = classifyTaskBucket(
          { checked: task.completed, scheduledDate: task.scheduledDate, dueDate: task.dueDate },
          todayIso,
        );
        if (itemBucket !== query.bucket) continue;
      }

      const docMeta = {
        id: task.docId,
        title: entry.documentTitle,
        kind: entry.documentKind,
        spaceId: task.spaceId,
        dailyDate: entry.documentDailyDate,
        tags: task.tags,
      };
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
          document: docMeta,
          bindings: bindingsByNodeId.get(outlineNode.id) ?? [],
          ...(subtasks && subtasks.length > 0 ? { subtasks } : {}),
        });
      } else {
        items.push({
          taskId: task.id,
          sourceEngine: "markdown",
          blockKey: task.blockKey,
          lineIndex: task.lineIndex,
          node: toMarkdownOutlineNode(task, markdownBodyByTaskId.get(task.id)),
          document: docMeta,
          bindings: [],
        });
      }
    }

    sortWorkspaceTaskItems(items);
    const total = items.length;
    const offset = Math.max(query.offset ?? 0, 0);
    const limit = Math.min(Math.max(query.limit ?? 200, 1), 500);
    const tasks = items.slice(offset, offset + limit);
    return {
      tasks,
      total,
      hasMore: offset + tasks.length < total,
    };
  }

  private async createMarkdownTaskInDocument(
    principal: Principal,
    targetDoc: DocumentRecord,
    fields: ReturnType<typeof resolveTaskMutationFields>,
    ctx?: ExecutionContext,
  ) {
    const { markdown, createdTask } = appendMarkdownTaskLineSafe(targetDoc.contentMarkdown, {
      title: fields.title,
      completed: false,
      priority: fields.priority,
      scheduledDate: fields.scheduledDate,
      scheduledStartMin: fields.scheduledStartMin,
      durationMin: fields.durationMin,
      dueDate: fields.dueDate,
      recurrenceRule: fields.recurrenceRule,
    });
    if (!createdTask) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        "Unable to parse newly appended Markdown task in target document",
      );
    }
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
    const resolved = resolveMarkdownTaskNode(indexedList, updatedDoc, createdTask);

    return {
      node: resolved.node,
      document: updatedDoc,
      ...(resolved.task ? { task: resolved.task } : {}),
    };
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
    const fields = resolveTaskMutationFields(input);
    let targetDoc: DocumentRecord;

    if (input.documentId) {
      targetDoc = (
        await loadAuthorizedDocument(this.authDeps, principal, input.documentId, "append", {
          allowTrashed: true,
        })
      ).doc;
      if (targetDoc.kind !== "outline") {
        return this.createMarkdownTaskInDocument(principal, targetDoc, fields, ctx);
      }
    } else if (fields.scheduledDate) {
      targetDoc = (await this.outlineService.getOrCreateDailyOutline(principal, fields.scheduledDate))
        .document;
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
        contentMarkdown: fields.title,
        noteMarkdown: input.noteMarkdown,
        checked: false,
        collapsed: false,
        authorType: principal.kind === "token" ? "agent" : "human",
        authorId: principal.actorId,
        priority: fields.priority,
        scheduledDate: fields.scheduledDate,
        scheduledSlot: fields.scheduledSlot,
        scheduledStartMin: fields.scheduledStartMin,
        dueDate: fields.dueDate,
        durationMin: fields.durationMin,
        recurrenceRule: fields.recurrenceRule,
      },
      ctx,
    );

    return { node, document: targetDoc };
  }

  private async updateOutlineTaskNode(
    principal: Principal,
    nodeId: OutlineNodeId,
    input: UpdateTaskInput,
    docIdHint?: DocumentId,
    ctx?: ExecutionContext,
  ): Promise<TaskMutationResult> {
    const res = await this.outlineService.updateNodeWithResult(
      principal,
      nodeId,
      toOutlineNodePatch(input),
      docIdHint,
      ctx,
    );
    const latest = docIdHint
      ? await this.repos.outlineRepo.getDocumentTaskById(principal.workspaceId, nodeId)
      : null;
    return {
      node: res.node,
      ...(latest ? { task: latest.task } : {}),
      ...(res.spawnedNextNode ? { spawnedNextNode: res.spawnedNextNode } : {}),
      ...(res.deletedSpawnedNodeId ? { deletedSpawnedNodeId: res.deletedSpawnedNodeId } : {}),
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
        return this.updateOutlineTaskNode(principal, taskId, input, undefined, ctx);
      }
      throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
    }

    if (indexed.task.sourceEngine === "outline") {
      return this.updateOutlineTaskNode(
        principal,
        indexed.task.blockKey as OutlineNodeId,
        input,
        indexed.task.docId,
        ctx,
      );
    }

    const runMarkdownUpdate = async (): Promise<TaskMutationResult> => {
      const currentIndexed = await this.repos.outlineRepo.getDocumentTaskById(
        principal.workspaceId,
        taskId,
      );
      if (!currentIndexed) {
        throw new InkadeError("NOT_FOUND", `Task "${taskId}" not found`);
      }
      if (currentIndexed.task.sourceEngine === "outline") {
        return this.updateOutlineTaskNode(
          principal,
          currentIndexed.task.blockKey as OutlineNodeId,
          input,
          currentIndexed.task.docId,
          ctx,
        );
      }

      const doc = await this.documentService.getDocument(principal, currentIndexed.task.docId);
      const { nextCompleted, patch } = buildMarkdownTaskPatch(input);
      const patched = applyMarkdownTaskLinePatch(
        doc.contentMarkdown,
        currentIndexed.task,
        patch,
        nextCompleted,
      );

      let deletedSpawnedNodeId: OutlineNodeId | null = null;
      if (patched.deletedSpawnedTask) {
        const preRows = await this.repos.outlineRepo.listDocumentTasks(principal.workspaceId, {
          sourceEngine: "markdown",
        });
        const deletedRow = preRows.find(
          (row) =>
            row.task.docId === doc.id && row.task.blockKey === patched.deletedSpawnedTask!.blockKey,
        );
        if (deletedRow) {
          deletedSpawnedNodeId = asOutlineNodeId(deletedRow.task.id);
        }
      }

      const updatedDoc = await this.documentService.updateDocument(
        principal,
        doc.id,
        {
          contentMarkdown: patched.markdown,
          expectedVersion: doc.version,
          changeSummary: "Updated task via task board",
        },
        ctx,
      );

      const refreshedRows = await this.repos.outlineRepo.listDocumentTasks(principal.workspaceId, {
        sourceEngine: "markdown",
      });
      const finalTask = resolveRefreshedMarkdownTask(
        refreshedRows,
        currentIndexed.task,
        patched.updatedTask,
        updatedDoc.updatedAt,
      );
      const spawnedNextNode = patched.spawnedTask
        ? resolveMarkdownTaskNode(refreshedRows, updatedDoc, patched.spawnedTask).node
        : null;

      return {
        node: toMarkdownOutlineNode(finalTask, patched.updatedTask.bodyMarkdown),
        document: updatedDoc,
        task: finalTask,
        ...(spawnedNextNode ? { spawnedNextNode } : {}),
        ...(deletedSpawnedNodeId ? { deletedSpawnedNodeId } : {}),
      };
    };

    return this.repos.tx ? this.repos.tx.runInTx(runMarkdownUpdate) : runMarkdownUpdate();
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

  private async partitionBatchTaskTargets(
    principal: Principal,
    nodeIds: readonly TaskTargetId[],
  ) {
    const outlineByDoc = new Map<DocumentId, OutlineNodeId[]>();
    const markdownByDoc = new Map<DocumentId, DocumentTaskRecord[]>();
    const verifiedDocs = new Set<DocumentId>();

    const verifyDocWriteScope = async (docId: DocumentId) => {
      if (verifiedDocs.has(docId)) return;
      await loadAuthorizedDocument(this.authDeps, principal, docId, "write", {
        allowTrashed: true,
      });
      verifiedDocs.add(docId);
    };

    for (const id of [...new Set(nodeIds)]) {
      const indexed = await this.repos.outlineRepo.getDocumentTaskById(principal.workspaceId, id);
      if (indexed && indexed.task.sourceEngine === "markdown") {
        await verifyDocWriteScope(indexed.task.docId);
        const bucket = markdownByDoc.get(indexed.task.docId) ?? [];
        bucket.push(indexed.task);
        markdownByDoc.set(indexed.task.docId, bucket);
      } else if (isPrefixedId("nod", id)) {
        const docId = await resolveOutlineNodeDocumentId(
          this.repos.outlineRepo,
          principal.workspaceId,
          id,
        );
        await verifyDocWriteScope(docId);
        const bucket = outlineByDoc.get(docId) ?? [];
        bucket.push(id);
        outlineByDoc.set(docId, bucket);
      } else {
        throw new InkadeError("NOT_FOUND", `Task "${id}" not found`);
      }
    }

    return { outlineByDoc, markdownByDoc };
  }

  private async applyBatchMarkdownUpdates(
    principal: Principal,
    markdownByDoc: ReadonlyMap<DocumentId, readonly DocumentTaskRecord[]>,
    input: BatchUpdateTasksInput,
    ctx?: ExecutionContext,
  ): Promise<{ readonly updated: OutlineNode[]; readonly spawned: OutlineNode[] }> {
    if (markdownByDoc.size === 0) return { updated: [], spawned: [] };
    const { nextCompleted, patch: markdownPatch } = buildMarkdownTaskPatch(input);
    const updated: OutlineNode[] = [];
    const spawned: OutlineNode[] = [];

    for (const [docId, docTasks] of markdownByDoc.entries()) {
      const doc = await this.documentService.getDocument(principal, docId);
      let workingMarkdown = doc.contentMarkdown;
      const pendingNodes: Array<{
        readonly prevTask: DocumentTaskRecord;
        readonly patchedTask: NonNullable<ReturnType<typeof updateMarkdownTaskLine>>["updatedTask"];
      }> = [];
      const pendingSpawned: ExtractedMarkdownTask[] = [];

      for (const task of docTasks) {
        const res = applyMarkdownTaskLinePatch(workingMarkdown, task, markdownPatch, nextCompleted);
        workingMarkdown = res.markdown;
        pendingNodes.push({ prevTask: task, patchedTask: res.updatedTask });
        if (res.spawnedTask) {
          pendingSpawned.push(res.spawnedTask);
        }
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
        updated.push(
          toMarkdownOutlineNode(
            resolveRefreshedMarkdownTask(refreshedRows, prevTask, patchedTask, updatedDoc.updatedAt),
            patchedTask.bodyMarkdown,
          ),
        );
      }
      for (const spawnedTask of pendingSpawned) {
        spawned.push(resolveMarkdownTaskNode(refreshedRows, updatedDoc, spawnedTask).node);
      }
    }

    return { updated, spawned };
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
      const { outlineByDoc, markdownByDoc } = await this.partitionBatchTaskTargets(
        principal,
        input.nodeIds,
      );

      const outlinePatch = toOutlineNodePatch(input);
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
          if (res.spawnedNextNode) spawned.push(res.spawnedNextNode);
        }
      }

      const mdResult = await this.applyBatchMarkdownUpdates(principal, markdownByDoc, input, ctx);
      updated.push(...mdResult.updated);
      spawned.push(...mdResult.spawned);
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
