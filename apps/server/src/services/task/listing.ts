import {
  asWorkspaceId,
  classifyTaskBucket,
  evaluateScopeAccess,
  extractMarkdownTasks,
  findMatchingMarkdownTask,
  todayLocalDateString,
  type AdeThreadBinding,
  type ExtractedMarkdownTask,
  type OutlineNode,
  type OutlineNodeId,
  type PaginatedTaskListResponse,
  type WorkspaceTaskItem,
  type WorkspaceTaskSubtask,
} from "@inkade/core";
import type { OutlineRepo } from "@inkade/db";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  buildScopeFilter,
  getAllWorkspaceSpaces,
  loadAuthorizedDocument,
} from "../scope-guard.ts";
import { toMarkdownOutlineNode } from "./markdown-patch.ts";
import type { ListTasksServiceQuery, TaskServiceRepos } from "./types.ts";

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

async function indexOutlineNodesAndSubtasks(
  repos: TaskServiceRepos,
  workspaceId: string,
  visibleRows: Awaited<ReturnType<OutlineRepo["listDocumentTasks"]>>,
  bindings: readonly AdeThreadBinding[],
) {
  const outlineDocIds = [
    ...new Set(
      visibleRows.filter((entry) => entry.task.sourceEngine === "outline").map((entry) => entry.task.docId),
    ),
  ];
  const outlineNodesLists = await Promise.all(
    outlineDocIds.map(async (docId) => ({
      docId,
      nodes: await repos.outlineRepo.listOutlineNodes(docId),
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
      visibleRows.filter((entry) => entry.task.sourceEngine === "markdown").map((entry) => entry.task.docId),
    ),
  ];
  const markdownTasksByDocId = new Map<string, readonly ExtractedMarkdownTask[]>();
  if (markdownDocIds.length > 0) {
    const docs = await Promise.all(
      markdownDocIds.map(async (docId) => ({
        docId,
        doc: await repos.documentRepo.getDocumentById(asWorkspaceId(workspaceId), docId),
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

export async function listTasksPageOp(
  repos: TaskServiceRepos,
  principal: Principal,
  query: ListTasksServiceQuery = {},
): Promise<PaginatedTaskListResponse> {
  const allSpaces = await getAllWorkspaceSpaces(repos.spaceRepo, principal.workspaceId);
  if (query.docId) {
    await loadAuthorizedDocument(
      { documentRepo: repos.documentRepo, spaceRepo: repos.spaceRepo },
      principal,
      query.docId,
      "read",
      { allowTrashed: true },
    );
  }
  if (query.spaceId) {
    assertScope(principal.scope, "read", { spaceId: query.spaceId, resourceType: "space" }, allSpaces);
  }

  const filter = buildScopeFilter(principal, allSpaces);
  const [indexedRows, bindings] = await Promise.all([
    filter.isEmpty
      ? Promise.resolve([])
      : repos.outlineRepo.listDocumentTasks(principal.workspaceId, {
          status: query.status ?? "all",
          sourceEngine: query.sourceEngine,
          documentId: query.docId,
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
    repos.threadBindingRepo
      ? repos.threadBindingRepo.listThreadBindings(principal.workspaceId)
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
    await indexOutlineNodesAndSubtasks(repos, principal.workspaceId, visibleRows, bindings);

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
