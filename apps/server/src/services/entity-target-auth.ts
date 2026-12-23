import {
  asDocumentId,
  asOutlineNodeId,
  asProjectId,
  asTaskId,
  CORE_ENTITY_TYPES,
  evaluateScopeAccess,
  InkadeError,
  isCustomEntityType,
  type EntityRef,
  type InkadeEntityChangeAction,
  type InkadeEntityKind,
  type ScopeAction,
  type Space,
  type WorkspaceId,
} from "@inkade/core";
import type { BatchLoadedEntityTarget, InkadeDbKernel } from "@inkade/db";
import type { Principal } from "../types.ts";
import {
  publishDocumentEntityChanged,
  publishEntityChanged,
  type EntityChangeActor,
} from "../realtime/entity-events.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import {
  assertScope,
  getAllWorkspaceSpaces,
  hasScopeAccess,
} from "./scope-guard.ts";

/**
 * The narrow kernel slice polymorphic target authorization needs. Narrow enough for focused unit
 * tests to fault-inject a single store method, wide enough that no caller passes a repo bundle.
 */
export type PolymorphicTargetKernel = Pick<
  InkadeDbKernel,
  "object" | "proseTree" | "work" | "getCachedWorkspaceSpaces"
>;

/**
 * Canonical loaded shape, owned by the kernel store (`kernel.object.batchLoadEntityTargets`).
 * Re-exported here so server callers keep one import site for authorization types.
 */
export type LoadedEntityTarget = BatchLoadedEntityTarget;

export function formatEntityRefKey(target: EntityRef): string {
  return `${target.entityType}:${target.entityId}`;
}

async function loadDocumentTarget(
  kernel: Pick<InkadeDbKernel, "proseTree">,
  workspaceId: WorkspaceId,
  entityId: string,
): Promise<LoadedEntityTarget | null> {
  const doc = await kernel.proseTree.getDocumentById(workspaceId, asDocumentId(entityId));
  if (!doc) return null;
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: doc.id },
    spaceId: doc.spaceId,
    scopeEntityType: CORE_ENTITY_TYPES.byKey.Document,
    entitySubtype: doc.kind,
    tags: doc.tags,
    trustTier: doc.trustTier,
    title: doc.title,
    trashed: doc.trashedAt !== null,
    document: doc,
  };
}

async function loadOutlineNodeTarget(
  kernel: Pick<InkadeDbKernel, "proseTree">,
  workspaceId: WorkspaceId,
  entityId: string,
): Promise<LoadedEntityTarget | null> {
  const nodeId = asOutlineNodeId(entityId);
  const docId = await kernel.proseTree.findDocumentIdByNodeId(workspaceId, nodeId);
  if (!docId) return null;
  const [node, doc] = await Promise.all([
    kernel.proseTree.getOutlineNodeById(docId, nodeId),
    kernel.proseTree.getDocumentById(workspaceId, docId),
  ]);
  if (!node || !doc) return null;
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.OutlineNode, entityId: node.id },
    spaceId: doc.spaceId,
    scopeEntityType: CORE_ENTITY_TYPES.byKey.Document,
    entitySubtype: doc.kind,
    tags: doc.tags,
    trustTier: doc.trustTier,
    title: node.contentText || doc.title,
    trashed: node.deletedAt !== null || doc.trashedAt !== null,
    document: doc,
  };
}

async function loadTaskTarget(
  kernel: Pick<InkadeDbKernel, "work">,
  workspaceId: WorkspaceId,
  entityId: string,
): Promise<LoadedEntityTarget | null> {
  const task = await kernel.work.getTaskById(workspaceId, asTaskId(entityId));
  if (!task) return null;
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.Task, entityId: task.id },
    spaceId: task.spaceId,
    scopeEntityType: CORE_ENTITY_TYPES.byKey.Task,
    tags: task.tags,
    trustTier: task.trustTier,
    title: task.title,
    trashed: task.trashedAt !== null,
    task,
  };
}

async function loadProjectTarget(
  kernel: Pick<InkadeDbKernel, "object" | "work">,
  workspaceId: WorkspaceId,
  entityId: string,
): Promise<LoadedEntityTarget | null> {
  const project = await kernel.work.getProjectById(workspaceId, asProjectId(entityId));
  if (!project) return null;
  const tags = await kernel.object.listTagsForEntity(workspaceId, "project", project.id);
  return {
    target: { entityType: CORE_ENTITY_TYPES.byKey.Project, entityId: project.id },
    spaceId: project.spaceId,
    scopeEntityType: CORE_ENTITY_TYPES.byKey.Project,
    tags,
    title: project.name,
    trashed: false,
    project,
  };
}

async function loadCustomObjectTarget(
  kernel: Pick<InkadeDbKernel, "object">,
  workspaceId: WorkspaceId,
  target: EntityRef,
): Promise<LoadedEntityTarget | null> {
  const object = await kernel.object.getObjectById(workspaceId, target.entityId, {
    scope: { includeTrashed: true },
  });
  if (!object || object.typeId !== target.entityType || object.spaceId === null) return null;
  const tags = await kernel.object.listTagsForEntity(workspaceId, object.typeId, object.id);
  return {
    target: { entityType: object.typeId, entityId: object.id },
    spaceId: object.spaceId,
    scopeEntityType: object.typeId,
    tags,
    trustTier: object.trustTier,
    title: object.title,
    trashed: object.trashedAt !== null,
    object,
  };
}

export async function loadEntityTargetRecord(
  kernel: Pick<InkadeDbKernel, "object" | "proseTree" | "work">,
  workspaceId: WorkspaceId,
  target: EntityRef,
  unsupportedContext = "thread/wake operations",
): Promise<LoadedEntityTarget | null> {
  if (isCustomEntityType(target.entityType)) {
    return loadCustomObjectTarget(kernel, workspaceId, target);
  }
  switch (target.entityType) {
    case CORE_ENTITY_TYPES.byKey.Document:
      return loadDocumentTarget(kernel, workspaceId, target.entityId);
    case CORE_ENTITY_TYPES.byKey.OutlineNode:
      return loadOutlineNodeTarget(kernel, workspaceId, target.entityId);
    case CORE_ENTITY_TYPES.byKey.Task:
      return loadTaskTarget(kernel, workspaceId, target.entityId);
    case CORE_ENTITY_TYPES.byKey.Project:
      return loadProjectTarget(kernel, workspaceId, target.entityId);
    default:
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Entity type "${target.entityType}" is not supported for ${unsupportedContext}`,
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
  kernel: PolymorphicTargetKernel,
  principal: Principal,
  target: EntityRef,
  action: ScopeAction,
  options: {
    readonly allSpaces?: readonly Space[] | undefined;
    readonly allowTrashed?: boolean | undefined;
    readonly hideUnseen?: boolean | undefined;
    readonly unsupportedContext?: string | undefined;
  } = {},
): Promise<{
  readonly loaded: LoadedEntityTarget;
  readonly allSpaces: readonly Space[];
}> {
  const [loaded, allSpaces] = await Promise.all([
    loadEntityTargetRecord(
      kernel,
      principal.workspaceId,
      target,
      options.unsupportedContext ?? "thread/wake operations",
    ),
    options.allSpaces
      ? Promise.resolve(options.allSpaces)
      : getAllWorkspaceSpaces(kernel, principal.workspaceId),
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

/**
 * Batched polymorphic target loading: one delegation into the kernel's bounded SQL `IN (...)`
 * loader (`<= 6` statements per 500 mixed targets, chunked above that).
 */
export function batchLoadEntityTargets(
  kernel: Pick<InkadeDbKernel, "object">,
  workspaceId: WorkspaceId,
  targets: readonly EntityRef[],
): Promise<Map<string, LoadedEntityTarget>> {
  return kernel.object.batchLoadEntityTargets(workspaceId, targets);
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
  if (loaded.target.entityType === CORE_ENTITY_TYPES.byKey.Document && loaded.document) {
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
