import type {
  BatchOutlineNodesResult, CreateSavedViewInput, DocumentId, DocumentRecord, DocumentSummary,
  OutlineNode, OutlineNodeId, ProjectId, ProjectRecord, ProjectWithTaskStats, SavedView,
  SavedViewId, SearchHit, Space, SpaceId, SyncDailyAppendInput, SyncDocumentMetaPatch,
  SyncOutlineBatchOperation, TaskId, TaskRecord, UnifiedSearchHitInput, UpdateDocumentInput,
  UpdateProjectInput, UpdateSavedViewInput, UpdateSpaceInput, UpdateTaskInput, WorkflowStateId,
  WorkspaceId,
} from "@inkade/core";
import {
  ACTOR_TYPES, asOutlineNodeId, asUserId, asWorkflowStateId, CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES, createClientDeterministicId, createOrderKeyBetween, deduplicateTags,
  DOCUMENT_VISIBILITIES, EMPTY_PROJECT_TASK_STATS, HUMAN_AGENT_ACTOR_TYPES, ID_PREFIXES,
  normalizeTagKey, outlineBaselineFromNode, PROJECT_STATUSES, SAVED_VIEW_DISPLAY_MODES,
  slugifyTitle, SORT_DIRECTIONS, stripMarkdownToExcerpt, stripMarkdownToPlainText,
  TASK_PRIORITIES, TASK_RECURRENCE_MODES, TASK_SOURCE_KINDS,
} from "@inkade/core/pure";
import type { SyncSearchEnrichedHit } from "@inkade/sync-engine";
import type { WorkspaceCreateDocumentInput, WorkspaceCreateProjectInput, WorkspaceCreateSpaceInput, WorkspaceCreateTaskInput } from "./workspace-data-adapter.ts";

const TODO_STATE: WorkflowStateId = asWorkflowStateId("todo");
const DONE_STATE: WorkflowStateId = asWorkflowStateId("done");
const lexAsc = (a: string, b: string): number => (a < b ? -1 : Number(a > b));
const strOr = (v: string | null | undefined, fb: string): string => (typeof v === "string" ? v : fb);
const optObj = (v: Record<string, unknown> | null | undefined): Record<string, unknown> => (v !== null && v !== undefined ? v : {});
const optUserId = (raw: string | null | undefined) => (raw ? asUserId(raw) : null);
const nextTimeFlag = (flag: boolean | undefined, prev: string | null, now: string): string | null => { if (flag === true) return prev ?? now; if (flag === false) return null; return prev; };
const normSortRules = (rules: CreateSavedViewInput["sortRules"] | UpdateSavedViewInput["sortRules"]): SavedView["sortRules"] => (rules ? rules.map((r) => ({ field: r.field, dir: r.dir ?? SORT_DIRECTIONS.byKey.Asc })) : null);
const nextTaskStatus = (prev: WorkflowStateId, input: UpdateTaskInput): WorkflowStateId => { if (input.statusId !== undefined) return input.statusId; if (input.completed === true) return DONE_STATE; if (input.completed === false) return TODO_STATE; return prev; };
const projectPrefix = (explicit: string | undefined, slug: string): string => { if (explicit && explicit.trim().length > 0) return explicit.trim().toUpperCase(); const c = slug.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4).toUpperCase(); return c.length >= 2 ? c : "PRJ"; };
const mergeTriage = (prev: DocumentRecord["triage"], p: UpdateDocumentInput["triage"]): DocumentRecord["triage"] => (p === undefined ? prev : { archived: p.archived ?? prev?.archived ?? false, snoozedUntil: p.snoozedUntil !== undefined ? p.snoozedUntil : (prev?.snoozedUntil ?? null), markedUnread: p.markedUnread ?? prev?.markedUnread ?? false, noteMarkdown: p.noteMarkdown !== undefined ? p.noteMarkdown : (prev?.noteMarkdown ?? null) });
const pickDefined = <T extends Record<string, unknown>, K extends keyof T>(src: T, keys: readonly K[]): { [P in K]?: Exclude<T[P], undefined> } => {
  const out: Partial<Pick<T, K>> = {};
  for (const k of keys) if (src[k] !== undefined) out[k] = src[k];
  return out as { [P in K]?: Exclude<T[P], undefined> };
};

export function buildOptimisticDocumentRecord(id: DocumentId, workspaceId: WorkspaceId, input: WorkspaceCreateDocumentInput, nowIso: string): DocumentRecord {
  const md = strOr(input.contentMarkdown, "");
  const title = strOr(input.title, "");
  return {
    id, workspaceId, spaceId: input.spaceId, kind: input.kind, title, icon: input.icon ?? null, docStatus: input.docStatus ?? null,
    slug: input.slug ?? (title ? slugifyTitle(title) : id), dailyDate: input.dailyDate ?? null, excerpt: stripMarkdownToExcerpt(md),
    tags: input.tags ? deduplicateTags(input.tags) : [], sourceUrl: input.sourceUrl ?? null, sourceMeta: input.sourceMeta ?? null,
    properties: input.properties ?? null, version: 1, pinned: input.pinned ?? false, unreadAgentUpdate: false,
    visibility: DOCUMENT_VISIBILITIES.byKey.User, trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
    ownerAttestedAt: null, ownerAttestedBy: null, ownerAttestedHash: null, triage: null, lastEditedByType: ACTOR_TYPES.byKey.Human,
    trashedAt: null, trashGeneration: null, createdAt: nowIso, updatedAt: nowIso, contentMarkdown: md, contentText: stripMarkdownToPlainText(md),
  };
}

export function toSyncDocumentMetaPatch(existing: DocumentRecord, input: UpdateDocumentInput): { readonly hasMetaPatch: boolean; readonly patch: SyncDocumentMetaPatch } {
  const addTags: string[] = [];
  const removeTags: string[] = [];
  if (input.tags !== undefined) {
    const prevMap = new Map(existing.tags.map((t) => [normalizeTagKey(t), t]));
    const nextSet = new Set(input.tags.map(normalizeTagKey));
    for (const t of input.tags) if (normalizeTagKey(t) && !prevMap.has(normalizeTagKey(t))) addTags.push(t);
    for (const [k, orig] of prevMap) if (!nextSet.has(k)) removeTags.push(orig);
  }
  const patch: SyncDocumentMetaPatch = {
    ...pickDefined(input, ["title", "icon", "docStatus", "slug", "spaceId", "pinned", "sourceUrl", "sourceMeta", "syncBacklinks"]),
    ...(addTags.length > 0 ? { addTags } : {}), ...(removeTags.length > 0 ? { removeTags } : {}),
    ...(input.properties !== undefined && input.properties !== null ? { propertiesPatch: input.properties } : {}),
    ...(input.triage !== undefined ? { triagePatch: input.triage } : {}),
  };
  return { hasMetaPatch: Object.keys(patch).length > 0, patch };
}

export function applyOptimisticDocumentUpdate(existing: DocumentRecord, input: UpdateDocumentInput, nowIso: string): DocumentRecord {
  const md = input.contentMarkdown !== undefined ? input.contentMarkdown : existing.contentMarkdown;
  let properties = existing.properties;
  if (input.properties === null) properties = null;
  else if (input.properties !== undefined) properties = { ...optObj(existing.properties), ...input.properties };
  return {
    ...existing, ...pickDefined(input, ["spaceId", "title", "icon", "docStatus", "slug", "pinned", "unreadAgentUpdate", "sourceUrl", "sourceMeta"]),
    tags: input.tags !== undefined ? deduplicateTags(input.tags) : existing.tags, properties, triage: mergeTriage(existing.triage, input.triage),
    contentMarkdown: md, contentText: stripMarkdownToPlainText(md), excerpt: stripMarkdownToExcerpt(md), version: existing.version + 1, updatedAt: nowIso,
  };
}

export function buildOptimisticTaskRecord(id: TaskId, workspaceId: WorkspaceId, input: WorkspaceCreateTaskInput, nowIso: string): TaskRecord {
  const desc = strOr(input.descriptionMarkdown, "");
  return {
    id, workspaceId, spaceId: input.spaceId, projectId: input.projectId ?? null, milestoneId: input.milestoneId ?? null, parentTaskId: input.parentTaskId ?? null,
    treeDepth: 0, sequenceNumber: null, taskKey: null, title: input.title, descriptionMarkdown: desc, descriptionText: stripMarkdownToPlainText(desc),
    statusId: input.statusId ?? TODO_STATE, cancelRevertStatusId: null, priority: input.priority ?? TASK_PRIORITIES.byKey.None, orderKey: input.orderKey ?? "a0",
    dueDate: input.dueDate ?? null, dueTimeMin: input.dueTimeMin ?? null, scheduledDate: input.scheduledDate ?? null,
    ...(input.scheduledEndDate !== undefined ? { scheduledEndDate: input.scheduledEndDate } : {}),
    scheduledSlot: input.scheduledSlot ?? null, scheduledStartMin: input.scheduledStartMin ?? null, durationMin: input.durationMin ?? null,
    timezone: input.timezone ?? "UTC", recurrenceRule: input.recurrenceRule ?? null, recurrenceMode: input.recurrenceMode ?? TASK_RECURRENCE_MODES.byKey.Schedule,
    spawnedNextTaskId: null, sourceKind: input.sourceKind ?? TASK_SOURCE_KINDS.byKey.Native, trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
    assigneeId: optUserId(input.assigneeId), delegatedBindingId: null, reporterId: null, estimate: input.estimate ?? null,
    completedAt: null, canceledAt: null, trashedAt: null, properties: input.properties ?? null,
    tags: input.tags ? deduplicateTags(input.tags) : [], version: 1, createdAt: nowIso, updatedAt: nowIso,
  };
}

export function applyOptimisticTaskUpdate(existing: TaskRecord, input: UpdateTaskInput, nowIso: string): TaskRecord {
  const desc = input.descriptionMarkdown !== undefined ? input.descriptionMarkdown : existing.descriptionMarkdown;
  return {
    ...existing,
    ...pickDefined(input, ["spaceId", "projectId", "milestoneId", "parentTaskId", "orderKey", "title", "priority", "estimate", "scheduledDate", "scheduledEndDate", "scheduledSlot", "scheduledStartMin", "durationMin", "dueDate", "dueTimeMin", "timezone", "recurrenceRule", "recurrenceMode", "properties"]),
    ...(input.assigneeId !== undefined ? { assigneeId: optUserId(input.assigneeId) } : {}),
    ...(input.tags !== undefined ? { tags: deduplicateTags(input.tags) } : {}),
    descriptionMarkdown: desc, descriptionText: stripMarkdownToPlainText(desc), statusId: nextTaskStatus(existing.statusId, input),
    completedAt: nextTimeFlag(input.completed, existing.completedAt, nowIso), canceledAt: nextTimeFlag(input.canceled, existing.canceledAt, nowIso),
    trashedAt: nextTimeFlag(input.trashed, existing.trashedAt, nowIso), version: existing.version + 1, updatedAt: nowIso,
  };
}

export function buildOptimisticProjectRecord(id: ProjectId, workspaceId: WorkspaceId, input: WorkspaceCreateProjectInput, nowIso: string): ProjectWithTaskStats {
  const slug = input.slug ?? slugifyTitle(input.name || "project");
  const record: ProjectRecord = {
    id, workspaceId, spaceId: input.spaceId, slug, keyPrefix: projectPrefix(input.keyPrefix, slug), name: input.name,
    summary: strOr(input.summary, ""), icon: input.icon ?? null, color: input.color ?? "indigo", status: input.status ?? PROJECT_STATUSES.byKey.Planned,
    leadId: optUserId(input.leadId), descriptionDocId: input.descriptionDocId ?? null, guidanceDocId: input.guidanceDocId ?? null,
    startDate: input.startDate ?? null, targetDate: input.targetDate ?? null, properties: input.properties ?? null,
    sortOrder: input.sortOrder ?? 0, version: 1, archivedAt: null, createdAt: nowIso, updatedAt: nowIso,
  };
  return { ...record, taskStats: EMPTY_PROJECT_TASK_STATS };
}

export const applyOptimisticProjectUpdate = (existing: ProjectRecord, input: UpdateProjectInput, nowIso: string): ProjectRecord => ({
  ...existing, ...pickDefined(input, ["spaceId", "slug", "name", "summary", "icon", "color", "status", "descriptionDocId", "guidanceDocId", "startDate", "targetDate", "properties", "sortOrder"]),
  ...(input.leadId !== undefined ? { leadId: optUserId(input.leadId) } : {}),
  archivedAt: nextTimeFlag(input.archived, existing.archivedAt, nowIso), version: existing.version + 1, updatedAt: nowIso,
});

export const buildOptimisticSpaceRecord = (id: SpaceId, workspaceId: WorkspaceId, input: WorkspaceCreateSpaceInput, sortFallback: number, nowIso: string): Space => ({
  id, workspaceId, parentId: input.parentId ?? null, slug: input.slug ?? slugifyTitle(input.name || "space"), name: input.name,
  icon: input.icon ?? null, color: input.color ?? null, defaultKind: input.defaultKind ?? null, guidanceDocId: input.guidanceDocId ?? null,
  sortOrder: input.sortOrder ?? sortFallback, archivedAt: null, createdAt: nowIso, updatedAt: nowIso,
});

export const applyOptimisticSpaceUpdate = (existing: Space, input: UpdateSpaceInput, nowIso: string): Space => ({
  ...existing, ...pickDefined(input, ["parentId", "name", "slug", "icon", "color", "defaultKind", "guidanceDocId", "sortOrder"]), updatedAt: nowIso,
});

export const buildOptimisticSavedViewRecord = (id: SavedViewId, workspaceId: WorkspaceId, input: CreateSavedViewInput, nowIso: string): SavedView => ({
  id, workspaceId, targetEntityType: input.targetEntityType ?? CORE_ENTITY_TYPES.byKey.Document, name: input.name,
  ...(input.icon !== undefined ? { icon: input.icon } : {}), ...(input.color !== undefined ? { color: input.color } : {}),
  filter: optObj(input.filter), displayMode: input.displayMode ?? SAVED_VIEW_DISPLAY_MODES.byKey.Table,
  groupByField: input.groupByField ?? null, visibleColumns: input.visibleColumns ?? null, columnWidths: input.columnWidths ?? null,
  sortRules: normSortRules(input.sortRules), sortOrder: input.sortOrder ?? 0, createdAt: nowIso, updatedAt: nowIso,
});

export function applyOptimisticSavedViewUpdate(existing: SavedView, input: UpdateSavedViewInput, nowIso: string): SavedView {
  const { icon: prevIcon, color: prevColor, ...rest } = existing;
  const icon = input.icon === undefined ? prevIcon : (input.icon ?? undefined);
  const color = input.color === undefined ? prevColor : (input.color ?? undefined);
  return {
    ...rest, ...(icon !== undefined ? { icon } : {}), ...(color !== undefined ? { color } : {}),
    ...pickDefined(input, ["targetEntityType", "name", "filter", "displayMode", "groupByField", "visibleColumns", "columnWidths", "sortOrder"]),
    ...(input.sortRules !== undefined ? { sortRules: normSortRules(input.sortRules) } : {}), updatedAt: nowIso,
  };
}

export function computeNextSiblingOrderKey(nodesById: ReadonlyMap<OutlineNodeId, OutlineNode>, parentNodeId: OutlineNodeId | null, afterId?: OutlineNodeId | null, beforeId?: OutlineNodeId | null, explicitKey?: string, excludeId?: OutlineNodeId): string {
  if (explicitKey !== undefined) return explicitKey;
  const sibs = [...nodesById.values()].filter((n) => n.deletedAt === null && n.parentNodeId === parentNodeId && n.id !== excludeId).sort((a, b) => lexAsc(a.orderKey, b.orderKey) || lexAsc(a.id, b.id));
  const ai = afterId ? sibs.findIndex((s) => s.id === afterId) : -1;
  const bi = beforeId ? sibs.findIndex((s) => s.id === beforeId) : -1;
  if (ai >= 0 && bi >= 0 && ai < bi) return createOrderKeyBetween(sibs[ai]?.orderKey ?? null, sibs[bi]?.orderKey ?? null);
  if (ai >= 0) return createOrderKeyBetween(sibs[ai]?.orderKey ?? null, sibs[ai + 1]?.orderKey ?? null);
  if (bi >= 0) return createOrderKeyBetween(bi > 0 ? (sibs[bi - 1]?.orderKey ?? null) : null, sibs[bi]?.orderKey ?? null);
  return createOrderKeyBetween(sibs[sibs.length - 1]?.orderKey ?? null, null);
}

export function buildOptimisticDailyNode(nodeId: OutlineNodeId, documentId: DocumentId, parentNodeId: OutlineNodeId | null, orderKey: string, input: SyncDailyAppendInput, nowIso: string): OutlineNode {
  const noteMd = strOr(input.noteMarkdown, "");
  return {
    id: nodeId, documentId, parentNodeId, orderKey, contentMarkdown: input.contentMarkdown, contentText: stripMarkdownToPlainText(input.contentMarkdown),
    noteMarkdown: noteMd, noteText: stripMarkdownToPlainText(noteMd), checked: input.checked ?? null, collapsed: input.collapsed ?? false,
    authorType: HUMAN_AGENT_ACTOR_TYPES.byKey.Human, authorId: null, sourceBindingId: null, mirrorOfNodeId: null, mirrorCount: null,
    rolledOverToDocId: null, embeddedEntity: input.embeddedEntity ?? null, createdAt: nowIso, updatedAt: nowIso, deletedAt: null,
  };
}

interface OutlineCtx {
  readonly documentId: DocumentId; readonly nowIso: string; readonly baselineById: ReadonlyMap<OutlineNodeId, OutlineNode>;
  readonly nodesById: Map<OutlineNodeId, OutlineNode>; readonly tempIdMap: Record<string, OutlineNodeId>;
  readonly dirtyIds: Set<OutlineNodeId>; readonly deleteIdSet: Set<OutlineNodeId>;
  readonly createdIds: OutlineNodeId[]; readonly updatedIds: OutlineNodeId[]; readonly movedIds: OutlineNodeId[]; readonly deletedIds: OutlineNodeId[];
  readonly normalizedOps: SyncOutlineBatchOperation[];
}
const resolveRef = (raw: string | null | undefined, map: Readonly<Record<string, OutlineNodeId>>): OutlineNodeId | null => (raw ? (map[raw] ?? asOutlineNodeId(raw)) : null);

function applyCreateOp(ctx: OutlineCtx, op: Extract<SyncOutlineBatchOperation, { readonly op: "create" }>): void {
  const id = op.id ?? createClientDeterministicId(ID_PREFIXES.outlineNode);
  if (op.tempId) ctx.tempIdMap[op.tempId] = id;
  const parentNodeId = resolveRef(op.parentNodeId, ctx.tempIdMap);
  const afterNodeId = resolveRef(op.afterNodeId, ctx.tempIdMap);
  const beforeNodeId = resolveRef(op.beforeNodeId, ctx.tempIdMap);
  const mirrorOfNodeId = resolveRef(op.mirrorOfNodeId, ctx.tempIdMap);
  const orderKey = computeNextSiblingOrderKey(ctx.nodesById, parentNodeId, afterNodeId, beforeNodeId, op.explicitOrderKey ?? op.orderKey);
  const md = strOr(op.contentMarkdown, "");
  const noteMd = strOr(op.noteMarkdown, "");
  ctx.nodesById.set(id, { id, documentId: ctx.documentId, parentNodeId, orderKey, contentMarkdown: md, contentText: stripMarkdownToPlainText(md), noteMarkdown: noteMd, noteText: stripMarkdownToPlainText(noteMd), checked: op.checked ?? null, collapsed: op.collapsed ?? false, authorType: op.authorType ?? HUMAN_AGENT_ACTOR_TYPES.byKey.Human, authorId: optUserId(op.authorId), sourceBindingId: op.sourceBindingId ?? null, mirrorOfNodeId, mirrorCount: null, rolledOverToDocId: null, embeddedEntity: op.embeddedEntity ?? null, createdAt: ctx.nowIso, updatedAt: ctx.nowIso, deletedAt: null });
  ctx.dirtyIds.add(id); ctx.deleteIdSet.delete(id); ctx.createdIds.push(id);
  ctx.normalizedOps.push({ ...op, id, parentNodeId, orderKey, explicitOrderKey: orderKey, ...(afterNodeId ? { afterNodeId } : {}), ...(beforeNodeId ? { beforeNodeId } : {}), ...(mirrorOfNodeId ? { mirrorOfNodeId } : {}) });
}

function applyUpdateOp(ctx: OutlineCtx, op: Extract<SyncOutlineBatchOperation, { readonly op: "update" }>): void {
  const nodeId = resolveRef(op.nodeId, ctx.tempIdMap) ?? op.nodeId;
  const prev = ctx.nodesById.get(nodeId);
  const mirrorOfNodeId = op.mirrorOfNodeId !== undefined ? resolveRef(op.mirrorOfNodeId, ctx.tempIdMap) : undefined;
  if (prev) {
    const md = op.contentMarkdown ?? prev.contentMarkdown;
    const noteMd = op.noteMarkdown ?? prev.noteMarkdown;
    ctx.nodesById.set(nodeId, { ...prev, ...pickDefined(op, ["checked", "collapsed", "sourceBindingId", "rolledOverToDocId", "embeddedEntity"]), ...(mirrorOfNodeId !== undefined ? { mirrorOfNodeId } : {}), contentMarkdown: md, contentText: stripMarkdownToPlainText(md), noteMarkdown: noteMd, noteText: stripMarkdownToPlainText(noteMd), updatedAt: ctx.nowIso, deletedAt: null });
    ctx.dirtyIds.add(nodeId); ctx.updatedIds.push(nodeId);
  }
  const base = ctx.baselineById.get(nodeId);
  ctx.normalizedOps.push({ ...(base && op.baseFields === undefined ? outlineBaselineFromNode(base) : {}), ...op, nodeId, ...(mirrorOfNodeId !== undefined ? { mirrorOfNodeId } : {}) });
}

function applyMoveOp(ctx: OutlineCtx, op: Extract<SyncOutlineBatchOperation, { readonly op: "move" }>): void {
  const nodeId = resolveRef(op.nodeId, ctx.tempIdMap) ?? op.nodeId;
  const parentNodeId = resolveRef(op.parentNodeId, ctx.tempIdMap);
  const afterNodeId = resolveRef(op.afterNodeId, ctx.tempIdMap);
  const beforeNodeId = resolveRef(op.beforeNodeId, ctx.tempIdMap);
  const orderKey = computeNextSiblingOrderKey(ctx.nodesById, parentNodeId, afterNodeId, beforeNodeId, op.explicitOrderKey ?? op.orderKey, nodeId);
  const prev = ctx.nodesById.get(nodeId);
  if (prev) { ctx.nodesById.set(nodeId, { ...prev, parentNodeId, orderKey, updatedAt: ctx.nowIso }); ctx.dirtyIds.add(nodeId); ctx.movedIds.push(nodeId); }
  ctx.normalizedOps.push({ ...op, nodeId, parentNodeId, orderKey, explicitOrderKey: orderKey, ...(afterNodeId ? { afterNodeId } : {}), ...(beforeNodeId ? { beforeNodeId } : {}) });
}

function applyDeleteOp(ctx: OutlineCtx, op: Extract<SyncOutlineBatchOperation, { readonly op: "delete" }>): void {
  const rootId = resolveRef(op.nodeId, ctx.tempIdMap) ?? op.nodeId;
  const queue: OutlineNodeId[] = [rootId];
  const seen = new Set<OutlineNodeId>();
  while (queue.length > 0) {
    const id = queue.shift();
    if (!id || seen.has(id)) continue;
    seen.add(id);
    for (const node of ctx.nodesById.values()) if (node.parentNodeId === id && !seen.has(node.id)) queue.push(node.id);
    ctx.nodesById.delete(id); ctx.dirtyIds.delete(id); ctx.deleteIdSet.add(id); ctx.deletedIds.push(id);
  }
  const base = ctx.baselineById.get(rootId);
  ctx.normalizedOps.push({ ...(base && op.baseFields === undefined ? outlineBaselineFromNode(base) : {}), ...(base ? { baseUpdatedAt: base.updatedAt } : {}), ...op, nodeId: rootId });
}

function applyBatchOp(ctx: OutlineCtx, op: SyncOutlineBatchOperation): void {
  if (op.op === "create") applyCreateOp(ctx, op);
  else if (op.op === "update") applyUpdateOp(ctx, op);
  else if (op.op === "move") applyMoveOp(ctx, op);
  else applyDeleteOp(ctx, op);
}

export function planHeadlessOutlineBatch(documentId: DocumentId, existingNodes: readonly OutlineNode[], operations: readonly SyncOutlineBatchOperation[], nowIso: string): { readonly result: BatchOutlineNodesResult; readonly normalizedOps: readonly SyncOutlineBatchOperation[]; readonly dirtyNodes: readonly OutlineNode[]; readonly deletedIds: readonly OutlineNodeId[] } {
  const ctx: OutlineCtx = { documentId, nowIso, baselineById: new Map(existingNodes.map((n) => [n.id, n])), nodesById: new Map(existingNodes.map((n) => [n.id, n])), tempIdMap: {}, dirtyIds: new Set(), deleteIdSet: new Set(), createdIds: [], updatedIds: [], movedIds: [], deletedIds: [], normalizedOps: [] };
  for (const op of operations) applyBatchOp(ctx, op);
  const pick = (ids: readonly OutlineNodeId[]) => ids.map((id) => ctx.nodesById.get(id)).filter((n): n is OutlineNode => n !== undefined);
  return { result: { documentId, tempIdMap: ctx.tempIdMap, created: pick(ctx.createdIds), updated: pick(ctx.updatedIds), moved: pick(ctx.movedIds), deletedIds: ctx.deletedIds, nodes: [...ctx.nodesById.values()].sort((a, b) => lexAsc(a.orderKey, b.orderKey) || lexAsc(a.id, b.id)) }, normalizedOps: ctx.normalizedOps, dirtyNodes: pick([...ctx.dirtyIds]), deletedIds: [...ctx.deleteIdSet] };
}

export const mapEnrichedHitToUnified = (h: SyncSearchEnrichedHit): UnifiedSearchHitInput => ({ entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: h.id, id: h.id, documentId: h.id, title: h.title, kind: h.kind, excerpt: h.excerpt, spaceId: h.spaceId, tags: h.tags, updatedAt: h.updatedAt, score: 1 + (Number.isFinite(h.score) && h.score > 0 ? h.score : 0) });
export const mapDocumentSummaryToUnified = (d: DocumentSummary): UnifiedSearchHitInput => ({ entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: d.id, id: d.id, documentId: d.id, title: d.title, kind: d.kind, excerpt: d.excerpt, spaceId: d.spaceId, tags: d.tags, updatedAt: d.updatedAt, score: 1 });
export const mapTaskToUnified = (t: TaskRecord): UnifiedSearchHitInput => ({ entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: t.id, id: t.id, projectId: t.projectId, title: t.title, excerpt: t.descriptionText, spaceId: t.spaceId, tags: t.tags, updatedAt: t.updatedAt, score: 1 });
export const mapProjectToUnified = (p: ProjectRecord): UnifiedSearchHitInput => ({ entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: p.id, id: p.id, projectId: p.id, title: p.name, excerpt: p.summary, spaceId: p.spaceId, tags: [], updatedAt: p.updatedAt, score: 1 });
export const mapRemoteSearchHitToUnified = (h: SearchHit): UnifiedSearchHitInput => ({ entityType: h.entityType, entityId: h.entityId, documentId: h.documentId, nodeId: h.nodeId, ...(h.projectId !== undefined ? { projectId: h.projectId } : {}), spaceId: h.spaceId, ...(h.kind !== undefined ? { kind: h.kind } : {}), title: h.title, snippet: h.snippet, tags: h.tags, score: h.score, updatedAt: h.updatedAt });
