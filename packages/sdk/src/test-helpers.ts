import {
  asDocumentId,
  asEventId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asWorkspaceId,
  asWorkflowStateId,
} from "@inkade/core/pure";
import type {
  DocumentRecord,
  InkadeEventEnvelopeBase,
  ProjectRecord,
  TaskRecord,
} from "@inkade/core";

export const FIXED_TEST_ISO = "2026-12-01T00:00:00.000Z";

export function makeTestDocument(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: asDocumentId("doc_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_inbox"),
    kind: "clip",
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title: "Test Doc",
    icon: null,
    docStatus: null,
    slug: "test-doc",
    dailyDate: null,
    contentMarkdown: "Body",
    contentText: "Body",
    excerpt: "Body",
    tags: [],
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    trashGeneration: null,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
    ...overrides,
  };
}

export function makeTestProject(overrides: Partial<ProjectRecord> = {}): ProjectRecord {
  return {
    id: asProjectId("prj_sdk_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    slug: "sdk-test-project",
    keyPrefix: "SDK",
    name: "SDK Test Project",
    summary: "",
    icon: null,
    color: "indigo",
    status: "in_progress",
    leadId: null,
    descriptionDocId: null,
    guidanceDocId: null,
    startDate: null,
    targetDate: null,
    properties: null,
    sortOrder: 0,
    version: 1,
    archivedAt: null,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
    ...overrides,
  };
}

export function makeTestTask(overrides: Partial<TaskRecord> = {}): TaskRecord {
  return {
    id: asTaskId("tsk_sdk_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: null,
    taskKey: null,
    orderKey: "a0",
    title: "SDK Test Task",
    descriptionMarkdown: "",
    descriptionText: "",
    statusId: asWorkflowStateId("wfs_todo"),
    cancelRevertStatusId: null,
    priority: "none",
    assigneeId: null,
    delegatedBindingId: null,
    reporterId: null,
    estimate: null,
    scheduledDate: null,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: null,
    dueDate: null,
    dueTimeMin: null,
    timezone: "UTC",
    recurrenceRule: null,
    recurrenceMode: "schedule",
    spawnedNextTaskId: null,
    sourceKind: "native",
    trustTier: "owner_authored",
    properties: null,
    tags: [],
    version: 1,
    completedAt: null,
    canceledAt: null,
    trashedAt: null,
    createdAt: FIXED_TEST_ISO,
    updatedAt: FIXED_TEST_ISO,
    ...overrides,
  };
}

export function makeTestEventBase(
  overrides: Partial<InkadeEventEnvelopeBase> = {},
): InkadeEventEnvelopeBase {
  return {
    seq: 1,
    eventId: asEventId("evt_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_1"),
    actorType: "agent",
    timestamp: FIXED_TEST_ISO,
    ...overrides,
  };
}

export function jsonResponse(
  body: unknown,
  status = 200,
  headers?: ConstructorParameters<typeof Headers>[0],
): Response {
  const merged = new Headers(headers);
  if (!merged.has("content-type")) {
    merged.set("content-type", "application/json");
  }
  return new Response(JSON.stringify(body), { status, headers: merged });
}

export function apiErrorResponse(
  status: number,
  code: string,
  message = code,
  details?: unknown,
): Response {
  return jsonResponse(
    {
      error: {
        code,
        message,
        ...(details !== undefined ? { details } : {}),
      },
    },
    status,
  );
}

/**
 * Polls an in-memory predicate via microtasks/short timers until truthy or timeout.
 * Replaces arbitrary fixed `setTimeout(r, N)` sleeps in SDK tests.
 */
export async function waitForCondition<T>(
  predicate: () => T | Promise<T>,
  options: { readonly timeoutMs?: number | undefined; readonly intervalMs?: number | undefined; readonly label?: string | undefined } = {},
): Promise<NonNullable<T>> {
  const timeoutMs = options.timeoutMs ?? 2_000;
  const intervalMs = options.intervalMs ?? 5;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const val = await predicate();
    if (val) {
      return val;
    }
    await new Promise((r) => setTimeout(r, intervalMs));
  }
  throw new Error(`Timed out after ${timeoutMs}ms waiting for: ${options.label ?? "condition"}`);
}
