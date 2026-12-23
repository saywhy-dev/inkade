import {
  asDocumentId, asSpaceId, asWorkspaceId, CORE_ENTITY_TYPES, createClientDeterministicId,
  createOrderKeyBetween, DOCUMENT_KINDS, HUMAN_AGENT_ACTOR_TYPES, ID_PREFIXES,
  InkadeError, mergeUnifiedSearchHits, PROJECT_STATUSES, slugifyTitle, SORT_DIRECTIONS, stripTagPrefix,
  type BatchOutlineNodesResult, type CreateSavedViewInput, type DocumentId, type DocumentRecord,
  type OpenEntityType, type OutlineNode, type OutlineNodeId, type ProjectId, type ProjectWithTaskStats,
  type SavedView, type SavedViewId, type Space, type SpaceId, type SyncDailyAppendInput,
  type SyncOutlineBatchOperation, type TaskId, type TaskRecord, type UnifiedSearchHitInput,
  type UnifiedSearchResultItem, type UpdateDocumentInput, type UpdateProjectInput,
  type UpdateSavedViewInput, type UpdateSpaceInput, type UpdateTaskInput,
} from "@inkade/core";
import {
  readReplicaDailyOutline, readReplicaDocument, readReplicaOutlineNodes,
  readReplicaProjectsWithTaskStats, readReplicaSpaces, readReplicaTask,
  type WorkspaceCreateDocumentInput, type WorkspaceCreateProjectInput, type WorkspaceCreateSpaceInput,
  type WorkspaceCreateTaskInput, type WorkspaceDailyAppendResult, type WorkspaceDeleteOptions,
  type WorkspaceDeleteResult, type WorkspaceOutlineBatchOptions, type WorkspaceSearchParams,
} from "@inkade/client-runtime";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import type { SqliteExecutor } from "@inkade/sync-engine/sqlite-adapter";
import { normalizeLocalVaultSavedView } from "../shell/local-vault-normalizers.ts";
import { buildLocalSavedViewRecord, compareLexAsc, queryLocalVaultDocumentsByAst, queryLocalVaultTaskPageByAst } from "./local-vault-adapter-readers.ts";
import type { LocalOutlineNodePatchOp } from "./local-vault-outline-ops.ts";
import { deleteEntityRowsInTx, readExistingVersionInTx, runInLocalVaultTx, upsertLocalEntityRowInTx } from "./local-vault-sqlite-ops.ts";
import type { LocalVaultStoreHandle, LocalVaultWriter } from "./local-vault-store.ts";

export interface LocalVaultWriteContext {
  readonly handle: LocalVaultStoreHandle; readonly executor: SqliteExecutor; readonly writer: LocalVaultWriter;
  readonly replica: LocalReplicaStore; readonly defaultSpaceId: SpaceId | undefined;
  readonly getDefaultSpaceName?: (() => string) | undefined;
  readonly assertWritable: () => void; readonly notifyChange: () => void;
  readonly readProjectStats: (projectId: ProjectId) => Promise<ProjectWithTaskStats | null>;
}

const E = CORE_ENTITY_TYPES.byKey;
const LOCAL_WS = asWorkspaceId("ws_local_vault");
const timeFlag = (flag: boolean | undefined, prev: string | null, now: string): string | null => { if (flag === true) return prev ?? now; if (flag === false) return null; return prev; };
const copyProps = (p: Readonly<Record<string, unknown>> | null | undefined): Record<string, unknown> => (p !== null && p !== undefined ? { ...p } : {});
const nextDocProps = (prev: DocumentRecord["properties"], input: UpdateDocumentInput["properties"]): Record<string, unknown> => { if (input === undefined) return copyProps(prev); if (input === null) return {}; return { ...copyProps(prev), ...input }; };
const normSortRules = (r: CreateSavedViewInput["sortRules"] | UpdateSavedViewInput["sortRules"]): SavedView["sortRules"] => (r ? r.map((x) => ({ field: x.field, dir: x.dir ?? SORT_DIRECTIONS.byKey.Asc })) : null);
const projectPrefix = (explicit: string | undefined, slug: string): string => { if (explicit && explicit.trim().length > 0) return explicit.trim().toUpperCase(); const c = slug.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4).toUpperCase(); return c.length >= 2 ? c : "PRJ"; };
const nextTaskStatus = (input: UpdateTaskInput, prev: TaskRecord["statusId"]): string => { if (input.statusId !== undefined) return input.statusId; if (input.completed === true) return "done"; if (input.completed === false) return "todo"; return prev; };
const mergeTriage = (prev: DocumentRecord["triage"], p: UpdateDocumentInput["triage"]): DocumentRecord["triage"] => (p === undefined ? prev : { archived: p.archived ?? prev?.archived ?? false, snoozedUntil: p.snoozedUntil !== undefined ? p.snoozedUntil : (prev?.snoozedUntil ?? null), markedUnread: p.markedUnread ?? prev?.markedUnread ?? false, noteMarkdown: p.noteMarkdown !== undefined ? p.noteMarkdown : (prev?.noteMarkdown ?? null) });
const mustRead = <T>(val: T | null, label: string, id: string): T => { if (!val) throw new Error(`Failed to read back ${label} "${id}"`); return val; };

interface OrderEntry { readonly id: OutlineNodeId; readonly parentNodeId: OutlineNodeId | null; readonly orderKey: string; readonly deleted: boolean; }
function siblingKey(entries: ReadonlyMap<OutlineNodeId, OrderEntry>, parentNodeId: OutlineNodeId | null, afterId?: OutlineNodeId | null, beforeId?: OutlineNodeId | null, excludeId?: OutlineNodeId): string {
  const sibs = [...entries.values()].filter((e) => !e.deleted && e.parentNodeId === parentNodeId && e.id !== excludeId).sort((a, b) => compareLexAsc(a.orderKey, b.orderKey) || compareLexAsc(a.id, b.id));
  const ai = afterId ? sibs.findIndex((s) => s.id === afterId) : -1;
  const bi = beforeId ? sibs.findIndex((s) => s.id === beforeId) : -1;
  if (ai >= 0 && bi >= 0 && ai < bi) return createOrderKeyBetween(sibs[ai]?.orderKey ?? null, sibs[bi]?.orderKey ?? null);
  if (ai >= 0) return createOrderKeyBetween(sibs[ai]?.orderKey ?? null, sibs[ai + 1]?.orderKey ?? null);
  if (bi >= 0) return createOrderKeyBetween(bi > 0 ? (sibs[bi - 1]?.orderKey ?? null) : null, sibs[bi]?.orderKey ?? null);
  return createOrderKeyBetween(sibs[sibs.length - 1]?.orderKey ?? null, null);
}

const dailyAdapterAppendTails = new WeakMap<LocalVaultStoreHandle, Map<string, Promise<void>>>();

function enqueueAdapterDailyAppend<T>(handle: LocalVaultStoreHandle, date: string, task: () => Promise<T>): Promise<T> {
  let byDate = dailyAdapterAppendTails.get(handle);
  if (!byDate) { byDate = new Map(); dailyAdapterAppendTails.set(handle, byDate); }
  const prev = byDate.get(date) ?? Promise.resolve();
  const next = prev.then(task, task);
  const settled = Promise.allSettled([next]).then(() => undefined);
  byDate.set(date, settled);
  return next.finally(() => { if (byDate.get(date) === settled) byDate.delete(date); });
}

export function createLocalWrites(ctx: LocalVaultWriteContext) {
  const dailySpace = async (): Promise<SpaceId> => {
    if (ctx.defaultSpaceId) return ctx.defaultSpaceId;
    const sp = await readReplicaSpaces(ctx.replica, { includeArchived: false });
    const pick = sp.find((s) => s.slug === "inbox") ?? sp[0];
    if (pick) return pick.id;
    if (ctx.getDefaultSpaceName) {
      const now = new Date().toISOString();
      const id = asSpaceId("spc_local_inbox");
      await ctx.writer.upsertSpace({ id, slug: "inbox", name: ctx.getDefaultSpaceName(), defaultKind: DOCUMENT_KINDS.byKey.Article, sortOrder: 0, createdAt: now, updatedAt: now });
      return id;
    }
    throw new InkadeError("VALIDATION_ERROR", "Cannot create a daily outline document without an existing space");
  };
  const spaceById = async (id: SpaceId): Promise<Space | null> => (await readReplicaSpaces(ctx.replica, { includeArchived: true })).find((s) => s.id === id) ?? null;

  return {
    documents: {
      async create(input: WorkspaceCreateDocumentInput): Promise<DocumentRecord> {
        const id = input.id ?? createClientDeterministicId(ID_PREFIXES.document);
        const now = new Date().toISOString();
        const title = input.title === undefined ? "" : input.title;
        await ctx.writer.upsertDocument({ id, spaceId: input.spaceId, kind: input.kind, title, slug: input.slug ?? (title ? slugifyTitle(title) : id), contentMarkdown: input.contentMarkdown === undefined ? "" : input.contentMarkdown, tags: input.tags, docStatus: input.docStatus, dailyDate: input.dailyDate, sourceUrl: input.sourceUrl, sourceMeta: input.sourceMeta ?? null, icon: input.icon, pinned: input.pinned ?? false, properties: copyProps(input.properties), createdAt: now, updatedAt: now });
        ctx.notifyChange();
        return mustRead(await readReplicaDocument(ctx.replica, id), "created local document", id);
      },
      async update(id: DocumentId, input: UpdateDocumentInput): Promise<DocumentRecord> {
        const prev = mustRead(await readReplicaDocument(ctx.replica, id), "local document", id);
        await ctx.writer.upsertDocument({ id, spaceId: input.spaceId ?? prev.spaceId, kind: prev.kind, title: input.title ?? prev.title, slug: input.slug ?? prev.slug, contentMarkdown: input.contentMarkdown ?? prev.contentMarkdown, tags: input.tags ?? prev.tags, docStatus: input.docStatus !== undefined ? input.docStatus : prev.docStatus, sourceUrl: input.sourceUrl !== undefined ? input.sourceUrl : prev.sourceUrl, sourceMeta: input.sourceMeta !== undefined ? input.sourceMeta : prev.sourceMeta, icon: input.icon !== undefined ? input.icon : prev.icon, pinned: input.pinned ?? prev.pinned, properties: nextDocProps(prev.properties, input.properties), triage: mergeTriage(prev.triage, input.triage), updatedAt: new Date().toISOString() });
        ctx.notifyChange();
        return mustRead(await readReplicaDocument(ctx.replica, id), "updated local document", id);
      },
      async trash(id: DocumentId) { await ctx.writer.trashDocument(id); ctx.notifyChange(); return readReplicaDocument(ctx.replica, id); },
      async restore(id: DocumentId) { await ctx.writer.restoreDocument(id); ctx.notifyChange(); return readReplicaDocument(ctx.replica, id); },
      async delete(id: DocumentId, opts?: WorkspaceDeleteOptions): Promise<WorkspaceDeleteResult<DocumentId>> { if (opts?.hard === false) await ctx.writer.trashDocument(id); else await ctx.writer.deleteDocument(id); ctx.notifyChange(); return { deleted: true, id }; },
    },
    tasks: {
      async create(input: WorkspaceCreateTaskInput): Promise<TaskRecord> {
        const id = input.id ?? createClientDeterministicId(ID_PREFIXES.task);
        const now = new Date().toISOString();
        await ctx.writer.upsertTask({ ...input, id, statusId: input.statusId ?? "todo", createdAt: now, updatedAt: now });
        ctx.notifyChange();
        return mustRead(await readReplicaTask(ctx.replica, id), "created local task", id);
      },
      async update(id: TaskId, input: UpdateTaskInput): Promise<TaskRecord | null> {
        const prev = await readReplicaTask(ctx.replica, id);
        if (!prev) return null;
        const now = new Date().toISOString();
        await ctx.writer.upsertTask({ ...input, id, spaceId: input.spaceId ?? prev.spaceId, title: input.title ?? prev.title, statusId: nextTaskStatus(input, prev.statusId), completedAt: timeFlag(input.completed, prev.completedAt, now), canceledAt: timeFlag(input.canceled, prev.canceledAt, now), trashedAt: timeFlag(input.trashed, prev.trashedAt, now), updatedAt: now });
        ctx.notifyChange();
        return readReplicaTask(ctx.replica, id);
      },
      async complete(id: TaskId, completed = true) { await ctx.writer.toggleTaskCompleted(id, completed); ctx.notifyChange(); return readReplicaTask(ctx.replica, id); },
      async delete(id: TaskId): Promise<WorkspaceDeleteResult<TaskId>> { await ctx.writer.deleteTask(id); ctx.notifyChange(); return { deleted: true, id }; },
    },
    projects: {
      async create(input: WorkspaceCreateProjectInput): Promise<ProjectWithTaskStats> {
        const id = input.id ?? createClientDeterministicId(ID_PREFIXES.project);
        const now = new Date().toISOString();
        const slug = input.slug ?? slugifyTitle(input.name || "project");
        await ctx.writer.upsertProject({ ...input, id, slug, keyPrefix: projectPrefix(input.keyPrefix, slug), color: input.color ?? "indigo", status: input.status ?? PROJECT_STATUSES.byKey.Planned, sortOrder: input.sortOrder ?? 0, createdAt: now, updatedAt: now });
        ctx.notifyChange();
        return mustRead(await ctx.readProjectStats(id), "created local project", id);
      },
      async update(id: ProjectId, input: UpdateProjectInput): Promise<ProjectWithTaskStats | null> {
        const prev = await ctx.readProjectStats(id);
        if (!prev) return null;
        const now = new Date().toISOString();
        await ctx.writer.upsertProject({ ...input, id, spaceId: input.spaceId ?? prev.spaceId, name: input.name ?? prev.name, slug: input.slug ?? prev.slug, keyPrefix: prev.keyPrefix, ...(input.archived !== undefined ? { archivedAt: timeFlag(input.archived, prev.archivedAt, now) } : {}), updatedAt: now });
        ctx.notifyChange();
        return ctx.readProjectStats(id);
      },
      async archive(id: ProjectId, archived = true): Promise<ProjectWithTaskStats | null> {
        const prev = await ctx.readProjectStats(id);
        if (!prev) return null;
        const now = new Date().toISOString();
        await ctx.writer.upsertProject({ id, spaceId: prev.spaceId, name: prev.name, keyPrefix: prev.keyPrefix, archivedAt: timeFlag(archived, prev.archivedAt, now), updatedAt: now });
        ctx.notifyChange();
        return ctx.readProjectStats(id);
      },
      async delete(id: ProjectId): Promise<WorkspaceDeleteResult<ProjectId>> { await ctx.writer.deleteProject(id); ctx.notifyChange(); return { deleted: true, id }; },
    },
    spaces: {
      async create(input: WorkspaceCreateSpaceInput): Promise<Space> {
        const id = input.id ?? createClientDeterministicId(ID_PREFIXES.space);
        const existing = await readReplicaSpaces(ctx.replica, { includeArchived: true });
        const now = new Date().toISOString();
        await ctx.writer.upsertSpace({ id, slug: input.slug ?? slugifyTitle(input.name || "space"), name: input.name, parentId: input.parentId ?? null, icon: input.icon ?? null, color: input.color ?? null, defaultKind: input.defaultKind ?? null, guidanceDocId: input.guidanceDocId ?? null, sortOrder: input.sortOrder ?? existing.length, createdAt: now, updatedAt: now });
        ctx.notifyChange();
        return mustRead(await spaceById(id), "created local space", id);
      },
      async update(id: SpaceId, input: UpdateSpaceInput): Promise<Space | null> {
        const prev = await spaceById(id);
        if (!prev) return null;
        await ctx.writer.upsertSpace({ id, slug: input.slug ?? prev.slug, name: input.name ?? prev.name, parentId: input.parentId, icon: input.icon, color: input.color, defaultKind: input.defaultKind, guidanceDocId: input.guidanceDocId, sortOrder: input.sortOrder, updatedAt: new Date().toISOString() });
        ctx.notifyChange();
        return spaceById(id);
      },
      async archive(id: SpaceId, archived = true): Promise<Space | null> {
        const prev = await spaceById(id);
        if (!prev) return null;
        const now = new Date().toISOString();
        await ctx.writer.upsertSpace({ id, slug: prev.slug, name: prev.name, archivedAt: timeFlag(archived, prev.archivedAt, now), updatedAt: now });
        ctx.notifyChange();
        return spaceById(id);
      },
      async delete(id: SpaceId): Promise<WorkspaceDeleteResult<SpaceId>> { await ctx.writer.deleteSpace(id); ctx.notifyChange(); return { deleted: true, id }; },
    },
    batchOutlineNodes: (docId: DocumentId, ops: readonly SyncOutlineBatchOperation[], _opts?: WorkspaceOutlineBatchOptions) => runLocalOutlineBatch(ctx, docId, ops),
    appendDaily(date: string, input: SyncDailyAppendInput): Promise<WorkspaceDailyAppendResult> {
      return enqueueAdapterDailyAppend(ctx.handle, date, async () => {
        const now = new Date().toISOString();
        const existing = await readReplicaDailyOutline(ctx.replica, date);
        const created = existing === null;
        const docId = existing?.document.id ?? asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
        if (created) await ctx.writer.upsertDocument({ id: docId, spaceId: await dailySpace(), kind: DOCUMENT_KINDS.byKey.Outline, title: date, slug: date, dailyDate: date, contentMarkdown: "", createdAt: now, updatedAt: now });
        const entries = new Map<OutlineNodeId, OrderEntry>((existing?.nodes ?? []).map((n) => [n.id, { id: n.id, parentNodeId: n.parentNodeId, orderKey: n.orderKey, deleted: false }]));
        const nodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
        const parentNodeId = input.parentNodeId ?? null;
        const noteMd = input.noteMarkdown === undefined ? "" : input.noteMarkdown;
        await ctx.writer.patchOutlineNodes(docId, [{ op: "upsert", node: { id: nodeId, parentNodeId, orderKey: input.orderKey ?? siblingKey(entries, parentNodeId), contentMarkdown: input.contentMarkdown, noteMarkdown: noteMd, checked: input.checked ?? null, collapsed: input.collapsed ?? false, embeddedEntity: input.embeddedEntity ?? null, createdAt: now, updatedAt: now } }]);
        ctx.notifyChange();
        const document = mustRead(await readReplicaDocument(ctx.replica, docId), "daily doc", docId);
        const node = mustRead((await readReplicaOutlineNodes(ctx.replica, docId)).find((n) => n.id === nodeId) ?? null, "daily node", nodeId);
        return { document, node, created };
      });
    },
    savedViews: {
      async create(input: CreateSavedViewInput): Promise<SavedView> {
        ctx.assertWritable();
        const id = createClientDeterministicId(ID_PREFIXES.savedView);
        const now = new Date().toISOString();
        const record = buildLocalSavedViewRecord(id, LOCAL_WS, { ...input, sortRules: normSortRules(input.sortRules) }, now);
        await runInLocalVaultTx(ctx.executor, async (tx) => { await upsertLocalEntityRowInTx(tx, { entityType: E.SavedView, entityId: id, spaceId: null, scopeRootType: E.SavedView, scopeRootId: id, version: 1, updatedAt: now, data: { ...record } }); });
        ctx.notifyChange();
        return record;
      },
      async update(id: SavedViewId, input: UpdateSavedViewInput): Promise<SavedView | null> {
        ctx.assertWritable();
        const now = new Date().toISOString();
        let next: SavedView | null = null;
        await runInLocalVaultTx(ctx.executor, async (tx) => {
          const existing = await readExistingVersionInTx(tx, E.SavedView, id);
          const prev = existing ? normalizeLocalVaultSavedView(existing.data) : null;
          if (!existing || !prev) return;
          const { icon: prevIcon, color: prevColor, ...rest } = prev;
          const icon = input.icon === undefined ? prevIcon : (input.icon ?? undefined);
          const color = input.color === undefined ? prevColor : (input.color ?? undefined);
          next = { ...rest, ...(icon !== undefined ? { icon } : {}), ...(color !== undefined ? { color } : {}), ...(input.targetEntityType !== undefined ? { targetEntityType: input.targetEntityType } : {}), ...(input.name !== undefined ? { name: input.name } : {}), ...(input.filter !== undefined ? { filter: input.filter } : {}), ...(input.displayMode !== undefined ? { displayMode: input.displayMode } : {}), ...(input.groupByField !== undefined ? { groupByField: input.groupByField } : {}), ...(input.visibleColumns !== undefined ? { visibleColumns: input.visibleColumns } : {}), ...(input.columnWidths !== undefined ? { columnWidths: input.columnWidths } : {}), ...(input.sortRules !== undefined ? { sortRules: normSortRules(input.sortRules) } : {}), ...(input.sortOrder !== undefined ? { sortOrder: input.sortOrder } : {}), updatedAt: now };
          await upsertLocalEntityRowInTx(tx, { entityType: E.SavedView, entityId: id, spaceId: null, scopeRootType: E.SavedView, scopeRootId: id, version: existing.version + 1, updatedAt: now, data: { ...next } });
        });
        if (next) ctx.notifyChange();
        return next;
      },
      async delete(id: SavedViewId): Promise<WorkspaceDeleteResult<SavedViewId>> { ctx.assertWritable(); await runInLocalVaultTx(ctx.executor, async (tx) => { await deleteEntityRowsInTx(tx, E.SavedView, id); }); ctx.notifyChange(); return { deleted: true, id }; },
    },
    async setEntityTags(entityType: OpenEntityType, entityId: string, tags: readonly string[]) {
      await ctx.writer.setEntityTags(entityType, entityId, [...new Set(tags.map((t) => stripTagPrefix(t).trim().toLowerCase()).filter(Boolean))]);
      ctx.notifyChange();
    },
  };
}

async function runLocalOutlineBatch(ctx: LocalVaultWriteContext, documentId: DocumentId, ops: readonly SyncOutlineBatchOperation[]): Promise<BatchOutlineNodesResult> {
  const now = new Date().toISOString();
  const existing = await readReplicaOutlineNodes(ctx.replica, documentId);
  const byId = new Map(existing.map((n) => [n.id, n]));
  const entries = new Map<OutlineNodeId, OrderEntry>(existing.map((n) => [n.id, { id: n.id, parentNodeId: n.parentNodeId, orderKey: n.orderKey, deleted: false }]));
  const tempIdMap: Record<string, OutlineNodeId> = {};
  const patchOps: LocalOutlineNodePatchOp[] = [];
  const createdIds: OutlineNodeId[] = [];
  const updatedIds: OutlineNodeId[] = [];
  const movedIds: OutlineNodeId[] = [];
  const deletedIds: OutlineNodeId[] = [];
  const ref = (raw: string | null | undefined): OutlineNodeId | null => (raw ? (tempIdMap[raw] ?? (raw as OutlineNodeId)) : null);
  for (const op of ops) {
    if (op.op === "create") {
      const id = op.id ?? createClientDeterministicId(ID_PREFIXES.outlineNode);
      if (op.tempId) tempIdMap[op.tempId] = id;
      const parentNodeId = ref(op.parentNodeId);
      const orderKey = op.explicitOrderKey ?? op.orderKey ?? siblingKey(entries, parentNodeId, ref(op.afterNodeId), ref(op.beforeNodeId));
      patchOps.push({ op: "upsert", node: { id, parentNodeId, orderKey, contentMarkdown: op.contentMarkdown === undefined ? "" : op.contentMarkdown, noteMarkdown: op.noteMarkdown === undefined ? "" : op.noteMarkdown, checked: op.checked ?? null, collapsed: op.collapsed ?? false, authorType: op.authorType ?? HUMAN_AGENT_ACTOR_TYPES.byKey.Human, authorId: op.authorId, sourceBindingId: op.sourceBindingId, mirrorOfNodeId: ref(op.mirrorOfNodeId), embeddedEntity: op.embeddedEntity, createdAt: now, updatedAt: now } });
      entries.set(id, { id, parentNodeId, orderKey, deleted: false }); createdIds.push(id);
    } else if (op.op === "update") {
      const id = ref(op.nodeId);
      if (!id || !entries.has(id)) continue;
      patchOps.push({ op: "upsert", node: { id, contentMarkdown: op.contentMarkdown, noteMarkdown: op.noteMarkdown, checked: op.checked, collapsed: op.collapsed, sourceBindingId: op.sourceBindingId, ...(op.mirrorOfNodeId !== undefined ? { mirrorOfNodeId: ref(op.mirrorOfNodeId) } : {}), rolledOverToDocId: op.rolledOverToDocId, embeddedEntity: op.embeddedEntity, updatedAt: now } });
      updatedIds.push(id);
    } else if (op.op === "move") {
      const id = ref(op.nodeId);
      if (!id || !entries.has(id)) continue;
      const parentNodeId = ref(op.parentNodeId);
      const orderKey = op.explicitOrderKey ?? op.orderKey ?? siblingKey(entries, parentNodeId, ref(op.afterNodeId), ref(op.beforeNodeId), id);
      patchOps.push({ op: "upsert", node: { id, parentNodeId, orderKey, updatedAt: now } });
      entries.set(id, { id, parentNodeId, orderKey, deleted: false }); movedIds.push(id);
    } else {
      const rootId = ref(op.nodeId);
      const queue: OutlineNodeId[] = rootId ? [rootId] : [];
      const seen = new Set<OutlineNodeId>();
      while (queue.length > 0) {
        const id = queue.shift();
        if (!id || seen.has(id)) continue;
        seen.add(id);
        for (const n of byId.values()) if (n.parentNodeId === id && !seen.has(n.id)) queue.push(n.id);
        patchOps.push({ op: "delete", nodeId: id });
        const entry = entries.get(id);
        if (entry) entries.set(id, { ...entry, deleted: true });
        deletedIds.push(id);
      }
    }
  }
  if (patchOps.length > 0) { await ctx.writer.patchOutlineNodes(documentId, patchOps); ctx.notifyChange(); }
  const nodes = await readReplicaOutlineNodes(ctx.replica, documentId);
  const nodeMap = new Map(nodes.map((n) => [n.id, n]));
  const pick = (ids: readonly OutlineNodeId[]) => ids.map((id) => nodeMap.get(id)).filter((n): n is OutlineNode => n !== undefined);
  return { documentId, tempIdMap, created: pick(createdIds), updated: pick(updatedIds), moved: pick(movedIds), deletedIds, nodes };
}

async function searchDocs(ctx: LocalVaultWriteContext, p: WorkspaceSearchParams, trimmed: string, limit: number): Promise<UnifiedSearchHitInput[]> {
  const kind = p.kind && p.kind !== "all" ? p.kind : undefined;
  if (p.pinnedOnly) {
    const docs = await queryLocalVaultDocumentsByAst(ctx.executor, { q: trimmed, ...(p.spaceId ? { spaceId: p.spaceId } : {}), ...(kind ? { kind } : {}), ...(p.tag ? { tag: p.tag } : {}), pinnedOnly: true, limit });
    return docs.map((d) => ({ entityType: E.Document, entityId: d.id, id: d.id, documentId: d.id, title: d.title, kind: d.kind, excerpt: d.excerpt, spaceId: d.spaceId, tags: d.tags, updatedAt: d.updatedAt, score: 1 }));
  }
  const fts = await ctx.handle.stores.searchIndex.searchEnriched(trimmed, { limit, ...(p.spaceId ? { spaceIds: [p.spaceId] } : {}), ...(kind ? { kind } : {}), ...(p.tag ? { tag: p.tag } : {}), ...(p.signal ? { signal: p.signal } : {}) });
  return fts.map((h) => ({ entityType: E.Document, entityId: h.id, id: h.id, documentId: h.id, title: h.title, kind: h.kind, excerpt: h.excerpt, spaceId: h.spaceId, tags: h.tags, updatedAt: h.updatedAt, score: 1 + (Number.isFinite(h.score) && h.score > 0 ? h.score : 0) }));
}

export async function searchLocalVaultEnriched(ctx: LocalVaultWriteContext, params: WorkspaceSearchParams): Promise<readonly UnifiedSearchResultItem[]> {
  const trimmed = params.query.trim();
  if (!trimmed) return [];
  const limit = params.limit ?? 30;
  const eFilter = params.entityType ?? "all";
  const kind = params.kind && params.kind !== "all" ? params.kind : undefined;
  const localHits: UnifiedSearchHitInput[] = [];
  if ((eFilter === "all" || eFilter === E.Document) && !params.projectId) localHits.push(...await searchDocs(ctx, params, trimmed, limit));
  if (!params.pinnedOnly && !kind && (eFilter === "all" || eFilter === E.Task)) {
    const pg = await queryLocalVaultTaskPageByAst(ctx.executor, { q: trimmed, includeCompleted: true, ...(params.spaceId ? { spaceId: params.spaceId } : {}), ...(params.projectId ? { projectId: params.projectId } : {}), ...(params.tag ? { tag: params.tag } : {}), limit });
    for (const t of pg.tasks) localHits.push({ entityType: E.Task, entityId: t.id, id: t.id, projectId: t.projectId, title: t.title, excerpt: t.descriptionText, spaceId: t.spaceId, tags: t.tags, updatedAt: t.updatedAt, score: 1 });
  }
  if (!params.pinnedOnly && !kind && !params.tag && (eFilter === "all" || eFilter === E.Project)) {
    const needle = trimmed.toLowerCase();
    const projs = await readReplicaProjectsWithTaskStats(ctx.replica, { ...(params.spaceId ? { spaceId: params.spaceId } : {}), includeArchived: false });
    for (const p of projs) if ((!params.projectId || p.id === params.projectId) && `${p.name} ${p.keyPrefix} ${p.slug} ${p.summary}`.toLowerCase().includes(needle)) localHits.push({ entityType: E.Project, entityId: p.id, id: p.id, projectId: p.id, title: p.name, excerpt: p.summary, spaceId: p.spaceId, tags: [], updatedAt: p.updatedAt, score: 1 });
  }
  return mergeUnifiedSearchHits({ localHits, remoteHits: [], query: trimmed, entityTypeFilter: eFilter, kindFilter: params.kind ?? "all", projectIdFilter: params.projectId ?? null, spaceIdFilter: params.spaceId ?? null, limit });
}
