import { afterEach, beforeAll, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
  parseMobileHostMessage,
  type AdeThreadBinding,
  type DocumentRecord,
  type DocumentSummary,
  type EntityCommentListItem,
  type EntityCommentRecord,
  type ProjectRecord,
  type Space,
  type TaskRecord,
  type WorkflowStateRecord,
} from "@inkade/core";
import { enUS } from "@inkade/i18n";
import { toMobileCanvasInitMessage } from "../editor/editor-canvas-mappers.ts";
import { buildThemePayloadFromMobileTheme } from "../editor/editor-canvas-protocol.ts";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";
import { buildMobileTheme } from "../theme/tokens.ts";

let LibraryDocumentRow: typeof import("../features/library/LibraryDocumentRow.tsx").LibraryDocumentRow;
let LibraryHighlightsFeed: typeof import("../features/library/LibraryHighlightsFeed.tsx").LibraryHighlightsFeed;
let TaskDetailSheet: typeof import("../features/tasks/TaskDetailSheet.tsx").TaskDetailSheet;

let activeScreen: RenderedMobileScreen | null = null;

const WS_ID = asWorkspaceId("ws_wave4a");
const SPC_ID = asSpaceId("spc_wave4a");
const NOW = "2026-12-09T09:00:00.000Z";

function makeSpace(): Space {
  return {
    id: SPC_ID,
    workspaceId: WS_ID,
    parentId: null,
    slug: "research",
    name: "Research",
    color: "indigo",
    sortOrder: 0,
    archivedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
    icon: null,
    defaultKind: null,
    guidanceDocId: null,
  };
}

function makeDocSummary(overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  return {
    id: asDocumentId("doc_row_1"),
    workspaceId: WS_ID,
    spaceId: SPC_ID,
    kind: "article",
    visibility: "user",
    title: "Architecture Spec",
    slug: "architecture-spec",
    dailyDate: null,
    excerpt: "Core design doc",
    tags: ["arch"],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: NOW,
    updatedAt: NOW,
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

beforeAll(async () => {
  await ensureRnModuleMocks();
  LibraryDocumentRow = (await import("../features/library/LibraryDocumentRow.tsx")).LibraryDocumentRow;
  LibraryHighlightsFeed = (await import("../features/library/LibraryHighlightsFeed.tsx"))
    .LibraryHighlightsFeed;
  TaskDetailSheet = (await import("../features/tasks/TaskDetailSheet.tsx")).TaskDetailSheet;
});

afterEach(async () => {
  if (activeScreen) {
    await activeScreen.unmount();
    activeScreen = null;
  }
});

describe("Wave 4A mobile UI & bridge alignment", () => {
  test("LibraryDocumentRow renders optional doc.icon prefix and doc.docStatus badge with zero clutter when null", async () => {
    const space = makeSpace();
    const spaceById = new Map([[space.id, space]]);
    const kindLabels = { article: "Article", clip: "Clip", outline: "Outline" } as const;

    const emojiDoc = makeDocSummary({
      id: asDocumentId("doc_emoji"),
      title: "Field Notes",
      icon: "📝",
      docStatus: "evergreen",
    });
    const solarDoc = makeDocSummary({
      id: asDocumentId("doc_solar"),
      title: "Design Review",
      icon: "BookOpen",
      docStatus: "draft",
    });
    const plainDoc = makeDocSummary({
      id: asDocumentId("doc_plain"),
      title: "Plain Note",
      icon: null,
      docStatus: null,
    });

    const screen = await renderMobileScreen(
      <>
        <LibraryDocumentRow
          doc={emojiDoc}
          spaceById={spaceById}
          kindLabels={kindLabels}
          locale="en-US"
          hapticsEnabled={false}
        />
        <LibraryDocumentRow
          doc={solarDoc}
          spaceById={spaceById}
          kindLabels={kindLabels}
          locale="en-US"
          hapticsEnabled={false}
        />
        <LibraryDocumentRow
          doc={plainDoc}
          spaceById={spaceById}
          kindLabels={kindLabels}
          locale="en-US"
          hapticsEnabled={false}
        />
      </>,
    );
    activeScreen = screen;

    expect(screen.getByText("📝 Field Notes")).toBeTruthy();
    expect(screen.getByTestId("library-doc-status-doc_emoji").textContent).toBe(
      enUS.document.statusEvergreen,
    );
    expect(screen.getByText("Design Review")).toBeTruthy();
    expect(screen.getByTestId("library-doc-status-doc_solar").textContent).toBe(
      enUS.document.statusDraft,
    );
    expect(screen.getByText("Plain Note")).toBeTruthy();
    expect(screen.queryByTestId("library-doc-status-doc_plain")).toBeNull();
  });

  test("LibraryHighlightsFeed renders anchorKind='entity' discussions with discussionsTitle and bodyMarkdown", async () => {
    const space = makeSpace();
    const spaceById = new Map([[space.id, space]]);
    const discussionComment: EntityCommentListItem = {
      id: asEntityCommentId("cmt_doc_discussion"),
      workspaceId: WS_ID,
      spaceId: SPC_ID,
      targetType: "document",
      targetId: asDocumentId("doc_1"),
      parentId: null,
      anchorKind: "entity",
      color: "sky",
      anchor: null,
      bodyMarkdown: "Global structural critique across sections",
      authorType: "human",
      authorId: null,
      authorName: "Alice",
      trustTier: "owner_authored",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      status: "open",
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: NOW,
      updatedAt: NOW,
      deletedAt: null,
      targetTitle: "RFC-001",
      targetTags: [],
    };
    const quoteComment: EntityCommentListItem = {
      ...discussionComment,
      id: asEntityCommentId("cmt_quote_1"),
      anchorKind: "text_quote",
      anchor: { quote: "Quoted passage stays anchored" },
      bodyMarkdown: "",
      createdAt: "2026-12-09T08:00:00.000Z",
    };

    const screen = await renderMobileScreen(
      <LibraryHighlightsFeed spaceId={null} spaceById={spaceById} />,
      {
        seedData: {
          entityComments: [discussionComment, quoteComment],
        },
      },
    );
    activeScreen = screen;

    const headerBadge = await screen.waitFor(() =>
      screen.queryByTestId("highlight-discussion-header-cmt_doc_discussion"),
    );
    expect(headerBadge.textContent).toContain(enUS.document.discussionsTitle);
    expect(screen.getByText("Global structural critique across sections")).toBeTruthy();
    expect(screen.getByText("Quoted passage stays anchored")).toBeTruthy();
    expect(screen.queryByTestId("highlight-discussion-header-cmt_quote_1")).toBeNull();
  });

  test("TaskDetailSheet renders workflow state, project chip, assignee & AI delegate tracks", async () => {
    const filteredProjects: string[] = [];
    const openedBindings: string[] = [];
    const stateStarted: WorkflowStateRecord = {
      id: asWorkflowStateId("wst_started"),
      workspaceId: WS_ID,
      scopeType: "workspace",
      scopeId: null,
      name: "In Progress",
      category: "started",
      color: "sky",
      position: 0,
      isDefault: false,
      createdAt: NOW,
      updatedAt: NOW,
    };
    const project: ProjectRecord = {
      id: asProjectId("prj_kernel"),
      workspaceId: WS_ID,
      spaceId: SPC_ID,
      slug: "kernel-v2",
      keyPrefix: "KRN",
      name: "Kernel V2",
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
      createdAt: NOW,
      updatedAt: NOW,
    };
    const delegatedBinding: AdeThreadBinding = {
      id: asThreadBindingId("thr_delegate"),
      workspaceId: WS_ID,
      spaceId: SPC_ID,
      target: { entityType: "task", entityId: "tsk_prov" },
      targetTitle: "Follow up on architectural critique",
      adeKind: "codex",
      externalWorkspaceId: null,
      externalThreadId: "ext_del",
      deepLink: null,
      title: "Codex Worker",
      status: "running",
      lastSummary: null,
      unreadResult: false,
      lastSyncedAt: NOW,
      createdAt: NOW,
      lastAckAt: null,
      cancelRequestedAt: null,
      leaseExpiresAt: null,
      releasedAt: null,
      activities: [],
      anchor: null,
      createdByTokenId: null,
      tokenScopeSummary: null,
      runningSince: null,
      parentBindingId: null,
      progressSteps: [],
      pendingApproval: null,
      steeringQueue: [],
    };
    const task: TaskRecord = {
      id: asTaskId("tsk_prov"),
      workspaceId: WS_ID,
      spaceId: SPC_ID,
      projectId: project.id,
      milestoneId: null,
      parentTaskId: null,
      treeDepth: 0,
      sequenceNumber: 7,
      taskKey: "KRN-7",
      orderKey: "a0",
      title: "Follow up on architectural critique",
      descriptionMarkdown: "",
      descriptionText: "",
      statusId: stateStarted.id,
      cancelRevertStatusId: null,
      priority: "p1",
      assigneeId: asUserId("usr_alice"),
      delegatedBindingId: delegatedBinding.id,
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
      createdAt: NOW,
      updatedAt: NOW,
    };

    const screen = await renderMobileScreen(
      <TaskDetailSheet
        task={task}
        workflowState={stateStarted}
        workflowStates={[stateStarted]}
        project={project}
        assigneeName="Alice"
        delegatedBinding={delegatedBinding}
        visible
        onClose={() => undefined}
        onToggleDone={() => undefined}
        onDeferTomorrow={() => undefined}
        onChangePriority={() => undefined}
        onFilterByProject={(p) => filteredProjects.push(p.id)}
        onOpenDelegate={(b) => openedBindings.push(b.id)}
      />,
    );
    activeScreen = screen;

    expect(screen.getByText("KRN-7")).toBeTruthy();
    expect(screen.getByText("In Progress")).toBeTruthy();
    expect(screen.getByText("Alice")).toBeTruthy();

    await screen.press(screen.getByTestId("task-detail-project-chip"));
    expect(filteredProjects).toEqual(["prj_kernel"]);

    await screen.press(screen.getByTestId("task-detail-delegate-chip"));
    expect(openedBindings).toEqual(["thr_delegate"]);
  });

  test("toMobileCanvasInitMessage omits anchorKind='entity' comments so native bridge payload validates", () => {
    const doc: DocumentRecord = {
      id: asDocumentId("doc_bridge"),
      workspaceId: WS_ID,
      spaceId: SPC_ID,
      kind: "article",
      visibility: "user",
      title: "Bridge Doc",
      slug: "bridge-doc",
      dailyDate: null,
      excerpt: "",
      tags: [],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      contentMarkdown: "Sample prose",
      contentText: "Sample prose",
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
    };
    const comments: readonly EntityCommentRecord[] = [
      {
        id: asEntityCommentId("cmt_doc"),
        workspaceId: WS_ID,
        spaceId: SPC_ID,
        targetType: "document",
        targetId: doc.id,
        parentId: null,
        anchorKind: "entity",
        color: "sky",
        anchor: null,
        bodyMarkdown: "Document discussion",
        authorType: "human",
        authorId: null,
        authorName: "Alice",
        trustTier: "owner_authored",
        bindingId: null,
        wakeEventId: null,
        sentToAgentAt: null,
        status: "open",
        resolvedAt: null,
        resolvedByType: null,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
      {
        id: asEntityCommentId("cmt_quote"),
        workspaceId: WS_ID,
        spaceId: SPC_ID,
        targetType: "document",
        targetId: doc.id,
        parentId: null,
        anchorKind: "text_quote",
        color: "amber",
        anchor: { quote: "Sample" },
        bodyMarkdown: "",
        authorType: "human",
        authorId: null,
        authorName: "Alice",
        trustTier: "owner_authored",
        bindingId: null,
        wakeEventId: null,
        sentToAgentAt: null,
        status: "open",
        resolvedAt: null,
        resolvedByType: null,
        version: 1,
        createdAt: NOW,
        updatedAt: NOW,
        deletedAt: null,
      },
    ];
    const theme = buildMobileTheme({ preference: "light" });
    const msg = toMobileCanvasInitMessage({
      document: doc,
      theme: buildThemePayloadFromMobileTheme(theme),
      mode: "read",
      comments,
    });
    expect(msg.comments.map((c) => c.id)).toEqual(["cmt_quote"]);
    const parsed = parseMobileHostMessage(JSON.stringify(msg));
    expect(parsed).not.toBeNull();
    expect(parsed?.kind).toBe("init");
  });
});
