import {
  asApprovalId,
  asDocumentId,
  asRevisionId,
  asSpaceId,
  asThreadBindingId,
  asUserId,
  asWorkspaceId,
  todayLocalDateString,
  type AdeThreadBinding,
  type AgentBriefingRunRecord,
  type AuditBatchDigestSummary,
  type DocumentRecord,
  type DocumentRevision,
  type DocumentTemplate,
  type EntityCommentListItem,
  type EntityLinkRecord,
  type InboxFeedItem,
  type OutlineNode,
  type ProjectMilestoneRecord,
  type ProjectRecord,
  type SavedView,
  type SearchHit,
  type Space,
  type StorageBucketsResponse,
  type TaskRecord,
  type WorkflowStateRecord,
  type WorkspaceMembershipSummary,
} from "@inkade/core";
import type { WhoAmIScopeResponse } from "@inkade/sdk";
import { buildDefaultNodesAndTasks } from "./rn-mock-domain-fixtures.ts";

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
  readonly templates?: readonly DocumentTemplate[] | undefined;
  readonly dailyNodesByDate?: Readonly<Record<string, readonly OutlineNode[]>> | undefined;
  readonly tasks?: readonly TaskRecord[] | undefined;
  readonly workflowStates?: readonly WorkflowStateRecord[] | undefined;
  readonly projects?: readonly ProjectRecord[] | undefined;
  readonly projectMilestones?: readonly ProjectMilestoneRecord[] | undefined;
  readonly savedViews?: readonly SavedView[] | undefined;
  readonly entityLinks?: readonly EntityLinkRecord[] | undefined;
  readonly entityComments?: readonly EntityCommentListItem[] | undefined;
  readonly revisionsByDocId?: Readonly<Record<string, readonly DocumentRevision[]>> | undefined;
  readonly threadBindings?: readonly AdeThreadBinding[] | undefined;
  readonly inboxFeedItems?: readonly InboxFeedItem[] | undefined;
  readonly briefingRuns?: readonly AgentBriefingRunRecord[] | undefined;
  readonly auditBatches?: readonly AuditBatchDigestSummary[] | undefined;
  readonly searchHits?: readonly SearchHit[] | undefined;
  readonly storageBuckets?: StorageBucketsResponse | undefined;
  readonly documentPageSize?: number | undefined;
  readonly deniedTaskIds?: readonly string[] | undefined;
  readonly taskDetailDelayMs?: number | undefined;
}

export interface MutableMobileSeedState {
  whoami: WhoAmIScopeResponse;
  workspaces: WorkspaceMembershipSummary[];
  spaces: Space[];
  documents: DocumentRecord[];
  templates: DocumentTemplate[];
  dailyNodesByDate: Record<string, OutlineNode[]>;
  outlineNodesByDocId: Record<string, OutlineNode[]>;
  tasks: TaskRecord[];
  workflowStates: WorkflowStateRecord[];
  projects: ProjectRecord[];
  projectMilestones: ProjectMilestoneRecord[];
  savedViews: SavedView[];
  entityLinks: EntityLinkRecord[];
  entityComments: EntityCommentListItem[];
  revisionsByDocId: Record<string, DocumentRevision[]>;
  threadBindings: AdeThreadBinding[];
  inboxFeedItems: InboxFeedItem[];
  briefingRuns: AgentBriefingRunRecord[];
  auditBatches: AuditBatchDigestSummary[];
  searchHits: SearchHit[];
  storageBuckets: StorageBucketsResponse | undefined;
  documentPageSize: number;
  deniedTaskIds: string[];
  taskDetailDelayMs: number;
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
    icon: null,
    defaultKind: null,
    guidanceDocId: null,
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
      allowedEntityTypes: null,
      allowedTrustTiers: null,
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
    trustTier: "owner_authored",
    ownerAttestedAt: null,
    ownerAttestedBy: null,
    ownerAttestedHash: null,
    triage: null,
    title,
    icon: null,
    docStatus: null,
    slug,
    dailyDate: null,
    contentMarkdown,
    contentText: contentMarkdown,
    excerpt: contentMarkdown.slice(0, 120),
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
      unreadAgentUpdate: false,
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
      trashGeneration: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
    }),
  ];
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
      spaceId: SPC_RESEARCH,
      target: { entityType: "document", entityId: DOC_ARTICLE },
      targetTitle: "Mobile Architecture Blueprint",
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
      lastAckAt: null,
      cancelRequestedAt: null,
      leaseExpiresAt: null,
      releasedAt: null,
      activities: [],
      pendingApproval: {
        id: asApprovalId("apr_1"),
        action: "Patch transport retries",
        risk: "medium",
        context: "Requires human approval before editing core sync loop",
        decision: null,
      },
      anchor: null,
      createdByTokenId: null,
      tokenScopeSummary: null,
      runningSince: null,
      parentBindingId: null,
      progressSteps: [],
      steeringQueue: [],
    },
    {
      id: asThreadBindingId("thr_running_1"),
      workspaceId: WS_MAIN,
      spaceId: SPC_INBOX,
      target: { entityType: "document", entityId: DOC_CLIP },
      targetTitle: "React Native Performance Deep Dive",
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
    },
  ];
  const searchHits: SearchHit[] = [{
    entityType: "document", entityId: DOC_ARTICLE, documentId: DOC_ARTICLE, nodeId: null, spaceId: SPC_RESEARCH,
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
  const { dailyNode, workflowStates, projects, tasks, entityLinks, entityComments } =
    buildDefaultNodesAndTasks(today);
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
    templates: [...(overrides?.templates ?? [])],
    dailyNodesByDate: dailyMap,
    outlineNodesByDocId: {},
    tasks: [...(overrides?.tasks ?? tasks)],
    workflowStates: [...(overrides?.workflowStates ?? workflowStates)],
    projects: [...(overrides?.projects ?? projects)],
    projectMilestones: [...(overrides?.projectMilestones ?? [])],
    savedViews: [...(overrides?.savedViews ?? [])],
    entityLinks: [...(overrides?.entityLinks ?? entityLinks)],
    entityComments: [...(overrides?.entityComments ?? entityComments)],
    revisionsByDocId: revMap,
    threadBindings: [...(overrides?.threadBindings ?? threadBindings)],
    inboxFeedItems: [...(overrides?.inboxFeedItems ?? [])],
    briefingRuns: [...(overrides?.briefingRuns ?? [])],
    auditBatches: [...(overrides?.auditBatches ?? [])],
    searchHits: [...(overrides?.searchHits ?? searchHits)],
    storageBuckets: overrides?.storageBuckets,
    documentPageSize: overrides?.documentPageSize ?? 50,
    deniedTaskIds: [...(overrides?.deniedTaskIds ?? [])],
    taskDetailDelayMs: overrides?.taskDetailDelayMs ?? 0,
    syncSeq: 1,
    requests: [],
  };
}
