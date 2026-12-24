import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import {
  approveThreadBindingInputSchema,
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
  attachEntityTagInputSchema,
  createDocumentInputSchema,
  createEntityCommentInputSchema,
  createEntityLinkInputSchema,
  createId,
  createObjectInputSchema,
  createTaskInputSchema,
  createThreadBindingInputSchema,
  delegateTaskInputSchema,
  detachEntityTagInputSchema,
  ID_PREFIXES,
  INKADE_MCP_TOOL_NAMES,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  patchThreadBindingInputSchema,
  steerThreadBindingInputSchema,
  syncMutationOpSchema,
  updateDocumentInputSchema,
  updateEntityLinkInputSchema,
  updateObjectInputSchema,
  updateTaskInputSchema,
  updateThreadBindingInputSchema,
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
import {
  attestDocumentBodySchema,
  cancelTaskDelegateBodySchema,
  cancelThreadBindingBodySchema,
  completeTaskBodySchema,
  listObjectsRouteQuerySchema,
  listTasksRouteQuerySchema,
  replyEntityCommentBodySchema,
} from "@inkade/core/validators";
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
      sourceMeta: { domain: "example.com", readingMinutes: 2 },
      readingMinutes: 2,
      properties: { status: "active" },
      version: 2,
      pinned: true,
      unreadAgentUpdate: true,
      lastEditedByType: "agent",
      trashedAt: now,
      createdAt: now,
      updatedAt: now,
      trashGeneration: null,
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

type SchemaShapeSource = z.ZodType | { readonly shape: z.ZodRawShape };

interface SchemaKeyExclusion {
  readonly key: string;
  readonly reason: string;
}

interface SchemaKeyAlias {
  readonly restKey: string;
  readonly counterpartKey: string;
  readonly reason: string;
}

interface SharedSchemaKeysPair {
  readonly name: string;
  readonly rest: SchemaShapeSource;
  readonly counterpart: SchemaShapeSource;
  readonly restLabel: string;
  readonly counterpartLabel: string;
  readonly restExclusions?: readonly SchemaKeyExclusion[] | undefined;
  readonly counterpartExclusions?: readonly SchemaKeyExclusion[] | undefined;
  readonly aliases?: readonly SchemaKeyAlias[] | undefined;
}

function excludeKeys(keys: readonly string[], reason: string): readonly SchemaKeyExclusion[] {
  return keys.map((key) => ({ key, reason }));
}

function mcpInputShape(name: keyof typeof INKADE_TOOL_DEFINITIONS_BY_NAME): SchemaShapeSource {
  return { shape: INKADE_TOOL_DEFINITIONS_BY_NAME[name].inputShape };
}

/**
 * Extracts the object field keys from a Zod schema, unwrapping Zod v4 optional/preprocess/pipe/
 * transform wrappers via `_zod.def` (with `.unwrap()` as a compatibility fallback) until a shape
 * or raw `inputShape` record is reached.
 */
function extractShapeKeys(source: SchemaShapeSource, label: string): readonly string[] {
  const shape = findZodShape(source);
  if (!shape) throw new Error(`Unable to extract object shape for ${label}`);
  return Object.keys(shape);
}

function findZodShape(value: unknown, depth = 0): Record<string, unknown> | null {
  if (depth > 8 || typeof value !== "object" || value === null) return null;
  const candidate = value as {
    readonly shape?: unknown;
    readonly inputShape?: unknown;
    readonly unwrap?: () => unknown;
    readonly _zod?: { readonly def?: Record<string, unknown> };
    readonly _def?: Record<string, unknown>;
    readonly def?: Record<string, unknown>;
  };
  if (typeof candidate.shape === "object" && candidate.shape !== null) {
    return candidate.shape as Record<string, unknown>;
  }
  if (typeof candidate.inputShape === "object" && candidate.inputShape !== null) {
    return candidate.inputShape as Record<string, unknown>;
  }
  const def = candidate._zod?.def ?? candidate._def ?? candidate.def;
  const innerCandidates: unknown[] = [];
  if (def) {
    if (def.innerType) innerCandidates.push(def.innerType);
    if (def.out) innerCandidates.push(def.out);
    if (def.in) innerCandidates.push(def.in);
  }
  if (typeof candidate.unwrap === "function") {
    try {
      innerCandidates.push(candidate.unwrap());
    } catch (error) {
      // intentional-fallback: non-unwrappable Zod wrapper has no inner shape to inspect
      void error;
    }
  }
  for (const inner of innerCandidates) {
    const found = findZodShape(inner, depth + 1);
    if (found) return found;
  }
  return null;
}

function assertExclusionsValid(
  label: string,
  keys: readonly string[],
  exclusions: readonly SchemaKeyExclusion[],
): ReadonlySet<string> {
  const keysSet = new Set(keys);
  const excluded = new Set<string>();
  for (const exclusion of exclusions) {
    if (!exclusion.reason.trim()) {
      throw new Error(`Exclusion ${label}.${exclusion.key} must carry a documented reason`);
    }
    if (excluded.has(exclusion.key)) {
      throw new Error(`Duplicate exclusion for ${label}.${exclusion.key}`);
    }
    if (!keysSet.has(exclusion.key)) {
      throw new Error(`Stale exclusion for ${label}.${exclusion.key}: key is absent from schema`);
    }
    excluded.add(exclusion.key);
  }
  return excluded;
}

function assertSharedSchemaKeysSymmetric(pair: SharedSchemaKeysPair): void {
  const restKeys = extractShapeKeys(pair.rest, pair.restLabel);
  const counterpartKeys = extractShapeKeys(pair.counterpart, pair.counterpartLabel);
  const restExcluded = assertExclusionsValid(
    pair.restLabel,
    restKeys,
    pair.restExclusions ?? [],
  );
  const counterpartExcluded = assertExclusionsValid(
    pair.counterpartLabel,
    counterpartKeys,
    pair.counterpartExclusions ?? [],
  );
  const restAliasKeys = new Set<string>();
  const counterpartAliasKeys = new Set<string>();
  for (const alias of pair.aliases ?? []) {
    if (!alias.reason.trim()) {
      throw new Error(`Alias ${pair.name} ${alias.restKey}->${alias.counterpartKey} needs a reason`);
    }
    if (!restKeys.includes(alias.restKey)) {
      throw new Error(`Alias drift for ${pair.name}: ${pair.restLabel} lacks "${alias.restKey}"`);
    }
    if (!counterpartKeys.includes(alias.counterpartKey)) {
      throw new Error(
        `Alias drift for ${pair.name}: ${pair.counterpartLabel} lacks "${alias.counterpartKey}"`,
      );
    }
    if (restExcluded.has(alias.restKey) || counterpartExcluded.has(alias.counterpartKey)) {
      throw new Error(`Alias ${pair.name} conflicts with an explicit exclusion`);
    }
    if (restAliasKeys.has(alias.restKey) || counterpartAliasKeys.has(alias.counterpartKey)) {
      throw new Error(`Duplicate alias key for ${pair.name}`);
    }
    restAliasKeys.add(alias.restKey);
    counterpartAliasKeys.add(alias.counterpartKey);
  }
  const restRemaining = restKeys.filter(
    (key) => !restExcluded.has(key) && !restAliasKeys.has(key),
  );
  const counterpartRemaining = counterpartKeys.filter(
    (key) => !counterpartExcluded.has(key) && !counterpartAliasKeys.has(key),
  );
  const counterpartSet = new Set(counterpartRemaining);
  const restSet = new Set(restRemaining);
  const missingInCounterpart = restRemaining.filter((key) => !counterpartSet.has(key)).sort();
  const unexpectedInCounterpart = counterpartRemaining
    .filter((key) => !restSet.has(key))
    .sort();
  if (missingInCounterpart.length > 0 || unexpectedInCounterpart.length > 0) {
    throw new Error(
      `Shared schema key drift for "${pair.name}" (${pair.restLabel} vs ${pair.counterpartLabel}): ` +
        `missing in ${pair.counterpartLabel}=[${missingInCounterpart.join(", ")}]; ` +
        `unexpected in ${pair.counterpartLabel}=[${unexpectedInCounterpart.join(", ")}]`,
    );
  }
}

function mcpPair(
  name: string,
  rest: SchemaShapeSource,
  restLabel: string,
  tool: keyof typeof INKADE_TOOL_DEFINITIONS_BY_NAME,
  options: Pick<SharedSchemaKeysPair, "restExclusions" | "counterpartExclusions" | "aliases"> = {},
): SharedSchemaKeysPair {
  return {
    name,
    rest,
    restLabel: `REST ${restLabel}`,
    counterpart: mcpInputShape(tool),
    counterpartLabel: `MCP ${tool}`,
    ...options,
  };
}

const SHARED_SCHEMA_PAIRS: readonly SharedSchemaKeysPair[] = [
  mcpPair("comment.create", createEntityCommentInputSchema, "createEntityCommentInputSchema", "manage_comment", {
    restExclusions: excludeKeys(["authorType", "authorName"], "Derived server-side from authenticated principal (domain-drift SSOT)"),
    counterpartExclusions: excludeKeys(["action", "commentId", "spaceId", "status", "limit"], "MCP action/list controls and space ref; REST create derives space from target"),
    aliases: [{ restKey: "bindingId", counterpartKey: "mentionBindingId", reason: "Canonical MCP @agent binding field name (domain-drift SSOT)" }],
  }),
  mcpPair("comment.reply", replyEntityCommentBodySchema, "replyEntityCommentBodySchema", "manage_comment", {
    restExclusions: excludeKeys(["authorType", "authorName", "bindingId"], "Author fields are server-derived; REST bindingId is legacy alias of mentionBindingId"),
    counterpartExclusions: excludeKeys(["action", "commentId", "targetType", "targetId", "parentId", "spaceId", "anchorKind", "color", "anchor", "status", "limit"], "MCP manage_comment create/update/list controls; REST reply route param supplies commentId"),
  }),
  mcpPair("task.create", createTaskInputSchema, "createTaskInputSchema", "manage_task", {
    restExclusions: excludeKeys(["milestoneId", "orderKey", "estimate", "scheduledSlot", "scheduledEndDate", "scheduledStartMin", "durationMin", "dueTimeMin", "timezone", "recurrenceRule", "recurrenceMode", "sourceKind", "properties", "parseQuickSyntax", "referenceDate"], "Documented manage_task <=12 optional-param omissions owned by REST/UI (domain-drift SSOT)"),
    counterpartExclusions: excludeKeys(["action", "taskId"], "MCP action selector; REST create has no taskId path parameter"),
  }),
  mcpPair("task.update", updateTaskInputSchema, "updateTaskInputSchema", "manage_task", {
    restExclusions: excludeKeys(["milestoneId", "orderKey", "estimate", "scheduledSlot", "scheduledEndDate", "scheduledStartMin", "durationMin", "dueTimeMin", "timezone", "recurrenceRule", "recurrenceMode", "properties", "completed", "canceled", "trashed", "expectedVersion"], "Documented manage_task omissions and complete/cancel/delete action canonicalization (domain-drift SSOT)"),
    counterpartExclusions: excludeKeys(["action", "taskId"], "MCP action selector; REST taskId is a path parameter"),
  }),
  mcpPair("task.delegate", delegateTaskInputSchema, "delegateTaskInputSchema", "delegate_task", {
    counterpartExclusions: excludeKeys(["taskId"], "REST taskId is a path parameter"),
    aliases: [{ restKey: "prompt", counterpartKey: "note", reason: "MCP exposes delegation prompt as concise handoff note (domain-drift SSOT)" }],
  }),
  mcpPair("task.cancelDelegate", cancelTaskDelegateBodySchema, "cancelTaskDelegateBodySchema", "cancel_task", {
    counterpartExclusions: excludeKeys(["taskId"], "REST taskId is a path parameter"),
  }),
  // Intentional empty-intersection bidirectional drift sentinel: every key on both REST
  // `completeTaskBodySchema` and MCP `manage_task` is explicitly accounted for, so adding any
  // undeclared field on either side fails the guard and triggers sync review.
  mcpPair("task.complete", completeTaskBodySchema, "completeTaskBodySchema", "manage_task", {
    restExclusions: excludeKeys(["completed", "expectedVersion"], "MCP expresses completion via action='complete' (no boolean flag); manage_task omits expectedVersion"),
    counterpartExclusions: excludeKeys(["action", "taskId", "spaceId", "projectId", "statusId", "parentTaskId", "title", "priority", "dueDate", "scheduledDate", "assigneeId", "descriptionMarkdown", "tags"], "MCP complete action selector/path param plus flat create/update union fields unused by complete"),
  }),
  mcpPair("task.list", listTasksRouteQuerySchema, "listTasksRouteQuerySchema", "query_entities", {
    restExclusions: excludeKeys(["assigneeId", "dateBucket", "delegatedBindingId", "dueDate", "filterRules", "includeCompleted", "includeTrashed", "milestoneId", "parentTaskId", "priority", "scheduledDate", "scheduledState", "statusCategory", "today", "trashedOnly"], "Task-center filters stay REST-only on generic query_entities"),
    counterpartExclusions: excludeKeys(["entityTypes", "propertyFilters", "sortBy", "sortDir", "responseFormat"], "Generic query_entities controls beyond the task list filter subset"),
    aliases: [{ restKey: "tag", counterpartKey: "tags", reason: "REST singular tag filter maps to MCP tags array filter" }],
  }),
  mcpPair("thread.create", createThreadBindingInputSchema, "createThreadBindingInputSchema", "manage_thread_binding", {
    restExclusions: excludeKeys(["target", "spaceId", "runningSince", "unreadResult", "steeringQueue", "leaseExpiresAt"], "MCP flattens target to targetType+targetId, resolves space server-side, and manages lifecycle metadata (domain-drift SSOT)"),
    counterpartExclusions: excludeKeys(["action", "bindingId", "targetType", "targetId", "cancelRequestedAt"], "MCP action/binding selector, flattened target fields, and cancel control"),
  }),
  mcpPair("thread.update", updateThreadBindingInputSchema, "updateThreadBindingInputSchema", "manage_thread_binding", {
    restExclusions: excludeKeys(["runningSince", "unreadResult", "lastSyncedAt", "appendActivity", "steeringQueue", "lastAckAt", "leaseExpiresAt", "releasedAt"], "Server-managed lifecycle/timestamps and consolidated appendActivity (domain-drift SSOT)"),
    counterpartExclusions: excludeKeys(["action", "bindingId", "targetType", "targetId", "anchor", "adeKind", "externalWorkspaceId", "externalThreadId"], "MCP bind/claim/update/cancel action union fields outside REST update surface"),
  }),
  mcpPair("thread.patch", patchThreadBindingInputSchema, "patchThreadBindingInputSchema", "manage_thread_binding", {
    restExclusions: excludeKeys(["appendActivity", "lastSyncedAt", "unreadResult"], "PATCH strips lifecycle fields; appendActivity is consolidated into activities (domain-drift SSOT)"),
    counterpartExclusions: excludeKeys(["action", "bindingId", "targetType", "targetId", "anchor", "adeKind", "externalWorkspaceId", "externalThreadId", "status", "pendingApproval", "cancelRequestedAt"], "MCP fields stripped by REST PATCH plus bind/claim action selectors"),
  }),
  mcpPair("thread.cancel", cancelThreadBindingBodySchema, "cancelThreadBindingBodySchema", "manage_thread_binding", {
    restExclusions: excludeKeys(["reason", "force"], "REST-only cancel controls: force releases immediately and reason seeds wake text; MCP cancel only toggles cancelRequestedAt/lastSummary"),
    counterpartExclusions: excludeKeys(["action", "bindingId", "targetType", "targetId", "anchor", "adeKind", "externalWorkspaceId", "externalThreadId", "deepLink", "title", "status", "parentBindingId", "progressSteps", "activities", "pendingApproval", "cancelRequestedAt"], "MCP bind/claim/update union fields outside cancel request body"),
  }),
  mcpPair("document.create", createDocumentInputSchema, "createDocumentInputSchema", "upsert_document", {
    restExclusions: excludeKeys(["sourceMeta"], "Clip/ingest managed metadata omitted from agent upsert (domain-drift SSOT)"),
    counterpartExclusions: excludeKeys(["documentId", "expectedVersion", "changeSummary", "syncBacklinks", "returnContent"], "MCP update-branch selectors/controls and response verbosity flag"),
  }),
  mcpPair("document.update", updateDocumentInputSchema, "updateDocumentInputSchema", "upsert_document", {
    restExclusions: excludeKeys(["sourceMeta", "triage", "unreadAgentUpdate"], "Ingest metadata, human inbox triage, and server-managed unread badge (domain-drift SSOT)"),
    counterpartExclusions: excludeKeys(["documentId", "kind", "dailyDate", "returnContent"], "MCP existing-doc selector, create-branch fields, and response verbosity flag"),
  }),
  mcpPair("object.create", createObjectInputSchema, "createObjectInputSchema", "manage_object", {
    restExclusions: excludeKeys(["parentId"], "REST-only object tree placement; MCP manage_object keeps a flat write surface"),
    counterpartExclusions: excludeKeys(["action", "objectId", "expectedVersion"], "MCP action/object selector and update-branch version lock"),
  }),
  mcpPair("object.update", updateObjectInputSchema, "updateObjectInputSchema", "manage_object", {
    restExclusions: excludeKeys(["parentId"], "REST-only object tree placement; MCP manage_object keeps a flat write surface"),
    counterpartExclusions: excludeKeys(["action", "objectId", "typeId"], "MCP action/object selector and create-branch typeId"),
  }),
  mcpPair("object.list", listObjectsRouteQuerySchema, "listObjectsRouteQuerySchema", "manage_object", {
    restExclusions: excludeKeys(["parentId", "includeTrashed", "tags", "q", "cursor", "limit"], "REST-only hierarchy/tag/search filters and pagination on listObjects route"),
    counterpartExclusions: excludeKeys(["action", "objectId", "title", "summary", "icon", "coverBlobId", "data", "expectedVersion"], "MCP manage_object create/update union fields and selectors"),
  }),
  mcpPair("entity_link.create", createEntityLinkInputSchema, "createEntityLinkInputSchema", "manage_entity_link", {
    counterpartExclusions: excludeKeys(["action", "linkId", "reanchorStatus", "includeUnresolved", "expectedVersion", "limit"], "MCP action/link selector plus update/list branch fields"),
  }),
  mcpPair("entity_link.update", updateEntityLinkInputSchema, "updateEntityLinkInputSchema", "manage_entity_link", {
    counterpartExclusions: excludeKeys(["action", "linkId", "srcType", "srcId", "includeUnresolved", "limit"], "MCP action/link selector, create-branch endpoints, and list controls"),
  }),
];

function pairByName(name: string): SharedSchemaKeysPair {
  const pair = SHARED_SCHEMA_PAIRS.find((candidate) => candidate.name === name);
  if (!pair) throw new Error(`Missing shared schema pair "${name}"`);
  return pair;
}

function omitKeys<Shape extends z.ZodRawShape>(shape: Shape, keys: readonly string[]): Shape;
function omitKeys(value: object, keys: readonly string[]): Record<string, unknown>;
function omitKeys(value: object, keys: readonly string[]): Record<string, unknown> {
  const omitted = new Set(keys);
  return Object.fromEntries(Object.entries(value).filter(([key]) => !omitted.has(key)));
}

function expectSyncOpParses(op: unknown, label: string): void {
  const parsed = syncMutationOpSchema.safeParse(op);
  if (!parsed.success) {
    throw new Error(`${label} sync op rejected: ${JSON.stringify(parsed.error.issues)}`);
  }
  expect(parsed.success).toBe(true);
}

describe("REST ↔ MCP ↔ Sync shared parameter symmetry guards", () => {
  test("shared schema keys are symmetric across REST validators and MCP tool inputs", () => {
    for (const pair of SHARED_SCHEMA_PAIRS) {
      assertSharedSchemaKeysSymmetric(pair);
    }
  });

  test("comment create/reply explicitly share mentionBindingId, bridgeSessionId, and bodyMarkdown", () => {
    const manageCommentShape = INKADE_TOOL_DEFINITIONS_BY_NAME.manage_comment.inputShape;
    for (const key of ["mentionBindingId", "bridgeSessionId", "bodyMarkdown"]) {
      expect(Object.prototype.hasOwnProperty.call(manageCommentShape, key)).toBe(true);
    }
    expect(Object.keys(createEntityCommentInputSchema.shape)).toContain("bridgeSessionId");
    for (const key of ["mentionBindingId", "bridgeSessionId", "bodyMarkdown"]) {
      expect(Object.keys(replyEntityCommentBodySchema.shape)).toContain(key);
    }
    expect(SHARED_SCHEMA_PAIRS.some((pair) => pair.name === "comment.create")).toBe(true);
    expect(SHARED_SCHEMA_PAIRS.some((pair) => pair.name === "comment.reply")).toBe(true);
  });

  test("human-only REST control schemas stay frozen and coverage keeps them rest_only", () => {
    const coverage: Readonly<Record<string, RestRouteMcpCoverageEntry>> = REST_ROUTE_MCP_COVERAGE;
    const controls = [
      { routeKey: "POST /api/v1/thread-bindings/:id/steer", schema: steerThreadBindingInputSchema, keys: ["mode", "text"] },
      { routeKey: "POST /api/v1/thread-bindings/:id/approve", schema: approveThreadBindingInputSchema, keys: ["alwaysAllow", "approvalId", "decision", "note"] },
      { routeKey: "POST /api/v1/documents/:id/attest", schema: attestDocumentBodySchema, keys: ["expectedContentHash", "expectedVersion"] },
    ] as const;
    for (const control of controls) {
      const entry = coverage[control.routeKey];
      expect(entry?.status).toBe("rest_only");
      if (entry?.status === "rest_only") expect(entry.reason.trim().length).toBeGreaterThan(0);
      expect([...extractShapeKeys(control.schema, control.routeKey)].sort()).toEqual([...control.keys].sort());
    }
  });

  test("extractShapeKeys unwraps optional/preprocess Zod wrappers and negative drift is detected", () => {
    const wrappedObject = z.object({ force: z.boolean(), reason: z.string().optional() }).optional();
    const preprocessed = z.preprocess((value) => value, wrappedObject);
    expect([...extractShapeKeys(preprocessed, "preprocessed")].sort()).toEqual(["force", "reason"]);

    const commentDrift: SharedSchemaKeysPair = {
      ...pairByName("comment.reply"),
      counterpart: {
        shape: omitKeys(
          INKADE_TOOL_DEFINITIONS_BY_NAME.manage_comment.inputShape,
          ["mentionBindingId"],
        ),
      },
    };
    expect(() => assertSharedSchemaKeysSymmetric(commentDrift)).toThrow(/mentionBindingId/);

    const taskForceDrift: SharedSchemaKeysPair = {
      ...pairByName("task.cancelDelegate"),
      counterpart: {
        shape: omitKeys(
          INKADE_TOOL_DEFINITIONS_BY_NAME.cancel_task.inputShape,
          ["force"],
        ),
      },
    };
    expect(() => assertSharedSchemaKeysSymmetric(taskForceDrift)).toThrow(/force/);
    expect(() =>
      assertSharedSchemaKeysSymmetric({
        ...pairByName("task.cancelDelegate"),
        restExclusions: excludeKeys(["missingKey"], "stale exclusion probe"),
      }),
    ).toThrow(/Stale exclusion/);
  });

  test("Sync V3 mutation ops accept the shared REST/MCP parameter keys for high-drift families", () => {
    const iso = "2026-01-01T00:00:00.000Z";
    const taskCreate = createTaskInputSchema.parse({
      spaceId: "spc_1", projectId: "prj_1", milestoneId: "mls_1", parentTaskId: "tsk_parent", orderKey: "a0", title: "T",
      descriptionMarkdown: "d", statusId: "wst_1", priority: "p1", assigneeId: "usr_1", estimate: 1,
      scheduledDate: "2026-01-01", scheduledEndDate: "2026-01-02", scheduledSlot: "morning", scheduledStartMin: 60,
      durationMin: 30, dueDate: "2026-01-03", dueTimeMin: 600, timezone: "UTC", recurrenceRule: "daily",
      recurrenceMode: "schedule", sourceKind: "native", properties: { a: 1 }, tags: ["x"], parseQuickSyntax: true, referenceDate: "2026-01-01",
    });
    expectSyncOpParses({ op: "object.upsert", entityType: "task", entityId: "tsk_1", payload: taskCreate }, "task.create");
    const taskUpdate = updateTaskInputSchema.parse({
      spaceId: "spc_1", projectId: "prj_1", milestoneId: "mls_1", parentTaskId: "tsk_parent", orderKey: "a0", title: "T",
      descriptionMarkdown: "d", statusId: "wst_1", priority: "p1", assigneeId: "usr_1", estimate: 1,
      scheduledDate: "2026-01-01", scheduledEndDate: "2026-01-02", scheduledSlot: "morning", scheduledStartMin: 60,
      durationMin: 30, dueDate: "2026-01-03", dueTimeMin: 600, timezone: "UTC", recurrenceRule: "daily",
      recurrenceMode: "schedule", properties: { a: 1 }, tags: ["x"], completed: true, canceled: false, trashed: false, expectedVersion: 2,
    });
    expectSyncOpParses({ op: "object.patch", entityType: "task", entityId: "tsk_1", patch: taskUpdate }, "task.update");

    const commentCreate = createEntityCommentInputSchema.parse({
      targetType: "document", targetId: "doc_1", parentId: "cmt_0", anchorKind: "entity", color: "amber",
      anchor: { quote: "q" }, bodyMarkdown: "hi", bindingId: "bnd_1", bridgeSessionId: "bgs_1",
    });
    expectSyncOpParses(
      { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: "cmt_1", targetType: "document", targetId: "doc_1", spaceId: "spc_1", input: commentCreate },
      "comment.create",
    );

    const linkCreate = createEntityLinkInputSchema.parse({
      srcType: "document", srcId: "doc_1", dstType: "task", dstId: "tsk_1", dstUnresolvedKey: "key", relationKind: "relates_to", anchor: { anchorText: "a" },
    });
    expectSyncOpParses({ op: "relation.mutate", relation: "entity_link", action: "create", entityId: "lnk_1", input: linkCreate }, "entity_link.create");
    const linkUpdate = updateEntityLinkInputSchema.parse({
      dstId: "tsk_2", dstUnresolvedKey: "key2", relationKind: "governs", anchor: { quote: "q" }, reanchorStatus: "anchored", expectedVersion: 2,
    });
    expectSyncOpParses({ op: "relation.mutate", relation: "entity_link", action: "update", entityId: "lnk_1", patch: linkUpdate }, "entity_link.update");

    const threadCreate = createThreadBindingInputSchema.parse({
      target: { entityType: "document", entityId: "doc_1" }, spaceId: "spc_1", anchor: { quote: "q" }, adeKind: "codex",
      externalWorkspaceId: "ext_ws", externalThreadId: "thr_1", deepLink: "codex://x", title: "T", status: "queued",
      runningSince: iso, lastSummary: "s", unreadResult: false, parentBindingId: "bnd_parent", progressSteps: [], activities: [],
      pendingApproval: null, steeringQueue: [], leaseExpiresAt: iso,
    });
    expectSyncOpParses(
      { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", spaceId: "spc_1", input: omitKeys(threadCreate, ["target", "spaceId"]) },
      "thread_binding.upsert.create",
    );
    const threadUpdate = updateThreadBindingInputSchema.parse({
      title: "T2", status: "running", runningSince: iso, deepLink: "codex://y", lastSummary: "s2", unreadResult: true,
      lastSyncedAt: iso, parentBindingId: "bnd_parent", progressSteps: [], activities: [], appendActivity: { id: "act_1", kind: "action", summary: "x", createdAt: iso },
      pendingApproval: null, steeringQueue: [], lastAckAt: iso, cancelRequestedAt: null, leaseExpiresAt: iso, releasedAt: null,
    });
    expectSyncOpParses(
      { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: threadUpdate },
      "thread_binding.upsert.update",
    );

    const tag = attachEntityTagInputSchema.parse({ entityType: "task", entityId: "tsk_1", tagKey: "#Kernel/V3" });
    expect(Object.keys(detachEntityTagInputSchema.shape).sort()).toEqual(Object.keys(attachEntityTagInputSchema.shape).sort());
    expectSyncOpParses({ op: "relation.mutate", relation: "entity_tag", action: "attach", entityId: "etg_1", spaceId: "spc_1", targetType: tag.entityType, targetId: tag.entityId, tagKey: tag.tagKey }, "entity_tag.attach");
    expectSyncOpParses({ op: "relation.mutate", relation: "entity_tag", action: "detach", entityId: "etg_1", targetType: tag.entityType, targetId: tag.entityId, tagKey: tag.tagKey }, "entity_tag.detach");

    const objCreate = createObjectInputSchema.parse({
      typeId: "custom:media_asset", spaceId: "spc_1", parentId: "obj_parent", title: "X", summary: "s", icon: "star",
      coverBlobId: "att_1", trustTier: "owner_authored", visibility: "user", data: { a: 1 },
    });
    expectSyncOpParses(
      { op: "object.upsert", entityType: "custom:media_asset", entityId: "obj_1", payload: omitKeys(objCreate, ["typeId", "trustTier", "visibility"]) },
      "object.upsert",
    );
    const objUpdate = updateObjectInputSchema.parse({
      spaceId: "spc_1", parentId: "obj_parent", title: "X", summary: "s", icon: "star", coverBlobId: "att_1",
      trustTier: "owner_authored", visibility: "user", data: { a: 1 }, expectedVersion: 2,
    });
    expectSyncOpParses(
      { op: "object.patch", entityType: "custom:media_asset", entityId: "obj_1", patch: omitKeys(objUpdate, ["trustTier", "visibility"]) },
      "object.patch",
    );
  });
});
