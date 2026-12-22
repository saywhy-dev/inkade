import {
  asLinkId,
  asSpaceId,
  asWorkspaceId,
  CORE_ENTITY_TYPES,
  DOCUMENT_KINDS,
  ENTITY_LINK_REANCHOR_STATUSES,
  ENTITY_LINK_RELATION_KINDS,
  isPlainRecord,
  type DocumentId,
  type DocumentRecord,
  type DocumentSummary,
  type EntityLinkRecord,
  type EntityLinkRelationKind,
  type OpenEntityType,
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
  normalizeLocalVaultOutlineNode,
  normalizeLocalVaultProject,
  normalizeLocalVaultTask,
  readLocalVaultDocuments,
  readLocalVaultProjects,
  readLocalVaultSpaces,
  readLocalVaultTasks,
  useLocalVaultReplicaValue,
} from "./local-vault-queries.ts";

const VALID_RELATION_KINDS: ReadonlySet<string> = new Set(ENTITY_LINK_RELATION_KINDS.values);

function normalizeLocalVaultLink(raw: unknown): EntityLinkRecord | null {
  if (!isPlainRecord(raw)) return null;
  const id = typeof raw["id"] === "string" ? raw["id"] : null;
  const srcType = typeof raw["srcType"] === "string" ? raw["srcType"] : null;
  const srcId = typeof raw["srcId"] === "string" ? raw["srcId"] : null;
  const dstType = typeof raw["dstType"] === "string" ? raw["dstType"] : null;
  if (!id || !srcType || !srcId || !dstType) return null;
  const now = typeof raw["updatedAt"] === "string" ? raw["updatedAt"] : new Date(0).toISOString();
  const srcSpaceRaw = typeof raw["srcSpaceId"] === "string" ? raw["srcSpaceId"] : "spc_local_inbox";
  const dstSpaceRaw = typeof raw["dstSpaceId"] === "string" ? raw["dstSpaceId"] : null;
  const rawKind = typeof raw["relationKind"] === "string" ? raw["relationKind"] : "";
  const relationKind: EntityLinkRelationKind = VALID_RELATION_KINDS.has(rawKind)
    ? (rawKind as EntityLinkRelationKind)
    : ENTITY_LINK_RELATION_KINDS.byKey.RelatesTo;
  return {
    id: asLinkId(id),
    workspaceId: asWorkspaceId(
      typeof raw["workspaceId"] === "string" ? raw["workspaceId"] : "ws_local_vault",
    ),
    srcType: srcType as OpenEntityType,
    srcId,
    srcSpaceId: asSpaceId(srcSpaceRaw),
    dstType: dstType as OpenEntityType,
    dstId: typeof raw["dstId"] === "string" ? raw["dstId"] : null,
    dstSpaceId: dstSpaceRaw ? asSpaceId(dstSpaceRaw) : null,
    dstUnresolvedKey:
      typeof raw["dstUnresolvedKey"] === "string" ? raw["dstUnresolvedKey"] : null,
    relationKind,
    anchor: null,
    reanchorStatus: ENTITY_LINK_REANCHOR_STATUSES.byKey.Anchored,
    version: typeof raw["version"] === "number" ? Math.max(1, raw["version"]) : 1,
    createdAt: typeof raw["createdAt"] === "string" ? raw["createdAt"] : now,
    updatedAt: now,
  };
}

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
  const [entity, spaces, workspaceDocs] = await Promise.all([
    replicaStore.getEntity(CORE_ENTITY_TYPES.byKey.Document, documentId),
    readLocalVaultSpaces(replicaStore, { includeArchived: false }),
    readLocalVaultDocuments(replicaStore, { trashedOnly: false }),
  ]);
  const document = entity
    ? normalizeLocalVaultDocument(
        entity.data,
        typeof entity.version === "number" ? entity.version : 1,
      )
    : null;
  if (!document) {
    return { document: null, outlineNodes: [], spaces, workspaceDocs };
  }
  const outlineNodes: OutlineNode[] = [];
  if (document.kind === DOCUMENT_KINDS.byKey.Outline) {
    const nodeEntities = await replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.OutlineNode, {
      scopeRootType: CORE_ENTITY_TYPES.byKey.Document,
      scopeRootId: document.id,
    });
    for (const nodeEntity of nodeEntities) {
      const node = normalizeLocalVaultOutlineNode(nodeEntity.data);
      if (node && !node.deletedAt) outlineNodes.push(node);
    }
    outlineNodes.sort((a, b) => a.orderKey.localeCompare(b.orderKey) || a.id.localeCompare(b.id));
  }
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
  const [entity, allTasks, spaces, projects, linkEntities] = await Promise.all([
    replicaStore.getEntity(CORE_ENTITY_TYPES.byKey.Task, taskId),
    readLocalVaultTasks(replicaStore, { includeCompleted: true }),
    readLocalVaultSpaces(replicaStore, { includeArchived: false }),
    readLocalVaultProjects(replicaStore),
    replicaStore.listEntities(CORE_ENTITY_TYPES.byKey.EntityLink),
  ]);
  const task = entity
    ? normalizeLocalVaultTask(entity.data, typeof entity.version === "number" ? entity.version : 1)
    : null;
  const subtasks = task ? allTasks.filter((t) => t.parentTaskId === task.id) : [];
  const sourceLinks: EntityLinkRecord[] = [];
  if (task) {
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
  const [entity, allTasks, spaces] = await Promise.all([
    replicaStore.getEntity(CORE_ENTITY_TYPES.byKey.Project, projectId),
    readLocalVaultTasks(replicaStore, { includeCompleted: true }),
    readLocalVaultSpaces(replicaStore, { includeArchived: false }),
  ]);
  const projectTasks = allTasks.filter((t) => t.projectId === projectId);
  const completedCount = projectTasks.filter((t) => t.completedAt !== null).length;
  const project = entity
    ? normalizeLocalVaultProject(entity.data, {
        total: projectTasks.length,
        completed: completedCount,
      })
    : null;
  const docs = project
    ? await readLocalVaultDocuments(replicaStore, {
        spaceId: project.spaceId,
        kind: DOCUMENT_KINDS.byKey.Article,
        trashedOnly: false,
      })
    : [];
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
