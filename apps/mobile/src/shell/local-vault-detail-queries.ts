import {
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type EntityLinkRecord,
  type OutlineNode,
  type ProjectId,
  type ProjectWithTaskStats,
  type Space,
  type TaskId,
  type TaskRecord,
} from "@inkade/core";
import type { LocalReplicaStore } from "@inkade/sync-engine";
import { useCallback } from "react";
import type { LocalVaultSession } from "../api/local-vault-session.ts";
import {
  normalizeLocalVaultDocument,
  normalizeLocalVaultLink,
  normalizeLocalVaultOutlineNode,
  normalizeLocalVaultProject,
  normalizeLocalVaultTask,
  readLocalVaultDocuments,
  readLocalVaultProjects,
  readLocalVaultSpaces,
  readLocalVaultTasks,
  useLocalVaultReplicaValue,
} from "./local-vault-queries.ts";

export interface LocalVaultDocumentDetailData {
  readonly document: DocumentRecord | null;
  readonly outlineNodes: readonly OutlineNode[];
  readonly spaces: readonly Space[];
  readonly workspaceDocs: readonly DocumentSummary[];
}

const EMPTY_DOCUMENT_DETAIL: LocalVaultDocumentDetailData = {
  document: null,
  outlineNodes: [],
  spaces: [],
  workspaceDocs: [],
};

async function readLocalVaultDocumentDetail(
  replicaStore: LocalReplicaStore,
  documentId: DocumentId | undefined,
): Promise<LocalVaultDocumentDetailData> {
  if (!documentId) return EMPTY_DOCUMENT_DETAIL;
  const entity = await replicaStore.getEntity(CORE_ENTITY_TYPES.byKey.Document, documentId);
  const document = entity
    ? normalizeLocalVaultDocument(
        entity.data,
        typeof entity.version === "number" ? entity.version : 1,
      )
    : null;
  if (!document) {
    return EMPTY_DOCUMENT_DETAIL;
  }
  const [spaces, workspaceDocs, nodeEntities] = await Promise.all([
    readLocalVaultSpaces(replicaStore, { includeArchived: false }),
    readLocalVaultDocuments(replicaStore, { trashedOnly: false }),
    document.kind === DOCUMENT_KINDS.byKey.Outline
      ? replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.OutlineNode, {
          scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
          scopeRootId: document.id,
        })
      : Promise.resolve([]),
  ]);
  const outlineNodes: OutlineNode[] = [];
  for (const nodeEntity of nodeEntities) {
    const node = normalizeLocalVaultOutlineNode(nodeEntity.data);
    if (node && !node.deletedAt) outlineNodes.push(node);
  }
  outlineNodes.sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id));
  return { document, outlineNodes, spaces, workspaceDocs };
}

export function useLocalVaultDocumentDetail(
  session: LocalVaultSession | null,
  enabled: boolean,
  documentId: DocumentId | undefined,
) {
  const reader = useCallback(
    (replica: LocalReplicaStore) => readLocalVaultDocumentDetail(replica, documentId),
    [documentId],
  );
  const keySuffix = documentId !== undefined ? documentId : "";
  return useLocalVaultReplicaValue(
    session,
    enabled && Boolean(documentId),
    reader,
    EMPTY_DOCUMENT_DETAIL,
    `doc-detail:${keySuffix}`,
  );
}

export interface LocalVaultTaskDetailData {
  readonly task: TaskRecord | null;
  readonly subtasks: readonly TaskRecord[];
  readonly spaces: readonly Space[];
  readonly projects: readonly ProjectWithTaskStats[];
  readonly sourceLinks: readonly EntityLinkRecord[];
}

const EMPTY_TASK_DETAIL: LocalVaultTaskDetailData = {
  task: null,
  subtasks: [],
  spaces: [],
  projects: [],
  sourceLinks: [],
};

async function readLocalVaultTaskDetail(
  replicaStore: LocalReplicaStore,
  taskId: TaskId | undefined,
): Promise<LocalVaultTaskDetailData> {
  if (!taskId) return EMPTY_TASK_DETAIL;
  const entity = await replicaStore.getEntity(CORE_ENTITY_TYPES.byKey.Task, taskId);
  const task = entity
    ? normalizeLocalVaultTask(entity.data, typeof entity.version === "number" ? entity.version : 1)
    : null;
  if (!task) return EMPTY_TASK_DETAIL;
  const [allTasks, spaces, projects, linkEntities] = await Promise.all([
    readLocalVaultTasks(replicaStore, { includeCompleted: true }),
    readLocalVaultSpaces(replicaStore, { includeArchived: false }),
    readLocalVaultProjects(replicaStore, { spaceId: task.spaceId }),
    replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.EntityLink, {
      scopeRootType: CORE_ENTITY_TYPES.byKey.Task,
      scopeRootId: task.id,
    }),
  ]);
  const subtasks = allTasks.filter((t) => t.parentTaskId === task.id);
  const sourceLinks: EntityLinkRecord[] = [];
  for (const linkEntity of linkEntities) {
    const link = normalizeLocalVaultLink(linkEntity.data);
    if (
      link &&
      link.srcType === CORE_ENTITY_TYPES.byKey.Task &&
      link.srcId === task.id &&
      link.dstType === CORE_ENTITY_TYPES.byKey.Document
    ) {
      sourceLinks.push(link);
    }
  }
  return { task, subtasks, spaces, projects, sourceLinks };
}

export function useLocalVaultTaskDetail(
  session: LocalVaultSession | null,
  enabled: boolean,
  taskId: TaskId | undefined,
) {
  const reader = useCallback(
    (replica: LocalReplicaStore) => readLocalVaultTaskDetail(replica, taskId),
    [taskId],
  );
  const keySuffix = taskId !== undefined ? taskId : "";
  return useLocalVaultReplicaValue(
    session,
    enabled && Boolean(taskId),
    reader,
    EMPTY_TASK_DETAIL,
    `task-detail:${keySuffix}`,
  );
}

export interface LocalVaultProjectDetailData {
  readonly project: ProjectWithTaskStats | null;
  readonly tasks: readonly TaskRecord[];
  readonly docs: readonly DocumentSummary[];
  readonly spaces: readonly Space[];
}

const EMPTY_PROJECT_DETAIL: LocalVaultProjectDetailData = {
  project: null,
  tasks: [],
  docs: [],
  spaces: [],
};

async function readLocalVaultProjectDetail(
  replicaStore: LocalReplicaStore,
  projectId: ProjectId | undefined,
): Promise<LocalVaultProjectDetailData> {
  if (!projectId) return EMPTY_PROJECT_DETAIL;
  const entity = await replicaStore.getEntity(CORE_ENTITY_TYPES.byKey.Project, projectId);
  if (!entity) return EMPTY_PROJECT_DETAIL;
  const preliminaryProject = normalizeLocalVaultProject(entity.data);
  if (!preliminaryProject) return EMPTY_PROJECT_DETAIL;
  const [projectTasks, spaces, docs] = await Promise.all([
    readLocalVaultTasks(replicaStore, {
      spaceId: preliminaryProject.spaceId,
      projectId,
      includeCompleted: true,
    }),
    readLocalVaultSpaces(replicaStore, { includeArchived: false }),
    readLocalVaultDocuments(replicaStore, {
      spaceId: preliminaryProject.spaceId,
      kind: DOCUMENT_KINDS.byKey.Article,
      trashedOnly: false,
    }),
  ]);
  const completedCount = projectTasks.filter((t) => t.completedAt !== null).length;
  const project = normalizeLocalVaultProject(entity.data, {
    total: projectTasks.length,
    completed: completedCount,
  });
  return { project, tasks: projectTasks, docs, spaces };
}

export function useLocalVaultProjectDetail(
  session: LocalVaultSession | null,
  enabled: boolean,
  projectId: ProjectId | undefined,
) {
  const reader = useCallback(
    (replica: LocalReplicaStore) => readLocalVaultProjectDetail(replica, projectId),
    [projectId],
  );
  const keySuffix = projectId !== undefined ? projectId : "";
  return useLocalVaultReplicaValue(
    session,
    enabled && Boolean(projectId),
    reader,
    EMPTY_PROJECT_DETAIL,
    `project-detail:${keySuffix}`,
  );
}
