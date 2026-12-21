import {
  asDocumentId,
  asLinkId,
  asProjectId,
  asProjectMilestoneId,
  asSpaceId,
  safeDecodeUriComponent,
  slugifyTitle,
  type EntityLinkRecord,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type ProjectWithTaskStats,
  type SpaceSummaryResponse,
} from "@inkade/core";
import { SEED_FIXED_ISO, type MutableMobileSeedState } from "./rn-mock-fixtures.ts";
import type { MockJsonRouteResult } from "./rn-mock-task-routes.ts";

function resolveMockKeyPrefix(payload: Record<string, unknown>, slug: string): string {
  if (typeof payload.keyPrefix === "string") return payload.keyPrefix;
  const rawPrefix = slug.replace(/[^a-zA-Z0-9]/g, "").slice(0, 4).toUpperCase();
  return rawPrefix.length >= 2 ? rawPrefix : "PRJ";
}

function enrichMockProjectWithStats(
  state: MutableMobileSeedState,
  project: ProjectRecord,
): ProjectWithTaskStats {
  const scoped = state.tasks.filter(
    (t) => t.projectId === project.id && t.trashedAt === null && t.canceledAt === null,
  );
  const completedTaskCount = scoped.filter((t) => t.completedAt !== null).length;
  return {
    ...project,
    taskStats: {
      totalTaskCount: scoped.length,
      completedTaskCount,
    },
  };
}

function buildMockSpaceSummary(
  state: MutableMobileSeedState,
  rawSpaceId: string,
): SpaceSummaryResponse {
  const spaceId = asSpaceId(rawSpaceId);
  const spaceDocs = state.documents.filter((d) => d.spaceId === spaceId && d.trashedAt === null);
  const spaceTasks = state.tasks.filter(
    (t) => t.spaceId === spaceId && t.trashedAt === null && t.canceledAt === null,
  );
  const activeThreads = state.threadBindings.filter(
    (b) =>
      b.spaceId === spaceId &&
      (b.status === "queued" || b.status === "running" || b.status === "waiting_input"),
  );
  return {
    spaceId,
    documentCount: spaceDocs.length,
    directDocumentCount: spaceDocs.length,
    openTaskCount: spaceTasks.filter((t) => t.completedAt === null).length,
    completedTaskCount: spaceTasks.filter((t) => t.completedAt !== null).length,
    activeThreadCount: activeThreads.length,
    waitingThreadCount: activeThreads.filter((b) => b.status === "waiting_input").length,
    openCommentCount: state.entityComments.filter(
      (c) => c.spaceId === spaceId && c.deletedAt === null && c.status === "open",
    ).length,
    pinnedDocuments: spaceDocs.filter((d) => d.pinned),
  };
}

function applyProjectUpsert(
  state: MutableMobileSeedState,
  entityId: string,
  payload: Record<string, unknown>,
): void {
  const name = typeof payload.name === "string" ? payload.name : "Untitled Project";
  const slug = typeof payload.slug === "string" ? payload.slug : slugifyTitle(name);
  const defaultSpaceId = state.spaces[0]?.id ?? "spc_inbox";
  const created: ProjectRecord = {
    id: asProjectId(entityId),
    workspaceId: state.whoami.workspaceId,
    spaceId: asSpaceId(typeof payload.spaceId === "string" ? payload.spaceId : defaultSpaceId),
    slug,
    keyPrefix: resolveMockKeyPrefix(payload, slug),
    name,
    summary: typeof payload.summary === "string" ? payload.summary : "",
    icon: typeof payload.icon === "string" ? payload.icon : null,
    color: typeof payload.color === "string" ? payload.color : "indigo",
    status: (typeof payload.status === "string" ? payload.status : "planned") as ProjectRecord["status"],
    leadId: null,
    descriptionDocId: typeof payload.descriptionDocId === "string" ? asDocumentId(payload.descriptionDocId) : null,
    guidanceDocId: null,
    startDate: typeof payload.startDate === "string" ? payload.startDate : null,
    targetDate: typeof payload.targetDate === "string" ? payload.targetDate : null,
    properties: null,
    sortOrder: 0,
    version: 1,
    archivedAt: null,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
  };
  const idx = state.projects.findIndex((p) => p.id === entityId);
  if (idx >= 0) {
    state.projects = state.projects.map((p, i) => (i === idx ? created : p));
  } else {
    state.projects = [...state.projects, created];
  }
}

function applyMilestoneUpsert(
  state: MutableMobileSeedState,
  entityId: string,
  payload: Record<string, unknown>,
): void {
  const existing = state.projectMilestones.find((m) => m.id === entityId);
  if (existing) {
    const updated: ProjectMilestoneRecord = {
      ...existing,
      ...(typeof payload.name === "string" ? { name: payload.name } : {}),
      ...(payload.targetDate === null || typeof payload.targetDate === "string"
        ? { targetDate: payload.targetDate }
        : {}),
      ...(typeof payload.completed === "boolean"
        ? { completedAt: payload.completed ? SEED_FIXED_ISO : null }
        : {}),
      version: existing.version + 1,
      updatedAt: SEED_FIXED_ISO,
    };
    state.projectMilestones = state.projectMilestones.map((m) => (m.id === entityId ? updated : m));
    return;
  }
  if (typeof payload.name !== "string" || typeof payload.projectId !== "string") return;
  const created: ProjectMilestoneRecord = {
    id: asProjectMilestoneId(entityId),
    workspaceId: state.whoami.workspaceId,
    projectId: asProjectId(payload.projectId),
    name: payload.name,
    description: typeof payload.description === "string" ? payload.description : "",
    targetDate: typeof payload.targetDate === "string" ? payload.targetDate : null,
    sortOrder: typeof payload.sortOrder === "number" ? payload.sortOrder : 0,
    completedAt: null,
    version: 1,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
  };
  state.projectMilestones = [...state.projectMilestones, created];
}

function applyProjectPatch(
  state: MutableMobileSeedState,
  entityId: string,
  patch: Record<string, unknown>,
): void {
  state.projects = state.projects.map((project) => {
    if (project.id !== entityId) return project;
    return {
      ...project,
      ...(typeof patch.name === "string" ? { name: patch.name } : {}),
      ...(typeof patch.summary === "string" ? { summary: patch.summary } : {}),
      ...(typeof patch.color === "string" ? { color: patch.color } : {}),
      ...(typeof patch.status === "string" ? { status: patch.status as ProjectRecord["status"] } : {}),
      ...(typeof patch.spaceId === "string" ? { spaceId: asSpaceId(patch.spaceId) } : {}),
      ...(patch.targetDate === null || typeof patch.targetDate === "string"
        ? { targetDate: patch.targetDate }
        : {}),
      ...(patch.descriptionDocId === null || typeof patch.descriptionDocId === "string"
        ? { descriptionDocId: patch.descriptionDocId ? asDocumentId(patch.descriptionDocId) : null }
        : {}),
      ...(typeof patch.archived === "boolean"
        ? { archivedAt: patch.archived ? SEED_FIXED_ISO : null }
        : {}),
      version: project.version + 1,
      updatedAt: SEED_FIXED_ISO,
    };
  });
}

function applyEntityLinkMutation(
  state: MutableMobileSeedState,
  op: { readonly action?: unknown; readonly entityId?: unknown; readonly input?: unknown },
): void {
  if (typeof op.entityId !== "string") return;
  if (op.action === "delete") {
    state.entityLinks = state.entityLinks.filter((l) => l.id !== op.entityId);
    return;
  }
  if (op.action !== "create" || !op.input || typeof op.input !== "object") return;
  const linkInput = op.input as Record<string, unknown>;
  const created: EntityLinkRecord = {
    id: asLinkId(op.entityId),
    workspaceId: state.whoami.workspaceId,
    srcType: (typeof linkInput.srcType === "string" ? linkInput.srcType : "project") as EntityLinkRecord["srcType"],
    srcId: typeof linkInput.srcId === "string" ? linkInput.srcId : "",
    srcSpaceId: state.spaces[0]?.id ?? asSpaceId("spc_inbox"),
    dstType: (typeof linkInput.dstType === "string" ? linkInput.dstType : "document") as EntityLinkRecord["dstType"],
    dstId: typeof linkInput.dstId === "string" ? linkInput.dstId : null,
    dstSpaceId: null,
    dstUnresolvedKey: null,
    relationKind: (typeof linkInput.relationKind === "string"
      ? linkInput.relationKind
      : "relates_to") as EntityLinkRecord["relationKind"],
    anchor: null,
    reanchorStatus: "anchored",
    version: 1,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
  };
  state.entityLinks = [...state.entityLinks, created];
}

export function applyMockProjectSyncOp(
  state: MutableMobileSeedState,
  op: {
    readonly op?: unknown;
    readonly entityType?: unknown;
    readonly entityId?: unknown;
    readonly patch?: unknown;
    readonly transition?: unknown;
    readonly relation?: unknown;
    readonly action?: unknown;
    readonly payload?: unknown;
    readonly input?: unknown;
  },
): void {
  if (op.op === "object.lifecycle" && typeof op.entityId === "string") {
    if (op.entityType === "project" && (op.transition === "delete" || op.transition === "hard_delete")) {
      state.projects = state.projects.filter((project) => project.id !== op.entityId);
    } else if (
      op.entityType === "project_milestone" &&
      (op.transition === "delete" || op.transition === "hard_delete")
    ) {
      state.projectMilestones = state.projectMilestones.filter((m) => m.id !== op.entityId);
    }
    return;
  }
  if (
    op.op === "object.upsert" &&
    typeof op.entityId === "string" &&
    op.payload &&
    typeof op.payload === "object"
  ) {
    const payload = op.payload as Record<string, unknown>;
    if (op.entityType === "project") applyProjectUpsert(state, op.entityId, payload);
    if (op.entityType === "project_milestone") applyMilestoneUpsert(state, op.entityId, payload);
    return;
  }
  if (
    op.op === "object.patch" &&
    op.entityType === "project" &&
    typeof op.entityId === "string" &&
    op.patch &&
    typeof op.patch === "object"
  ) {
    applyProjectPatch(state, op.entityId, op.patch as Record<string, unknown>);
    return;
  }
  if (op.op === "relation.mutate" && op.relation === "entity_link") {
    applyEntityLinkMutation(state, op);
  }
}

function handleMockProjectCollectionRoute(
  state: MutableMobileSeedState,
  method: string,
  url: URL,
  body: Record<string, unknown>,
): MockJsonRouteResult | null {
  if (method === "GET") {
    const spaceId = url.searchParams.get("spaceId");
    const includeArchived = url.searchParams.get("includeArchived") === "true";
    const list = state.projects
      .filter((p) => (!spaceId || p.spaceId === spaceId) && (includeArchived || p.archivedAt === null))
      .map((p) => enrichMockProjectWithStats(state, p));
    return { status: 200, payload: { projects: list } };
  }
  if (method !== "POST") return null;
  const id = asProjectId(`prj_created_${state.projects.length + 1}`);
  const name = typeof body.name === "string" ? body.name : "Untitled";
  const slug = typeof body.slug === "string" ? body.slug : slugifyTitle(name);
  const defaultSpaceId = state.spaces[0]?.id ?? "spc_inbox";
  const created: ProjectRecord = {
    id,
    workspaceId: state.whoami.workspaceId,
    spaceId: asSpaceId(typeof body.spaceId === "string" ? body.spaceId : defaultSpaceId),
    slug,
    keyPrefix: resolveMockKeyPrefix(body, slug),
    name,
    summary: typeof body.summary === "string" ? body.summary : "",
    icon: null,
    color: typeof body.color === "string" ? body.color : "indigo",
    status: (typeof body.status === "string" ? body.status : "planned") as ProjectRecord["status"],
    leadId: null,
    descriptionDocId: null,
    guidanceDocId: null,
    startDate: null,
    targetDate: typeof body.targetDate === "string" ? body.targetDate : null,
    properties: null,
    sortOrder: 0,
    version: 1,
    archivedAt: null,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
  };
  state.projects = [...state.projects, created];
  return { status: 201, payload: { project: created } };
}

function handleMockProjectMilestonesRoute(
  state: MutableMobileSeedState,
  method: string,
  projectId: ReturnType<typeof asProjectId>,
  body: Record<string, unknown>,
): MockJsonRouteResult | null {
  if (method === "GET") {
    return {
      status: 200,
      payload: { milestones: state.projectMilestones.filter((m) => m.projectId === projectId) },
    };
  }
  if (method !== "POST") return null;
  const created: ProjectMilestoneRecord = {
    id: asProjectMilestoneId(`mls_created_${state.projectMilestones.length + 1}`),
    workspaceId: state.whoami.workspaceId,
    projectId,
    name: typeof body.name === "string" ? body.name : "Milestone",
    description: typeof body.description === "string" ? body.description : "",
    targetDate: typeof body.targetDate === "string" ? body.targetDate : null,
    sortOrder: typeof body.sortOrder === "number" ? body.sortOrder : 0,
    completedAt: null,
    version: 1,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
  };
  state.projectMilestones = [...state.projectMilestones, created];
  return { status: 201, payload: { milestone: created } };
}

function handleMockMilestoneItemRoute(
  state: MutableMobileSeedState,
  method: string,
  milestoneId: string,
  body: Record<string, unknown>,
): MockJsonRouteResult | null {
  if (method === "PATCH") {
    const existing = state.projectMilestones.find((m) => m.id === milestoneId);
    if (!existing) return { status: 404, payload: { error: { code: "NOT_FOUND", message: "Milestone not found" } } };
    const updated: ProjectMilestoneRecord = {
      ...existing,
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...(typeof body.completed === "boolean"
        ? { completedAt: body.completed ? SEED_FIXED_ISO : null }
        : {}),
      version: existing.version + 1,
      updatedAt: SEED_FIXED_ISO,
    };
    state.projectMilestones = state.projectMilestones.map((m) => (m.id === milestoneId ? updated : m));
    return { status: 200, payload: { milestone: updated } };
  }
  if (method === "DELETE") {
    state.projectMilestones = state.projectMilestones.filter((m) => m.id !== milestoneId);
    return { status: 200, payload: { deleted: true } };
  }
  return null;
}

function handleMockProjectDetailRoute(
  state: MutableMobileSeedState,
  method: string,
  projectId: string,
  body: Record<string, unknown>,
): MockJsonRouteResult | null {
  const existing = state.projects.find((p) => p.id === projectId);
  if (!existing) return { status: 404, payload: { error: { code: "NOT_FOUND", message: "Project not found" } } };
  if (method === "GET") return { status: 200, payload: { project: enrichMockProjectWithStats(state, existing) } };
  if (method === "DELETE") {
    state.projects = state.projects.filter((p) => p.id !== projectId);
    return { status: 200, payload: { deleted: true, id: projectId } };
  }
  if (method === "PATCH") {
    const updated: ProjectRecord = {
      ...existing,
      ...(typeof body.name === "string" ? { name: body.name } : {}),
      ...(typeof body.summary === "string" ? { summary: body.summary } : {}),
      ...(typeof body.status === "string" ? { status: body.status as ProjectRecord["status"] } : {}),
      version: existing.version + 1,
      updatedAt: SEED_FIXED_ISO,
    };
    state.projects = state.projects.map((p) => (p.id === projectId ? updated : p));
    return { status: 200, payload: { project: updated } };
  }
  return null;
}

export function handleMockSpaceAndProjectRoutes(
  state: MutableMobileSeedState,
  method: string,
  path: string,
  url: URL,
  body: Record<string, unknown>,
): MockJsonRouteResult | null {
  const spaceSummaryMatch = /^\/api\/v1\/spaces\/([^/]+)\/summary$/.exec(path);
  if (spaceSummaryMatch && method === "GET") {
    return {
      status: 200,
      payload: buildMockSpaceSummary(state, safeDecodeUriComponent(spaceSummaryMatch[1] ?? "")),
    };
  }
  if (path === "/api/v1/saved-views" && method === "GET") {
    return { status: 200, payload: { savedViews: state.savedViews } };
  }
  if (path === "/api/v1/projects") {
    return handleMockProjectCollectionRoute(state, method, url, body);
  }
  const projectMilestonesMatch = /^\/api\/v1\/projects\/([^/]+)\/milestones$/.exec(path);
  if (projectMilestonesMatch) {
    return handleMockProjectMilestonesRoute(
      state,
      method,
      asProjectId(safeDecodeUriComponent(projectMilestonesMatch[1] ?? "")),
      body,
    );
  }
  const milestoneItemMatch = /^\/api\/v1\/milestones\/([^/]+)$/.exec(path);
  if (milestoneItemMatch) {
    return handleMockMilestoneItemRoute(
      state,
      method,
      safeDecodeUriComponent(milestoneItemMatch[1] ?? ""),
      body,
    );
  }
  const projectDetailMatch = /^\/api\/v1\/projects\/([^/]+)$/.exec(path);
  if (projectDetailMatch) {
    return handleMockProjectDetailRoute(
      state,
      method,
      safeDecodeUriComponent(projectDetailMatch[1] ?? ""),
      body,
    );
  }
  if (path === "/api/v1/entity-links" && method === "GET") {
    const srcType = url.searchParams.get("srcType");
    const srcId = url.searchParams.get("srcId");
    const links = state.entityLinks.filter(
      (l) => (!srcType || l.srcType === srcType) && (!srcId || l.srcId === srcId),
    );
    return { status: 200, payload: { links } };
  }
  return null;
}
