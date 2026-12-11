import {
  asDocumentId,
  asSpaceId,
  asWorkflowStateId,
  asWorkspaceId,
  cloneDefaultUserPreferences,
  ENTITY_TYPE_MANIFEST_HASH,
  safeDecodeUriComponent,
  type DocumentRecord,
  type EntityCommentListItem,
} from "@inkade/core";
import type { FetchLike } from "@inkade/sdk";
import {
  SEED_FIXED_ISO,
  type MutableMobileSeedState,
} from "./rn-mock-fixtures.ts";

export {
  createMobileSeedState,
  type MobileScreenSeedData,
  type MutableMobileSeedState,
  type RecordedMockRequest,
} from "./rn-mock-fixtures.ts";

function jsonResp(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function parseJsonBody(raw: unknown): Record<string, unknown> {
  if (typeof raw !== "string" || raw.trim().length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
  } catch (err) {
    console.warn("[rn-mock-client] ignored non-JSON body", err);
    return {};
  }
}

function createDocumentFromBody(
  state: MutableMobileSeedState,
  body: Record<string, unknown>,
): DocumentRecord {
  const now = new Date().toISOString();
  const id = asDocumentId(`doc_created_${state.documents.length + 1}`);
  const title = typeof body.title === "string" ? body.title : "";
  const contentMarkdown = typeof body.contentMarkdown === "string" ? body.contentMarkdown : "";
  const kind = body.kind === "outline" || body.kind === "clip" ? body.kind : "article";
  const spaceId = asSpaceId(
    typeof body.spaceId === "string" ? body.spaceId : (state.spaces[0]?.id ?? "spc_inbox"),
  );
  return {
    id,
    workspaceId: state.whoami.workspaceId,
    spaceId,
    kind,
    visibility: "user",
    title,
    slug: id,
    dailyDate: typeof body.dailyDate === "string" ? body.dailyDate : null,
    contentMarkdown,
    contentText: contentMarkdown,
    excerpt: contentMarkdown.slice(0, 120),
    tags: Array.isArray(body.tags) ? (body.tags as string[]) : [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: now,
    updatedAt: now,
  };
}

function resolveDailyDocument(state: MutableMobileSeedState, date: string): DocumentRecord {
  const existing = state.documents.find((d) => d.dailyDate === date);
  if (existing) return existing;
  const created: DocumentRecord = {
    id: asDocumentId(`doc_daily_${date}`),
    workspaceId: state.whoami.workspaceId,
    spaceId: state.spaces[0]?.id ?? asSpaceId("spc_inbox"),
    kind: "outline",
    visibility: "user",
    title: date,
    slug: `daily-${date}`,
    dailyDate: date,
    contentMarkdown: "",
    contentText: "",
    excerpt: "",
    tags: ["daily"],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
  };
  state.documents.push(created);
  return created;
}

function handleDocumentRoutes(
  state: MutableMobileSeedState,
  method: string,
  path: string,
  url: URL,
  body: Record<string, unknown>,
): Response | null {
  if (path === "/api/v1/documents" && method === "GET") {
    const trashed =
      url.searchParams.get("trashedOnly") === "true" || url.searchParams.get("trashed") === "true";
    const spaceId = url.searchParams.get("spaceId");
    const kind = url.searchParams.get("kind");
    const limit = Number(url.searchParams.get("limit") ?? state.documentPageSize);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    const filtered = state.documents.filter((doc) => {
      if (trashed ? doc.trashedAt === null : doc.trashedAt !== null) return false;
      if (spaceId && doc.spaceId !== spaceId) return false;
      if (kind && doc.kind !== kind) return false;
      return true;
    });
    const effectiveLimit = Math.min(limit || state.documentPageSize, state.documentPageSize);
    const slice = filtered.slice(offset, offset + effectiveLimit);
    return jsonResp({
      documents: slice,
      total: filtered.length,
      hasMore: offset + slice.length < filtered.length,
    });
  }
  if (path === "/api/v1/documents" && method === "POST") {
    const created = createDocumentFromBody(state, body);
    state.documents.unshift(created);
    return jsonResp({ document: created }, 201);
  }
  if (path.startsWith("/api/v1/documents/daily/")) {
    const date = safeDecodeUriComponent(path.slice("/api/v1/documents/daily/".length));
    const doc = resolveDailyDocument(state, date);
    return jsonResp({ document: doc, nodes: state.dailyNodesByDate[date] ?? [], created: false });
  }
  const sub = path.slice("/api/v1/documents/".length).split("/");
  const docId = safeDecodeUriComponent(sub[0] ?? "");
  const suffix = sub[1];
  const doc = state.documents.find((d) => d.id === docId);
  if (suffix === "revisions") return jsonResp({ revisions: state.revisionsByDocId[docId] ?? [] });
  if (suffix === "comments") {
    const list: EntityCommentListItem[] = state.entityComments.filter(
      (c) => c.targetType === "document" && c.targetId === docId,
    );
    return jsonResp({ comments: list });
  }
  if (suffix === "backlinks") return jsonResp({ links: [] });
  if (suffix === "related") return jsonResp({ related: [] });
  if (suffix === "outline-nodes") {
    const nodes = doc?.dailyDate ? (state.dailyNodesByDate[doc.dailyDate] ?? []) : [];
    return jsonResp({ nodes });
  }
  if (!doc) return jsonResp({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
  if (method === "GET") return jsonResp({ document: doc });
  if (method === "PATCH") {
    const updated: DocumentRecord = {
      ...doc,
      ...(typeof body.title === "string" ? { title: body.title } : {}),
      ...(typeof body.pinned === "boolean" ? { pinned: body.pinned } : {}),
      version: doc.version + 1,
    };
    state.documents = state.documents.map((d) => (d.id === doc.id ? updated : d));
    return jsonResp({ document: updated });
  }
  return jsonResp({ document: doc });
}

function applySyncTaskUpdateToSeedState(
  state: MutableMobileSeedState,
  entityId: string,
  patch: Record<string, unknown>,
): void {
  state.tasks = state.tasks.map((task) => {
    if (task.id !== entityId) return task;
    let nextStatusId =
      typeof patch.statusId === "string" ? asWorkflowStateId(patch.statusId) : task.statusId;
    if (typeof patch.statusId !== "string" && typeof patch.completed === "boolean") {
      const targetCategory = patch.completed ? "completed" : "unstarted";
      const fallbackState = state.workflowStates.find((s) => s.category === targetCategory);
      if (fallbackState) nextStatusId = fallbackState.id;
    }
    const matchedState = state.workflowStates.find((s) => s.id === nextStatusId);
    let nextCompletedAt: string | null = task.completedAt;
    if (patch.completedAt === null || typeof patch.completedAt === "string") {
      nextCompletedAt = patch.completedAt;
    } else if (typeof patch.completed === "boolean") {
      nextCompletedAt = patch.completed ? SEED_FIXED_ISO : null;
    } else if (matchedState) {
      nextCompletedAt = matchedState.category === "completed" ? SEED_FIXED_ISO : null;
    }
    return {
      ...task,
      statusId: nextStatusId,
      completedAt: nextCompletedAt,
      ...(patch.scheduledDate === null || typeof patch.scheduledDate === "string"
        ? { scheduledDate: patch.scheduledDate }
        : {}),
      version: task.version + 1,
      updatedAt: SEED_FIXED_ISO,
    };
  });
}

export function applySyncOpToSeedState(
  state: MutableMobileSeedState,
  op: { readonly kind?: unknown; readonly entityId?: unknown; readonly patch?: unknown; readonly operations?: unknown },
): void {
  if (op.kind === "task.update" && typeof op.entityId === "string" && op.patch && typeof op.patch === "object") {
    applySyncTaskUpdateToSeedState(state, op.entityId, op.patch as Record<string, unknown>);
  }
  if (op.kind === "outline.batch" && Array.isArray(op.operations)) {
    for (const step of op.operations as Array<Record<string, unknown>>) {
      if (step.op === "update" && typeof step.nodeId === "string" && typeof step.checked === "boolean") {
        for (const [date, nodes] of Object.entries(state.dailyNodesByDate)) {
          state.dailyNodesByDate[date] = nodes.map((n) =>
            n.id === step.nodeId ? { ...n, checked: step.checked as boolean } : n,
          );
        }
      }
    }
  }
}

function applySyncPushToSeedState(
  state: MutableMobileSeedState,
  rawMuts: readonly { readonly mutationId: string; readonly op?: Record<string, unknown> }[],
): void {
  for (const mut of rawMuts) {
    if (mut.op) applySyncOpToSeedState(state, mut.op);
  }
}

function handleMiscRoutes(
  state: MutableMobileSeedState,
  method: string,
  path: string,
  url: URL,
  headers: Headers,
  body: Record<string, unknown>,
): Response {
  if (path === "/api/v1/health") return jsonResp({ ok: true, status: "ok", version: "0.1.0" });
  if (path === "/api/v1/whoami") {
    const wsHeader = headers.get("x-inkade-workspace");
    const targetWs = wsHeader ? asWorkspaceId(wsHeader) : state.whoami.workspaceId;
    return jsonResp({ ...state.whoami, workspaceId: targetWs });
  }
  if (path === "/api/v1/spaces") return jsonResp({ spaces: state.spaces });
  if (path === "/api/v1/workspaces") return jsonResp({ workspaces: state.workspaces });
  if (/^\/api\/v1\/workspaces\/[^/]+\/members$/.test(path)) return jsonResp({ members: [] });
  if (path === "/api/v1/workflow-states") return jsonResp({ states: state.workflowStates });
  if (path === "/api/v1/projects") return jsonResp({ projects: state.projects });
  if (path === "/api/v1/entity-links") return jsonResp({ links: state.entityLinks });
  if (path === "/api/v1/comments" && method === "GET") {
    const targetType = url.searchParams.get("targetType");
    const targetId = url.searchParams.get("targetId");
    const spaceId = url.searchParams.get("spaceId");
    const filtered = state.entityComments.filter((c) => {
      if (targetType && c.targetType !== targetType) return false;
      if (targetId && c.targetId !== targetId) return false;
      if (spaceId && c.spaceId !== spaceId) return false;
      return true;
    });
    return jsonResp({
      comments: filtered,
      total: filtered.length,
      hasMore: false,
    });
  }
  if (path === "/api/v1/tasks" && method === "GET") {
    const includeCompleted = url.searchParams.get("includeCompleted") === "true";
    const projectId = url.searchParams.get("projectId");
    const spaceId = url.searchParams.get("spaceId");
    const filtered = state.tasks.filter((task) => {
      if (!includeCompleted && (task.completedAt !== null || task.canceledAt !== null)) return false;
      if (projectId && task.projectId !== projectId) return false;
      if (spaceId && task.spaceId !== spaceId) return false;
      return true;
    });
    return jsonResp({ tasks: filtered, total: filtered.length, hasMore: false });
  }
  if (path.startsWith("/api/v1/tasks/") && method === "POST" && path.endsWith("/complete")) {
    const taskId = safeDecodeUriComponent(path.slice("/api/v1/tasks/".length, -"/complete".length));
    const completed = body.completed !== false;
    state.tasks = state.tasks.map((task) =>
      task.id === taskId ? { ...task, completedAt: completed ? SEED_FIXED_ISO : null } : task,
    );
    const updated = state.tasks.find((t) => t.id === taskId);
    return jsonResp({ task: updated });
  }
  if (path === "/api/v1/thread-bindings") return jsonResp({ bindings: state.threadBindings });
  if (path === "/api/v1/search") {
    const q = (url.searchParams.get("q") ?? "").toLowerCase();
    const hits = state.searchHits.filter(
      (h) => h.title.toLowerCase().includes(q) || h.snippet.toLowerCase().includes(q),
    );
    return jsonResp({ hits });
  }
  if (path === "/api/v1/preferences") {
    return jsonResp({ preferences: cloneDefaultUserPreferences(), updatedAt: SEED_FIXED_ISO });
  }
  if (path === "/api/v1/sync/push") {
    const rawMuts = Array.isArray(body.mutations)
      ? (body.mutations as Array<{ mutationId: string; op?: Record<string, unknown> }>)
      : [];
    applySyncPushToSeedState(state, rawMuts);
    state.syncSeq += Math.max(1, rawMuts.length);
    return jsonResp({
      protocolVersion: 2,
      entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
      syncEpoch: "ep_test",
      serverCurrentSeq: state.syncSeq,
      results: rawMuts.map((m) => {
        const kind = typeof m.op?.kind === "string" ? m.op.kind : "";
        let entityType = "document";
        if (kind.startsWith("task.")) entityType = "task";
        else if (kind.startsWith("entity_comment.")) entityType = "entity_comment";
        return {
          mutationId: m.mutationId,
          status: "applied",
          entityType,
          entityId: typeof m.op?.entityId === "string" ? m.op.entityId : "doc_1",
          newVersion: 2,
          syncSeq: state.syncSeq,
        };
      }),
    });
  }
  if (path === "/api/v1/sync/pull") {
    return jsonResp({
      protocolVersion: 2,
      entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
      serverInstanceId: state.whoami.serverInstanceId ?? "srv_mobile_test",
      syncEpoch: "ep_test",
      serverCurrentSeq: state.syncSeq,
      scopeHash: "sc_test",
      entries: [],
      hasMore: false,
      nextCursor: null,
      appliedSeq: state.syncSeq,
    });
  }
  if (path.startsWith("/api/v1/sync/")) {
    return jsonResp({ syncEpoch: "ep_test", serverCurrentSeq: state.syncSeq, stale: false, buckets: [] });
  }
  return jsonResp({});
}

export function createMockInkadeFetch(state: MutableMobileSeedState): FetchLike {
  return (input, init) => {
    let rawUrl: string;
    if (typeof input === "string") rawUrl = input;
    else if (input instanceof URL) rawUrl = input.toString();
    else rawUrl = input.url;
    const url = new URL(rawUrl);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = new Headers(init?.headers);
    const body = parseJsonBody(init?.body);
    state.requests.push({ method, path: url.pathname, search: url.search, body });

    if (url.pathname.startsWith("/api/v1/documents")) {
      const handled = handleDocumentRoutes(state, method, url.pathname, url, body);
      if (handled) return Promise.resolve(handled);
    }
    return Promise.resolve(handleMiscRoutes(state, method, url.pathname, url, headers, body));
  };
}
