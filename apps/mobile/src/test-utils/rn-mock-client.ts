import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asWorkflowStateId,
  asWorkspaceId,
  cloneDefaultUserPreferences,
  computeRevisionDiff,
  ENTITY_TYPE_MANIFEST_HASH,
  safeDecodeUriComponent,
  SYNC_MAX_PROTOCOL_VERSION,
  TASK_PRIORITIES,
  trashGenerationSchema,
  type DocumentRecord,
  type DocumentTriageState,
  type EntityCommentListItem,
  type OutlineNode,
  type StorageBucketsResponse,
  type TaskPriority,
} from "@inkade/core";
import type { FetchLike } from "@inkade/sdk";
import {
  SEED_FIXED_ISO,
  type MutableMobileSeedState,
} from "./rn-mock-fixtures.ts";
import {
  applyMockProjectSyncOp,
  handleMockSpaceAndProjectRoutes,
} from "./rn-mock-project-routes.ts";
import {
  applyMockDocumentAndOutlineSyncOp,
  handleMockMediaAndIngestRoutes,
} from "./rn-mock-document-sync.ts";
import { buildMockTaskRecord, handleMockTaskRoutes } from "./rn-mock-task-routes.ts";
import { handleMockCollabRoutes } from "./rn-mock-collab-routes.ts";

export {
  createMobileSeedState,
  type MobileScreenSeedData,
  type MutableMobileSeedState,
  type RecordedMockRequest,
} from "./rn-mock-fixtures.ts";

const EMPTY_STORAGE_BUCKETS: StorageBucketsResponse = {
  articleCount: 0,
  outlineCount: 0,
  clipCount: 0,
  totalDocumentCount: 0,
  trashedDocumentCount: 0,
  indexedCount: 0,
  attachmentCount: 0,
  attachmentBytes: 0,
  contentBytes: 0,
  totalUsedBytes: 0,
  quotaLimitBytes: 1024 * 1024 * 1024,
  usedRatio: 0,
  remainingPercent: 100,
  buckets: [],
};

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
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title,
    icon: null,
    docStatus: null,
    slug: id,
    dailyDate: typeof body.dailyDate === "string" ? body.dailyDate : null,
    contentMarkdown,
    contentText: contentMarkdown,
    excerpt: contentMarkdown.slice(0, 120),
    tags: Array.isArray(body.tags) ? (body.tags as string[]) : [],
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    trashGeneration: null,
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
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: date,
    icon: null,
    docStatus: null,
    slug: `daily-${date}`,
    dailyDate: date,
    contentMarkdown: "",
    contentText: "",
    excerpt: "",
    tags: ["daily"],
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
    trashGeneration: null,
  };
  state.documents.push(created);
  return created;
}


function mockTrashDocument(doc: DocumentRecord): DocumentRecord {
  return {
    ...doc,
    trashedAt: doc.trashedAt ?? SEED_FIXED_ISO,
    trashGeneration:
      doc.trashedAt !== null && doc.trashGeneration ? doc.trashGeneration : crypto.randomUUID(),
  };
}

function mockRestoreDocument(doc: DocumentRecord): DocumentRecord {
  return { ...doc, trashGeneration: null, trashedAt: null };
}

function handleDocumentReviewRoutes(
  state: MutableMobileSeedState,
  method: string,
  docId: string,
  doc: DocumentRecord | undefined,
  url: URL,
  sub: readonly string[],
): Response | null {
  const suffix = sub[1];
  if (suffix === "read-agent-update" && method === "POST") {
    if (!doc) return jsonResp({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
    const updated: DocumentRecord = { ...doc, unreadAgentUpdate: false };
    state.documents = state.documents.map((d) => (d.id === docId ? updated : d));
    return jsonResp({ document: updated });
  }
  if (suffix === "revisions" && sub[2] === "diff" && method === "GET") {
    const fromVersion = Number(url.searchParams.get("from") ?? 0);
    const toVersion = Number(url.searchParams.get("to") ?? doc?.version ?? 0);
    const revisions = state.revisionsByDocId[docId] ?? [];
    const fromRev = revisions.find((rev) => rev.version === fromVersion);
    const toRev = revisions.find((rev) => rev.version === toVersion);
    const oldText = fromRev?.contentMarkdown ?? "";
    const newText =
      toVersion === doc?.version && doc
        ? doc.contentMarkdown
        : (toRev?.contentMarkdown ?? doc?.contentMarkdown ?? "");
    return jsonResp({
      documentId: docId,
      fromVersion,
      toVersion,
      diff: computeRevisionDiff(oldText, newText, { context: 2 }),
    });
  }
  if (suffix === "revisions" && sub[3] === "restore" && method === "POST") {
    if (!doc) return jsonResp({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
    const version = Number(sub[2]);
    const rev = (state.revisionsByDocId[docId] ?? []).find((item) => item.version === version);
    if (!rev) return jsonResp({ error: { code: "NOT_FOUND", message: "Revision not found" } }, 404);
    const updated: DocumentRecord = {
      ...doc,
      contentMarkdown: rev.contentMarkdown,
      contentText: rev.contentMarkdown,
      excerpt: rev.contentMarkdown.slice(0, 120),
      version: doc.version + 1,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
    };
    state.documents = state.documents.map((d) => (d.id === docId ? updated : d));
    return jsonResp({ document: updated });
  }
  return null;
}

function mergeMockDocumentTriage(
  current: DocumentTriageState | null | undefined,
  body: Record<string, unknown>,
): DocumentTriageState | undefined {
  let rawTriage: Record<string, unknown> | null = null;
  if (body.triagePatch && typeof body.triagePatch === "object") {
    rawTriage = body.triagePatch as Record<string, unknown>;
  } else if (body.triage && typeof body.triage === "object") {
    rawTriage = body.triage as Record<string, unknown>;
  }
  if (!rawTriage) return undefined;
  const nextSnoozedUntil =
    rawTriage.snoozedUntil === null || typeof rawTriage.snoozedUntil === "string"
      ? rawTriage.snoozedUntil
      : (current?.snoozedUntil ?? null);
  const nextNoteMarkdown =
    rawTriage.noteMarkdown === null || typeof rawTriage.noteMarkdown === "string"
      ? rawTriage.noteMarkdown
      : (current?.noteMarkdown ?? null);
  return {
    ...(current ?? {}),
    archived: typeof rawTriage.archived === "boolean" ? rawTriage.archived : (current?.archived ?? false),
    snoozedUntil: nextSnoozedUntil,
    markedUnread:
      typeof rawTriage.markedUnread === "boolean"
        ? rawTriage.markedUnread
        : (current?.markedUnread ?? false),
    noteMarkdown: nextNoteMarkdown,
  };
}

function parseMockTaskPriority(raw: unknown): TaskPriority | undefined {
  if (typeof raw !== "string") return undefined;
  return (TASK_PRIORITIES.values as readonly string[]).includes(raw) ? (raw as TaskPriority) : undefined;
}

function handleDocumentDeleteRoute(
  state: MutableMobileSeedState,
  doc: DocumentRecord,
  url: URL,
): Response {
  const rawHard = url.searchParams.get("hard");
  const expectedTrashGeneration = url.searchParams.get("expectedTrashGeneration");
  if (rawHard !== null && rawHard !== "true" && rawHard !== "false") {
    return jsonResp({ error: { code: "VALIDATION_ERROR", message: "Invalid hard flag" } }, 400);
  }
  if (rawHard === "true") {
    if (!expectedTrashGeneration || !trashGenerationSchema.safeParse(expectedTrashGeneration).success) {
      return jsonResp(
        { error: { code: "VALIDATION_ERROR", message: "expectedTrashGeneration UUID required" } },
        400,
      );
    }
    const { effectiveSummary } = state.whoami;
    if (effectiveSummary.denyHardDelete || effectiveSummary.permission !== "admin") {
      return jsonResp({ error: { code: "FORBIDDEN", message: "Hard delete forbidden" } }, 403);
    }
    if (doc.trashedAt === null || doc.trashGeneration !== expectedTrashGeneration) {
      return jsonResp({ error: { code: "CONFLICT", message: "Trash generation mismatch" } }, 409);
    }
    state.documents = state.documents.filter((d) => d.id !== doc.id);
    return jsonResp({ deleted: true, id: doc.id });
  }
  if (expectedTrashGeneration !== null) {
    return jsonResp(
      { error: { code: "VALIDATION_ERROR", message: "expectedTrashGeneration only allowed when hard=true" } },
      400,
    );
  }
  const updated = mockTrashDocument(doc);
  state.documents = state.documents.map((d) => (d.id === doc.id ? updated : d));
  return jsonResp({ document: updated });
}

function parseDocumentCursorStart(raw: string | null): number {
  if (!raw) return 0;
  const parsed = Number.parseInt(raw.startsWith("cur_") ? raw.slice(4) : raw, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function handleDocumentListRoute(state: MutableMobileSeedState, url: URL): Response {
  const trashed =
    url.searchParams.get("trashedOnly") === "true" || url.searchParams.get("trashed") === "true";
  const spaceId = url.searchParams.get("spaceId");
  const kind = url.searchParams.get("kind");
  const limit = Number(url.searchParams.get("limit") ?? state.documentPageSize);
  const start = parseDocumentCursorStart(url.searchParams.get("cursor"));
  const filtered = state.documents.filter((doc) => {
    if (trashed ? doc.trashedAt === null : doc.trashedAt !== null) return false;
    if (spaceId && doc.spaceId !== spaceId) return false;
    if (kind && doc.kind !== kind) return false;
    return true;
  });
  const effectiveLimit = Math.min(limit || state.documentPageSize, state.documentPageSize);
  const slice = filtered.slice(start, start + effectiveLimit);
  const next = start + slice.length;
  const hasMore = next < filtered.length;
  return jsonResp({
    documents: slice,
    total: filtered.length,
    hasMore,
    nextCursor: hasMore ? `cur_${next}` : null,
  });
}

function handleDocumentRoutes(
  state: MutableMobileSeedState,
  method: string,
  path: string,
  url: URL,
  body: Record<string, unknown>,
): Response | null {
  if (path === "/api/v1/documents" && method === "GET") {
    return handleDocumentListRoute(state, url);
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
  if (suffix === "revisions" || suffix === "read-agent-update") {
    const reviewResponse = handleDocumentReviewRoutes(state, method, docId, doc, url, sub);
    if (reviewResponse) return reviewResponse;
  }
  if (suffix === "revisions") return jsonResp({ revisions: state.revisionsByDocId[docId] ?? [] });
  if (suffix === "comments") {
    const list: EntityCommentListItem[] = state.entityComments.filter(
      (c) => c.targetType === "document" && c.targetId === docId,
    );
    return jsonResp({ comments: list });
  }
  if (suffix === "backlinks") return jsonResp({ links: [] });
  if (suffix === "related") return jsonResp({ related: [] });
  if (suffix === "nodes" || suffix === "outline-nodes") {
    const nodes =
      state.outlineNodesByDocId[docId] ??
      (doc?.dailyDate ? (state.dailyNodesByDate[doc.dailyDate] ?? []) : []);
    return jsonResp({ nodes });
  }
  if (!doc) return jsonResp({ error: { code: "NOT_FOUND", message: "Not found" } }, 404);
  if (suffix === "trash" && method === "POST") {
    const updated = mockTrashDocument(doc);
    state.documents = state.documents.map((d) => (d.id === doc.id ? updated : d));
    return jsonResp({ document: updated });
  }
  if (suffix === "restore" && method === "POST") {
    const updated = mockRestoreDocument(doc);
    state.documents = state.documents.map((d) => (d.id === doc.id ? updated : d));
    return jsonResp({ document: updated });
  }
  if (method === "GET") return jsonResp({ document: doc });
  if (method === "DELETE") return handleDocumentDeleteRoute(state, doc, url);
  if (method === "PATCH") {
    const nextTriage = mergeMockDocumentTriage(doc.triage, body);
    const updated: DocumentRecord = {
      ...doc,
      ...(typeof body.title === "string" ? { title: body.title } : {}),
      ...(typeof body.pinned === "boolean" ? { pinned: body.pinned } : {}),
      ...(nextTriage ? { triage: nextTriage } : {}),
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
    const nextPriority = parseMockTaskPriority(patch.priority);
    return {
      ...task,
      statusId: nextStatusId,
      completedAt: nextCompletedAt,
      ...(typeof patch.title === "string" ? { title: patch.title } : {}),
      ...(typeof patch.descriptionMarkdown === "string"
        ? { descriptionMarkdown: patch.descriptionMarkdown }
        : {}),
      ...(nextPriority ? { priority: nextPriority } : {}),
      ...(patch.dueDate === null || typeof patch.dueDate === "string"
        ? { dueDate: patch.dueDate }
        : {}),
      ...(patch.scheduledDate === null || typeof patch.scheduledDate === "string"
        ? { scheduledDate: patch.scheduledDate }
        : {}),
      ...(patch.scheduledStartMin === null || typeof patch.scheduledStartMin === "number"
        ? { scheduledStartMin: patch.scheduledStartMin }
        : {}),
      ...(patch.durationMin === null || typeof patch.durationMin === "number"
        ? { durationMin: patch.durationMin }
        : {}),
      ...(patch.projectId === null || typeof patch.projectId === "string"
        ? { projectId: patch.projectId ? asProjectId(patch.projectId) : null }
        : {}),
      ...(typeof patch.spaceId === "string" ? { spaceId: asSpaceId(patch.spaceId) } : {}),
      version: task.version + 1,
      updatedAt: SEED_FIXED_ISO,
    };
  });
}

function buildMockCommentItem(
  state: MutableMobileSeedState,
  commentId: string,
  fields: Record<string, unknown>,
  defaults?: {
    readonly spaceId?: EntityCommentListItem["spaceId"] | undefined;
    readonly targetType?: EntityCommentListItem["targetType"] | undefined;
    readonly targetId?: string | undefined;
    readonly parentId?: string | null | undefined;
  },
): EntityCommentListItem {
  const defaultSpaceId = state.spaces[0]?.id ?? asSpaceId("spc_inbox");
  const resolvedSpaceId =
    defaults?.spaceId ?? (typeof fields.spaceId === "string" ? asSpaceId(fields.spaceId) : defaultSpaceId);
  const fallbackParentId = typeof fields.parentId === "string" ? fields.parentId : null;
  const resolvedParentId = defaults?.parentId !== undefined ? defaults.parentId : fallbackParentId;
  return {
    id: asEntityCommentId(commentId),
    workspaceId: state.whoami.workspaceId,
    spaceId: resolvedSpaceId,
    targetType:
      defaults?.targetType ??
      (typeof fields.targetType === "string"
        ? (fields.targetType as EntityCommentListItem["targetType"])
        : "task"),
    targetId:
      defaults?.targetId ?? (typeof fields.targetId === "string" ? fields.targetId : ""),
    parentId: resolvedParentId ? asEntityCommentId(resolvedParentId) : null,
    anchorKind: "entity",
    color: "amber",
    anchor: null,
    authorType:
      typeof fields.authorType === "string"
        ? (fields.authorType as EntityCommentListItem["authorType"])
        : "human",
    authorId: state.whoami.userId,
    authorName: typeof fields.authorName === "string" ? fields.authorName : "Mobile User",
    bodyMarkdown: typeof fields.bodyMarkdown === "string" ? fields.bodyMarkdown : "",
    trustTier: "owner_authored",
    status: "open",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
    deletedAt: null,
  };
}

function applySyncDocPatchToSeedState(
  state: MutableMobileSeedState,
  entityId: string,
  patch: Record<string, unknown>,
): void {
  state.documents = state.documents.map((doc) => {
    if (doc.id !== entityId) return doc;
    const nextTriage = mergeMockDocumentTriage(doc.triage, patch);
    return {
      ...doc,
      ...(typeof patch.title === "string" ? { title: patch.title } : {}),
      ...(typeof patch.pinned === "boolean" ? { pinned: patch.pinned } : {}),
      ...(typeof patch.spaceId === "string" ? { spaceId: asSpaceId(patch.spaceId) } : {}),
      ...(nextTriage ? { triage: nextTriage } : {}),
      version: doc.version + 1,
      updatedAt: SEED_FIXED_ISO,
    };
  });
}

function applySyncLifecycleToSeedState(
  state: MutableMobileSeedState,
  entityType: unknown,
  entityId: string,
  transition: unknown,
): void {
  const isHardDelete = transition === "hard_delete";
  const isTrash = transition === "delete" || transition === "trash";
  const isRestore = transition === "restore";
  const nextTrashedAt = isTrash ? SEED_FIXED_ISO : null;
  if (entityType === "task") {
    if (isHardDelete) {
      state.tasks = state.tasks.filter((t) => t.id !== entityId);
    } else if (isTrash || isRestore) {
      state.tasks = state.tasks.map((t) =>
        t.id === entityId ? { ...t, trashedAt: nextTrashedAt, updatedAt: SEED_FIXED_ISO } : t,
      );
    }
  } else if (entityType === "document") {
    if (isHardDelete) {
      state.documents = state.documents.filter((d) => d.id !== entityId);
    } else if (isTrash) {
      state.documents = state.documents.map((d) =>
        d.id === entityId ? { ...mockTrashDocument(d), updatedAt: SEED_FIXED_ISO } : d,
      );
    } else if (isRestore) {
      state.documents = state.documents.map((d) =>
        d.id === entityId ? { ...mockRestoreDocument(d), updatedAt: SEED_FIXED_ISO } : d,
      );
    }
  }
}

export function applySyncOpToSeedState(
  state: MutableMobileSeedState,
  op: {
    readonly op?: unknown;
    readonly entityType?: unknown;
    readonly entityId?: unknown;
    readonly payload?: unknown;
    readonly input?: unknown;
    readonly targetType?: unknown;
    readonly targetId?: unknown;
    readonly spaceId?: unknown;
    readonly patch?: unknown;
    readonly operations?: unknown;
    readonly transition?: unknown;
    readonly relation?: unknown;
    readonly action?: unknown;
  },
): void {
  applyMockProjectSyncOp(state, op);
  if (applyMockDocumentAndOutlineSyncOp(state, op)) {
    return;
  }
  if (
    op.op === "object.upsert" &&
    op.entityType === "task" &&
    typeof op.entityId === "string" &&
    op.payload &&
    typeof op.payload === "object"
  ) {
    const p = op.payload as Record<string, unknown>;
    const created = buildMockTaskRecord(
      state,
      op.entityId,
      p,
      parseMockTaskPriority(p.priority) ?? undefined,
    );
    state.tasks = [...state.tasks.filter((t) => t.id !== created.id), created];
    return;
  }
  if (op.op === "object.patch" && typeof op.entityId === "string" && op.patch && typeof op.patch === "object") {
    const patch = op.patch as Record<string, unknown>;
    if (op.entityType === "task") applySyncTaskUpdateToSeedState(state, op.entityId, patch);
    else if (op.entityType === "document") applySyncDocPatchToSeedState(state, op.entityId, patch);
    return;
  }
  if (op.op === "object.lifecycle" && typeof op.entityId === "string") {
    applySyncLifecycleToSeedState(state, op.entityType, op.entityId, op.transition);
    return;
  }
  if (op.op === "relation.mutate" && op.relation === "entity_comment" && typeof op.entityId === "string") {
    if (op.action === "delete") {
      state.entityComments = state.entityComments.filter((c) => c.id !== op.entityId);
    } else if (op.action === "create") {
      const fallbackPayload = op.payload && typeof op.payload === "object" ? op.payload : {};
      const raw = (op.input && typeof op.input === "object" ? op.input : fallbackPayload) as Record<string, unknown>;
      const created = buildMockCommentItem(state, op.entityId, raw, {
        spaceId: typeof op.spaceId === "string" ? asSpaceId(op.spaceId) : undefined,
        targetType: typeof op.targetType === "string" ? (op.targetType as EntityCommentListItem["targetType"]) : undefined,
        targetId: typeof op.targetId === "string" ? op.targetId : undefined,
      });
      state.entityComments = [...state.entityComments.filter((c) => c.id !== created.id), created];
    }
    return;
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

function handleMockDailyAndTemplateRoutes(
  state: MutableMobileSeedState,
  method: string,
  path: string,
  url: URL,
  body: Record<string, unknown>,
): Response | null {
  if (path === "/api/v1/outline-nodes/rollover" && method === "POST") {
    const fromDoc = state.documents.find((d) => d.id === body.fromDocumentId);
    const toDoc = state.documents.find((d) => d.id === body.toDocumentId);
    const fromDate = fromDoc?.dailyDate;
    const toDate = toDoc?.dailyDate;
    if (!fromDate || !toDate || !toDoc) return jsonResp({ nodes: [] });
    const sourceNodes = state.dailyNodesByDate[fromDate] ?? [];
    const targetNodes = state.dailyNodesByDate[toDate] ?? [];
    const rolled: OutlineNode[] = sourceNodes
      .filter((n) => n.deletedAt === null && n.checked === false && !n.rolledOverToDocId)
      .map((n, index) => ({
        ...n,
        id: asOutlineNodeId(`${n.id}_rolled_${index}`),
        documentId: toDoc.id,
        orderKey: `r${index}`,
        rolledOverToDocId: null,
        createdAt: SEED_FIXED_ISO,
        updatedAt: SEED_FIXED_ISO,
      }));
    const eligibleIds = new Set(sourceNodes.filter((n) => n.deletedAt === null && n.checked === false && !n.rolledOverToDocId).map((n) => n.id));
    state.dailyNodesByDate[fromDate] = sourceNodes.map((n) =>
      eligibleIds.has(n.id) ? { ...n, rolledOverToDocId: toDoc.id } : n,
    );
    state.dailyNodesByDate[toDate] = [...targetNodes, ...rolled];
    return jsonResp({ nodes: rolled });
  }
  if (path === "/api/v1/templates" && method === "GET") {
    const kind = url.searchParams.get("kind");
    return jsonResp({
      templates: kind ? state.templates.filter((tpl) => tpl.kind === kind) : state.templates,
    });
  }
  if (/^\/api\/v1\/templates\/[^/]+\/apply$/.test(path) && method === "POST") {
    const targetDoc =
      state.documents.find((d) => d.id === body.documentId || (d.dailyDate && d.dailyDate === body.dailyDate)) ??
      state.documents[0];
    if (!targetDoc?.dailyDate) return jsonResp({ document: targetDoc, nodes: [] });
    const existing = state.dailyNodesByDate[targetDoc.dailyDate] ?? [];
    const createdNode: OutlineNode = {
      id: asOutlineNodeId(`nod_tpl_${existing.length + 1}`),
      documentId: targetDoc.id,
      parentNodeId: null,
      orderKey: `t${existing.length + 1}`,
      contentMarkdown: "Template morning check-in",
      contentText: "Template morning check-in",
      noteMarkdown: "",
      noteText: "",
      checked: null,
      collapsed: false,
      authorType: "human",
      authorId: null,
      sourceBindingId: null,
      createdAt: SEED_FIXED_ISO,
      updatedAt: SEED_FIXED_ISO,
      deletedAt: null,
      mirrorOfNodeId: null,
      mirrorCount: null,
      rolledOverToDocId: null,
      embeddedEntity: null,
    };
    state.dailyNodesByDate[targetDoc.dailyDate] = [...existing, createdNode];
    return jsonResp({ document: targetDoc, nodes: [createdNode] });
  }
  return null;
}

function handleMockCommentRoutes(
  state: MutableMobileSeedState,
  method: string,
  path: string,
  url: URL,
  body: Record<string, unknown>,
): Response | null {
  if (path === "/api/v1/comments" && method === "GET") {
    const targetType = url.searchParams.get("targetType");
    const targetId = url.searchParams.get("targetId");
    const spaceId = url.searchParams.get("spaceId");
    const filtered = state.entityComments.filter(
      (c) => (!targetType || c.targetType === targetType) && (!targetId || c.targetId === targetId) && (!spaceId || c.spaceId === spaceId),
    );
    return jsonResp({ comments: filtered, total: filtered.length, hasMore: false });
  }
  if (path === "/api/v1/comments" && method === "POST") {
    const created = buildMockCommentItem(state, `cmt_mock_${state.entityComments.length + 1}`, body);
    state.entityComments = [...state.entityComments, created];
    return jsonResp({ comment: created }, 201);
  }
  if (/^\/api\/v1\/comments\/[^/]+\/replies$/.test(path) && method === "POST") {
    const parentId = safeDecodeUriComponent(path.slice("/api/v1/comments/".length, -"/replies".length));
    const parent = state.entityComments.find((c) => c.id === parentId);
    const created = buildMockCommentItem(state, `cmt_reply_${state.entityComments.length + 1}`, body, {
      spaceId: parent?.spaceId,
      targetType: parent?.targetType,
      targetId: parent?.targetId,
      parentId,
    });
    state.entityComments = [...state.entityComments, created];
    return jsonResp({ comment: created }, 201);
  }
  if (path.startsWith("/api/v1/comments/") && method === "DELETE") {
    const commentId = safeDecodeUriComponent(path.slice("/api/v1/comments/".length));
    state.entityComments = state.entityComments.filter((c) => c.id !== commentId);
    return jsonResp({ deleted: true, id: commentId });
  }
  return null;
}

function handleMockBootRoutes(
  state: MutableMobileSeedState,
  path: string,
  headers: Headers,
): Response | null {
  if (path === "/api/v1/bootstrap") {
    return jsonResp({
      initialized: true,
      hasUsers: true,
      authMode: "better-auth",
      allowSignup: false,
      workspace: {
        id: state.whoami.workspaceId,
        createdAt: SEED_FIXED_ISO,
        updatedAt: SEED_FIXED_ISO,
      },
      serverInstanceId: state.whoami.serverInstanceId ?? "srv_mobile_test",
    });
  }
  if (path === "/api/v1/workspace/storage-buckets") {
    return jsonResp(state.storageBuckets ?? EMPTY_STORAGE_BUCKETS);
  }
  if (path !== "/api/v1/session/boot") return null;
  const wsHeader = headers.get("x-inkade-workspace");
  const targetWs = wsHeader ? asWorkspaceId(wsHeader) : state.whoami.workspaceId;
  const serverInstanceId = state.whoami.serverInstanceId ?? "srv_mobile_test";
  const whoami = { ...state.whoami, workspaceId: targetWs, serverInstanceId };
  return jsonResp({
    bootstrap: {
      initialized: true,
      hasUsers: true,
      authMode: "better-auth",
      allowSignup: false,
      workspace: {
        id: targetWs,
        createdAt: SEED_FIXED_ISO,
        updatedAt: SEED_FIXED_ISO,
      },
      serverInstanceId,
    },
    authenticated: true,
    authStatus: "authenticated",
    whoami,
    spaces: state.spaces,
    workspaceSummary: {
      spaces: state.spaces.map((space) => ({
        spaceId: space.id,
        slug: space.slug,
        name: space.name,
        activeCount: state.documents.filter(
          (d) => d.spaceId === space.id && d.trashedAt === null,
        ).length,
      })),
      pinnedDocuments: [],
      inboxCount: state.inboxFeedItems.length,
      openTaskCount: state.tasks.filter(
        (t) => t.trashedAt === null && t.completedAt === null && t.canceledAt === null,
      ).length,
      attentionThreadsCount: 0,
      runningThreadsCount: 0,
      failedThreadsCount: 0,
      waitingThreadsCount: 0,
      unreadDigestDocsCount: state.documents.filter((d) => d.unreadAgentUpdate).length,
      failedBriefingsCount: 0,
      tags: [],
      dailyActivity: [],
    },
  });
}

function handleMockSpaceDetailRoute(state: MutableMobileSeedState, method: string, path: string): Response | null {
  if (path === "/api/v1/spaces") return jsonResp({ spaces: state.spaces });
  const match = method === "GET" ? /^\/api\/v1\/spaces\/([^/]+)$/.exec(path) : null;
  if (!match?.[1]) return null;
  const spaceId = safeDecodeUriComponent(match[1]);
  const matched = state.spaces.find((sp) => sp.id === spaceId);
  return matched ? jsonResp({ space: matched }) : jsonResp({ error: { code: "NOT_FOUND", message: "Space not found" } }, 404);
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
  const taskRoute = handleMockTaskRoutes(state, method, path, url, body);
  if (taskRoute) return jsonResp(taskRoute.payload, taskRoute.status);
  const spaceProjectRoute = handleMockSpaceAndProjectRoutes(state, method, path, url, body);
  if (spaceProjectRoute) return jsonResp(spaceProjectRoute.payload, spaceProjectRoute.status);
  const bootRoute = handleMockBootRoutes(state, path, headers);
  if (bootRoute) return bootRoute;
  if (path === "/api/v1/whoami") {
    const wsHeader = headers.get("x-inkade-workspace");
    const targetWs = wsHeader ? asWorkspaceId(wsHeader) : state.whoami.workspaceId;
    return jsonResp({ ...state.whoami, workspaceId: targetWs });
  }
  const spaceRoute = handleMockSpaceDetailRoute(state, method, path);
  if (spaceRoute) return spaceRoute;
  if (path === "/api/v1/workspaces") return jsonResp({ workspaces: state.workspaces });
  if (/^\/api\/v1\/workspaces\/[^/]+\/members$/.test(path)) return jsonResp({ members: [] });
  if (path === "/api/v1/workflow-states") return jsonResp({ states: state.workflowStates });
  if (path === "/api/v1/projects") return jsonResp({ projects: state.projects });
  const dailyTemplateRoute = handleMockDailyAndTemplateRoutes(state, method, path, url, body);
  if (dailyTemplateRoute) return dailyTemplateRoute;
  if (path === "/api/v1/entity-links") return jsonResp({ links: state.entityLinks });
  const commentRoute = handleMockCommentRoutes(state, method, path, url, body);
  if (commentRoute) return commentRoute;
  const collabRoute = handleMockCollabRoutes(state, method, path, url, body);
  if (collabRoute) return jsonResp(collabRoute.payload, collabRoute.status);
  if (path === "/api/v1/audit-batches" && method === "GET") {
    return jsonResp({ batches: state.auditBatches });
  }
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
  const mediaRoute = handleMockMediaAndIngestRoutes(state, method, path, body);
  if (mediaRoute) return jsonResp(mediaRoute.payload, mediaRoute.status);
  if (/^\/api\/v1\/audit\/batches\/[^/]+\/rollback$/.test(path) && method === "POST") {
    const batchId = safeDecodeUriComponent(path.split("/")[5] ?? "bat_mock");
    const targetDoc = state.documents[0];
    const updatedDoc = targetDoc
      ? { ...targetDoc, unreadAgentUpdate: false, version: targetDoc.version + 1 }
      : null;
    if (updatedDoc && targetDoc) {
      state.documents = state.documents.map((d) => (d.id === targetDoc.id ? updatedDoc : d));
    }
    return jsonResp({
      batchId,
      rolledBackCount: updatedDoc ? 1 : 0,
      skippedAlreadyReversedCount: 0,
      conflicts: [],
      items: updatedDoc
        ? [
            {
              auditLogId: "aud_mock_rollback",
              target: { entityType: "document", entityId: updatedDoc.id },
              rollbackAuditLog: { id: "aud_mock_rollback" },
              document: updatedDoc,
            },
          ]
        : [],
    });
  }
  if (path === "/api/v1/sync/push") {
    const rawMuts = Array.isArray(body.mutations)
      ? (body.mutations as Array<{ mutationId: string; op?: Record<string, unknown> }>)
      : [];
    applySyncPushToSeedState(state, rawMuts);
    state.syncSeq += Math.max(1, rawMuts.length);
    return jsonResp({
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
      syncEpoch: "ep_test",
      serverCurrentSeq: state.syncSeq,
      results: rawMuts.map((m) => {
        const opName = typeof m.op?.op === "string" ? m.op.op : "";
        let entityType = typeof m.op?.entityType === "string" ? m.op.entityType : "document";
        if (opName === "relation.mutate" && typeof m.op?.relation === "string") {
          entityType = m.op.relation;
        } else if (opName === "outline.batch" || opName === "daily.append") {
          entityType = "outline_node";
        }
        let entityId = "doc_1";
        if (typeof m.op?.entityId === "string") {
          entityId = m.op.entityId;
        } else if (typeof m.op?.documentId === "string") {
          entityId = m.op.documentId;
        }
        return {
          mutationId: m.mutationId,
          status: "applied",
          entityType,
          entityId,
          newVersion: 2,
          syncSeq: state.syncSeq,
        };
      }),
    });
  }
  if (path === "/api/v1/sync/pull") {
    return jsonResp({
      protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
      workspaceSchemaVersion: 1,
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
    const isTaskDetailRead =
      method === "GET" && /^\/api\/v1\/tasks\/[^/]+$/.test(url.pathname);
    if (isTaskDetailRead && state.taskDetailDelayMs > 0) {
      const delayMs = state.taskDetailDelayMs;
      return new Promise((resolve) => {
        setTimeout(() => {
          resolve(handleMiscRoutes(state, method, url.pathname, url, headers, body));
        }, delayMs);
      });
    }
    return Promise.resolve(handleMiscRoutes(state, method, url.pathname, url, headers, body));
  };
}
