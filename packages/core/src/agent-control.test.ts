import { describe, expect, test } from "bun:test";
import {
  approveThreadBindingInputSchema,
  computeEntityCascade,
  deriveQuietGovernanceSummary,
  detectBindingConflicts,
  isReversibleEntityAuditEntry,
  quietModeToScopePatch,
  REVERSIBLE_MUTATION_ACTIONS,
  renderOutlineNodesToMarkdown,
  steerThreadBindingInputSchema,
} from "./agent-control.ts";
import { buildCompactDiffPreview } from "./diff.ts";
import { agentSteeringListSchema } from "./json.ts";
import {
  asApiTokenId,
  asAuditLogId,
  asDocumentId,
  asOutlineNodeId,
  asRevisionId,
  asSpaceId,
  asSteeringNoteId,
  asTaskId,
  asThreadBindingId,
  asWorkspaceId,
} from "./ids.ts";
import {
  createThreadBindingInputSchema,
  updateThreadBindingInputSchema,
  type AdeThreadBinding,
  type AuditLogRecord,
  type OutlineNode,
  type TokenScope,
} from "./types/index.ts";

function makeBinding(overrides: Partial<AdeThreadBinding> = {}): AdeThreadBinding {
  return {
    id: asThreadBindingId("bnd_1"),
    workspaceId: asWorkspaceId("ws_1"),
    spaceId: asSpaceId("spc_research"),
    target: { entityType: "document", entityId: "doc_1" },
    targetTitle: "Doc 1",
    anchor: null,
    adeKind: "claude-code",
    externalWorkspaceId: null,
    externalThreadId: "thr_1",
    deepLink: null,
    title: "Agent Thread",
    status: "running",
    lastSummary: null,
    unreadResult: false,
    lastSyncedAt: "2026-11-24T10:00:00.000Z",
    createdAt: "2026-11-24T10:00:00.000Z",
    activities: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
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

function makeAudit(overrides: Partial<AuditLogRecord> = {}): AuditLogRecord {
  return {
    id: asAuditLogId("aud_1"),
    workspaceId: asWorkspaceId("ws_1"),
    principalKind: "token",
    tokenId: asApiTokenId("tok_1"),
    tokenName: "agent-token",
    transport: "mcp",
    action: "update_document",
    resource: "mcp:update_document",
    spaceId: asSpaceId("spc_research"),
    documentId: asDocumentId("doc_1"),
    entityType: "document",
    entityId: "doc_1",
    entityVersionBefore: 1,
    entityVersionAfter: 2,
    decision: "allowed",
    reason: null,
    summary: "Updated doc",
    createdAt: "2026-11-24T10:00:00.000Z",
    beforeRevisionId: asRevisionId("rev_1"),
    afterRevisionId: asRevisionId("rev_2"),
    diffPreview: { oldSnippet: "old", newSnippet: "new" },
    reversible: true,
    irreversibleReason: null,
    ...overrides,
  };
}

describe("Enterprise Kernel V2 — agent control, conflict detection & entity reversible cascade", () => {
  test("autonomy presets always deny hard_delete and round-trip cleanly", () => {
    const baseScope: TokenScope = {
      permission: "read",
      spaceIds: [asSpaceId("spc_research")],
      includeDescendants: true,
      denyHardDelete: false,
    };

    const quietAutonomous = deriveQuietGovernanceSummary({
      ...baseScope,
      ...quietModeToScopePatch("autonomous"),
    });
    expect(quietAutonomous.mode).toBe("autonomous");
    expect(quietAutonomous.rollbackGuaranteed).toBe(true);
    expect(quietAutonomous.blockedActions).toContain("hard_delete");

    const quietSandbox = deriveQuietGovernanceSummary({
      ...baseScope,
      ...quietModeToScopePatch("sandbox_only"),
    });
    expect(quietSandbox.mode).toBe("sandbox_only");
    expect(quietSandbox.allowedActions).toEqual(["read", "append"]);
    expect(quietSandbox.blockedActions).toContain("write");

    const quietReadOnly = deriveQuietGovernanceSummary({
      ...baseScope,
      ...quietModeToScopePatch("read_only"),
    });
    expect(quietReadOnly.mode).toBe("read_only");
    expect(quietReadOnly.allowedActions).toEqual(["read"]);
    expect(quietReadOnly.blockedActions).toContain("append");

    const adminSummary = deriveQuietGovernanceSummary({
      permission: "admin",
      spaceIds: "*",
      includeDescendants: true,
      denyHardDelete: true,
    });
    expect(adminSummary.mode).toBe("autonomous");
    expect(adminSummary.blockedActions).toContain("hard_delete");
  });

  test("validates V2 thread binding schemas, activities, leaseExpiresAt, and control inputs", () => {
    const created = createThreadBindingInputSchema.parse({
      target: { entityType: "task", entityId: "tsk_1" },
      spaceId: "spc_1",
      adeKind: "claude-code",
      externalThreadId: "thr_1",
      title: "Refactor auth",
      status: "running",
      leaseExpiresAt: "2026-12-11T12:00:00.000Z",
      activities: [
        {
          id: "act_1",
          kind: "action",
          summary: "Running migration",
          createdAt: "2026-12-11T10:00:00.000Z",
        },
      ],
    });
    expect(created.target.entityType).toBe("task");
    expect(created.leaseExpiresAt).toBe("2026-12-11T12:00:00.000Z");

    const updated = updateThreadBindingInputSchema.parse({
      status: "canceled",
      cancelRequestedAt: "2026-12-11T10:05:00.000Z",
      releasedAt: "2026-12-11T10:06:00.000Z",
    });
    expect(updated.status).toBe("canceled");

    expect(
      approveThreadBindingInputSchema.parse({
        decision: "adjusted",
        note: "Keep headings concise",
        alwaysAllow: false,
      }).decision,
    ).toBe("adjusted");

    expect(
      steerThreadBindingInputSchema.parse({
        text: "  Switch to outline mode  ",
        mode: "interrupt",
      }),
    ).toEqual({
      text: "Switch to outline mode",
      mode: "interrupt",
    });

    expect(() =>
      steerThreadBindingInputSchema.parse({ text: "   ", mode: "queued" }),
    ).toThrow();

    expect(
      agentSteeringListSchema.parse([
        {
          id: "stn_legacy_1",
          text: "Legacy interrupt note",
          mode: "interrupt",
          createdAt: "2026-12-11T10:05:00.000Z",
          deliveredAt: null,
        },
        {
          id: "stn_queued_2",
          text: "Queued note",
          mode: "queued",
          createdAt: "2026-12-11T10:06:00.000Z",
          deliveredAt: null,
        },
      ]),
    ).toEqual([
      {
        id: asSteeringNoteId("stn_legacy_1"),
        text: "Legacy interrupt note",
        mode: "queued",
        createdAt: "2026-12-11T10:05:00.000Z",
        deliveredAt: null,
      },
      {
        id: asSteeringNoteId("stn_queued_2"),
        text: "Queued note",
        mode: "queued",
        createdAt: "2026-12-11T10:06:00.000Z",
        deliveredAt: null,
      },
    ]);
  });

  test("detectBindingConflicts groups by entityKey and detects delegate_race, node, selection, document, and entity concurrency", () => {
    const bindings: AdeThreadBinding[] = [
      // Completed or released bindings must never conflict
      makeBinding({
        id: asThreadBindingId("bnd_done"),
        target: { entityType: "document", entityId: "doc_clean" },
        status: "completed",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_released"),
        target: { entityType: "document", entityId: "doc_clean" },
        status: "running",
        releasedAt: "2026-11-24T10:01:00.000Z",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_run"),
        target: { entityType: "document", entityId: "doc_clean" },
        status: "running",
      }),

      // Task delegate_race
      makeBinding({
        id: asThreadBindingId("bnd_task_2"),
        target: { entityType: "task", entityId: "tsk_race" },
        status: "waiting_input",
        createdAt: "2026-11-24T10:02:00.000Z",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_task_1"),
        target: { entityType: "task", entityId: "tsk_race" },
        status: "running",
        createdAt: "2026-11-24T10:01:00.000Z",
      }),

      // Node-level overlap on doc_b (same createdAt sorts deterministically by id)
      makeBinding({
        id: asThreadBindingId("bnd_b2"),
        target: { entityType: "document", entityId: "doc_b" },
        anchor: { nodeId: "nod_shared" },
        status: "waiting_input",
        createdAt: "2026-11-24T10:01:00.000Z",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_b1"),
        target: { entityType: "document", entityId: "doc_b" },
        anchor: { nodeId: "nod_shared" },
        status: "running",
        createdAt: "2026-11-24T10:01:00.000Z",
      }),

      // Selection-level overlap on doc_a (offset overlap, headingSlug match, and quote substring)
      makeBinding({
        id: asThreadBindingId("bnd_a1"),
        target: { entityType: "document", entityId: "doc_a" },
        anchor: { quote: "Dual engine write integrity", startOffset: 10, endOffset: 37 },
        status: "running",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_a2"),
        target: { entityType: "document", entityId: "doc_a" },
        anchor: { quote: "write integrity", startOffset: 22, endOffset: 45 },
        status: "running",
      }),

      // Heading-slug selection overlap on doc_slug
      makeBinding({
        id: asThreadBindingId("bnd_slug_1"),
        target: { entityType: "document", entityId: "doc_slug" },
        anchor: { selectionAnchor: { quote: "Alpha", headingSlug: "storage" } },
        status: "running",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_slug_2"),
        target: { entityType: "document", entityId: "doc_slug" },
        anchor: { selectionAnchor: { quote: "Beta", headingSlug: "storage" } },
        status: "running",
      }),

      // Document-level concurrency on doc_c
      makeBinding({
        id: asThreadBindingId("bnd_c1"),
        target: { entityType: "document", entityId: "doc_c" },
        anchor: { nodeId: "nod_1" },
        status: "running",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_c2"),
        target: { entityType: "document", entityId: "doc_c" },
        anchor: { nodeId: "nod_2" },
        status: "waiting_input",
      }),

      // Entity-level concurrency on project
      makeBinding({
        id: asThreadBindingId("bnd_p1"),
        target: { entityType: "project", entityId: "prj_1" },
        status: "running",
      }),
      makeBinding({
        id: asThreadBindingId("bnd_p2"),
        target: { entityType: "project", entityId: "prj_1" },
        status: "waiting_input",
      }),
    ];

    const conflicts = detectBindingConflicts(bindings);
    expect(conflicts.map((c) => [c.entityKey, c.scope, c.nodeId])).toEqual([
      ["document:doc_a", "selection", null],
      ["document:doc_b", "node", asOutlineNodeId("nod_shared")],
      ["document:doc_c", "document", null],
      ["document:doc_slug", "selection", null],
      ["project:prj_1", "entity", null],
      ["task:tsk_race", "delegate_race", null],
    ]);
    expect(conflicts[1]?.bindingIds).toEqual([asThreadBindingId("bnd_b1"), asThreadBindingId("bnd_b2")]);
    expect(conflicts[1]?.reason).toContain('outline node "nod_shared"');
    expect(conflicts[0]?.reason).toContain("overlap on a text selection");
    expect(conflicts[2]?.reason).toContain('concurrently active on document "doc_c"');
    expect(conflicts[4]?.reason).toContain('concurrently active on project "prj_1"');
    expect(conflicts[5]?.bindingIds).toEqual([
      asThreadBindingId("bnd_task_1"),
      asThreadBindingId("bnd_task_2"),
    ]);
    expect(conflicts[5]?.reason).toContain("delegate_race");

    // Non-overlapping offsets, mismatched collapsed cursors, same cursors, and quote substrings
    const disjointOffsets = detectBindingConflicts([
      makeBinding({
        id: asThreadBindingId("bnd_o1"),
        target: { entityType: "document", entityId: "doc_disjoint" },
        anchor: { quote: "First", startOffset: 0, endOffset: 10 },
      }),
      makeBinding({
        id: asThreadBindingId("bnd_o2"),
        target: { entityType: "document", entityId: "doc_disjoint" },
        anchor: { quote: "Second", startOffset: 10, endOffset: 20 },
      }),
    ]);
    expect(disjointOffsets[0]?.scope).toBe("document");

    const touchingCursors = detectBindingConflicts([
      makeBinding({
        id: asThreadBindingId("bnd_cur1"),
        target: { entityType: "document", entityId: "doc_cursor" },
        anchor: { quote: "Alpha", startOffset: 5, endOffset: 5 },
      }),
      makeBinding({
        id: asThreadBindingId("bnd_cur2"),
        target: { entityType: "document", entityId: "doc_cursor" },
        anchor: { quote: "Beta", startOffset: 5, endOffset: 5 },
      }),
    ]);
    expect(touchingCursors[0]?.scope).toBe("selection");

    const separateCursors = detectBindingConflicts([
      makeBinding({
        id: asThreadBindingId("bnd_cur3"),
        target: { entityType: "document", entityId: "doc_cursor_sep" },
        anchor: { quote: "Same", startOffset: 5, endOffset: 5 },
      }),
      makeBinding({
        id: asThreadBindingId("bnd_cur4"),
        target: { entityType: "document", entityId: "doc_cursor_sep" },
        anchor: { quote: "Same", startOffset: 8, endOffset: 8 },
      }),
    ]);
    expect(separateCursors[0]?.scope).toBe("document");

    const quoteSubstring = detectBindingConflicts([
      makeBinding({
        id: asThreadBindingId("bnd_q1"),
        target: { entityType: "document", entityId: "doc_quote" },
        anchor: { selectionAnchor: { quote: "Kernel V2", headingSlug: "h1" } },
      }),
      makeBinding({
        id: asThreadBindingId("bnd_q2"),
        target: { entityType: "document", entityId: "doc_quote" },
        anchor: { selectionAnchor: { quote: "Ship Enterprise Kernel V2 Now", headingSlug: "h2", startOffset: 1 } },
      }),
    ]);
    expect(quoteSubstring[0]?.scope).toBe("selection");

    const whitespaceNodeAnchor = detectBindingConflicts([
      makeBinding({
        id: asThreadBindingId("bnd_w1"),
        target: { entityType: "document", entityId: "doc_ws_node" },
        anchor: { nodeId: "   " },
      }),
      makeBinding({
        id: asThreadBindingId("bnd_w2"),
        target: { entityType: "document", entityId: "doc_ws_node" },
        anchor: { nodeId: "   " },
      }),
    ]);
    expect(whitespaceNodeAnchor[0]?.scope).toBe("document");

    const partialAndEmptyAnchors = detectBindingConflicts([
      makeBinding({
        id: asThreadBindingId("bnd_pa1"),
        target: { entityType: "document", entityId: "doc_partial" },
        anchor: { quote: "Unique phrase one", startOffset: 2 },
      }),
      makeBinding({
        id: asThreadBindingId("bnd_pa2"),
        target: { entityType: "document", entityId: "doc_partial" },
        anchor: { quote: "Completely other", startOffset: 2, endOffset: 20 },
      }),
    ]);
    expect(partialAndEmptyAnchors[0]?.scope).toBe("document");

    const cursorAtRangeStart = detectBindingConflicts([
      makeBinding({
        id: asThreadBindingId("bnd_cr1"),
        target: { entityType: "document", entityId: "doc_cursor_range" },
        anchor: { quote: "Point", startOffset: 5, endOffset: 5 },
      }),
      makeBinding({
        id: asThreadBindingId("bnd_cr2"),
        target: { entityType: "document", entityId: "doc_cursor_range" },
        anchor: { quote: "Span", startOffset: 5, endOffset: 12 },
      }),
    ]);
    expect(cursorAtRangeStart[0]?.scope).toBe("document");

    const emptyQuoteAnchor = detectBindingConflicts([
      makeBinding({
        id: asThreadBindingId("bnd_eq1"),
        target: { entityType: "document", entityId: "doc_empty_quote" },
        anchor: { quote: "   " },
      }),
      makeBinding({
        id: asThreadBindingId("bnd_eq2"),
        target: { entityType: "document", entityId: "doc_empty_quote" },
        anchor: { quote: "Anything non-empty" },
      }),
    ]);
    expect(emptyQuoteAnchor[0]?.scope).toBe("document");
  });

  test("isReversibleEntityAuditEntry rejects read-only / non-get_ unknown actions and enforces entityType + undoPayload", () => {
    expect(REVERSIBLE_MUTATION_ACTIONS.has("task.update")).toBe(true);
    expect(REVERSIBLE_MUTATION_ACTIONS.has("discover_schema")).toBe(false);

    // Unknown read-like actions that do NOT start with "get_" MUST be rejected (no !startsWith("get_") heuristic)
    for (const readAction of [
      "",
      "   ",
      "list_tasks",
      "discover_schema",
      "query_entities",
      "search_documents",
      "poll_wake_events",
      "GET /api/v1/tasks",
    ]) {
      expect(
        isReversibleEntityAuditEntry(
          makeAudit({
            action: readAction,
            reversible: true,
            beforeRevisionId: asRevisionId("rev_1"),
          }),
        ),
      ).toBe(false);
    }

    // Valid document revision-chain entry (beforeRevisionId only, afterRevisionId only, or neither)
    expect(isReversibleEntityAuditEntry(makeAudit())).toBe(true);
    expect(isReversibleEntityAuditEntry(makeAudit({ beforeRevisionId: null }))).toBe(true);
    expect(isReversibleEntityAuditEntry(makeAudit({ afterRevisionId: null }))).toBe(true);
    expect(
      isReversibleEntityAuditEntry(makeAudit({ beforeRevisionId: null, afterRevisionId: null })),
    ).toBe(false);

    // Denied, reversed, non-reversible, or missing entityType/entityId
    expect(isReversibleEntityAuditEntry(makeAudit({ decision: "denied" }))).toBe(false);
    expect(
      isReversibleEntityAuditEntry(makeAudit({ reversedByAuditId: asAuditLogId("aud_rb") })),
    ).toBe(false);
    expect(isReversibleEntityAuditEntry(makeAudit({ reversible: false }))).toBe(false);
    expect(isReversibleEntityAuditEntry(makeAudit({ entityType: null }))).toBe(false);
    expect(isReversibleEntityAuditEntry(makeAudit({ entityId: "  " }))).toBe(false);

    // Non-document entity requires matching validated undoPayload
    const validTaskAudit = makeAudit({
      entityType: "task",
      entityId: "tsk_1",
      documentId: null,
      action: "task.update",
      beforeRevisionId: null,
      afterRevisionId: null,
      undoPayload: {
        kind: "task_restore",
        taskId: asTaskId("tsk_1"),
        spaceId: asSpaceId("spc_1"),
        priorFields: { title: "Before", version: 1 },
      },
    });
    expect(isReversibleEntityAuditEntry(validTaskAudit)).toBe(true);
    expect(isReversibleEntityAuditEntry({ ...validTaskAudit, undoPayload: null })).toBe(false);
    expect(
      isReversibleEntityAuditEntry({
        ...validTaskAudit,
        undoPayload: { invalid: true } as unknown as AuditLogRecord["undoPayload"],
      }),
    ).toBe(false);
    expect(
      isReversibleEntityAuditEntry({
        ...validTaskAudit,
        entityType: "project",
      }),
    ).toBe(false);
  });

  test("computeEntityCascade detects downstream mutations, version conflicts, and revision chain mismatches", () => {
    const entries: AuditLogRecord[] = [
      makeAudit({
        id: asAuditLogId("aud_6_later_edit"),
        action: "PATCH /api/v1/documents/doc_1",
        beforeRevisionId: asRevisionId("rev_5"),
        afterRevisionId: asRevisionId("rev_6"),
        entityVersionBefore: 5,
        entityVersionAfter: 6,
        createdAt: "2026-11-24T10:05:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_5_rollback_of_4"),
        action: "audit.rollback",
        resource: "audit:aud_4_rolled_back",
        beforeRevisionId: asRevisionId("rev_4"),
        afterRevisionId: asRevisionId("rev_5"),
        entityVersionBefore: 4,
        entityVersionAfter: 5,
        createdAt: "2026-11-24T10:04:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_4_rolled_back"),
        action: "patch_document_section",
        beforeRevisionId: asRevisionId("rev_3"),
        afterRevisionId: asRevisionId("rev_4"),
        entityVersionBefore: 3,
        entityVersionAfter: 4,
        createdAt: "2026-11-24T10:03:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_other_doc"),
        entityType: "document",
        entityId: "doc_2",
        documentId: asDocumentId("doc_2"),
        action: "update_document",
        beforeRevisionId: asRevisionId("rev_x1"),
        afterRevisionId: asRevisionId("rev_x2"),
        createdAt: "2026-11-24T10:02:30.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_denied"),
        decision: "denied",
        reversible: false,
        beforeRevisionId: null,
        afterRevisionId: null,
        entityVersionBefore: null,
        entityVersionAfter: null,
        createdAt: "2026-11-24T10:02:15.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_non_get_read"),
        action: "discover_schema",
        beforeRevisionId: null,
        afterRevisionId: null,
        entityVersionBefore: null,
        entityVersionAfter: null,
        reversible: false,
        createdAt: "2026-11-24T10:02:05.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_3_live"),
        action: "update_document",
        beforeRevisionId: asRevisionId("rev_2"),
        afterRevisionId: asRevisionId("rev_3"),
        entityVersionBefore: 2,
        entityVersionAfter: 3,
        createdAt: "2026-11-24T10:02:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_2_target"),
        action: "patch_document_section",
        beforeRevisionId: asRevisionId("rev_1"),
        afterRevisionId: asRevisionId("rev_2"),
        entityVersionBefore: 1,
        entityVersionAfter: 2,
        createdAt: "2026-11-24T10:01:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_1_earlier"),
        action: "POST /api/v1/documents",
        beforeRevisionId: null,
        afterRevisionId: asRevisionId("rev_1"),
        entityVersionBefore: null,
        entityVersionAfter: 1,
        reversible: false,
        createdAt: "2026-11-24T10:00:00.000Z",
      }),
    ];

    const cascade = computeEntityCascade(entries, asAuditLogId("aud_2_target"));
    expect(cascade.targetFound).toBe(true);
    expect(cascade.reversible).toBe(true);
    expect(cascade.target).toEqual({ entityType: "document", entityId: "doc_1" });
    expect(cascade.affectedAuditIds).toEqual([
      asAuditLogId("aud_3_live"),
      asAuditLogId("aud_6_later_edit"),
    ]);
    expect(cascade.totalAffectedCount).toBe(2);
    expect(cascade.versionConflict).toBe(true);

    // Latest task mutation: clean when currentEntityVersion === entityVersionAfter; conflict when bumped
    const taskAudit = makeAudit({
      id: asAuditLogId("aud_task_1"),
      entityType: "task",
      entityId: "tsk_1",
      documentId: null,
      action: "task.update",
      beforeRevisionId: null,
      afterRevisionId: null,
      entityVersionBefore: 1,
      entityVersionAfter: 2,
      undoPayload: {
        kind: "task_restore",
        taskId: asTaskId("tsk_1"),
        spaceId: asSpaceId("spc_1"),
        priorFields: { title: "Old", version: 1 },
      },
    });
    const cleanTaskCascade = computeEntityCascade([taskAudit], asAuditLogId("aud_task_1"), {
      currentEntityVersion: 2,
    });
    expect(cleanTaskCascade.reversible).toBe(true);
    expect(cleanTaskCascade.versionConflict).toBe(false);

    const staleTaskCascade = computeEntityCascade([taskAudit], asAuditLogId("aud_task_1"), {
      currentEntityVersion: 3,
    });
    expect(staleTaskCascade.versionConflict).toBe(true);

    // Revision-chain conflict detection even without downstream audit rows
    const docLatest = makeAudit({
      id: asAuditLogId("aud_doc_latest"),
      beforeRevisionId: asRevisionId("rev_1"),
      afterRevisionId: asRevisionId("rev_2"),
      entityVersionBefore: 1,
      entityVersionAfter: 2,
    });
    expect(
      computeEntityCascade([docLatest], asAuditLogId("aud_doc_latest"), {
        currentEntityVersion: 2,
        currentDocumentRevisionId: asRevisionId("rev_2"),
      }).versionConflict,
    ).toBe(false);
    expect(
      computeEntityCascade([docLatest], asAuditLogId("aud_doc_latest"), {
        currentEntityVersion: 2,
        currentDocumentRevisionId: asRevisionId("rev_9"),
      }).versionConflict,
    ).toBe(true);

    const missing = computeEntityCascade(entries, asAuditLogId("aud_missing"));
    expect(missing.targetFound).toBe(false);
    expect(missing.affectedAuditIds).toEqual([]);

    // Same-timestamp descending order + HTTP rollback route cancelling later[0] + blank audit resource ignored
    const httpRolledEntries: AuditLogRecord[] = [
      makeAudit({
        id: asAuditLogId("aud_h4"),
        action: "audit.rollback",
        resource: "/api/v1/audit-logs/aud_h2/rollback?force=true",
        beforeRevisionId: null,
        afterRevisionId: null,
        entityVersionBefore: null,
        entityVersionAfter: null,
        createdAt: "2026-11-24T12:00:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_h3_ignored"),
        action: "audit.rollback",
        resource: "audit:   ",
        beforeRevisionId: null,
        afterRevisionId: null,
        entityVersionBefore: null,
        entityVersionAfter: null,
        reversible: false,
        createdAt: "2026-11-24T12:00:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_h2"),
        action: "task.update",
        entityType: "task",
        entityId: "tsk_chain",
        documentId: null,
        beforeRevisionId: null,
        afterRevisionId: null,
        entityVersionBefore: 2,
        entityVersionAfter: 3,
        reversible: false,
        createdAt: "2026-11-24T12:00:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_h1"),
        action: "task.update",
        entityType: "task",
        entityId: "tsk_chain",
        documentId: null,
        beforeRevisionId: null,
        afterRevisionId: null,
        entityVersionBefore: 1,
        entityVersionAfter: 2,
        reversible: false,
        createdAt: "2026-11-24T11:59:00.000Z",
      }),
    ].map((e) => ({ ...e, entityType: "task", entityId: "tsk_chain", documentId: null }));
    const httpCascade = computeEntityCascade(httpRolledEntries, asAuditLogId("aud_h1"));
    expect(httpCascade.affectedAuditIds).toEqual([]);
    expect(httpCascade.versionConflict).toBe(false);

    // Unrelated/untyped audit entry checks !targetRef path with versionConflict
    const untyped = makeAudit({
      id: asAuditLogId("aud_untyped"),
      entityType: null,
      entityId: " ",
      entityVersionAfter: 2,
    });
    const untypedCascade = computeEntityCascade([untyped], asAuditLogId("aud_untyped"), {
      currentEntityVersion: 5,
    });
    expect(untypedCascade.targetFound).toBe(true);
    expect(untypedCascade.target).toBeNull();
    expect(untypedCascade.versionConflict).toBe(true);

    const docNonRevChain: AuditLogRecord[] = [
      makeAudit({
        id: asAuditLogId("aud_dc_0_early"),
        entityVersionBefore: 0,
        entityVersionAfter: 1,
        beforeRevisionId: null,
        afterRevisionId: asRevisionId("r1"),
        createdAt: "2026-11-24T11:50:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_dc_3_rev_only"),
        action: "update_document",
        beforeRevisionId: null,
        afterRevisionId: asRevisionId("r4"),
        entityVersionBefore: null,
        entityVersionAfter: null,
        reversible: false,
        createdAt: "2026-11-24T12:03:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_dc_2_ver_only"),
        action: "update_document",
        beforeRevisionId: null,
        afterRevisionId: null,
        entityVersionBefore: 2,
        entityVersionAfter: 3,
        reversible: false,
        createdAt: "2026-11-24T11:58:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_dc_2_rb_via_http"),
        action: "POST /api/v1/audit-logs/aud_dc_2_cancelled/rollback",
        resource: "/api/v1/audit-logs/aud_dc_2_cancelled/rollback",
        beforeRevisionId: null,
        afterRevisionId: asRevisionId("r_rb"),
        entityVersionBefore: null,
        entityVersionAfter: null,
        reversible: false,
        createdAt: "2026-11-24T12:02:00.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_dc_2_rb_early"),
        action: "POST /api/v1/audit-logs/aud_dc_0_early/rollback",
        resource: "/api/v1/audit-logs/aud_dc_0_early/rollback",
        beforeRevisionId: null,
        afterRevisionId: null,
        entityVersionBefore: null,
        entityVersionAfter: null,
        reversible: false,
        createdAt: "2026-11-24T12:02:30.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_dc_2_cancelled"),
        action: "update_document",
        beforeRevisionId: null,
        afterRevisionId: asRevisionId("r_tmp"),
        entityVersionBefore: null,
        entityVersionAfter: null,
        reversible: false,
        createdAt: "2026-11-24T12:01:30.000Z",
      }),
      makeAudit({
        id: asAuditLogId("aud_dc_1"),
        beforeRevisionId: asRevisionId("r1"),
        afterRevisionId: asRevisionId("r2"),
        entityVersionBefore: 1,
        entityVersionAfter: 2,
        createdAt: "2026-11-24T12:01:00.000Z",
      }),
    ];
    const chainCascade = computeEntityCascade(docNonRevChain, asAuditLogId("aud_dc_1"));
    expect(chainCascade.affectedAuditIds).toEqual([
      asAuditLogId("aud_dc_2_ver_only"),
      asAuditLogId("aud_dc_3_rev_only"),
    ]);
  });

  test("buildCompactDiffPreview and renderOutlineNodesToMarkdown cover edge cases", () => {
    const preview = buildCompactDiffPreview(
      "# Title\n\nUnchanged intro\nOld finding line\nFooter",
      "# Title\n\nUnchanged intro\nNew finding line\nFooter",
    );
    expect(preview.oldSnippet).toBe("Old finding line");
    expect(preview.newSnippet).toBe("New finding line");
    expect(renderOutlineNodesToMarkdown([])).toBe("");

    const nodes: OutlineNode[] = [
      {
        id: asOutlineNodeId("nod_deleted"),
        documentId: asDocumentId("doc_1"),
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Deleted",
        contentText: "Deleted",
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        createdAt: "2026-11-24T10:00:00.000Z",
        updatedAt: "2026-11-24T10:00:00.000Z",
        deletedAt: "2026-11-24T11:00:00.000Z",
        noteMarkdown: "",
        noteText: "",
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      },
      {
        id: asOutlineNodeId("nod_b"),
        documentId: asDocumentId("doc_1"),
        parentNodeId: null,
        orderKey: "a1",
        contentMarkdown: "",
        contentText: "",
        noteMarkdown: "   ",
        embeddedEntity: { entityType: "task", entityId: "tsk_99" },
        checked: null,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        createdAt: "2026-11-24T10:00:00.000Z",
        updatedAt: "2026-11-24T10:00:00.000Z",
        deletedAt: null,
        noteText: "",
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
      },
      {
        id: asOutlineNodeId("nod_a"),
        documentId: asDocumentId("doc_1"),
        parentNodeId: null,
        orderKey: "a1",
        contentMarkdown: "Alpha root",
        contentText: "Alpha root",
        noteMarkdown: "Line 1\nLine 2",
        checked: false,
        collapsed: false,
        authorType: "human",
        authorId: null,
        sourceBindingId: null,
        createdAt: "2026-11-24T10:00:00.000Z",
        updatedAt: "2026-11-24T10:00:00.000Z",
        deletedAt: null,
        noteText: "",
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      },
      {
        id: asOutlineNodeId("nod_2"),
        documentId: asDocumentId("doc_1"),
        parentNodeId: asOutlineNodeId("nod_a"),
        orderKey: "a0",
        contentMarkdown: "Child done",
        contentText: "Child done",
        checked: true,
        collapsed: false,
        authorType: "agent",
        authorId: null,
        sourceBindingId: asThreadBindingId("bnd_1"),
        createdAt: "2026-11-24T10:00:00.000Z",
        updatedAt: "2026-11-24T10:00:00.000Z",
        deletedAt: null,
        noteMarkdown: "",
        noteText: "",
        mirrorOfNodeId: null,
        mirrorCount: null,
        rolledOverToDocId: null,
        embeddedEntity: null,
      },
    ];
    expect(renderOutlineNodesToMarkdown(nodes)).toBe(
      "- [ ] Alpha root\n  > Line 1\n  > Line 2\n  - [x] Child done\n- [task:tsk_99]",
    );
  });
});
