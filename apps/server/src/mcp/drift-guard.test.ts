import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  asApiTokenId,
  asDocumentArtifactId,
  asDocumentId,
  asHighlightId,
  asOutlineNodeId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  createId,
  ID_PREFIXES,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  type AdeThreadBinding,
  type DocumentArtifact,
  type DocumentHighlight,
  type DocumentRecord,
  type DocumentSummary,
  type OutlineNode,
  type Space,
  type WorkspaceTaskItem,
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
  DOCUMENT_ARTIFACT_MCP_FIELD_POLICY,
  DOCUMENT_HIGHLIGHT_MCP_FIELD_POLICY,
  DOCUMENT_READ_MCP_FIELD_POLICY,
  DOCUMENT_SUMMARY_MCP_FIELD_POLICY,
  OUTLINE_NODE_MCP_FIELD_POLICY,
  projectArtifactForMcp,
  projectDocumentReadForMcp,
  projectDocumentReceiptForMcp,
  projectDocumentSummaryForMcp,
  projectHighlightForMcp,
  projectOutlineNodeForMcp,
  projectSpaceForMcp,
  projectTaskItemForMcp,
  projectThreadBindingForMcp,
  SPACE_MCP_FIELD_POLICY,
  TASK_FLATTENED_MCP_FIELD_POLICY,
  THREAD_BINDING_MCP_FIELD_POLICY,
  WORKSPACE_TASK_ITEM_MCP_FIELD_POLICY,
  type McpFieldProjectionPolicy,
} from "./projections.ts";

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
  test("REST_OP_MCP_COVERAGE maps every RestUseCaseOp to a valid MCP tool or explicit rest_only reason", () => {
    const entries: ReadonlyArray<readonly [string, RestOpMcpCoverageEntry]> =
      Object.entries(REST_OP_MCP_COVERAGE);
    expect(entries.length).toBeGreaterThanOrEqual(40);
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
    const now = "2026-12-06T00:00:00.000Z";

    const space: Space = {
      id: spaceId,
      workspaceId: wsId,
      parentId: null,
      slug: "research",
      name: "Research",
      icon: "BookOpen",
      color: "emerald",
      defaultKind: "article",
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
      sourceDocId: docId,
      sourceHighlightId: asHighlightId("hl_fixture_1"),
      mirrorOfNodeId: null,
      mirrorCount: 0,
      rolledOverToDocId: null,
      priority: "p1",
      scheduledDate: "2026-12-06",
      scheduledSlot: "morning",
      scheduledStartMin: 540,
      dueDate: "2026-12-10",
      durationMin: 30,
      recurrenceRule: "FREQ=WEEKLY",
      completedAt: null,
      spawnedNextNodeId: null,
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

    const highlight: DocumentHighlight = {
      id: asHighlightId("hl_fixture_1"),
      workspaceId: wsId,
      documentId: docId,
      anchorKind: "quote",
      quote: "exact quote",
      prefixContext: "before ",
      suffixContext: " after",
      color: "amber",
      noteMarkdown: "marginalia",
      bindingId,
      status: "open",
      anchorStatus: "anchored",
      resolvedAt: null,
      resolvedByType: null,
      commentCount: 2,
      createdAt: now,
      updatedAt: now,
    };
    assertProjectionMatchesPolicy(
      "DocumentHighlight",
      DOCUMENT_HIGHLIGHT_MCP_FIELD_POLICY,
      projectHighlightForMcp(highlight, "concise"),
      projectHighlightForMcp(highlight, "detailed"),
    );

    const binding: AdeThreadBinding = {
      id: bindingId,
      workspaceId: wsId,
      documentId: docId,
      documentTitle: "Fixture Doc",
      nodeId,
      selectionAnchor: { quote: "exact quote" },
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
      runningSince: now,
      parentBindingId: asThreadBindingId("thr_parent_1"),
      progressSteps: [
        { id: createId(ID_PREFIXES.agentStep), label: "Step 1", status: "completed" },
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

    // Task item projection: concise omits nested node/bindings/tags; detailed projects them via child policies
    const taskItem: WorkspaceTaskItem = {
      sourceEngine: "outline",
      node: outlineNode,
      document: {
        id: docId,
        spaceId,
        kind: "outline",
        title: "Fixture Doc",
        dailyDate: "2026-12-06",
        tags: ["research"],
      },
      bindings: [binding],
      subtasks: [{ ...outlineNode, id: asOutlineNodeId("nod_sub_1"), checked: true }],
    };
    const conciseTask = projectTaskItemForMcp(taskItem, "concise");
    const detailedTask = projectTaskItemForMcp(taskItem, "detailed");
    assertProjectionMatchesPolicy(
      "WorkspaceTaskItem",
      {
        ...WORKSPACE_TASK_ITEM_MCP_FIELD_POLICY,
        ...TASK_FLATTENED_MCP_FIELD_POLICY,
      },
      conciseTask,
      detailedTask,
    );
    expect(detailedTask.subtaskTotal).toBe(1);
    expect(detailedTask.subtaskCompleted).toBe(1);
    expect("workspaceId" in detailedTask).toBe(false);
  });
});
