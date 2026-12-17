import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asApiTokenId,
  asDocumentArtifactId,
  asDocumentId,
  asEntityCommentId,
  asLinkId,
  asOutlineNodeId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asThreadBindingId,
  asUserId,
  asWakeEventId,
  asWorkflowStateId,
  asWorkspaceId,
  createId,
  ID_PREFIXES,
  INKADE_MCP_TOOL_NAMES,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  type AdeThreadBinding,
  type DocumentArtifact,
  type DocumentRecord,
  type DocumentSummary,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type OutlineNode,
  type ProjectRecord,
  type Space,
  type TaskRecord,
} from "@inkade/core";
import { createInkadeApp } from "../app.ts";
import { buildSpacePathIndex } from "../lib/space-tree-utils.ts";
import {
  REST_OP_MCP_COVERAGE,
  REST_ROUTE_MCP_COVERAGE,
  type RestOpMcpCoverageEntry,
  type RestRouteMcpCoverageEntry,
} from "./coverage.ts";
import { SHOW_INKADE_VIEW_TOOL_NAME } from "./mcp-apps.ts";
import {
  DOCUMENT_READ_MCP_FIELD_POLICY,
  DOCUMENT_SUMMARY_MCP_FIELD_POLICY,
  OUTLINE_NODE_MCP_FIELD_POLICY,
  projectDocumentReadForMcp,
  projectDocumentReceiptForMcp,
  projectDocumentSummaryForMcp,
  projectOutlineNodeForMcp,
  projectSpaceForMcp,
  SPACE_MCP_FIELD_POLICY,
  type McpFieldProjectionPolicy,
} from "./projections.ts";
import {
  DOCUMENT_ARTIFACT_MCP_FIELD_POLICY,
  projectArtifactForMcp,
} from "./projections-docs.ts";
import {
  ENTITY_COMMENT_MCP_FIELD_POLICY,
  ENTITY_LINK_MCP_FIELD_POLICY,
  PROJECT_MCP_FIELD_POLICY,
  projectEntityCommentForMcp,
  projectEntityLinkForMcp,
  projectProjectForMcp,
  projectTaskForMcp,
  projectThreadBindingForMcp,
  TASK_MCP_FIELD_POLICY,
  THREAD_BINDING_MCP_FIELD_POLICY,
} from "./projections-entities.ts";

function assertProjectionMatchesPolicy(
  entityName: string,
  policy: Readonly<Record<string, McpFieldProjectionPolicy>>,
  conciseObj: Record<string, unknown>,
  detailedObj: Record<string, unknown>,
  allowedExtraKeys: readonly string[] = [],
): void {
  const errors: string[] = [];
  const extraSet = new Set(allowedExtraKeys);

  for (const [key, rule] of Object.entries(policy)) {
    const inConcise = Object.prototype.hasOwnProperty.call(conciseObj, key);
    const inDetailed = Object.prototype.hasOwnProperty.call(detailedObj, key);

    if (rule === "concise") {
      if (!inConcise) errors.push(`${entityName}.${key} policy="concise" missing from concise projection`);
      if (!inDetailed) errors.push(`${entityName}.${key} policy="concise" missing from detailed projection`);
    } else if (rule === "detailed") {
      if (inConcise) errors.push(`${entityName}.${key} policy="detailed" leaked into concise projection`);
      if (!inDetailed) errors.push(`${entityName}.${key} policy="detailed" missing from detailed projection`);
    } else if (rule.startsWith("omitted:")) {
      if (inConcise) errors.push(`${entityName}.${key} policy="${rule}" leaked into concise projection`);
      if (inDetailed) errors.push(`${entityName}.${key} policy="${rule}" leaked into detailed projection`);
    }
  }

  for (const key of Object.keys(conciseObj)) {
    if (!Object.prototype.hasOwnProperty.call(policy, key) && !extraSet.has(key)) {
      errors.push(`${entityName}.${key} undeclared extra key leaked into concise projection`);
    }
  }
  for (const key of Object.keys(detailedObj)) {
    if (!Object.prototype.hasOwnProperty.call(policy, key) && !extraSet.has(key)) {
      errors.push(`${entityName}.${key} undeclared extra key leaked into detailed projection`);
    }
  }

  expect(errors).toEqual([]);
}

describe("Server MCP V2 Drift Guards (REST Coverage + Entity Projections)", () => {
  test("REST_OP_MCP_COVERAGE maps every REST write op to a valid MCP tool or explicit rest_only reason", () => {
    const entries: ReadonlyArray<readonly [string, RestOpMcpCoverageEntry]> =
      Object.entries(REST_OP_MCP_COVERAGE);
    expect(entries.length).toBeGreaterThanOrEqual(35);
    for (const [restOp, entry] of entries) {
      if (entry.status === "exposed") {
        expect(entry.mcpTool in INKADE_TOOL_DEFINITIONS_BY_NAME).toBe(true);
      } else {
        expect(entry.reason.trim().length).toBeGreaterThan(0);
      }
      expect(restOp.length).toBeGreaterThan(0);
    }
  });

  test("REST_ROUTE_MCP_COVERAGE covers every mounted HTTP route in createInkadeApp()", async () => {
    const dir = mkdtempSync(join(tmpdir(), "inkade-route-coverage-"));
    const inst = createInkadeApp({
      dbPath: join(dir, "db.sqlite"),
      dataDir: dir,
      localAutoAuth: true,
    });
    try {
      await inst.ready;
      const mountedRoutes = [
        ...new Set(
          inst.app.routes
            .filter((route) => !["ALL", "USE"].includes(route.method) && !route.path.includes("*"))
            .map((route) => `${route.method} ${route.path}`),
        ),
      ];
      const coverageMap: Readonly<Record<string, RestRouteMcpCoverageEntry>> = REST_ROUTE_MCP_COVERAGE;
      const missingRoutes = mountedRoutes.filter((routeKey) => !(routeKey in coverageMap));
      expect(missingRoutes).toEqual([]);

      for (const [routeKey, entry] of Object.entries(coverageMap)) {
        if (entry.status === "exposed") {
          expect(
            entry.mcpTool in INKADE_TOOL_DEFINITIONS_BY_NAME ||
              entry.mcpTool === SHOW_INKADE_VIEW_TOOL_NAME,
          ).toBe(true);
        } else {
          expect(entry.reason.trim().length).toBeGreaterThan(0);
        }
        expect(routeKey.length).toBeGreaterThan(0);
      }
    } finally {
      inst.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("every entity projector strictly obeys its compile-time McpFieldProjectionPolicy (concise / detailed / omitted)", () => {
    const wsId = asWorkspaceId("ws_default");
    const spaceId = asSpaceId("spc_research");
    const docId = asDocumentId("doc_fixture_1");
    const nodeId = asOutlineNodeId("nod_fixture_1");
    const bindingId = asThreadBindingId("thr_fixture_1");
    const projectId = asProjectId("prj_fixture_1");
    const taskId = asTaskId("tsk_fixture_1");
    const commentId = asEntityCommentId("cmt_fixture_1");
    const linkId = asLinkId("lnk_fixture_1");
    const userId = asUserId("usr_fixture_1");
    const now = "2026-12-06T00:00:00.000Z";
    expect(INKADE_MCP_TOOL_NAMES).toHaveLength(40);

    const space: Space = {
      id: spaceId,
      workspaceId: wsId,
      parentId: asSpaceId("spc_root"),
      slug: "research",
      name: "Research",
      icon: "BookOpen",
      color: "emerald",
      defaultKind: "article",
      guidanceDocId: docId,
      sortOrder: 1,
      archivedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    const pathIndex = buildSpacePathIndex([space]);
    assertProjectionMatchesPolicy(
      "Space",
      SPACE_MCP_FIELD_POLICY,
      projectSpaceForMcp(space, pathIndex, "concise"),
      projectSpaceForMcp(space, pathIndex, "detailed"),
      ["path"],
    );

    const docSummary: DocumentSummary = {
      id: docId,
      workspaceId: wsId,
      spaceId,
      kind: "article",
      visibility: "user",
      trustTier: "owner_authored",
      ownerAttestedAt: now,
      ownerAttestedBy: userId,
      ownerAttestedHash: "a".repeat(64),
      triage: { archived: false, snoozedUntil: null, markedUnread: false, noteMarkdown: "note" },
      title: "Fixture Doc",
      slug: "fixture-doc",
      icon: "📐",
      docStatus: "active",
      dailyDate: "2026-12-06",
      excerpt: "Short summary excerpt.",
      tags: ["research"],
      sourceUrl: "https://example.com/article",
      sourceMeta: { domain: "example.com" },
      properties: { status: "active" },
      version: 2,
      pinned: true,
      unreadAgentUpdate: true,
      lastEditedByType: "agent",
      trashedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    assertProjectionMatchesPolicy(
      "DocumentSummary",
      DOCUMENT_SUMMARY_MCP_FIELD_POLICY,
      projectDocumentSummaryForMcp(docSummary, "concise"),
      projectDocumentSummaryForMcp(docSummary, "detailed"),
      ["uri"],
    );

    const docRecord: DocumentRecord = {
      ...docSummary,
      contentMarkdown: "# Fixture Doc\n\nBody text.",
      contentText: "Fixture Doc Body text.",
    };
    assertProjectionMatchesPolicy(
      "DocumentRecord",
      DOCUMENT_READ_MCP_FIELD_POLICY,
      projectDocumentReadForMcp(docRecord, { format: "concise", maxChars: 20_000 }),
      projectDocumentReadForMcp(docRecord, { format: "detailed", maxChars: 20_000 }),
      ["uri", "headings", "truncated", "totalChars", "returnedChars", "truncationHint"],
    );

    // Receipt projection: strips workspaceId & contentText, omits contentMarkdown unless requested
    const receiptCompact = projectDocumentReceiptForMcp(docRecord);
    expect(receiptCompact.uri).toBe(`inkade://doc/${docId}`);
    expect("workspaceId" in receiptCompact).toBe(false);
    expect("contentText" in receiptCompact).toBe(false);
    expect("contentMarkdown" in receiptCompact).toBe(false);
    const receiptWithContent = projectDocumentReceiptForMcp(docRecord, { returnContent: true });
    expect(receiptWithContent.contentMarkdown).toBe(docRecord.contentMarkdown);
    expect("workspaceId" in receiptWithContent).toBe(false);
    expect("contentText" in receiptWithContent).toBe(false);

    const outlineNode: OutlineNode = {
      id: nodeId,
      documentId: docId,
      parentNodeId: null,
      orderKey: "a0",
      contentMarkdown: "Task item",
      contentText: "Task item",
      noteMarkdown: "Extra note",
      noteText: "Extra note",
      checked: false,
      collapsed: true,
      authorType: "agent",
      authorId: asApiTokenId("tok_fixture_1"),
      sourceBindingId: bindingId,
      mirrorOfNodeId: null,
      mirrorCount: 0,
      rolledOverToDocId: null,
      embeddedEntity: { entityType: "task", entityId: taskId },
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    assertProjectionMatchesPolicy(
      "OutlineNode",
      OUTLINE_NODE_MCP_FIELD_POLICY,
      projectOutlineNodeForMcp(outlineNode, "concise"),
      projectOutlineNodeForMcp(outlineNode, "detailed"),
    );

    const entityComment: EntityCommentRecord = {
      id: commentId,
      workspaceId: wsId,
      spaceId,
      targetType: "document",
      targetId: docId,
      parentId: asEntityCommentId("cmt_fixture_parent"),
      anchorKind: "text_quote",
      color: "amber",
      anchor: { quote: "exact quote", prefixContext: "before ", suffixContext: " after", anchorStatus: "anchored" },
      bodyMarkdown: "marginalia",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: userId,
      authorName: "Owner",
      bindingId,
      wakeEventId: asWakeEventId("wke_fixture_1"),
      sentToAgentAt: now,
      resolvedAt: now,
      resolvedByType: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    assertProjectionMatchesPolicy(
      "EntityCommentRecord",
      ENTITY_COMMENT_MCP_FIELD_POLICY,
      projectEntityCommentForMcp(entityComment, "concise"),
      projectEntityCommentForMcp(entityComment, "detailed"),
      ["uri"],
    );

    const binding: AdeThreadBinding = {
      id: bindingId,
      workspaceId: wsId,
      spaceId,
      target: { entityType: "document", entityId: docId },
      targetTitle: "Fixture Doc",
      anchor: { quote: "exact quote" },
      adeKind: "codex",
      externalWorkspaceId: "ws_ext_1",
      externalThreadId: "thr_ext_1",
      deepLink: "codex://thread/1",
      title: "Research Thread",
      status: "running",
      lastSummary: "Working",
      unreadResult: false,
      lastSyncedAt: now,
      createdAt: now,
      createdByTokenId: createId(ID_PREFIXES.apiToken),
      tokenScopeSummary: {
        permission: "write",
        readOnly: false,
        allSpaces: false,
        spaceCount: 1,
        includeDescendants: true,
        tagAllowlistCount: null,
        allowedEntityTypes: null,
        allowedTrustTiers: null,
        denyHardDelete: true,
        allowGovernanceMutation: false,
      },
      runningSince: now,
      parentBindingId: asThreadBindingId("thr_parent_1"),
      progressSteps: [
        { id: createId(ID_PREFIXES.agentStep), label: "Step 1", status: "completed" },
      ],
      activities: [
        { id: "act_1", kind: "action", summary: "Read file", createdAt: now },
      ],
      pendingApproval: { id: createId(ID_PREFIXES.approval), action: "Confirm", risk: "low" },
      steeringQueue: [
        {
          id: createId(ID_PREFIXES.steeringNote),
          text: "Check edge cases",
          mode: "queued",
          createdAt: now,
        },
      ],
      lastAckAt: now,
      cancelRequestedAt: now,
      leaseExpiresAt: now,
      releasedAt: now,
    };
    assertProjectionMatchesPolicy(
      "AdeThreadBinding",
      THREAD_BINDING_MCP_FIELD_POLICY,
      projectThreadBindingForMcp(binding, "concise"),
      projectThreadBindingForMcp(binding, "detailed"),
    );

    const artifact: DocumentArtifact = {
      id: asDocumentArtifactId("art_fixture_1"),
      workspaceId: wsId,
      documentId: docId,
      title: "Artifact Fixture",
      htmlSource: "<!doctype html><html><body>Hi</body></html>",
      capabilities: { theme: true, sources: true, comment: false, network: "none" },
      sources: [{ kind: "document", documentId: docId }],
      fallbackMarkdown: "Fallback",
      heightPx: 420,
      sha256: "abc123",
      version: 1,
      createdAt: now,
      updatedAt: now,
      deletedAt: null,
    };
    const projectedArtifact = projectArtifactForMcp(artifact);
    assertProjectionMatchesPolicy(
      "DocumentArtifact",
      DOCUMENT_ARTIFACT_MCP_FIELD_POLICY,
      projectedArtifact,
      projectedArtifact,
      ["sourcesCount"],
    );

    const task: TaskRecord = {
      id: taskId,
      workspaceId: wsId,
      spaceId,
      projectId,
      milestoneId: createId(ID_PREFIXES.projectMilestone),
      parentTaskId: createId(ID_PREFIXES.task),
      treeDepth: 1,
      sequenceNumber: 42,
      taskKey: "RES-42",
      orderKey: "a0",
      title: "Ship MCP V2.5",
      descriptionMarkdown: "Verify projections",
      descriptionText: "Verify projections",
      statusId: asWorkflowStateId("wst_fixture_1"),
      cancelRevertStatusId: asWorkflowStateId("wst_fixture_0"),
      priority: "p1",
      assigneeId: userId,
      delegatedBindingId: bindingId,
      reporterId: userId,
      estimate: 3,
      scheduledDate: "2026-12-06",
      scheduledEndDate: "2026-12-09",
      scheduledSlot: "morning",
      scheduledStartMin: 540,
      durationMin: 30,
      dueDate: "2026-12-10",
      dueTimeMin: 600,
      timezone: "UTC",
      recurrenceRule: "weekly",
      recurrenceMode: "schedule",
      spawnedNextTaskId: createId(ID_PREFIXES.task),
      sourceKind: "native",
      trustTier: "owner_authored",
      properties: { area: "kernel" },
      tags: ["research"],
      version: 1,
      completedAt: now,
      canceledAt: now,
      trashedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    assertProjectionMatchesPolicy(
      "TaskRecord",
      TASK_MCP_FIELD_POLICY,
      projectTaskForMcp(task, "concise"),
      projectTaskForMcp(task, "detailed"),
      ["uri"],
    );

    const project: ProjectRecord = {
      id: projectId,
      workspaceId: wsId,
      spaceId,
      slug: "kernel-v2",
      keyPrefix: "KRN",
      name: "Kernel V2",
      summary: "Enterprise kernel",
      icon: "Rocket",
      color: "indigo",
      status: "in_progress",
      leadId: userId,
      descriptionDocId: docId,
      guidanceDocId: docId,
      startDate: "2026-12-01",
      targetDate: "2026-12-31",
      properties: { tier: "p0" },
      sortOrder: 1,
      version: 1,
      archivedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    assertProjectionMatchesPolicy(
      "ProjectRecord",
      PROJECT_MCP_FIELD_POLICY,
      projectProjectForMcp(project, "concise"),
      projectProjectForMcp(project, "detailed"),
      ["uri", "contextUri"],
    );

    const link: EntityLinkRecord = {
      id: linkId,
      workspaceId: wsId,
      srcType: "task",
      srcId: taskId,
      srcSpaceId: spaceId,
      dstType: "document",
      dstId: docId,
      dstSpaceId: spaceId,
      dstUnresolvedKey: "doc_key",
      relationKind: "blocks",
      anchor: { quote: "block" },
      reanchorStatus: "anchored",
      version: 1,
      createdAt: now,
      updatedAt: now,
    };
    assertProjectionMatchesPolicy(
      "EntityLinkRecord",
      ENTITY_LINK_MCP_FIELD_POLICY,
      projectEntityLinkForMcp(link, "concise"),
      projectEntityLinkForMcp(link, "detailed"),
      ["uri"],
    );
  });
});
