import {
  buildEmbeddingModelKey,
  DEFAULT_LOCAL_EMBEDDING_DIMENSIONS,
  DOCUMENT_KINDS,
  EMBEDDING_PROVIDER_DEFAULTS,
  EMBEDDING_PROVIDER_PRESETS,
  isSystemInternalDocument,
  type DocumentRecord,
  type EntityRef,
  type ProjectRecord,
  type ReindexSearchResult,
  type SearchIndexStatus,
  type TaskRecord,
  type WorkspaceId,
  CONTENT_TRUST_TIERS,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import { assertAdminPrincipal, getAllWorkspaceSpaces } from "../scope-guard.ts";
import type {
  EmbeddingProvider,
  ReindexProgressState,
  SemanticSearchKernel,
} from "./types.ts";

export async function getWorkspaceSearchIndexStatus(params: {
  readonly kernel: SemanticSearchKernel;
  readonly workspaceId: WorkspaceId;
  readonly embedder: EmbeddingProvider;
  readonly pendingJobsCount: number;
  readonly progress: ReindexProgressState | undefined;
}): Promise<SearchIndexStatus> {
  const { kernel, workspaceId, embedder, pendingJobsCount, progress } = params;
  const modelKey = buildEmbeddingModelKey(embedder.providerName, embedder.model);
  const stats = await kernel.searchRag.getEmbeddingIndexStats(workspaceId, modelKey);
  const allDocs = await kernel.proseTree.listDocumentSummaries(workspaceId, {
    includeTrashed: false,
    includeSystem: false,
    limit: null,
  });

  const extraProjects = kernel.work
    ? (await kernel.work.listProjects(workspaceId, { includeArchived: false })).length
    : 0;
  const extraTasks = kernel.work
    ? (await kernel.work.listTasks(workspaceId, { limit: 1 })).total
    : 0;

  const fallbackDim =
    embedder.providerName === EMBEDDING_PROVIDER_PRESETS.byKey.Local
      ? DEFAULT_LOCAL_EMBEDDING_DIMENSIONS
      : (EMBEDDING_PROVIDER_DEFAULTS[embedder.providerName]?.dimensions ??
          DEFAULT_LOCAL_EMBEDDING_DIMENSIONS);

  return {
    provider: embedder.providerName,
    model: embedder.model,
    modelKey,
    dimensions: stats.dimensions ?? fallbackDim,
    totalEntities: allDocs.length + extraProjects + extraTasks,
    indexedEntities: stats.indexedEntities,
    totalChunks: stats.totalChunks,
    indexedChunks: stats.indexedChunks,
    pendingJobs: pendingJobsCount,
    lastIndexedAt: stats.lastIndexedAt,
    reindexing: {
      ...(progress ?? {
        active: false,
        processedEntities: 0,
        totalEntities: 0,
        processedChunks: 0,
      }),
    },
  };
}

async function listAllTasksForReindex(
  kernel: SemanticSearchKernel,
  workspaceId: WorkspaceId,
): Promise<TaskRecord[]> {
  if (!kernel.work) return [];
  const all: TaskRecord[] = [];
  let cursor: string | undefined;
  for (;;) {
    const page = await kernel.work.listTasks(workspaceId, {
      limit: 500,
      includeCompleted: true,
      ...(cursor ? { cursor } : {}),
    });
    all.push(...page.tasks);
    if (!page.nextCursor || page.tasks.length === 0) break;
    cursor = page.nextCursor;
  }
  return all;
}

async function rebuildDocumentFtsSync(
  kernel: SemanticSearchKernel,
  doc: DocumentRecord,
): Promise<void> {
  if (doc.kind === DOCUMENT_KINDS.byKey.Outline) {
    const nodes = await kernel.proseTree.listOutlineNodes(doc.id);
    const activeNodes = nodes.filter((node) => node.deletedAt === null);
    const outlineBody = activeNodes
      .map((node) => [node.contentText, node.noteText].filter(Boolean).join(" "))
      .filter(Boolean)
      .join("\n");
    await kernel.searchRag.upsertSearchIndexAndFts({
      entityKey: `doc:${doc.id}`,
      workspaceId: doc.workspaceId,
      entityType: CORE_ENTITY_TYPES.byKey.Document,
      entitySubtype: doc.kind,
      entityId: doc.id,
      scopeRootId: doc.id,
      spaceId: doc.spaceId,
      trustTier: doc.trustTier,
      trashedAt: doc.trashedAt,
      updatedAt: doc.updatedAt,
      title: doc.title,
      body: outlineBody || doc.contentText,
    });
    for (const node of activeNodes) {
      await kernel.searchRag.upsertSearchIndexAndFts({
        entityKey: `nod:${node.id}`,
        workspaceId: doc.workspaceId,
        entityType: CORE_ENTITY_TYPES.byKey.OutlineNode,
        entitySubtype: doc.kind,
        entityId: node.id,
        scopeRootId: doc.id,
        spaceId: doc.spaceId,
        trustTier: doc.trustTier,
        trashedAt: null,
        updatedAt: doc.updatedAt,
        title: doc.title,
        body: [node.contentText, node.noteText].filter(Boolean).join(" "),
      });
    }
    return;
  }
  await kernel.searchRag.upsertSearchIndexAndFts({
    entityKey: `doc:${doc.id}`,
    workspaceId: doc.workspaceId,
    entityType: CORE_ENTITY_TYPES.byKey.Document,
    entitySubtype: doc.kind,
    entityId: doc.id,
    scopeRootId: doc.id,
    spaceId: doc.spaceId,
    trustTier: doc.trustTier,
    trashedAt: doc.trashedAt,
    updatedAt: doc.updatedAt,
    title: doc.title,
    body: doc.contentText,
  });
}

async function rebuildProjectFtsSync(
  kernel: SemanticSearchKernel,
  workspaceId: WorkspaceId,
  project: ProjectRecord,
): Promise<void> {
  await kernel.searchRag.upsertSearchIndexAndFts({
    entityKey: `prj:${project.id}`,
    workspaceId,
    entityType: CORE_ENTITY_TYPES.byKey.Project,
    entitySubtype: project.status,
    entityId: project.id,
    scopeRootId: project.id,
    projectId: project.id,
    spaceId: project.spaceId,
    trustTier: CONTENT_TRUST_TIERS.byKey.OwnerAuthored,
    trashedAt: project.archivedAt,
    updatedAt: project.updatedAt,
    title: `${project.keyPrefix} ${project.name}`,
    body: project.summary,
  });
}

async function rebuildTaskFtsSync(
  kernel: SemanticSearchKernel,
  workspaceId: WorkspaceId,
  task: TaskRecord,
): Promise<void> {
  const body = [task.taskKey ?? "", task.descriptionText, ...task.tags].filter(Boolean).join("\n");
  await kernel.searchRag.upsertSearchIndexAndFts({
    entityKey: `tsk:${task.id}`,
    workspaceId,
    entityType: CORE_ENTITY_TYPES.byKey.Task,
    entitySubtype: task.sourceKind,
    entityId: task.id,
    scopeRootId: task.id,
    projectId: task.projectId,
    spaceId: task.spaceId,
    trustTier: task.trustTier,
    trashedAt: task.trashedAt,
    updatedAt: task.updatedAt,
    title: task.title,
    body,
  });
}

export async function reindexWorkspaceEntities(params: {
  readonly kernel: SemanticSearchKernel;
  readonly principal: Principal;
  readonly embedder: EmbeddingProvider;
  readonly reindexProgress: Map<WorkspaceId, ReindexProgressState>;
  readonly indexDoc: (
    doc: DocumentRecord,
  ) => Promise<{ readonly skipped: boolean; readonly chunksCount: number }>;
  readonly indexEntity: (
    workspaceId: WorkspaceId,
    target: EntityRef,
  ) => Promise<{ readonly skipped: boolean; readonly chunksCount: number }>;
}): Promise<ReindexSearchResult> {
  const { kernel, principal, embedder, reindexProgress, indexDoc, indexEntity } = params;
  const allSpaces = await getAllWorkspaceSpaces(kernel.workspaceAuth, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);

  const docs = await kernel.proseTree.listDocumentSummaries(principal.workspaceId, {
    includeTrashed: false,
    includeSystem: false,
    limit: null,
  });
  const visibleDocs = docs.filter((d) => !isSystemInternalDocument(d));
  const projects = kernel.work
    ? await kernel.work.listProjects(principal.workspaceId, { includeArchived: false })
    : [];
  const tasks = await listAllTasksForReindex(kernel, principal.workspaceId);

  const progress: ReindexProgressState = {
    active: true,
    processedEntities: 0,
    totalEntities: visibleDocs.length + projects.length + tasks.length,
    processedChunks: 0,
  };
  reindexProgress.set(principal.workspaceId, progress);

  let indexedCount = 0;
  let skippedCount = 0;
  try {
    for (const docSummary of visibleDocs) {
      const doc = await kernel.proseTree.getDocumentById(principal.workspaceId, docSummary.id);
      if (!doc) continue;
      await rebuildDocumentFtsSync(kernel, doc);
      const res = await indexDoc(doc);
      if (res.skipped) skippedCount++;
      else indexedCount++;
      progress.processedEntities += 1;
      progress.processedChunks += res.chunksCount;
    }

    for (const project of projects) {
      await rebuildProjectFtsSync(kernel, principal.workspaceId, project);
      const res = await indexEntity(principal.workspaceId, {
        entityType: CORE_ENTITY_TYPES.byKey.Project,
        entityId: project.id,
      });
      if (res.skipped) skippedCount++;
      else indexedCount++;
      progress.processedEntities += 1;
      progress.processedChunks += res.chunksCount;
    }

    for (const task of tasks) {
      await rebuildTaskFtsSync(kernel, principal.workspaceId, task);
      const res = await indexEntity(principal.workspaceId, {
        entityType: CORE_ENTITY_TYPES.byKey.Task,
        entityId: task.id,
      });
      if (res.skipped) skippedCount++;
      else indexedCount++;
      progress.processedEntities += 1;
      progress.processedChunks += res.chunksCount;
    }

    return {
      indexedCount,
      skippedCount,
      provider: embedder.providerName,
      model: embedder.model,
    };
  } finally {
    progress.active = false;
  }
}
