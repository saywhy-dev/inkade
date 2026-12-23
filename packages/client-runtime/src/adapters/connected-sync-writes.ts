import type {
  CreateSavedViewInput, DocumentId, DocumentRecord, EntityTagRecord, OpenEntityType, ProjectId,
  ProjectWithTaskStats, SavedView, SavedViewId, Space, SpaceId, SyncDailyAppendInput,
  SyncLifecycleTransition, SyncMutationOp, SyncOutlineBatchOperation, TaskId, TaskRecord,
  UpdateDocumentInput, UpdateProjectInput, UpdateSavedViewInput, UpdateSpaceInput, UpdateTaskInput,
  WorkspaceId,
} from "@inkade/core";
import {
  asDocumentId, asSpaceId, asWorkspaceId, CORE_ENTITY_TYPES, createClientDeterministicId, deduplicateTags,
  DOCUMENT_KINDS, EMPTY_PROJECT_TASK_STATS, ID_PREFIXES, InkadeError, isPlainRecord,
  normalizeTagKey, sha256Hex, stripTagPrefix, SYNC_LIFECYCLE_TRANSITIONS,
} from "@inkade/core/pure";
import type { InkadeClient } from "@inkade/sdk";
import type { LocalReplicaStore, StoredSyncEntity, SyncEngine } from "@inkade/sync-engine";
import {
  buildReplicaEntityRecord, readReplicaDailyOutline, readReplicaDocument,
  readReplicaEntityTags, readReplicaOutlineNodes, readReplicaSpaces,
} from "../replica/replica-readers.ts";
import { readReplicaProjectWithTaskStats } from "../replica/replica-project-stats.ts";
import { readReplicaTask } from "../replica/replica-tasks.ts";
import {
  applyOptimisticDocumentUpdate, applyOptimisticProjectUpdate, applyOptimisticSavedViewUpdate,
  applyOptimisticSpaceUpdate, applyOptimisticTaskUpdate, buildOptimisticDailyNode,
  buildOptimisticDocumentRecord, buildOptimisticProjectRecord, buildOptimisticSavedViewRecord,
  buildOptimisticSpaceRecord, buildOptimisticTaskRecord, computeNextSiblingOrderKey,
  planHeadlessOutlineBatch, toSyncDocumentMetaPatch,
} from "./adapter-record-builders.ts";
import type {
  WorkspaceCreateDocumentInput, WorkspaceCreateProjectInput, WorkspaceCreateSpaceInput,
  WorkspaceCreateTaskInput, WorkspaceDeleteOptions, WorkspaceOutlineBatchOptions,
} from "./workspace-data-adapter.ts";

export interface ConnectedWriteContext {
  readonly client: InkadeClient | null;
  readonly engine: SyncEngine | null;
  readonly replicaStore: LocalReplicaStore | null;
  readonly workspaceId: WorkspaceId | undefined;
  readonly defaultSpaceId: SpaceId | undefined;
  readonly notifyChange: () => void;
}

const E = CORE_ENTITY_TYPES.byKey;
const T = SYNC_LIFECYCLE_TRANSITIONS.byKey;
const FALLBACK_WS: WorkspaceId = asWorkspaceId("ws_default");
const FALLBACK_DAILY_SPACE: SpaceId = asSpaceId("spc_daily");

const needClient = (ctx: ConnectedWriteContext): InkadeClient => {
  if (!ctx.client) throw new Error("ConnectedSyncAdapter requires a SyncEngine or InkadeClient for writes");
  return ctx.client;
};

async function wsIdOf(ctx: ConnectedWriteContext): Promise<WorkspaceId> {
  if (ctx.workspaceId) return ctx.workspaceId;
  if (ctx.replicaStore) {
    const spaces = await readReplicaSpaces(ctx.replicaStore, { includeArchived: true });
    if (spaces[0]?.workspaceId) return spaces[0].workspaceId;
  }
  return FALLBACK_WS;
}

async function findDefaultSpaceId(ctx: ConnectedWriteContext): Promise<SpaceId | null> {
  if (ctx.defaultSpaceId) return ctx.defaultSpaceId;
  if (ctx.replicaStore) {
    const spaces = await readReplicaSpaces(ctx.replicaStore, { includeArchived: false });
    const pick = spaces.find((s) => s.slug === "inbox") ?? spaces[0];
    if (pick) return pick.id;
  }
  return null;
}

async function dailySpaceOf(ctx: ConnectedWriteContext): Promise<SpaceId> {
  const spaceId = await findDefaultSpaceId(ctx);
  // Server-side `daily.append` resolves the workspace inbox/daily space authoritatively; before
  // initial replica bootstrap finishes, use the same placeholder space ID as `local-first-daily.ts`.
  if (spaceId) return spaceId;
  return FALLBACK_DAILY_SPACE;
}

const putRec = (entityType: StoredSyncEntity["entityType"], entityId: string, data: unknown, spaceId: SpaceId | null, rootType: StoredSyncEntity["entityType"] | null, rootId: string | null, updatedAt: string, existing?: StoredSyncEntity | null, version?: number | null): StoredSyncEntity =>
  buildReplicaEntityRecord(entityType, entityId, data, { existing, spaceId, scopeRootType: rootType, scopeRootId: rootId, version: version ?? null, updatedAt });

async function enqueue(ctx: ConnectedWriteContext, op: SyncMutationOp, puts?: readonly StoredSyncEntity[], deletes?: readonly { readonly entityType: OpenEntityType; readonly entityId: string }[]): Promise<void> {
  if (!ctx.engine) throw new Error("SyncEngine unavailable");
  const hasPuts = Boolean(puts && puts.length > 0);
  const hasDels = Boolean(deletes && deletes.length > 0);
  if (hasPuts || hasDels) {
    const projection = { ...(hasPuts ? { puts } : {}), ...(hasDels ? { deletes } : {}) };
    await ctx.engine.enqueueMutationWithProjection({ op, projection });
  } else {
    await ctx.engine.enqueueMutationWithProjection({ op });
  }
  ctx.notifyChange();
}

async function enqueueOps(ctx: ConnectedWriteContext, ops: readonly SyncMutationOp[], puts: readonly StoredSyncEntity[], deletes: readonly { readonly entityType: OpenEntityType; readonly entityId: string }[] = []): Promise<void> {
  if (ops.length === 1 && ops[0]) { await enqueue(ctx, ops[0], puts, deletes); return; }
  if (ops.length > 1 && ctx.engine) {
    await ctx.engine.enqueueMutationGroupWithProjection({ ops, atomicity: "atomic", projection: { puts, deletes } });
    ctx.notifyChange();
  }
}

async function enqueueDelete<TId extends string>(ctx: ConnectedWriteContext, op: Extract<SyncMutationOp, { readonly op: "object.lifecycle" }>, entityType: OpenEntityType, entityId: TId): Promise<{ readonly deleted: boolean; readonly id: TId }> {
  await enqueue(ctx, op, undefined, [{ entityType, entityId }]);
  return { deleted: true, id: entityId };
}

function docLifecycle(ctx: ConnectedWriteContext) {
  return async (documentId: DocumentId, transition: SyncLifecycleTransition): Promise<DocumentRecord | null> => {
    const isTrash = transition === T.Trash;
    if (!ctx.engine) return isTrash ? needClient(ctx).documents.trash(documentId) : needClient(ctx).documents.restore(documentId);
    const now = new Date().toISOString();
    const prevEnt = ctx.replicaStore ? await ctx.replicaStore.getEntity<DocumentRecord>(E.Document, documentId) : null;
    const prev = ctx.replicaStore ? await readReplicaDocument(ctx.replicaStore, documentId) : null;
    const trashedAt = isTrash ? now : null;
    const next = prev ? { ...prev, trashedAt, trashGeneration: null, updatedAt: now } : null;
    const puts = next ? [putRec(E.Document, documentId, next, next.spaceId, E.Document, documentId, now, prevEnt, next.version)] : undefined;
    await enqueue(ctx, { op: "object.lifecycle", entityType: E.Document, entityId: documentId, transition }, puts);
    return next;
  };
}

export function createConnectedWrites(ctx: ConnectedWriteContext) {
  const trashOrRestore = docLifecycle(ctx);
  const projectStats = async (id: ProjectId) =>
    ctx.replicaStore ? ((await readReplicaProjectWithTaskStats(ctx.replicaStore, id))?.taskStats ?? EMPTY_PROJECT_TASK_STATS) : EMPTY_PROJECT_TASK_STATS;

  return {
    documents: {
      async create(input: WorkspaceCreateDocumentInput): Promise<DocumentRecord> {
        if (!ctx.engine) { const { id: _i, ...body } = input; return needClient(ctx).documents.create(body); }
        const id = input.id ?? createClientDeterministicId(ID_PREFIXES.document);
        const now = new Date().toISOString();
        const doc = buildOptimisticDocumentRecord(id, await wsIdOf(ctx), input, now);
        const { id: _i, contentMarkdown, ...meta } = input;
        const bodyMd = contentMarkdown === undefined ? "" : contentMarkdown;
        await enqueue(ctx, { op: "object.upsert", entityType: E.Document, entityId: id, payload: { ...meta, contentMarkdown: bodyMd } }, [putRec(E.Document, id, doc, doc.spaceId, E.Document, id, now, null, doc.version)]);
        return doc;
      },
      async update(documentId: DocumentId, input: UpdateDocumentInput): Promise<DocumentRecord> {
        if (!ctx.engine) return needClient(ctx).documents.update(documentId, input);
        const prevEnt = ctx.replicaStore ? await ctx.replicaStore.getEntity<DocumentRecord>(E.Document, documentId) : null;
        const prev = ctx.replicaStore ? await readReplicaDocument(ctx.replicaStore, documentId) : null;
        if (!prev) throw new Error(`Document "${documentId}" not found in local replica`);
        const now = new Date().toISOString();
        const { hasMetaPatch, patch } = toSyncDocumentMetaPatch(prev, input);
        const ops: SyncMutationOp[] = [];
        if (hasMetaPatch) ops.push({ op: "object.patch", entityType: E.Document, entityId: documentId, expectedVersion: input.expectedVersion ?? prev.version, patch });
        if (input.contentMarkdown !== undefined) ops.push({ op: "prose.patch", documentId, baseVersion: input.expectedVersion ?? prev.version, baseContentSha256: sha256Hex(prev.contentMarkdown), contentSha256: sha256Hex(input.contentMarkdown), contentMarkdown: input.contentMarkdown, referencedAttachmentIds: [] });
        if (ops.length === 0) return prev;
        const next = applyOptimisticDocumentUpdate(prev, input, now);
        await enqueueOps(ctx, ops, [putRec(E.Document, documentId, next, next.spaceId, E.Document, documentId, now, prevEnt, next.version)]);
        return next;
      },
      trash: (id: DocumentId) => trashOrRestore(id, T.Trash),
      restore: (id: DocumentId) => trashOrRestore(id, T.Restore),
      async delete(documentId: DocumentId, options?: WorkspaceDeleteOptions) {
        if (options?.hard === false) { await trashOrRestore(documentId, T.Trash); return { deleted: true, id: documentId }; }
        if (!ctx.engine) {
          const c = needClient(ctx);
          const gen = options?.expectedTrashGeneration ?? (ctx.replicaStore ? (await readReplicaDocument(ctx.replicaStore, documentId))?.trashGeneration : null) ?? (await c.documents.get(documentId)).trashGeneration;
          if (!gen) throw new InkadeError("VALIDATION_ERROR", "Hard deleting a remote document requires expectedTrashGeneration");
          const res = await c.documents.delete(documentId, { hard: true, expectedTrashGeneration: gen });
          return { deleted: "deleted" in res ? res.deleted : true, id: documentId };
        }
        return enqueueDelete(ctx, { op: "object.lifecycle", entityType: E.Document, entityId: documentId, transition: T.Delete }, E.Document, documentId);
      },
    },
    tasks: {
      async create(input: WorkspaceCreateTaskInput): Promise<TaskRecord> {
        if (!ctx.engine) { const { id: _i, ...body } = input; return needClient(ctx).tasks.create(body); }
        const id = input.id ?? createClientDeterministicId(ID_PREFIXES.task);
        const now = new Date().toISOString();
        const task = buildOptimisticTaskRecord(id, await wsIdOf(ctx), input, now);
        const { id: _i, ...payload } = input;
        await enqueue(ctx, { op: "object.upsert", entityType: E.Task, entityId: id, payload }, [putRec(E.Task, id, task, task.spaceId, E.Task, id, now, null, task.version)]);
        return task;
      },
      async update(taskId: TaskId, input: UpdateTaskInput): Promise<TaskRecord | null> {
        if (!ctx.engine) return needClient(ctx).tasks.update(taskId, input);
        const prevEnt = ctx.replicaStore ? await ctx.replicaStore.getEntity<TaskRecord>(E.Task, taskId) : null;
        const prev = ctx.replicaStore ? await readReplicaTask(ctx.replicaStore, taskId) : null;
        if (!prev) return null;
        const now = new Date().toISOString();
        const { expectedVersion, ...patch } = input;
        const next = applyOptimisticTaskUpdate(prev, input, now);
        await enqueue(ctx, { op: "object.patch", entityType: E.Task, entityId: taskId, expectedVersion: expectedVersion ?? prev.version, patch }, [putRec(E.Task, taskId, next, next.spaceId, E.Task, taskId, now, prevEnt, next.version)]);
        return next;
      },
      async complete(taskId: TaskId, completed = true): Promise<TaskRecord | null> {
        if (!ctx.engine) return needClient(ctx).tasks.complete(taskId, completed);
        const prevEnt = ctx.replicaStore ? await ctx.replicaStore.getEntity<TaskRecord>(E.Task, taskId) : null;
        const prev = ctx.replicaStore ? await readReplicaTask(ctx.replicaStore, taskId) : null;
        if (!prev) return null;
        const now = new Date().toISOString();
        const next = applyOptimisticTaskUpdate(prev, { completed }, now);
        await enqueue(ctx, { op: "object.patch", entityType: E.Task, entityId: taskId, expectedVersion: prev.version, patch: { completed } }, [putRec(E.Task, taskId, next, next.spaceId, E.Task, taskId, now, prevEnt, next.version)]);
        return next;
      },
      delete: (taskId: TaskId, options?: WorkspaceDeleteOptions) => ctx.engine ? enqueueDelete(ctx, { op: "object.lifecycle", entityType: E.Task, entityId: taskId, transition: T.Delete }, E.Task, taskId) : needClient(ctx).tasks.delete(taskId, options),
    },
    projects: {
      async create(input: WorkspaceCreateProjectInput): Promise<ProjectWithTaskStats> {
        if (!ctx.engine) { const { id: _i, ...body } = input; return { ...(await needClient(ctx).projects.create(body)), taskStats: EMPTY_PROJECT_TASK_STATS }; }
        const id = input.id ?? createClientDeterministicId(ID_PREFIXES.project);
        const now = new Date().toISOString();
        const full = buildOptimisticProjectRecord(id, await wsIdOf(ctx), input, now);
        const { id: _i, ...payload } = input;
        const { taskStats: _s, ...record } = full;
        await enqueue(ctx, { op: "object.upsert", entityType: E.Project, entityId: id, payload }, [putRec(E.Project, id, record, record.spaceId, E.Space, record.spaceId, now, null, record.version)]);
        return full;
      },
      async update(projectId: ProjectId, input: UpdateProjectInput): Promise<ProjectWithTaskStats | null> {
        if (!ctx.engine) return { ...(await needClient(ctx).projects.update(projectId, input)), taskStats: await projectStats(projectId) };
        const prevEnt = ctx.replicaStore ? await ctx.replicaStore.getEntity(E.Project, projectId) : null;
        const prev = ctx.replicaStore ? await readReplicaProjectWithTaskStats(ctx.replicaStore, projectId) : null;
        const { expectedVersion, ...patch } = input;
        if (!prev) {
          if (expectedVersion === undefined) return null;
          await enqueue(ctx, { op: "object.patch", entityType: E.Project, entityId: projectId, expectedVersion, patch });
          return null;
        }
        const now = new Date().toISOString();
        const next = applyOptimisticProjectUpdate(prev, input, now);
        await enqueue(ctx, { op: "object.patch", entityType: E.Project, entityId: projectId, expectedVersion: expectedVersion ?? prev.version, patch }, [putRec(E.Project, projectId, next, next.spaceId, E.Space, next.spaceId, now, prevEnt, next.version)]);
        return { ...next, taskStats: prev.taskStats };
      },
      async archive(projectId: ProjectId, archived = true): Promise<ProjectWithTaskStats | null> {
        if (!ctx.engine) return { ...(await needClient(ctx).projects.archive(projectId)), taskStats: await projectStats(projectId) };
        const prevEnt = ctx.replicaStore ? await ctx.replicaStore.getEntity(E.Project, projectId) : null;
        const prev = ctx.replicaStore ? await readReplicaProjectWithTaskStats(ctx.replicaStore, projectId) : null;
        if (!prev) return null;
        const now = new Date().toISOString();
        const next = applyOptimisticProjectUpdate(prev, { archived }, now);
        await enqueue(ctx, { op: "object.lifecycle", entityType: E.Project, entityId: projectId, transition: T.Archive, transitionParams: { archived } }, [putRec(E.Project, projectId, next, next.spaceId, E.Space, next.spaceId, now, prevEnt, next.version)]);
        return { ...next, taskStats: prev.taskStats };
      },
      delete: (projectId: ProjectId) => ctx.engine ? enqueueDelete(ctx, { op: "object.lifecycle", entityType: E.Project, entityId: projectId, transition: T.Delete }, E.Project, projectId) : needClient(ctx).projects.delete(projectId),
    },
    spaces: {
      async create(input: WorkspaceCreateSpaceInput): Promise<Space> {
        if (!ctx.engine) { const { id: _i, ...body } = input; return needClient(ctx).spaces.create(body); }
        const id = input.id ?? createClientDeterministicId(ID_PREFIXES.space);
        const existing = ctx.replicaStore ? await readReplicaSpaces(ctx.replicaStore, { includeArchived: true }) : [];
        const now = new Date().toISOString();
        const space = buildOptimisticSpaceRecord(id, await wsIdOf(ctx), input, existing.length, now);
        const { id: _i, ...payload } = input;
        await enqueue(ctx, { op: "object.upsert", entityType: E.Space, entityId: id, payload }, [putRec(E.Space, id, space, id, E.Space, id, now)]);
        return space;
      },
      async update(spaceId: SpaceId, input: UpdateSpaceInput): Promise<Space | null> {
        if (!ctx.engine) return needClient(ctx).spaces.update(spaceId, input);
        const prevEnt = ctx.replicaStore ? await ctx.replicaStore.getEntity<Space>(E.Space, spaceId) : null;
        const prev = prevEnt && isPlainRecord(prevEnt.data) ? prevEnt.data : null;
        if (!prev) return null;
        const now = new Date().toISOString();
        const next = applyOptimisticSpaceUpdate(prev, input, now);
        await enqueue(ctx, { op: "object.upsert", entityType: E.Space, entityId: spaceId, payload: input }, [putRec(E.Space, spaceId, next, spaceId, E.Space, spaceId, now, prevEnt)]);
        return next;
      },
      async archive(spaceId: SpaceId, archived = true): Promise<Space | null> {
        if (!ctx.engine) return needClient(ctx).spaces.archive(spaceId);
        const prevEnt = ctx.replicaStore ? await ctx.replicaStore.getEntity<Space>(E.Space, spaceId) : null;
        const prev = prevEnt && isPlainRecord(prevEnt.data) ? prevEnt.data : null;
        if (!prev) return null;
        const now = new Date().toISOString();
        const next: Space = { ...prev, archivedAt: archived ? now : null, updatedAt: now };
        await enqueue(ctx, { op: "object.lifecycle", entityType: E.Space, entityId: spaceId, transition: T.Archive, transitionParams: { archived } }, [putRec(E.Space, spaceId, next, spaceId, E.Space, spaceId, now, prevEnt)]);
        return next;
      },
      async delete(spaceId: SpaceId) {
        if (!ctx.engine) { await needClient(ctx).spaces.archive(spaceId); return { deleted: true, id: spaceId }; }
        return enqueueDelete(ctx, { op: "object.lifecycle", entityType: E.Space, entityId: spaceId, transition: T.Delete }, E.Space, spaceId);
      },
    },
    async batchOutlineNodes(documentId: DocumentId, operations: readonly SyncOutlineBatchOperation[], options?: WorkspaceOutlineBatchOptions) {
      if (!ctx.engine) return needClient(ctx).outlineNodes.batch({ documentId, operations: operations.map((o) => ({ ...o })) });
      const existing = ctx.replicaStore ? await readReplicaOutlineNodes(ctx.replicaStore, documentId) : [];
      const doc = ctx.replicaStore ? await readReplicaDocument(ctx.replicaStore, documentId) : null;
      const now = new Date().toISOString();
      const plan = planHeadlessOutlineBatch(documentId, existing, operations, now);
      await enqueue(ctx, { op: "outline.batch", entityId: documentId, ...(options?.dailyDate ? { dailyDate: options.dailyDate } : {}), ...(doc ? { baseVersion: doc.version } : {}), operations: plan.normalizedOps }, plan.dirtyNodes.map((n) => putRec(E.OutlineNode, n.id, n, doc?.spaceId ?? null, E.Document, documentId, now)), plan.deletedIds.map((entityId) => ({ entityType: E.OutlineNode, entityId })));
      return plan.result;
    },
    async appendDaily(date: string, input: SyncDailyAppendInput) {
      if (!ctx.engine) {
        const c = needClient(ctx);
        const daily = await c.documents.getDaily(date);
        return { document: daily.document, node: await c.outlineNodes.create({ documentId: daily.document.id, ...input }), created: daily.created };
      }
      const now = new Date().toISOString();
      const existing = ctx.replicaStore ? await readReplicaDailyOutline(ctx.replicaStore, date) : null;
      const created = existing === null;
      const docId = existing?.document.id ?? asDocumentId(createClientDeterministicId(ID_PREFIXES.document));
      const doc = existing?.document ?? buildOptimisticDocumentRecord(docId, await wsIdOf(ctx), { spaceId: await dailySpaceOf(ctx), kind: DOCUMENT_KINDS.byKey.Outline, title: date, dailyDate: date, slug: date }, now);
      const nodeId = createClientDeterministicId(ID_PREFIXES.outlineNode);
      const parentNodeId = input.parentNodeId ?? null;
      const orderKey = computeNextSiblingOrderKey(new Map((existing?.nodes ?? []).map((n) => [n.id, n])), parentNodeId, null, null, input.orderKey);
      const node = buildOptimisticDailyNode(nodeId, doc.id, parentNodeId, orderKey, input, now);
      const puts: StoredSyncEntity[] = [];
      if (created) puts.push(putRec(E.Document, doc.id, doc, doc.spaceId, E.Document, doc.id, now, null, doc.version));
      puts.push(putRec(E.OutlineNode, node.id, node, doc.spaceId, E.Document, doc.id, now));
      const entityKey = created ? `daily:${date}` : doc.id;
      await enqueue(ctx, { op: "daily.append", entityId: entityKey, date, nodeId, input }, puts);
      return { document: doc, node, created };
    },
    savedViews: {
      async create(input: CreateSavedViewInput): Promise<SavedView> {
        if (!ctx.engine) return needClient(ctx).savedViews.create(input);
        const id = createClientDeterministicId(ID_PREFIXES.savedView);
        const now = new Date().toISOString();
        const view = buildOptimisticSavedViewRecord(id, await wsIdOf(ctx), input, now);
        await enqueue(ctx, { op: "object.upsert", entityType: E.SavedView, entityId: id, payload: input }, [putRec(E.SavedView, id, view, null, E.SavedView, id, now)]);
        return view;
      },
      async update(viewId: SavedViewId, input: UpdateSavedViewInput): Promise<SavedView | null> {
        if (!ctx.engine) return needClient(ctx).savedViews.update(viewId, input);
        const prevEnt = ctx.replicaStore ? await ctx.replicaStore.getEntity<SavedView>(E.SavedView, viewId) : null;
        const prev = prevEnt && isPlainRecord(prevEnt.data) ? prevEnt.data : null;
        if (!prev) return null;
        const now = new Date().toISOString();
        const next = applyOptimisticSavedViewUpdate(prev, input, now);
        await enqueue(ctx, { op: "object.upsert", entityType: E.SavedView, entityId: viewId, payload: input }, [putRec(E.SavedView, viewId, next, null, E.SavedView, viewId, now, prevEnt)]);
        return next;
      },
      async delete(viewId: SavedViewId) {
        if (!ctx.engine) { await needClient(ctx).savedViews.delete(viewId); return { deleted: true, id: viewId }; }
        return enqueueDelete(ctx, { op: "object.lifecycle", entityType: E.SavedView, entityId: viewId, transition: T.Delete }, E.SavedView, viewId);
      },
    },
    async setEntityTags(entityType: OpenEntityType, entityId: string, tags: readonly string[]): Promise<void> {
      const cleaned = deduplicateTags(tags.map((t) => stripTagPrefix(t).trim().toLowerCase()).filter(Boolean));
      if (!ctx.engine) { await needClient(ctx).entityTags.replace(entityType, entityId, cleaned); return; }
      const prevEnt = ctx.replicaStore ? await ctx.replicaStore.getEntity<Record<string, unknown>>(entityType, entityId) : null;
      const existingTags = ctx.replicaStore ? await readReplicaEntityTags(ctx.replicaStore, { entityType, entityId }) : [];
      const workspaceId = await wsIdOf(ctx);
      const now = new Date().toISOString();
      const byKey = new Map<string, EntityTagRecord>(existingTags.map((t) => [normalizeTagKey(t.tagKey), t]));
      const nextSet = new Set(cleaned.map(normalizeTagKey));
      const spaceId = prevEnt?.spaceId ?? (await findDefaultSpaceId(ctx));
      const ops: SyncMutationOp[] = [];
      const puts: StoredSyncEntity[] = [];
      const deletes: { readonly entityType: OpenEntityType; readonly entityId: string }[] = [];
      for (const tagKey of cleaned) {
        if (byKey.has(normalizeTagKey(tagKey))) continue;
        const tagId = createClientDeterministicId(ID_PREFIXES.entityTag);
        ops.push({ op: "relation.mutate", relation: "entity_tag", action: "attach", entityId: tagId, ...(spaceId ? { spaceId } : {}), targetType: entityType, targetId: entityId, tagKey });
        if (spaceId) puts.push(putRec(E.EntityTag, tagId, { id: tagId, workspaceId, spaceId, entityType, entityId, tagKey, createdAt: now, deletedAt: null } satisfies EntityTagRecord, spaceId, entityType, entityId, now));
      }
      for (const [k, entry] of byKey) {
        if (nextSet.has(k)) continue;
        ops.push({ op: "relation.mutate", relation: "entity_tag", action: "detach", entityId: entry.id, targetType: entityType, targetId: entityId, tagKey: entry.tagKey });
        deletes.push({ entityType: E.EntityTag, entityId: entry.id });
      }
      if (prevEnt && isPlainRecord(prevEnt.data)) puts.push(putRec(entityType, entityId, { ...prevEnt.data, tags: cleaned, updatedAt: now }, prevEnt.spaceId, prevEnt.scopeRootType, prevEnt.scopeRootId, now, prevEnt, prevEnt.version));
      await enqueueOps(ctx, ops, puts, deletes);
    },
  };
}
