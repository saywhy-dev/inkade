import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import {
  asDocumentTaskId,
  asOutlineNodeId,
  classifyTaskBucket,
  deduplicateTags,
  extractExcerpt,
  extractMarkdownTasks,
  isPlainRecord,
  markdownToPlainText,
  normalizeTagKey,
  slotForScheduledStartMin,
  todayLocalDateString,
  type DocumentHighlight,
  type DocumentId,
  type DocumentKind,
  type DocumentRecord,
  type DocumentSummary,
  type HighlightComment,
  type HighlightId,
  type OutlineNode,
  type OutlineNodeId,
  type SavedView,
  type DocumentTemplate,
  type Space,
  type SpaceId,
  type WorkspaceSummary,
  type WorkspaceTaskItem,
  type WorkspaceTaskSubtask,
} from "@inkade/core";
import type {
  LocalOutboxStore,
  LocalReplicaStore,
  StoredSyncEntity,
  SyncEngine,
  SyncEngineState,
} from "@inkade/sync-engine";
import {
  type DailyOutlineResponse,
  type InkadeClient,
  type ListDocumentsParams,
  type ListTasksParams,
} from "../client.ts";
import { isInkadeApiError, isLikelyNetworkError } from "../errors.ts";
import { inkadeInvalidations, inkadeQueryKeys } from "../query-keys.ts";

/**
 * Ensures an `InkadeClient` is present when remote network operations are required.
 */
export function requireInkadeClient(client: InkadeClient | null): InkadeClient {
  if (!client) {
    throw new Error("useInkadeClient must be used inside <InkadeSdkProvider>");
  }
  return client;
}

export interface ReadReplicaDocumentsParams extends ListDocumentsParams {
  readonly dailyDate?: string | undefined;
  readonly pinned?: boolean | undefined;
  readonly trashed?: boolean | undefined;
}

export interface ReadReplicaSpacesOptions {
  readonly includeArchived?: boolean | undefined;
}

export interface HydrateQueryClientFromReplicaOptions {
  readonly changedDocumentIds?: readonly DocumentId[] | undefined;
  readonly online?: boolean | undefined;
  readonly updatedAt?: number | undefined;
}

export interface SyncReplicaQueryContext {
  readonly engine: SyncEngine | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly outboxStore: LocalOutboxStore | null;
  readonly syncState: SyncEngineState | null;
}

function compareLexicalAsc(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function compareLexicalDesc(a: string, b: string): number {
  if (a > b) return -1;
  if (a < b) return 1;
  return 0;
}

function isStoredDocumentRecord(data: unknown): data is DocumentRecord {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.spaceId === "string" &&
    typeof data.kind === "string" &&
    typeof data.title === "string"
  );
}

function isStoredSpace(data: unknown): data is Space {
  if (!isPlainRecord(data)) return false;
  return typeof data.id === "string" && typeof data.name === "string";
}

function isStoredOutlineNode(data: unknown): data is OutlineNode {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.documentId === "string" &&
    typeof data.orderKey === "string"
  );
}

function isStoredHighlight(data: unknown): data is DocumentHighlight {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.documentId === "string" &&
    typeof data.quote === "string"
  );
}

function isStoredHighlightComment(data: unknown): data is HighlightComment {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.highlightId === "string" &&
    typeof data.documentId === "string"
  );
}

function isStoredSavedView(data: unknown): data is SavedView {
  if (!isPlainRecord(data)) return false;
  return typeof data.id === "string" && typeof data.name === "string";
}

function isStoredTemplate(data: unknown): data is DocumentTemplate {
  if (!isPlainRecord(data)) return false;
  return (
    typeof data.id === "string" &&
    typeof data.name === "string" &&
    typeof data.kind === "string"
  );
}

/**
 * Strips heavy full-body fields (`contentMarkdown`, `contentText`) so document lists
 * match server `DocumentSummary` payloads.
 */
export function toDocumentSummary(doc: DocumentRecord): DocumentSummary {
  const { contentMarkdown: _md, contentText: _txt, ...rest } = doc;
  const fallbackExcerpt =
    typeof doc.excerpt === "string" && doc.excerpt.length > 0
      ? doc.excerpt
      : extractExcerpt(doc.contentMarkdown ?? "");
  return {
    ...rest,
    excerpt: fallbackExcerpt,
    tags: Array.isArray(doc.tags) ? deduplicateTags(doc.tags) : [],
  };
}

function matchesDocumentSearchQuery(doc: DocumentRecord, rawQuery: string): boolean {
  const q = rawQuery.trim().toLowerCase();
  if (!q) return true;
  if (doc.title.toLowerCase().includes(q)) return true;
  if (doc.slug.toLowerCase().includes(q)) return true;
  if ((doc.excerpt ?? "").toLowerCase().includes(q)) return true;
  if ((doc.contentText ?? "").toLowerCase().includes(q)) return true;
  if (Array.isArray(doc.tags)) {
    for (const tag of doc.tags) {
      if (typeof tag === "string" && tag.toLowerCase().includes(q)) {
        return true;
      }
    }
  }
  return false;
}

function sortDocumentRecords(
  docs: readonly DocumentRecord[],
  trashedOnly: boolean | undefined,
): DocumentRecord[] {
  return [...docs].sort((a, b) => {
    if (trashedOnly) {
      const trashCmp = compareLexicalDesc(a.trashedAt ?? "", b.trashedAt ?? "");
      if (trashCmp !== 0) return trashCmp;
      return compareLexicalAsc(a.id, b.id);
    }
    const updatedCmp = compareLexicalDesc(a.updatedAt, b.updatedAt);
    if (updatedCmp !== 0) return updatedCmp;
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    return compareLexicalAsc(a.id, b.id);
  });
}

function sortOutlineNodes(nodes: readonly OutlineNode[]): OutlineNode[] {
  return [...nodes].sort((a, b) => {
    const orderCmp = compareLexicalAsc(a.orderKey, b.orderKey);
    if (orderCmp !== 0) return orderCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

function sortSpaces(spaces: readonly Space[]): Space[] {
  return [...spaces].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const createdCmp = compareLexicalAsc(a.createdAt, b.createdAt);
    if (createdCmp !== 0) return createdCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

function sortHighlights(highlights: readonly DocumentHighlight[]): DocumentHighlight[] {
  return [...highlights].sort((a, b) => {
    const createdCmp = compareLexicalDesc(a.createdAt, b.createdAt);
    if (createdCmp !== 0) return createdCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

function sortSavedViews(views: readonly SavedView[]): SavedView[] {
  return [...views].sort((a, b) => {
    if (a.sortOrder !== b.sortOrder) return a.sortOrder - b.sortOrder;
    const createdCmp = compareLexicalAsc(a.createdAt, b.createdAt);
    if (createdCmp !== 0) return createdCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

function sortTemplates(templates: readonly DocumentTemplate[]): DocumentTemplate[] {
  return [...templates].sort((a, b) => {
    if (a.isDefaultDaily !== b.isDefaultDaily) return a.isDefaultDaily ? -1 : 1;
    const nameCmp = compareLexicalAsc(a.name, b.name);
    if (nameCmp !== 0) return nameCmp;
    return compareLexicalAsc(a.id, b.id);
  });
}

/**
 * Reads and filters document summaries from `LocalReplicaStore` matching server list semantics
 * (`spaceId`, `kind`, `tag`, `pinnedOnly`, `trashedOnly`/`includeTrashed`, `dailyDate`, `q`, `updatedAt DESC`).
 */
export async function readReplicaDocuments(
  replicaStore: LocalReplicaStore,
  params: ReadReplicaDocumentsParams = {},
): Promise<DocumentSummary[]> {
  const entities = await replicaStore.listEntities("document", {
    ...(params.spaceId !== undefined ? { spaceId: params.spaceId } : {}),
  });
  const normalizedTag = params.tag !== undefined ? normalizeTagKey(params.tag) : null;
  const matched: DocumentRecord[] = [];

  for (const entity of entities) {
    if (!isStoredDocumentRecord(entity.data)) continue;
    const doc = entity.data;
    if (doc.visibility === "system_hidden" || doc.visibility === "tasks_inbox") {
      continue;
    }
    const isTrashed = typeof doc.trashedAt === "string" && doc.trashedAt.length > 0;
    const wantTrashed = params.trashed ?? params.trashedOnly;
    if (wantTrashed === true) {
      if (!isTrashed) continue;
    } else if (wantTrashed === false) {
      if (isTrashed) continue;
    } else if (!params.includeTrashed && isTrashed) {
      continue;
    }
    if (params.spaceId !== undefined && doc.spaceId !== params.spaceId) {
      continue;
    }
    if (params.kind !== undefined && doc.kind !== params.kind) {
      continue;
    }
    if (normalizedTag !== null) {
      const tags = Array.isArray(doc.tags)
        ? doc.tags.filter((t): t is string => typeof t === "string")
        : [];
      if (!tags.some((t) => normalizeTagKey(t) === normalizedTag)) {
        continue;
      }
    }
    const wantPinned = params.pinnedOnly ?? params.pinned;
    if (wantPinned === true && !doc.pinned) {
      continue;
    }
    if (wantPinned === false && doc.pinned) {
      continue;
    }
    if (params.unreadOnly && !doc.unreadAgentUpdate && !doc.triage?.markedUnread) {
      continue;
    }
    if (params.dailyDate !== undefined && doc.dailyDate !== params.dailyDate) {
      continue;
    }
    if (params.q && !matchesDocumentSearchQuery(doc, params.q)) {
      continue;
    }
    matched.push(doc);
  }

  const sorted = sortDocumentRecords(matched, params.trashedOnly);
  const offset = params.offset !== undefined && params.offset > 0 ? params.offset : 0;
  const end =
    params.limit !== undefined && params.limit >= 0 ? offset + params.limit : undefined;
  return sorted.slice(offset, end).map(toDocumentSummary);
}

/**
 * Reads a full `DocumentRecord` from `LocalReplicaStore` by `documentId`.
 */
export async function readReplicaDocument(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId,
): Promise<DocumentRecord | null> {
  const entity = await replicaStore.getEntity("document", documentId);
  if (!entity || !isStoredDocumentRecord(entity.data)) {
    return null;
  }
  const doc = entity.data;
  const contentMarkdown = typeof doc.contentMarkdown === "string" ? doc.contentMarkdown : "";
  const contentText =
    typeof doc.contentText === "string"
      ? doc.contentText
      : markdownToPlainText(contentMarkdown);
  const excerpt =
    typeof doc.excerpt === "string" && doc.excerpt.length > 0
      ? doc.excerpt
      : extractExcerpt(contentMarkdown);
  return {
    ...doc,
    contentMarkdown,
    contentText,
    excerpt,
  };
}

/**
 * Reads spaces from `LocalReplicaStore`, optionally including archived spaces.
 */
export async function readReplicaSpaces(
  replicaStore: LocalReplicaStore,
  options: ReadReplicaSpacesOptions = {},
): Promise<Space[]> {
  const entities = await replicaStore.listEntities("space");
  const spaces: Space[] = [];
  for (const entity of entities) {
    if (!isStoredSpace(entity.data)) continue;
    const isArchived =
      typeof entity.data.archivedAt === "string" && entity.data.archivedAt.length > 0;
    if (!options.includeArchived && isArchived) {
      continue;
    }
    spaces.push(entity.data);
  }
  return sortSpaces(spaces);
}

/**
 * Reads active outline nodes for a document from `LocalReplicaStore` sorted by `(orderKey ASC, id ASC)`.
 */
export async function readReplicaOutlineNodes(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId,
): Promise<OutlineNode[]> {
  const entities = await replicaStore.listEntities("outline_node", { documentId });
  const nodes: OutlineNode[] = [];
  for (const entity of entities) {
    if (!isStoredOutlineNode(entity.data)) continue;
    if (entity.data.deletedAt !== null) continue;
    nodes.push(entity.data);
  }
  return sortOutlineNodes(nodes);
}

/**
 * Reads document highlights from `LocalReplicaStore` (optionally scoped to `documentId`).
 */
export async function readReplicaHighlights(
  replicaStore: LocalReplicaStore,
  documentId?: DocumentId,
): Promise<DocumentHighlight[]> {
  const entities = await replicaStore.listEntities(
    "document_highlight",
    documentId !== undefined ? { documentId } : undefined,
  );
  const highlights: DocumentHighlight[] = [];
  for (const entity of entities) {
    if (!isStoredHighlight(entity.data)) continue;
    highlights.push(entity.data);
  }
  return sortHighlights(highlights);
}

/**
 * Reads comments for a specific highlight from `LocalReplicaStore` sorted chronologically.
 */
export async function readReplicaHighlightComments(
  replicaStore: LocalReplicaStore,
  highlightId: HighlightId,
): Promise<HighlightComment[]> {
  const entities = await replicaStore.listEntities("highlight_comment");
  const comments: HighlightComment[] = [];
  for (const entity of entities) {
    if (!isStoredHighlightComment(entity.data)) continue;
    if (entity.data.highlightId !== highlightId) continue;
    comments.push(entity.data);
  }
  return [...comments].sort((a, b) => compareLexicalAsc(a.createdAt, b.createdAt));
}

/**
 * Reads saved views from `LocalReplicaStore` sorted by `(sortOrder ASC, createdAt ASC)`.
 */
export async function readReplicaSavedViews(
  replicaStore: LocalReplicaStore,
): Promise<SavedView[]> {
  const entities = await replicaStore.listEntities("saved_view");
  const views: SavedView[] = [];
  for (const entity of entities) {
    if (!isStoredSavedView(entity.data)) continue;
    views.push(entity.data);
  }
  return sortSavedViews(views);
}

/**
 * Reads document templates from `LocalReplicaStore`, optionally filtered by `kind`.
 */
export async function readReplicaTemplates(
  replicaStore: LocalReplicaStore,
  kind?: DocumentKind,
): Promise<DocumentTemplate[]> {
  const entities = await replicaStore.listEntities("document_template");
  const templates: DocumentTemplate[] = [];
  for (const entity of entities) {
    if (!isStoredTemplate(entity.data)) continue;
    if (kind !== undefined && entity.data.kind !== kind) continue;
    templates.push(entity.data);
  }
  return sortTemplates(templates);
}

/**
 * Resolves a Daily outline document and its nodes for `YYYY-MM-DD` from `LocalReplicaStore`.
 */
export async function readReplicaDailyOutline(
  replicaStore: LocalReplicaStore,
  date: string,
): Promise<DailyOutlineResponse | null> {
  const entities = await replicaStore.listEntities("document");
  let matchedDoc: DocumentRecord | null = null;
  for (const entity of entities) {
    if (!isStoredDocumentRecord(entity.data)) continue;
    const doc = entity.data;
    if (doc.dailyDate === date && doc.trashedAt === null && doc.kind === "outline") {
      matchedDoc = await readReplicaDocument(replicaStore, doc.id);
      break;
    }
  }
  if (!matchedDoc) {
    return null;
  }
  const nodes = await readReplicaOutlineNodes(replicaStore, matchedDoc.id);
  return {
    document: matchedDoc,
    nodes,
    created: false,
  };
}

const REPLICA_TASK_PRIORITY_RANK: Readonly<Record<string, number>> = {
  p1: 1,
  p2: 2,
  p3: 3,
  p4: 4,
  none: 5,
};

function sortReplicaTaskItems(items: WorkspaceTaskItem[]): WorkspaceTaskItem[] {
  return [...items].sort((a, b) => {
    const schedA = a.node.scheduledDate ?? "9999-12-31";
    const schedB = b.node.scheduledDate ?? "9999-12-31";
    if (schedA !== schedB) return compareLexicalAsc(schedA, schedB);
    const startA = a.node.scheduledStartMin ?? 9999;
    const startB = b.node.scheduledStartMin ?? 9999;
    if (startA !== startB) return startA - startB;
    const rankA = REPLICA_TASK_PRIORITY_RANK[a.node.priority ?? "none"] ?? 5;
    const rankB = REPLICA_TASK_PRIORITY_RANK[b.node.priority ?? "none"] ?? 5;
    if (rankA !== rankB) return rankA - rankB;
    return compareLexicalAsc(a.node.orderKey, b.node.orderKey);
  });
}

function hasBootstrappedReplica(meta: { readonly bootstrapComplete?: boolean; readonly bootstrapPhase?: string } | null): boolean {
  return (
    meta?.bootstrapComplete === true ||
    meta?.bootstrapPhase === "hot" ||
    meta?.bootstrapPhase === "full"
  );
}

/**
 * Derives workspace tasks (both outline checkbox nodes and markdown tasks in article/clip documents)
 * from `LocalReplicaStore`, matching server filter and bucket semantics when offline.
 * Returns `null` if the local replica has not been bootstrapped and holds no task-bearing entities.
 */
export async function readReplicaTasks(
  replicaStore: LocalReplicaStore,
  params: ListTasksParams = {},
): Promise<WorkspaceTaskItem[] | null> {
  const [meta, docEntities, nodeEntities] = await Promise.all([
    replicaStore.getMeta(),
    replicaStore.listEntities("document"),
    replicaStore.listEntities("outline_node"),
  ]);

  if (!hasBootstrappedReplica(meta) && docEntities.length === 0 && nodeEntities.length === 0) {
    return null;
  }

  const activeDocs = new Map<DocumentId, DocumentRecord>();
  for (const entity of docEntities) {
    if (!isStoredDocumentRecord(entity.data)) continue;
    const doc = entity.data;
    if (typeof doc.trashedAt === "string" && doc.trashedAt.length > 0) continue;
    if (doc.visibility === "system_hidden") continue;
    activeDocs.set(doc.id, doc);
  }

  const normalizedTag = params.tag !== undefined ? normalizeTagKey(params.tag) : null;
  const todayIso = todayLocalDateString();
  const statusFilter = params.status ?? "all";
  const includeAnytime = params.includeAnytime !== false;

  const docMatchesFilters = (doc: DocumentRecord): boolean => {
    if (params.spaceId !== undefined && doc.spaceId !== params.spaceId) return false;
    if (normalizedTag !== null) {
      const tags = Array.isArray(doc.tags) ? doc.tags : [];
      if (!tags.some((t) => typeof t === "string" && normalizeTagKey(t) === normalizedTag)) {
        return false;
      }
    }
    return true;
  };

  const taskMatchesFilters = (task: {
    readonly completed: boolean;
    readonly priority: OutlineNode["priority"];
    readonly scheduledDate: string | null;
    readonly dueDate: string | null;
  }): boolean => {
    if (statusFilter === "open" && task.completed) return false;
    if (statusFilter === "completed" && !task.completed) return false;
    if (params.priority !== undefined && (task.priority ?? null) !== params.priority) return false;
    if (params.scheduledDate !== undefined && task.scheduledDate !== params.scheduledDate) {
      return false;
    }
    if (params.dueDate !== undefined && task.dueDate !== params.dueDate) return false;
    if (!includeAnytime && task.scheduledDate === null && task.dueDate === null) return false;
    if (params.bucket !== undefined) {
      const itemBucket = classifyTaskBucket(
        {
          checked: task.completed,
          scheduledDate: task.scheduledDate,
          dueDate: task.dueDate,
        },
        todayIso,
      );
      if (itemBucket !== params.bucket) return false;
    }
    return true;
  };

  const subtasksByParent = new Map<OutlineNodeId, WorkspaceTaskSubtask[]>();
  const outlineNodes: OutlineNode[] = [];
  for (const entity of nodeEntities) {
    if (!isStoredOutlineNode(entity.data)) continue;
    const node = entity.data;
    if (node.deletedAt !== null) continue;
    outlineNodes.push(node);
    if (node.parentNodeId && node.checked !== null) {
      const list = subtasksByParent.get(node.parentNodeId) ?? [];
      list.push({
        id: node.id,
        contentMarkdown: node.contentMarkdown,
        contentText: node.contentText,
        checked: node.checked === true,
      });
      subtasksByParent.set(node.parentNodeId, list);
    }
  }

  const items: WorkspaceTaskItem[] = [];

  if (params.sourceEngine === undefined || params.sourceEngine === "outline") {
    for (const node of outlineNodes) {
      if (node.checked === null) continue;
      const doc = activeDocs.get(node.documentId);
      if (!doc || !docMatchesFilters(doc)) continue;
      const effectiveScheduledDate = node.scheduledDate ?? doc.dailyDate ?? null;
      const effectiveDueDate = node.dueDate ?? null;
      if (
        !taskMatchesFilters({
          completed: node.checked === true,
          priority: node.priority ?? null,
          scheduledDate: effectiveScheduledDate,
          dueDate: effectiveDueDate,
        })
      ) {
        continue;
      }
      const subtasks = subtasksByParent.get(node.id);
      items.push({
        taskId: node.id,
        sourceEngine: "outline",
        blockKey: node.id,
        lineIndex: null,
        node:
          effectiveScheduledDate !== node.scheduledDate
            ? { ...node, scheduledDate: effectiveScheduledDate }
            : node,
        document: {
          id: doc.id,
          title: doc.title,
          kind: doc.kind,
          spaceId: doc.spaceId,
          dailyDate: doc.dailyDate,
          tags: Array.isArray(doc.tags) ? doc.tags : [],
        },
        bindings: [],
        ...(subtasks && subtasks.length > 0 ? { subtasks } : {}),
      });
    }
  }

  if (params.sourceEngine === undefined || params.sourceEngine === "markdown") {
    for (const doc of activeDocs.values()) {
      if (doc.kind === "outline") continue;
      if (!docMatchesFilters(doc)) continue;
      const md = typeof doc.contentMarkdown === "string" ? doc.contentMarkdown : "";
      if (!md.includes("[ ]") && !md.includes("[x]") && !md.includes("[X]")) continue;
      const extracted = extractMarkdownTasks(md);
      for (const task of extracted) {
        if (
          !taskMatchesFilters({
            completed: task.completed,
            priority: task.priority,
            scheduledDate: task.scheduledDate,
            dueDate: task.dueDate,
          })
        ) {
          continue;
        }
        const syntheticId = asDocumentTaskId(`tsk_${doc.id}_${task.blockKey}`);
        const syntheticNode: OutlineNode = {
          id: asOutlineNodeId(syntheticId),
          documentId: doc.id,
          parentNodeId: null,
          orderKey: String(task.lineIndex).padStart(6, "0"),
          contentMarkdown: task.bodyMarkdown.trim().length > 0 ? task.bodyMarkdown : task.title,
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
          createdAt: doc.updatedAt,
          updatedAt: doc.updatedAt,
          deletedAt: null,
        };
        items.push({
          taskId: syntheticId,
          sourceEngine: "markdown",
          blockKey: task.blockKey,
          lineIndex: task.lineIndex,
          node: syntheticNode,
          document: {
            id: doc.id,
            title: doc.title,
            kind: doc.kind,
            spaceId: doc.spaceId,
            dailyDate: doc.dailyDate,
            tags: Array.isArray(doc.tags) ? doc.tags : [],
          },
          bindings: [],
        });
      }
    }
  }

  const sorted = sortReplicaTaskItems(items);
  const offset = params.offset !== undefined && params.offset > 0 ? params.offset : 0;
  const end = params.limit !== undefined && params.limit >= 0 ? offset + params.limit : undefined;
  return sorted.slice(offset, end);
}

/**
 * Derives `WorkspaceSummary` counts (per-space doc totals, inbox count, tag cloud, daily activity)
 * from `LocalReplicaStore` so sidebar badges and Library filter chips work offline.
 */
export async function readReplicaWorkspaceSummary(
  replicaStore: LocalReplicaStore,
): Promise<WorkspaceSummary | null> {
  const [meta, spaces, docEntities, nodeEntities] = await Promise.all([
    replicaStore.getMeta(),
    readReplicaSpaces(replicaStore, { includeArchived: false }),
    replicaStore.listEntities("document"),
    replicaStore.listEntities("outline_node"),
  ]);

  if (!hasBootstrappedReplica(meta) && spaces.length === 0 && docEntities.length === 0) {
    return null;
  }

  const countBySpace = new Map<SpaceId, number>();
  const tagCounts = new Map<string, number>();
  const dailyDocByDate = new Map<string, DocumentId>();
  const dailyDateByDocId = new Map<DocumentId, string>();
  let unreadDigestDocsCount = 0;

  for (const entity of docEntities) {
    if (!isStoredDocumentRecord(entity.data)) continue;
    const doc = entity.data;
    if (typeof doc.trashedAt === "string" && doc.trashedAt.length > 0) continue;
    if (doc.visibility === "system_hidden" || doc.visibility === "tasks_inbox") continue;
    countBySpace.set(doc.spaceId, (countBySpace.get(doc.spaceId) ?? 0) + 1);
    if (doc.unreadAgentUpdate) {
      unreadDigestDocsCount += 1;
    }
    if (Array.isArray(doc.tags)) {
      for (const rawTag of doc.tags) {
        if (typeof rawTag !== "string") continue;
        const trimmed = rawTag.trim();
        if (!trimmed) continue;
        tagCounts.set(trimmed, (tagCounts.get(trimmed) ?? 0) + 1);
      }
    }
    if (doc.kind === "outline" && typeof doc.dailyDate === "string" && doc.dailyDate.length > 0) {
      dailyDocByDate.set(doc.dailyDate, doc.id);
      dailyDateByDocId.set(doc.id, doc.dailyDate);
    }
  }

  const dailyStats = new Map<
    string,
    { nodeCount: number; openTaskCount: number; completedTaskCount: number }
  >();
  for (const date of dailyDocByDate.keys()) {
    dailyStats.set(date, { nodeCount: 0, openTaskCount: 0, completedTaskCount: 0 });
  }
  for (const entity of nodeEntities) {
    if (!isStoredOutlineNode(entity.data)) continue;
    const node = entity.data;
    if (node.deletedAt !== null) continue;
    const date = dailyDateByDocId.get(node.documentId);
    if (!date) continue;
    const stats = dailyStats.get(date);
    if (!stats) continue;
    stats.nodeCount += 1;
    if (node.checked === false) stats.openTaskCount += 1;
    else if (node.checked === true) stats.completedTaskCount += 1;
  }

  const inboxSpace = spaces.find((s) => s.slug === "inbox");
  const inboxCount = inboxSpace ? (countBySpace.get(inboxSpace.id) ?? 0) : 0;

  const tags = [...tagCounts.entries()]
    .map(([tag, count]) => ({ tag, count }))
    .sort((a, b) => (b.count !== a.count ? b.count - a.count : compareLexicalAsc(a.tag, b.tag)));

  const dailyActivity = [...dailyDocByDate.entries()]
    .sort(([a], [b]) => compareLexicalDesc(a, b))
    .map(([date, documentId]) => {
      const stats = dailyStats.get(date) ?? {
        nodeCount: 0,
        openTaskCount: 0,
        completedTaskCount: 0,
      };
      return {
        date,
        documentId,
        nodeCount: stats.nodeCount,
        openTaskCount: stats.openTaskCount,
        completedTaskCount: stats.completedTaskCount,
      };
    });

  return {
    spaces: spaces.map((s) => ({
      spaceId: s.id,
      slug: s.slug,
      name: s.name,
      activeCount: countBySpace.get(s.id) ?? 0,
    })),
    inboxCount,
    attentionThreadsCount: 0,
    runningThreadsCount: 0,
    failedThreadsCount: 0,
    waitingThreadsCount: 0,
    unreadDigestDocsCount,
    failedBriefingsCount: 0,
    tags,
    dailyActivity,
  };
}

/**
 * Distinguishes offline/transport failures (safe to fall back to `LocalReplicaStore`) from
 * authoritative HTTP responses (`401`, `403`, `404`, `400`, `409`, `422`, `500`), which must
 * surface to the caller rather than masking auth or permission denials.
 */
export function isOfflineOrNetworkFailure(
  error: unknown,
  engine: SyncEngine | null,
): boolean {
  if (isInkadeApiError(error) && error.status > 0 && error.status < 502) {
    return false;
  }
  if (engine?.getState().online === false) {
    return true;
  }
  return isLikelyNetworkError(error);
}

/**
 * Runs a remote fetch with seamless `LocalReplicaStore` fallback when offline or when a network
 * error occurs. Single-entity readers throw if missing from replica; list readers serve `[]`.
 */
export async function executeQueryWithReplicaFallback<T>(options: {
  readonly syncCtx: SyncReplicaQueryContext | null;
  readonly fetchRemote: () => Promise<T>;
  readonly readReplica: (replicaStore: LocalReplicaStore) => Promise<T | null>;
  readonly emptyErrorMessage?: string | undefined;
}): Promise<T> {
  const { syncCtx, fetchRemote, readReplica, emptyErrorMessage } = options;
  const replicaStore = syncCtx?.replicaStore ?? null;

  if (replicaStore && syncCtx?.engine?.getState().online === false) {
    const local = await readReplica(replicaStore);
    if (local !== null) {
      return local;
    }
    throw new Error(emptyErrorMessage ?? "Entity not available in offline replica");
  }

  try {
    return await fetchRemote();
  } catch (error) {
    if (replicaStore && isOfflineOrNetworkFailure(error, syncCtx?.engine ?? null)) {
      const fallback = await readReplica(replicaStore);
      if (fallback !== null) {
        return fallback;
      }
    }
    throw error;
  }
}

function isDocumentListFilterQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "documents", ListDocumentsParams] {
  return (
    queryKey.length === 3 &&
    queryKey[0] === "inkade" &&
    queryKey[1] === "documents" &&
    isPlainRecord(queryKey[2])
  );
}

function isInfiniteDocumentListQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "documents", ListDocumentsParams, "infinite"] {
  return (
    queryKey.length === 4 &&
    queryKey[0] === "inkade" &&
    queryKey[1] === "documents" &&
    isPlainRecord(queryKey[2]) &&
    queryKey[3] === "infinite"
  );
}

function isTaskListFilterQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "tasks", ListTasksParams] {
  return (
    queryKey.length === 3 &&
    queryKey[0] === "inkade" &&
    queryKey[1] === "tasks" &&
    isPlainRecord(queryKey[2])
  );
}

function isTemplateListQueryKey(
  queryKey: readonly unknown[],
): queryKey is readonly ["inkade", "templates", { readonly kind?: DocumentKind | undefined }] {
  return (
    queryKey.length === 3 &&
    queryKey[0] === "inkade" &&
    queryKey[1] === "templates" &&
    isPlainRecord(queryKey[2])
  );
}

/**
 * Refreshes every active/cached `documents` query key (including paginated infinite library keys
 * and trashed lists) in `QueryClient` from `LocalReplicaStore` without wiping cached data.
 */
export async function hydrateDocumentListsFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options?: {
    readonly updatedAt?: number | undefined;
    readonly online?: boolean | undefined;
  },
): Promise<void> {
  const isOffline = options?.online === false;
  const setDataOpts =
    options?.updatedAt !== undefined ? { updatedAt: options.updatedAt } : undefined;
  const cachedQueries = queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.documentsPrefix() });

  const defaultList = await readReplicaDocuments(replicaStore, {});
  queryClient.setQueryData(inkadeQueryKeys.documents({}), defaultList, setDataOpts);

  for (const query of cachedQueries) {
    if (isDocumentListFilterQueryKey(query.queryKey)) {
      const filter = query.queryKey[2];
      if (Object.keys(filter).length === 0) continue;
      if (!isOffline && filter.trashedOnly === true) continue;
      const filtered = await readReplicaDocuments(replicaStore, filter);
      queryClient.setQueryData(query.queryKey, filtered, setDataOpts);
      continue;
    }
    if (isOffline && isInfiniteDocumentListQueryKey(query.queryKey)) {
      const filter = query.queryKey[2];
      const filtered = await readReplicaDocuments(replicaStore, filter);
      const infinitePage =
        filter.trashedOnly === true
          ? {
              documents: filtered,
              total: filtered.length,
              hasMore: false,
              nextOffset: filtered.length,
              rewoundToZero: false,
            }
          : {
              documents: filtered,
              total: filtered.length,
              hasMore: false,
            };
      queryClient.setQueryData(
        query.queryKey,
        {
          pages: [infinitePage],
          pageParams: [0],
        },
        setDataOpts,
      );
    }
  }
}

/**
 * Pushes fresh data from `LocalReplicaStore` into TanStack `QueryClient` and marks affected
 * queries stale without wiping cached views when offline.
 */
export async function hydrateQueryClientFromReplica(
  queryClient: QueryClient,
  replicaStore: LocalReplicaStore,
  options: HydrateQueryClientFromReplicaOptions = {},
): Promise<void> {
  const [meta, spaces, activeSpaces, savedViews, templates, docEntities] = await Promise.all([
    replicaStore.getMeta(),
    readReplicaSpaces(replicaStore, { includeArchived: true }),
    readReplicaSpaces(replicaStore, { includeArchived: false }),
    readReplicaSavedViews(replicaStore),
    readReplicaTemplates(replicaStore),
    replicaStore.listEntities("document"),
  ]);

  const hasBootstrap =
    meta?.bootstrapComplete === true ||
    meta?.bootstrapPhase === "hot" ||
    meta?.bootstrapPhase === "full";
  const setDataOpts =
    options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : undefined;

  const isOffline = options.online === false;
  const setListSafely = <T,>(queryKey: readonly unknown[], value: T): void => {
    if (isOffline) {
      queryClient.setQueryData(queryKey, value, setDataOpts);
      return;
    }
    if (queryClient.getQueryData(queryKey) === undefined) {
      queryClient.setQueryData(queryKey, value, setDataOpts ?? { updatedAt: 0 });
    }
  };

  if (hasBootstrap || spaces.length > 0) {
    setListSafely(inkadeQueryKeys.spaces(false), activeSpaces);
    setListSafely(inkadeQueryKeys.spaces(true), spaces);
  }

  if (hasBootstrap || savedViews.length > 0) {
    setListSafely(inkadeQueryKeys.savedViews(), savedViews);
  }

  if (hasBootstrap || templates.length > 0) {
    setListSafely(inkadeQueryKeys.templates(undefined), templates);
    const templateQueries = queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.templatesPrefix() });
    for (const q of templateQueries) {
      if (!isTemplateListQueryKey(q.queryKey)) continue;
      const kind = q.queryKey[2].kind;
      if (kind !== undefined) {
        const filtered = templates.filter((t) => t.kind === kind);
        setListSafely(q.queryKey, filtered);
      }
    }
  }

  if (hasBootstrap || docEntities.length > 0) {
    await hydrateDocumentListsFromReplica(queryClient, replicaStore, {
      ...(options.updatedAt !== undefined ? { updatedAt: options.updatedAt } : {}),
      ...(options.online !== undefined ? { online: options.online } : {}),
    });
  }

  const targetDocIds = new Set<DocumentId>();
  if (options.changedDocumentIds && options.changedDocumentIds.length > 0) {
    for (const id of options.changedDocumentIds) {
      targetDocIds.add(id);
    }
  } else {
    for (const entity of docEntities) {
      targetDocIds.add(entity.entityId as DocumentId);
    }
    for (const q of queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.documentPrefix() })) {
      const maybeId = q.queryKey[1];
      if (typeof maybeId === "string") {
        targetDocIds.add(maybeId as DocumentId);
      }
    }
    for (const q of queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.outlineNodesPrefix() })) {
      const maybeId = q.queryKey[1];
      if (typeof maybeId === "string") {
        targetDocIds.add(maybeId as DocumentId);
      }
    }
    for (const q of queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.highlightsPrefix() })) {
      const maybeId = q.queryKey[1];
      if (typeof maybeId === "string") {
        targetDocIds.add(maybeId as DocumentId);
      }
    }
  }

  for (const docId of targetDocIds) {
    const doc = await readReplicaDocument(replicaStore, docId);
    if (doc) {
      const existingCached = queryClient.getQueryData<DocumentRecord>(
        inkadeQueryKeys.document(docId),
      );
      if (!existingCached || doc.version >= existingCached.version) {
        queryClient.setQueryData(inkadeQueryKeys.document(docId), doc, setDataOpts);
      }
      if (doc.kind === "outline") {
        const nodes = await readReplicaOutlineNodes(replicaStore, docId);
        const canOverwriteOutline =
          options.online === false ||
          !existingCached ||
          doc.version > existingCached.version ||
          (doc.version === existingCached.version &&
            nodes.length >=
              (queryClient.getQueryData<readonly OutlineNode[]>(inkadeQueryKeys.outlineNodes(docId))
                ?.length ?? 0));
        if (canOverwriteOutline) {
          queryClient.setQueryData(inkadeQueryKeys.outlineNodes(docId), nodes, setDataOpts);
        }
        if (doc.dailyDate) {
          const existingDaily = queryClient.getQueryData<DailyOutlineResponse>(
            inkadeQueryKeys.dailyOutline(doc.dailyDate),
          );
          const canOverwriteDaily =
            options.online === false ||
            !existingDaily ||
            doc.version > existingDaily.document.version ||
            (doc.version === existingDaily.document.version &&
              nodes.length >= existingDaily.nodes.length);
          if (canOverwriteDaily) {
            queryClient.setQueryData(
              inkadeQueryKeys.dailyOutline(doc.dailyDate),
              { document: doc, nodes, created: false },
              setDataOpts,
            );
          }
        }
      }
    }
    const highlights = await readReplicaHighlights(replicaStore, docId);
    if (hasBootstrap || highlights.length > 0 || doc !== null) {
      queryClient.setQueryData(inkadeQueryKeys.highlights(docId), highlights, setDataOpts);
    }
  }

  // Hydrate any cached daily outline queries whose date exists in replica (guarding against
  // clobbering fresher live server nodes with a pre-pull replica while online).
  for (const q of queryClient
    .getQueryCache()
    .findAll({ queryKey: inkadeQueryKeys.dailyPrefix() })) {
    const date = q.queryKey[1];
    if (typeof date === "string") {
      const daily = await readReplicaDailyOutline(replicaStore, date);
      if (daily) {
        const existingDaily = queryClient.getQueryData<DailyOutlineResponse>(q.queryKey);
        const canOverwriteDaily =
          options.online === false ||
          !existingDaily ||
          daily.document.version > existingDaily.document.version ||
          (daily.document.version === existingDaily.document.version &&
            daily.nodes.length >= existingDaily.nodes.length);
        if (canOverwriteDaily) {
          queryClient.setQueryData(q.queryKey, daily, setDataOpts);
        }
      }
    }
  }

  // Hydrate cached task queries & workspace summary from replica while offline so local edits
  // stay live immediately. Online runs rely on authoritative server invalidations below so a
  // pre-pull replica never flashes stale counts over fresh REST responses.
  if (options.online === false && (hasBootstrap || docEntities.length > 0)) {
    const taskQueries = queryClient
      .getQueryCache()
      .findAll({ queryKey: inkadeQueryKeys.tasksPrefix() });
    for (const q of taskQueries) {
      if (!isTaskListFilterQueryKey(q.queryKey)) continue;
      const tasks = await readReplicaTasks(replicaStore, q.queryKey[2]);
      if (tasks !== null) {
        queryClient.setQueryData(q.queryKey, tasks, setDataOpts);
      }
    }
    if (queryClient.getQueryCache().find({ queryKey: inkadeQueryKeys.workspaceSummary() })) {
      const summary = await readReplicaWorkspaceSummary(replicaStore);
      if (summary !== null) {
        queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), summary, setDataOpts);
      }
    }
  }

  // Mark replica-hydrated queries stale and refresh non-replicated derived views only when online.
  // Offline hydration leaves freshly hydrated views intact without triggering server refetches.
  if (options.online !== false) {
    const replicaHydratedPrefixes: readonly (readonly unknown[])[] = [
      inkadeQueryKeys.documentsPrefix(),
      inkadeQueryKeys.spacesPrefix(),
      inkadeQueryKeys.savedViews(),
      inkadeQueryKeys.templatesPrefix(),
      inkadeQueryKeys.dailyPrefix(),
      ...(options.changedDocumentIds ?? []).flatMap((docId) => [
        inkadeQueryKeys.document(docId),
        inkadeQueryKeys.outlineNodes(docId),
        inkadeQueryKeys.highlights(docId),
      ]),
    ];
    for (const queryKey of replicaHydratedPrefixes) {
      void queryClient.invalidateQueries({ queryKey, refetchType: "none" });
    }

    if (options.changedDocumentIds && options.changedDocumentIds.length > 0) {
      for (const documentId of options.changedDocumentIds) {
        inkadeInvalidations.graph(queryClient, documentId);
        inkadeInvalidations.taskChanged(queryClient);
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.revisions(documentId) });
        void queryClient.invalidateQueries({ queryKey: inkadeQueryKeys.backlinks(documentId) });
      }
    } else if (hasBootstrap) {
      inkadeInvalidations.workspaceCounters(queryClient);
      inkadeInvalidations.searchIndex(queryClient);
      inkadeInvalidations.graph(queryClient);
      inkadeInvalidations.taskChanged(queryClient);
    }
  }
}

/**
 * Seeds a TanStack Query cache entry from `LocalReplicaStore` as stale (`updatedAt: 0`) when the
 * cache has no data yet, enabling 0ms initial render while allowing online revalidation.
 */
export function usePrimeQueryFromReplica<T>(options: {
  readonly queryKey: readonly unknown[];
  readonly enabled: boolean;
  readonly syncCtx: SyncReplicaQueryContext | null;
  readonly readReplica: (replicaStore: LocalReplicaStore) => Promise<T | null>;
  readonly shouldSeed?: ((data: T, hasBootstrap: boolean) => boolean) | undefined;
}): void {
  const queryClient = useQueryClient();
  const replicaStore = options.syncCtx?.replicaStore ?? null;
  const serializedKey = JSON.stringify(options.queryKey);
  const queryKeyRef = useRef(options.queryKey);
  const readReplicaRef = useRef(options.readReplica);
  const shouldSeedRef = useRef(options.shouldSeed);

  useEffect(() => {
    queryKeyRef.current = options.queryKey;
    readReplicaRef.current = options.readReplica;
    shouldSeedRef.current = options.shouldSeed;
  }, [options.queryKey, options.readReplica, options.shouldSeed]);

  useEffect(() => {
    if (!options.enabled || !replicaStore) {
      return;
    }
    if (queryClient.getQueryData(queryKeyRef.current) !== undefined) {
      return;
    }

    let active = true;
    void (async () => {
      try {
        const [meta, value] = await Promise.all([
          replicaStore.getMeta(),
          readReplicaRef.current(replicaStore),
        ]);
        if (!active || value === null || value === undefined) {
          return;
        }
        const hasBootstrap =
          meta?.bootstrapComplete === true ||
          meta?.bootstrapPhase === "hot" ||
          meta?.bootstrapPhase === "full";
        if (shouldSeedRef.current && !shouldSeedRef.current(value, hasBootstrap)) {
          return;
        }
        if (queryClient.getQueryData(queryKeyRef.current) === undefined) {
          queryClient.setQueryData(queryKeyRef.current, value, { updatedAt: 0 });
        }
      } catch {
        /* Best-effort local replica priming; remote queryFn remains authoritative. */
      }
    })();

    return () => {
      active = false;
    };
  }, [options.enabled, queryClient, replicaStore, serializedKey]);
}

/**
 * Helper to build a `StoredSyncEntity` preserving monotonic `syncSeq` and `version`.
 */
export function buildReplicaEntityRecord<T>(
  entityType: StoredSyncEntity["entityType"],
  entityId: string,
  data: T,
  meta: {
    readonly existing?: StoredSyncEntity | null | undefined;
    readonly spaceId?: StoredSyncEntity["spaceId"] | undefined;
    readonly documentId?: StoredSyncEntity["documentId"] | undefined;
    readonly version?: number | null | undefined;
    readonly updatedAt: string;
  },
): StoredSyncEntity<T> {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: meta.spaceId !== undefined ? meta.spaceId : (meta.existing?.spaceId ?? null),
    documentId:
      meta.documentId !== undefined ? meta.documentId : (meta.existing?.documentId ?? null),
    syncSeq: meta.existing?.syncSeq ?? 0,
    version: meta.version !== undefined ? meta.version : (meta.existing?.version ?? null),
    updatedAt: meta.updatedAt,
    data,
  };
}
