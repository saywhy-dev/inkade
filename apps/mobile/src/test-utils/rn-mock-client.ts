import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  cloneDefaultUserPreferences,
  safeDecodeUriComponent,
  type DocumentHighlight,
  type DocumentRecord,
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
  if (suffix === "highlights") {
    const list: DocumentHighlight[] = state.workspaceHighlights.filter((h) => h.documentId === docId);
    return jsonResp({ highlights: list });
  }
  if (suffix === "backlinks") return jsonResp({ backlinks: [] });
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

export function applySyncOpToSeedState(
  state: MutableMobileSeedState,
  op: { readonly kind?: unknown; readonly operations?: unknown },
): void {
  if (op.kind === "outline.batch" && Array.isArray(op.operations)) {
    for (const step of op.operations as Array<Record<string, unknown>>) {
      if (step.op === "update" && typeof step.nodeId === "string" && typeof step.checked === "boolean") {
        state.tasks = state.tasks.map((t) =>
          t.node.id === step.nodeId
            ? { ...t, node: { ...t.node, checked: step.checked as boolean } }
            : t,
        );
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
  if (path === "/api/v1/highlights") {
    return jsonResp({
      highlights: state.workspaceHighlights,
      total: state.workspaceHighlights.length,
      hasMore: false,
    });
  }
  if (path === "/api/v1/tasks" && method === "GET") {
    const status = url.searchParams.get("status");
    const filtered = state.tasks.filter((t) => {
      if (status === "open") return t.node.checked !== true;
      if (status === "completed") return t.node.checked === true;
      return true;
    });
    return jsonResp({ tasks: filtered, total: filtered.length, hasMore: false });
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
      protocolVersion: 1,
      syncEpoch: "ep_test",
      serverCurrentSeq: state.syncSeq,
      results: rawMuts.map((m) => ({
        mutationId: m.mutationId,
        status: "applied",
        entityType: "document",
        entityId: typeof m.op?.entityId === "string" ? m.op.entityId : "doc_1",
        newVersion: 2,
        syncSeq: state.syncSeq,
      })),
    });
  }
  if (path === "/api/v1/sync/pull") {
    return jsonResp({
      protocolVersion: 1,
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
