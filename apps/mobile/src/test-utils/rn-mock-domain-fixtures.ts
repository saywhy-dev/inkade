import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  type EntityCommentListItem,
  type EntityLinkRecord,
  type OutlineNode,
  type ProjectRecord,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";

const SEED_FIXED_ISO = "2026-12-08T09:00:00.000Z";
const SEED_OLDER_ISO = "2026-11-20T08:00:00.000Z";
const WS_MAIN = asWorkspaceId("ws_main");
const USER_ID = asUserId("usr_mobile_1");
const SPC_INBOX = asSpaceId("spc_inbox");
const SPC_RESEARCH = asSpaceId("spc_research");
const DOC_ARTICLE = asDocumentId("doc_article_1");
const DOC_DAILY = asDocumentId("doc_daily_today");

function buildDefaultDailyNode(): OutlineNode {
  return {
    id: asOutlineNodeId("nod_daily_1"),
    documentId: DOC_DAILY,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "Ship mobile component test suite",
    contentText: "Ship mobile component test suite",
    noteMarkdown: "",
    noteText: "",
    checked: false,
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
}

function buildDefaultWorkflowStates(): WorkflowStateRecord[] {
  return [
    {
      id: asWorkflowStateId("wst_todo"),
      workspaceId: WS_MAIN,
      scopeType: "workspace",
      scopeId: null,
      name: "Todo",
      category: "unstarted",
      color: "slate",
      position: 0,
      isDefault: true,
      createdAt: SEED_FIXED_ISO,
      updatedAt: SEED_FIXED_ISO,
    },
    {
      id: asWorkflowStateId("wst_done"),
      workspaceId: WS_MAIN,
      scopeType: "workspace",
      scopeId: null,
      name: "Done",
      category: "completed",
      color: "emerald",
      position: 1,
      isDefault: false,
      createdAt: SEED_FIXED_ISO,
      updatedAt: SEED_FIXED_ISO,
    },
  ];
}

function buildDefaultProjects(): ProjectRecord[] {
  return [
    {
      id: asProjectId("prj_mobile"),
      workspaceId: WS_MAIN,
      spaceId: SPC_RESEARCH,
      slug: "enterprise-mobile-kernel",
      keyPrefix: "MOB",
      name: "Enterprise Mobile Kernel",
      summary: "Native mobile offline & tasks rollout",
      icon: null,
      color: "indigo",
      status: "in_progress",
      leadId: USER_ID,
      descriptionDocId: DOC_ARTICLE,
      guidanceDocId: null,
      startDate: null,
      targetDate: "2026-12-31",
      properties: null,
      sortOrder: 0,
      version: 1,
      archivedAt: null,
      createdAt: SEED_OLDER_ISO,
      updatedAt: SEED_FIXED_ISO,
    },
  ];
}

function buildDefaultTasks(today: string): TaskRecord[] {
  return [
    {
      id: asTaskId("tsk_mobile_open"),
      workspaceId: WS_MAIN,
      spaceId: SPC_INBOX,
      projectId: asProjectId("prj_mobile"),
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 1,
      taskKey: "MOB-1",
      orderKey: "a0",
      title: "Ship mobile component test suite",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("wst_todo"),
      cancelRevertStatusId: null,
      priority: "p1",
      assigneeId: USER_ID,
      delegatedBindingId: null,
      reporterId: USER_ID,
      estimate: null,
      scheduledDate: today,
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
      tags: ["mobile"],
      version: 1,
      completedAt: null,
      canceledAt: null,
      trashedAt: null,
      createdAt: SEED_FIXED_ISO,
      updatedAt: SEED_FIXED_ISO,
    },
    {
      id: asTaskId("tsk_mobile_done"),
      workspaceId: WS_MAIN,
      spaceId: SPC_RESEARCH,
      projectId: asProjectId("prj_mobile"),
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 2,
      taskKey: "MOB-2",
      orderKey: "a1",
      title: "Verify zero cross-test pollution",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: asWorkflowStateId("wst_done"),
      cancelRevertStatusId: null,
      priority: "p2",
      assigneeId: USER_ID,
      delegatedBindingId: null,
      reporterId: USER_ID,
      estimate: null,
      scheduledDate: today,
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
      tags: ["mobile"],
      version: 1,
      completedAt: SEED_FIXED_ISO,
      canceledAt: null,
      trashedAt: null,
      createdAt: SEED_OLDER_ISO,
      updatedAt: SEED_FIXED_ISO,
    },
  ];
}

function buildDefaultEntityComments(): EntityCommentListItem[] {
  return [
    {
      id: asEntityCommentId("cmt_mobile_1"),
      workspaceId: WS_MAIN,
      spaceId: SPC_RESEARCH,
      targetType: "document",
      targetId: DOC_ARTICLE,
      parentId: null,
      anchorKind: "text_quote",
      color: "amber",
      anchor: { quote: "Offline-first sync preserves every user edit." },
      bodyMarkdown: "Keep this invariant verified in CI.",
      authorType: "human",
      authorId: USER_ID,
      authorName: "Alice Mobile",
      trustTier: "owner_authored",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      status: "open",
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: SEED_FIXED_ISO,
      updatedAt: SEED_FIXED_ISO,
      deletedAt: null,
      targetTitle: "Mobile Architecture Blueprint",
      targetTags: ["mobile"],
    },
  ];
}

export function buildDefaultNodesAndTasks(today: string): {
  readonly dailyNode: OutlineNode;
  readonly workflowStates: WorkflowStateRecord[];
  readonly projects: ProjectRecord[];
  readonly tasks: TaskRecord[];
  readonly entityLinks: EntityLinkRecord[];
  readonly entityComments: EntityCommentListItem[];
} {
  return {
    dailyNode: buildDefaultDailyNode(),
    workflowStates: buildDefaultWorkflowStates(),
    projects: buildDefaultProjects(),
    tasks: buildDefaultTasks(today),
    entityLinks: [],
    entityComments: buildDefaultEntityComments(),
  };
}
