import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  evaluateScopeAccess,
  InkadeError,
  type ContentTrustTier,
  type DocumentRecord,
  type EntityRef,
  type EntityType,
  type InkadeEntityChangeAction,
  type InkadeEntityKind,
  type ProjectRecord,
  type ScopeAction,
  type Space,
  type SpaceId,
  type TaskRecord,
  type WorkspaceId,
} from "@inkade/core";
import type {
  DocumentRepo,
  EntityTagRepo,
  OutlineRepo,
  ProjectRepo,
  SpaceRepo,
  TaskRepo,
} from "@inkade/db";
import {
  publishDocumentEntityChanged,
  publishEntityChanged,
  type EntityChangeActor,
} from "../../realtime/entity-events.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
} from "../scope-guard.ts";

export interface PolymorphicTargetRepos {
  readonly spaceRepo: SpaceRepo;
  readonly documentRepo: DocumentRepo;
  readonly taskRepo?: TaskRepo | undefined;
  readonly projectRepo?: ProjectRepo | undefined;
  readonly outlineRepo?: OutlineRepo | undefined;
  readonly entityTagRepo?: EntityTagRepo | undefined;
}

export interface LoadedEntityTarget {
  readonly target: EntityRef;
  readonly spaceId: SpaceId;
  readonly scopeEntityType: EntityType;
  readonly entitySubtype?: string | undefined;
  readonly tags: readonly string[];
  readonly trustTier?: ContentTrustTier | undefined;
  readonly title: string;
  readonly trashed: boolean;
  readonly document?: DocumentRecord | undefined;
  readonly task?: TaskRecord | undefined;
  readonly project?: ProjectRecord | undefined;
}

export function formatEntityRefKey(target: EntityRef): string {
  return `${target.entityType}:${target.entityId}`;
}

async function loadDocumentTarget(
  documentRepo: DocumentRepo,
  workspaceId: WorkspaceId,
  entityId: string,
): Promise<LoadedEntityTarget | null> {
  const doc = await documentRepo.getDocumentById(workspaceId, asDocumentId(entityId));
  if (!doc) return null;
  return {
    target: { entityType: "document", entityId: doc.id },
    spaceId: doc.spaceId,
    scopeEntityType: "document",
    entitySubtype: doc.kind,
    tags: doc.tags,
    trustTier: doc.trustTier,
    title: doc.title,
    trashed: doc.trashedAt !== null,
    document: doc,
  };
}

async function loadOutlineNodeTarget(
  repos: PolymorphicTargetRepos,
  workspaceId: WorkspaceId,
  entityId: string,
): Promise<LoadedEntityTarget | null> {
  if (!repos.outlineRepo) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Outline repository is required for outline_node targets",
    );
  }
  const nodeId = asOutlineNodeId(entityId);
  const docId = await repos.outlineRepo.findDocumentIdByNodeId(workspaceId, nodeId);
  if (!docId) return null;
  const [node, doc] = await Promise.all([
    repos.outlineRepo.getOutlineNodeById(docId, nodeId),
    repos.documentRepo.getDocumentById(workspaceId, docId),
  ]);
  if (!node || !doc) return null;
  return {
    target: { entityType: "outline_node", entityId: node.id },
    spaceId: doc.spaceId,
    scopeEntityType: "document",
    entitySubtype: doc.kind,
    tags: doc.tags,
    trustTier: doc.trustTier,
    title: node.contentText || doc.title,
    trashed: node.deletedAt !== null || doc.trashedAt !== null,
    document: doc,
  };
}

async function loadTaskTarget(
  repos: PolymorphicTargetRepos,
  workspaceId: WorkspaceId,
  entityId: string,
): Promise<LoadedEntityTarget | null> {
  if (!repos.taskRepo) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Task repository is required for task targets",
    );
  }
  const task = await repos.taskRepo.getTaskById(workspaceId, asTaskId(entityId));
  if (!task) return null;
  return {
    target: { entityType: "task", entityId: task.id },
    spaceId: task.spaceId,
    scopeEntityType: "task",
    tags: task.tags,
    trustTier: task.trustTier,
    title: task.title,
    trashed: task.trashedAt !== null,
    task,
  };
}

async function loadProjectTarget(
  repos: PolymorphicTargetRepos,
  workspaceId: WorkspaceId,
  entityId: string,
): Promise<LoadedEntityTarget | null> {
  if (!repos.projectRepo) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Project repository is required for project targets",
    );
  }
  const project = await repos.projectRepo.getProjectById(workspaceId, asProjectId(entityId));
  if (!project) return null;
  const tags = repos.entityTagRepo
    ? await repos.entityTagRepo.listTagsForEntity(workspaceId, "project", project.id)
    : [];
  return {
    target: { entityType: "project", entityId: project.id },
    spaceId: project.spaceId,
    scopeEntityType: "project",
    tags,
    title: project.name,
    trashed: false,
    project,
  };
}

export async function loadEntityTargetRecord(
  repos: PolymorphicTargetRepos,
  workspaceId: WorkspaceId,
  target: EntityRef,
): Promise<LoadedEntityTarget | null> {
  switch (target.entityType) {
    case "document":
      return loadDocumentTarget(repos.documentRepo, workspaceId, target.entityId);
    case "outline_node":
      return loadOutlineNodeTarget(repos, workspaceId, target.entityId);
    case "task":
      return loadTaskTarget(repos, workspaceId, target.entityId);
    case "project":
      return loadProjectTarget(repos, workspaceId, target.entityId);
    default:
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Entity type "${target.entityType}" is not supported for thread/wake operations`,
      );
  }
}

export function toLoadedScopeTarget(loaded: LoadedEntityTarget) {
  return {
    entityType: loaded.scopeEntityType,
    ...(loaded.entitySubtype?.startsWith("custom:") ? { entitySubtype: loaded.entitySubtype } : {}),
    spaceId: loaded.spaceId,
    tags: loaded.tags,
    ...(loaded.trustTier !== undefined ? { trustTier: loaded.trustTier } : {}),
  };
}

export async function authorizeTargetEntity(
  repos: PolymorphicTargetRepos,
  principal: Principal,
  target: EntityRef,
  action: ScopeAction,
  options: {
    readonly allSpaces?: readonly Space[] | undefined;
    readonly allowTrashed?: boolean | undefined;
    readonly hideUnseen?: boolean | undefined;
  } = {},
): Promise<{
  readonly loaded: LoadedEntityTarget;
  readonly allSpaces: readonly Space[];
}> {
  const [loaded, allSpaces] = await Promise.all([
    loadEntityTargetRecord(repos, principal.workspaceId, target),
    options.allSpaces
      ? Promise.resolve(options.allSpaces)
      : getAllWorkspaceSpaces(repos.spaceRepo, principal.workspaceId),
  ]);

  if (!loaded || (!options.allowTrashed && loaded.trashed)) {
    throw new InkadeError(
      "NOT_FOUND",
      `Target ${target.entityType} "${target.entityId}" not found`,
    );
  }

  const scopeTarget = toLoadedScopeTarget(loaded);
  if (!hasScopeAccess(principal.scope, "read", scopeTarget, allSpaces)) {
    throw new InkadeError(
      "NOT_FOUND",
      `Target ${target.entityType} "${target.entityId}" not found`,
    );
  }
  assertScope(principal.scope, action, scopeTarget, allSpaces, {
    hideUnseen: options.hideUnseen,
  });
  return { loaded, allSpaces };
}

export async function batchLoadEntityTargets(
  repos: PolymorphicTargetRepos,
  workspaceId: WorkspaceId,
  targets: readonly EntityRef[],
): Promise<Map<string, LoadedEntityTarget>> {
  const uniqueByKey = new Map<string, EntityRef>();
  for (const target of targets) {
    const key = formatEntityRefKey(target);
    if (!uniqueByKey.has(key)) {
      uniqueByKey.set(key, target);
    }
  }

  const uniqueTargets = [...uniqueByKey.values()];
  const map = new Map<string, LoadedEntityTarget>();
  for (let i = 0; i < uniqueTargets.length; i += 50) {
    const chunk = uniqueTargets.slice(i, i + 50);
    const results = await Promise.all(
      chunk.map(async (target) => {
        if (
          (target.entityType === "task" && !repos.taskRepo) ||
          (target.entityType === "project" && !repos.projectRepo) ||
          (target.entityType === "outline_node" && !repos.outlineRepo)
        ) {
          return null;
        }
        return loadEntityTargetRecord(repos, workspaceId, target);
      }),
    );
    for (const item of results) {
      if (item) {
        map.set(formatEntityRefKey(item.target), item);
      }
    }
  }
  return map;
}

export function evaluateLoadedTargetAccess(
  principal: Principal,
  loaded: LoadedEntityTarget | undefined,
  action: ScopeAction,
  allSpaces: readonly Space[],
): boolean {
  if (!loaded || loaded.trashed) return false;
  return evaluateScopeAccess(principal.scope, action, toLoadedScopeTarget(loaded), allSpaces).allowed;
}

export function publishTargetEntityChanged(
  sseHub: SseHub,
  actor: EntityChangeActor,
  loaded: LoadedEntityTarget,
  change: {
    readonly entity: InkadeEntityKind;
    readonly action: InkadeEntityChangeAction;
    readonly entityId?: string | null | undefined;
    readonly meta?: Readonly<Record<string, unknown>> | undefined;
  },
): void {
  if (loaded.target.entityType === "document" && loaded.document) {
    publishDocumentEntityChanged(sseHub, actor, loaded.document, {
      ...change,
      target: loaded.target,
      relatedDocumentId: loaded.document.id,
    });
    return;
  }
  publishEntityChanged(
    sseHub,
    actor,
    {
      entityType: loaded.target.entityType,
      id: loaded.target.entityId,
      spaceId: loaded.spaceId,
      ...(loaded.entitySubtype ? { entitySubtype: loaded.entitySubtype } : {}),
      tags: loaded.tags,
      ...(loaded.trustTier !== undefined ? { trustTier: loaded.trustTier } : {}),
    },
    {
      ...change,
      target: loaded.target,
      ...(loaded.document
        ? { documentId: loaded.document.id, relatedDocumentId: loaded.document.id }
        : {}),
      ...(loaded.task ? { taskId: loaded.task.id } : {}),
      ...(loaded.project ? { projectId: loaded.project.id } : {}),
    },
  );
}
