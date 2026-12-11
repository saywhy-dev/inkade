import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  getSavedViewTarget,
  InkadeError,
  type AgentStepSource,
  type AskRequestInput,
  type DocumentId,
  type EntityRef,
  type EntityType,
  type ProjectId,
  type ProjectRecord,
  type Space,
  type TaskRecord,
} from "@inkade/core";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  listAuthorizedSummaries,
  loadAuthorizedActiveDocument,
  loadAuthorizedProject,
  loadAuthorizedTask,
} from "../scope-guard.ts";
import type { AskServiceDeps } from "./types.ts";

export interface ExplicitEntitiesNarrowing {
  readonly narrowedEntityIds: Set<string>;
  readonly explicitDocs: DocumentId[];
  readonly explicitRefs: EntityRef[];
  readonly explicitTasks: TaskRecord[];
  readonly explicitProjects: ProjectRecord[];
  readonly inferredEntityType: EntityType | undefined;
}

export async function narrowScopeByProject(
  deps: AskServiceDeps,
  principal: Principal,
  projectId: ProjectId | undefined,
  scopeSources: AgentStepSource[],
): Promise<{ readonly projectId: ProjectId; readonly project: ProjectRecord }> {
  if (!projectId || !deps.projectRepo) {
    throw new InkadeError("VALIDATION_ERROR", "projectId is required when context.mode = project");
  }
  const { project } = await loadAuthorizedProject(
    { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
    principal,
    projectId,
    "read",
  );
  scopeSources.push({ label: project.name, kind: "space" });
  return { projectId: project.id, project };
}

async function resolveExplicitEntityRef(
  deps: AskServiceDeps,
  principal: Principal,
  ref: EntityRef,
  allSpaces: readonly Space[],
  scopeSources: AgentStepSource[],
  acc: {
    readonly explicitDocs: DocumentId[];
    readonly explicitTasks: TaskRecord[];
    readonly explicitProjects: ProjectRecord[];
  },
): Promise<void> {
  if (ref.entityType === "document") {
    const { doc } = await loadAuthorizedActiveDocument(
      { documentRepo: deps.documentRepo, spaceRepo: deps.spaceRepo },
      principal,
      asDocumentId(ref.entityId),
      "read",
      { allSpaces, excludeSystemInternal: true },
    );
    acc.explicitDocs.push(doc.id);
    if (scopeSources.length < 6 && doc.title.trim()) {
      scopeSources.push({ label: doc.title.trim(), kind: "doc" });
    }
    return;
  }
  if (ref.entityType === "task" && deps.taskRepo) {
    const { task } = await loadAuthorizedTask(
      { taskRepo: deps.taskRepo, spaceRepo: deps.spaceRepo },
      principal,
      asTaskId(ref.entityId),
      "read",
    );
    acc.explicitTasks.push(task);
    if (scopeSources.length < 6) scopeSources.push({ label: task.title, kind: "doc" });
    return;
  }
  if (ref.entityType === "project" && deps.projectRepo) {
    const { project } = await loadAuthorizedProject(
      { projectRepo: deps.projectRepo, spaceRepo: deps.spaceRepo, entityTagRepo: deps.entityTagRepo },
      principal,
      asProjectId(ref.entityId),
      "read",
    );
    acc.explicitProjects.push(project);
    if (scopeSources.length < 6) scopeSources.push({ label: project.name, kind: "space" });
    return;
  }
  if (ref.entityType === "entity_comment" && deps.entityCommentRepo) {
    const comment = await deps.entityCommentRepo.getCommentById(
      principal.workspaceId,
      asEntityCommentId(ref.entityId),
    );
    if (!comment || comment.deletedAt !== null) {
      throw new InkadeError("NOT_FOUND", `Comment "${ref.entityId}" not found`);
    }
    assertScope(principal.scope, "read", { entityType: "entity_comment", spaceId: comment.spaceId }, allSpaces);
    return;
  }
  throw new InkadeError("NOT_FOUND", `Entity "${ref.entityType}:${ref.entityId}" not found`);
}

export async function narrowScopeByEntities(
  deps: AskServiceDeps,
  principal: Principal,
  context: AskRequestInput["context"],
  allSpaces: readonly Space[],
  scopeSources: AgentStepSource[],
): Promise<ExplicitEntitiesNarrowing> {
  const refs: EntityRef[] = [
    ...(context?.entities ?? []),
    ...(context?.documentIds ?? []).map((id) => ({ entityType: "document" as const, entityId: id })),
  ];
  const narrowedEntityIds = new Set<string>();
  const explicitDocs: DocumentId[] = [];
  const explicitRefs: EntityRef[] = [];
  const explicitTasks: TaskRecord[] = [];
  const explicitProjects: ProjectRecord[] = [];

  for (const ref of refs) {
    explicitRefs.push(ref);
    narrowedEntityIds.add(ref.entityId);
    await resolveExplicitEntityRef(deps, principal, ref, allSpaces, scopeSources, {
      explicitDocs,
      explicitTasks,
      explicitProjects,
    });
  }

  const distinctTypes = new Set(refs.map((r) => r.entityType));
  return {
    narrowedEntityIds,
    explicitDocs,
    explicitRefs,
    explicitTasks,
    explicitProjects,
    inferredEntityType: distinctTypes.size === 1 ? [...distinctTypes][0] : undefined,
  };
}

export async function narrowScopeBySavedView(
  deps: AskServiceDeps,
  principal: Principal,
  savedViewId: string,
): Promise<{ readonly narrowedEntityIds: Set<string>; readonly inferredEntityType: EntityType }> {
  const view = await deps.savedViewRepo.getSavedViewById(principal.workspaceId, savedViewId);
  if (!view) {
    throw new InkadeError("NOT_FOUND", `Saved view "${savedViewId}" not found`);
  }
  const viewTarget = getSavedViewTarget(view);
  if (viewTarget === "documents") {
    const f = view.filter;
    const queryResult = await deps.viewQuery.queryView(principal, {
      ...(f.spaceId ? { spaceId: asSpaceId(f.spaceId) } : {}),
      ...(f.kind ? { kind: f.kind } : {}),
      ...(f.tag ? { tag: f.tag } : {}),
      ...(f.pinnedOnly !== undefined ? { pinnedOnly: f.pinnedOnly } : {}),
      ...(f.unreadOnly !== undefined ? { unreadOnly: f.unreadOnly } : {}),
      ...(f.query ? { query: f.query } : {}),
      ...(f.propertyFilter ? { propertyFilter: f.propertyFilter } : {}),
      limit: 500,
      offset: 0,
    });
    return {
      narrowedEntityIds: new Set(queryResult.documents.map((d) => d.id)),
      inferredEntityType: "document",
    };
  }
  const entType = viewTarget === "tasks" ? "task" : "project";
  const res = await deps.viewQuery.queryEntities(principal, {
    entityTypes: [entType],
    ...(view.filter.spaceId ? { spaceId: view.filter.spaceId } : {}),
    ...(view.filter.projectId ? { projectId: view.filter.projectId } : {}),
    ...(view.filter.tag ? { tags: [view.filter.tag] } : {}),
    ...(view.filter.query ? { q: view.filter.query } : {}),
    limit: 200,
  });
  return {
    narrowedEntityIds: new Set(res.items.map((i) => (typeof i.id === "string" ? i.id : "")).filter(Boolean)),
    inferredEntityType: entType,
  };
}

export async function narrowScopeByTag(
  deps: AskServiceDeps,
  principal: Principal,
  context: NonNullable<AskRequestInput["context"]>,
  allSpaces: readonly Space[],
  allowedSpaces: "*" | ReadonlySet<string>,
  entityTypeFilter: EntityType | undefined,
  scopeSources: AgentStepSource[],
): Promise<Set<string> | undefined> {
  if (!context.tag) return undefined;
  scopeSources.push({ label: `#${context.tag}`, kind: "tag" });
  if (entityTypeFilter && entityTypeFilter !== "document") return undefined;

  const spaceIds = allowedSpaces === "*" ? undefined : [...allowedSpaces].map(asSpaceId);
  const { documents: taggedDocs } = await listAuthorizedSummaries(
    { documentRepo: deps.documentRepo, spaceRepo: deps.spaceRepo },
    principal,
    {
      allSpaces,
      ...(context.kind ? { kind: context.kind } : {}),
      tag: context.tag,
      ...(spaceIds !== undefined ? { spaceIds } : {}),
    },
  );
  return entityTypeFilter === "document" ? new Set(taggedDocs.map((d) => d.id)) : undefined;
}
