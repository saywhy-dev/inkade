import {
  asApprovalId,
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  asRevisionId,
  asSpaceId,
  asThreadBindingId,
  asUserId,
  asWorkspaceId,
  todayLocalDateString,
  type AdeThreadBinding,
  type DocumentRecord,
  type DocumentRevision,
  type OutlineNode,
  type SearchHit,
  type Space,
  type WorkspaceHighlightItem,
  type WorkspaceMembershipSummary,
  type WorkspaceTaskItem,
} from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";

export interface RecordedMockRequest {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly body: unknown;
}

export interface MobileScreenSeedData {
  readonly whoami?: WhoAmIScopeResponse | undefined;
  readonly workspaces?: readonly WorkspaceMembershipSummary[] | undefined;
  readonly spaces?: readonly Space[] | undefined;
  readonly documents?: readonly DocumentRecord[] | undefined;
  readonly dailyNodesByDate?: Readonly<Record<string, readonly OutlineNode[]>> | undefined;
  readonly tasks?: readonly WorkspaceTaskItem[] | undefined;
  readonly workspaceHighlights?: readonly WorkspaceHighlightItem[] | undefined;
  readonly revisionsByDocId?: Readonly<Record<string, readonly DocumentRevision[]>> | undefined;
  readonly threadBindings?: readonly AdeThreadBinding[] | undefined;
  readonly searchHits?: readonly SearchHit[] | undefined;
  readonly documentPageSize?: number | undefined;
}

export interface MutableMobileSeedState {
  whoami: WhoAmIScopeResponse;
  workspaces: WorkspaceMembershipSummary[];
  spaces: Space[];
  documents: DocumentRecord[];
  dailyNodesByDate: Record<string, OutlineNode[]>;
  tasks: WorkspaceTaskItem[];
  workspaceHighlights: WorkspaceHighlightItem[];
  revisionsByDocId: Record<string, DocumentRevision[]>;
  threadBindings: AdeThreadBinding[];
  searchHits: SearchHit[];
  documentPageSize: number;
  syncSeq: number;
  requests: RecordedMockRequest[];
}

export const SEED_FIXED_ISO = "2026-12-08T09:00:00.000Z";
const SEED_OLDER_ISO = "2026-11-20T08:00:00.000Z";
const WS_MAIN = asWorkspaceId("ws_main");
const WS_TEAM = asWorkspaceId("ws_team");
const USER_ID = asUserId("usr_mobile_1");
const SPC_INBOX = asSpaceId("spc_inbox");
const SPC_RESEARCH = asSpaceId("spc_research");
const DOC_ARTICLE = asDocumentId("doc_article_1");
const DOC_CLIP = asDocumentId("doc_clip_1");
const DOC_DAILY = asDocumentId("doc_daily_today");
const DOC_TRASH = asDocumentId("doc_trashed_1");

function makeSpace(id: Space["id"], slug: string, name: string, color: string, sortOrder: number): Space {
  return {
    id,
    workspaceId: WS_MAIN,
    parentId: null,
    slug,
    name,
    color,
    sortOrder,
    archivedAt: null,
    createdAt: SEED_OLDER_ISO,
    updatedAt: SEED_FIXED_ISO,
  };
}

function buildDefaultAuth(): {
  readonly workspaces: WorkspaceMembershipSummary[];
  readonly spaces: Space[];
  readonly whoami: WhoAmIScopeResponse;
} {
  const workspaces: WorkspaceMembershipSummary[] = [
    { workspaceId: WS_MAIN, slug: "personal-hq", name: "Personal HQ", role: "owner", ownerUserId: USER_ID, memberCount: 2, createdAt: SEED_OLDER_ISO },
    { workspaceId: WS_TEAM, slug: "enterprise-ops", name: "Enterprise Ops", role: "admin", ownerUserId: USER_ID, memberCount: 8, createdAt: SEED_OLDER_ISO },
  ];
  const spaces: Space[] = [
    makeSpace(SPC_INBOX, "inbox", "Inbox", "indigo", 0),
    makeSpace(SPC_RESEARCH, "research", "Research", "emerald", 1),
  ];
  const whoami: WhoAmIScopeResponse = {
    workspaceId: WS_MAIN,
    serverInstanceId: "srv_mobile_test",
    principalKind: "user",
    tokenId: null,
    tokenName: "Alice Mobile",
    userId: USER_ID,
    scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
    visibleSpaces: spaces,
    effectiveSummary: {
      permission: "write",
      allowedSpaceIds: "*",
      includeDescendants: true,
      tagAllowlist: null,
      allowedKinds: null,
      denyHardDelete: false,
    },
    workspaces,
  };
  return { workspaces, spaces, whoami };
}

function makeBaseDoc(
  overrides: Partial<DocumentRecord> & Pick<DocumentRecord, "id" | "spaceId" | "kind" | "title" | "slug" | "contentMarkdown">,
): DocumentRecord {
  const { id, spaceId, kind, title, slug, contentMarkdown, ...rest } = overrides;
  return {
    id,
    workspaceId: WS_MAIN,
    spaceId,
    kind,
    visibility: "user",
    title,
    slug,
    dailyDate: null,
    contentMarkdown,
    contentText: contentMarkdown,
    excerpt: contentMarkdown.slice(0, 120),
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: SEED_OLDER_ISO,
    updatedAt: SEED_FIXED_ISO,
    ...rest,
  };
}

function buildDefaultDocuments(today: string): DocumentRecord[] {
  return [
    makeBaseDoc({
      id: DOC_ARTICLE,
      spaceId: SPC_RESEARCH,
      kind: "article",
      title: "Mobile Architecture Blueprint",
      slug: "mobile-architecture-blueprint",
      contentMarkdown: "# Mobile Architecture Blueprint\n\nOffline-first sync notes.",
      excerpt: "Offline-first sync notes.",
      tags: ["mobile", "architecture"],
      version: 2,
      updatedAt: SEED_OLDER_ISO,
    }),
    makeBaseDoc({
      id: DOC_CLIP,
      spaceId: SPC_INBOX,
      kind: "clip",
      title: "React Native Performance Deep Dive",
      slug: "rn-perf-deep-dive",
      sourceUrl: "https://reactnative.dev/blog/performance",
      contentMarkdown: "Key takeaways on native frame budgets.",
      tags: ["inbox", "clip"],
      unreadAgentUpdate: true,
      createdAt: SEED_FIXED_ISO,
    }),
    makeBaseDoc({
      id: DOC_DAILY,
      spaceId: SPC_INBOX,
      kind: "outline",
      title: today,
      slug: `daily-${today}`,
      dailyDate: today,
      contentMarkdown: "- Ship mobile component test suite",
      tags: ["daily"],
      createdAt: SEED_FIXED_ISO,
    }),
    makeBaseDoc({
      id: DOC_TRASH,
      spaceId: SPC_RESEARCH,
      kind: "article",
      title: "Archived Legacy Draft",
      slug: "archived-legacy-draft",
      contentMarkdown: "Old draft ready for restore.",
      trashedAt: SEED_FIXED_ISO,
    }),
  ];
}

function buildDefaultNodesAndTasks(today: string): {
  readonly dailyNode: OutlineNode;
  readonly tasks: WorkspaceTaskItem[];
  readonly workspaceHighlights: WorkspaceHighlightItem[];
} {
  const dailyNode: OutlineNode = {
    id: asOutlineNodeId("nod_daily_1"),
    documentId: DOC_DAILY,
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "Ship mobile component test suite",
    contentText: "Ship mobile component test suite",
    noteMarkdown: "",
    noteText: "",
    checked: false,
    scheduledDate: today,
    priority: "p1",
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    createdAt: SEED_FIXED_ISO,
    updatedAt: SEED_FIXED_ISO,
    deletedAt: null,
  };
  const tasks: WorkspaceTaskItem[] = [
    {
      sourceEngine: "outline",
      node: dailyNode,
      document: { id: DOC_DAILY, title: today, kind: "outline", spaceId: SPC_INBOX, dailyDate: today, tags: ["daily"] },
      bindings: [],
    },
    {
      sourceEngine: "outline",
      node: {
        ...dailyNode,
        id: asOutlineNodeId("nod_task_done"),
        orderKey: "a1",
        contentMarkdown: "Verify zero cross-test pollution",
        contentText: "Verify zero cross-test pollution",
        checked: true,
        priority: "p2",
      },
      document: {
        id: DOC_ARTICLE,
        title: "Mobile Architecture Blueprint",
        kind: "article",
        spaceId: SPC_RESEARCH,
        dailyDate: null,
        tags: ["mobile"],
      },
      bindings: [],
    },
  ];
  const workspaceHighlights: WorkspaceHighlightItem[] = [
    {
      id: asHighlightId("hl_mobile_1"),
      workspaceId: WS_MAIN,
      documentId: DOC_ARTICLE,
      anchorKind: "quote",
      quote: "Offline-first sync preserves every user edit.",
      prefixContext: "",
      suffixContext: "",
      color: "amber",
      noteMarkdown: "Keep this invariant verified in CI.",
      bindingId: null,
      status: "open",
      resolvedAt: null,
      resolvedByType: null,
      createdAt: SEED_FIXED_ISO,
      updatedAt: SEED_FIXED_ISO,
      documentTitle: "Mobile Architecture Blueprint",
      documentKind: "article",
      spaceId: SPC_RESEARCH,
      documentTags: ["mobile"],
    },
  ];
  return { dailyNode, tasks, workspaceHighlights };
}

function buildDefaultRevisionsAndThreads(): {
  readonly revisionsByDocId: Record<string, DocumentRevision[]>;
  readonly threadBindings: AdeThreadBinding[];
  readonly searchHits: SearchHit[];
} {
  const revisionsByDocId: Record<string, DocumentRevision[]> = {
    [DOC_ARTICLE]: [
      {
        id: asRevisionId("rev_2"),
        documentId: DOC_ARTICLE,
        version: 2,
        contentMarkdown: "# Mobile Architecture Blueprint\n\nOffline-first sync notes.",
        changeSummary: "Added offline-first section",
        actorType: "human",
        actorId: USER_ID,
        createdAt: SEED_FIXED_ISO,
      },
      {
        id: asRevisionId("rev_1"),
        documentId: DOC_ARTICLE,
        version: 1,
        contentMarkdown: "# Mobile Architecture Blueprint\n\nInitial outline.",
        changeSummary: "Initial draft",
        actorType: "agent",
        actorId: null,
        createdAt: SEED_OLDER_ISO,
      },
    ],
  };
  const threadBindings: AdeThreadBinding[] = [
    {
      id: asThreadBindingId("thr_approval_1"),
      workspaceId: WS_MAIN,
      documentId: DOC_ARTICLE,
      documentTitle: "Mobile Architecture Blueprint",
      nodeId: null,
      selectionAnchor: null,
      adeKind: "codex",
      externalWorkspaceId: null,
      externalThreadId: "ext_thr_1",
      deepLink: null,
      title: "Refactor Mobile Sync Controller",
      status: "waiting_input",
      lastSummary: "Ready to update transport retries after approval.",
      unreadResult: true,
      lastSyncedAt: SEED_FIXED_ISO,
      createdAt: SEED_FIXED_ISO,
      pendingApproval: {
        id: asApprovalId("apr_1"),
        action: "Patch transport retries",
        risk: "medium",
        context: "Requires human approval before editing core sync loop",
        decision: null,
      },
    },
    {
      id: asThreadBindingId("thr_running_1"),
      workspaceId: WS_MAIN,
      documentId: DOC_CLIP,
      documentTitle: "React Native Performance Deep Dive",
      nodeId: null,
      selectionAnchor: null,
      adeKind: "claude-code",
      externalWorkspaceId: null,
      externalThreadId: "ext_thr_2",
      deepLink: null,
      title: "Summarize Clip Benchmarks",
      status: "running",
      lastSummary: "Extracting startup timings from clipped benchmarks.",
      unreadResult: false,
      lastSyncedAt: SEED_FIXED_ISO,
      createdAt: SEED_FIXED_ISO,
    },
  ];
  const searchHits: SearchHit[] = [{
    entityType: "document", documentId: DOC_ARTICLE, nodeId: null, spaceId: SPC_RESEARCH,
    kind: "article", title: "Mobile Architecture Blueprint",
    snippet: "Offline-first sync notes for native mobile screens.",
    tags: ["mobile", "architecture"], score: 10, updatedAt: SEED_FIXED_ISO,
  }];
  return { revisionsByDocId, threadBindings, searchHits };
}

export function createMobileSeedState(overrides?: MobileScreenSeedData): MutableMobileSeedState {
  const today = todayLocalDateString();
  const auth = buildDefaultAuth();
  const docs = buildDefaultDocuments(today);
  const { dailyNode, tasks, workspaceHighlights } = buildDefaultNodesAndTasks(today);
  const { revisionsByDocId, threadBindings, searchHits } = buildDefaultRevisionsAndThreads();

  const dailyMap: Record<string, OutlineNode[]> = {};
  const srcDaily = overrides?.dailyNodesByDate ?? { [today]: [dailyNode] };
  for (const [date, nodes] of Object.entries(srcDaily)) dailyMap[date] = [...nodes];

  const revMap: Record<string, DocumentRevision[]> = {};
  const srcRevs = overrides?.revisionsByDocId ?? revisionsByDocId;
  for (const [docId, revs] of Object.entries(srcRevs)) revMap[docId] = [...revs];

  return {
    whoami: overrides?.whoami ?? auth.whoami,
    workspaces: [...(overrides?.workspaces ?? auth.workspaces)],
    spaces: [...(overrides?.spaces ?? auth.spaces)],
    documents: [...(overrides?.documents ?? docs)],
    dailyNodesByDate: dailyMap,
    tasks: [...(overrides?.tasks ?? tasks)],
    workspaceHighlights: [...(overrides?.workspaceHighlights ?? workspaceHighlights)],
    revisionsByDocId: revMap,
    threadBindings: [...(overrides?.threadBindings ?? threadBindings)],
    searchHits: [...(overrides?.searchHits ?? searchHits)],
    documentPageSize: overrides?.documentPageSize ?? 50,
    syncSeq: 1,
    requests: [],
  };
}
