import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asWorkflowStateId,
  asWorkspaceId,
  type AdeThreadBinding,
  type DocumentRecord,
  type EntityCommentRecord,
  type OutlineNode,
  type ProjectWithTaskStats,
  type Space,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { createInkadeClient, type InkadeClient } from "@inkade/sdk";

export const WEB_TEST_ISO = "2026-12-01T00:00:00.000Z";

export function makeTestDoc(overrides: Partial<DocumentRecord> = {}): DocumentRecord {
  return {
    id: asDocumentId("doc_web_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    kind: "article",
    title: "Test Document",
    slug: "test-document",
    dailyDate: null,
    contentMarkdown: "# Test Document\n\nBody.",
    contentText: "Test Document Body.",
    excerpt: "Test Document Body.",
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    visibility: "user",
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    icon: null,
    docStatus: null,
    sourceUrl: null,
    sourceMeta: null,
    properties: null,
    trashGeneration: null,
    ...overrides,
  };
}

export function makeTestNode(overrides: Partial<OutlineNode> = {}): OutlineNode {
  return {
    id: asOutlineNodeId("nod_web_test_1"),
    documentId: asDocumentId("doc_web_test_1"),
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "Outline item",
    contentText: "Outline item",
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    deletedAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    noteMarkdown: "",
    noteText: "",
    mirrorCount: null,
    embeddedEntity: null,
    ...overrides,
  };
}

export function makeTestSpace(overrides: Partial<Space> = {}): Space {
  return {
    id: asSpaceId("spc_research"),
    workspaceId: asWorkspaceId("ws_default"),
    parentId: null,
    name: "Research",
    slug: "research",
    icon: "book",
    sortOrder: 0,
    archivedAt: null,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    color: null,
    defaultKind: null,
    guidanceDocId: null,
    ...overrides,
  };
}

export function makeTestBinding(
  overrides: Partial<AdeThreadBinding> = {},
): AdeThreadBinding {
  return {
    id: asThreadBindingId("bnd_web_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    target: { entityType: "document", entityId: asDocumentId("doc_web_test_1") },
    targetTitle: "Test Document",
    anchor: null,
    adeKind: "bb",
    externalWorkspaceId: null,
    externalThreadId: "thr_test_1",
    deepLink: "/threads/thr_test_1",
    title: "Test Agent Thread",
    status: "running",
    unreadResult: false,
    lastSummary: null,
    activities: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
    lastSyncedAt: WEB_TEST_ISO,
    createdAt: WEB_TEST_ISO,
    createdByTokenId: null,
    tokenScopeSummary: null,
    runningSince: null,
    parentBindingId: null,
    progressSteps: [],
    pendingApproval: null,
    steeringQueue: [],
    ...overrides,
  };
}

export function makeTestWorkflowState(
  overrides: Partial<WorkflowStateRecord> = {},
): WorkflowStateRecord {
  return {
    id: asWorkflowStateId("wfs_todo"),
    workspaceId: asWorkspaceId("ws_default"),
    scopeType: "workspace",
    scopeId: null,
    name: "Todo",
    category: "unstarted",
    color: "sky",
    position: 100,
    isDefault: true,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    ...overrides,
  };
}

export function makeTestProject(
  overrides: Partial<ProjectWithTaskStats> = {},
): ProjectWithTaskStats {
  return {
    id: asProjectId("prj_web_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    slug: "test-project",
    keyPrefix: "PRJ",
    name: "Test Project",
    summary: "Project summary",
    icon: "folder",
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
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    taskStats: { totalTaskCount: 0, completedTaskCount: 0 },
    ...overrides,
  };
}

export function makeTestTask(
  overrides: Partial<TaskRecord> = {},
): TaskRecord {
  return {
    id: asTaskId("tsk_web_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    projectId: null,
    milestoneId: null,
    parentTaskId: null,
    treeDepth: 0,
    sequenceNumber: 1,
    taskKey: "TSK-1",
    orderKey: "a0",
    title: "Test Task",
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
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    ...overrides,
  };
}

export function makeTestComment(
  overrides: Partial<EntityCommentRecord> = {},
): EntityCommentRecord {
  return {
    id: asEntityCommentId("cmt_web_test_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_research"),
    targetType: "document",
    targetId: asDocumentId("doc_web_test_1"),
    parentId: null,
    anchorKind: "text_quote",
    color: "amber",
    anchor: { quote: "highlighted text", anchorStatus: "anchored" },
    bodyMarkdown: "Review comment",
    status: "open",
    trustTier: "owner_authored",
    authorType: "human",
    authorId: null,
    authorName: "Owner",
    bindingId: null,
    wakeEventId: null,
    sentToAgentAt: null,
    resolvedAt: null,
    resolvedByType: null,
    version: 1,
    createdAt: WEB_TEST_ISO,
    updatedAt: WEB_TEST_ISO,
    deletedAt: null,
    ...overrides,
  };
}

export function createTestInkadeClient(
  fetchImpl?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
): InkadeClient {
  return createInkadeClient({
    baseUrl: "http://localhost:3456",
    fetch:
      fetchImpl ??
      ((input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes("/api/v1/calendar/feed-token")) {
          return Promise.resolve(
            new Response(
              JSON.stringify({
                tokenId: "tok_feed_test",
                rawToken: "ink_feed_test_secret",
                expiresAt: "2027-01-01T00:00:00.000Z",
              }),
              {
                status: 200,
                headers: { "content-type": "application/json" },
              },
            ),
          );
        }
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          }),
        );
      }),
  });
}
