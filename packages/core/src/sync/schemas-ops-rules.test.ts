import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  asSpaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH,
  OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH,
} from "../index.ts";
import { PROTOCOL_LITE_MANIFEST_HASH } from "../protocol-lite.ts";
import {
  ALLOWED_LIFECYCLE_TRANSITIONS,
  OUTLINE_NODE_MAX_MARKDOWN_LENGTH,
  checkStrictAllowedKeys,
  isKnownSyncEntityType,
  isSingleOutlineFieldPayloadTooLarge,
  validateExclusiveProseBody,
  validateLifecycleParams,
  validateRawProtectedFields,
  validateSyncMutationEnvelopePure,
  validateSyncMutationOpPure,
  validateSyncPullCvrRoots,
  type RefinementIssueSink,
} from "./schemas-ops-rules.ts";
import {
  syncMutationEnvelopeSchema,
  syncMutationOpSchema,
  syncPullCvrRootsSchema,
} from "./schemas.ts";

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);
const UUID_V4 = "30a8082f-42be-44f2-8ef6-761aa38baac2";
const ISO_TS = "2026-12-23T08:30:00.000Z";
const ISO_OFFSET = "2026-12-23T08:30:00+08:00";
const PDF_RECT = { x: 0.1, y: 0.2, width: 0.5, height: 0.1 };
const ORDER_KEY = "a0";

function collectIssues(
  fn: (sink: RefinementIssueSink) => void,
): { readonly path?: (string | number)[]; readonly message: string }[] {
  const issues: { readonly path?: (string | number)[]; readonly message: string }[] = [];
  fn({
    addIssue(issue) {
      issues.push(issue);
    },
  });
  return issues;
}

function assertDifferential(cases: readonly (readonly [label: string, op: unknown, expectedOk: boolean])[]): number {
  for (const [label, op, expectedOk] of cases) {
    const pure = validateSyncMutationOpPure(op);
    const zod = syncMutationOpSchema.safeParse(op);
    expect({ label, pureOk: pure.ok, zodOk: zod.success }).toEqual({
      label,
      pureOk: expectedOk,
      zodOk: expectedOk,
    });
    if (expectedOk) {
      const env = {
        mutationId: "mut_1",
        clientId: "cli_1",
        clientSeq: 1,
        partitionKey: "doc:doc_1",
        createdAt: ISO_TS,
        op,
      };
      expect({ label, envPureOk: validateSyncMutationEnvelopePure(env).ok }).toEqual({
        label,
        envPureOk: true,
      });
      expect({ label, envZodOk: syncMutationEnvelopeSchema.safeParse(env).success }).toEqual({
        label,
        envZodOk: true,
      });
    }
  }
  return cases.length;
}

describe("schemas-ops-rules single zero-Zod rule source", () => {
  test("constants and CVR schema parity match the single zero-Zod rule source", () => {
    expect(OUTLINE_NODE_MAX_MARKDOWN_LENGTH).toBe(OUTLINE_NODE_CONTENT_MARKDOWN_MAX_LENGTH);
    expect(OUTLINE_NODE_MAX_MARKDOWN_LENGTH).toBe(OUTLINE_NODE_NOTE_MARKDOWN_MAX_LENGTH);
    expect(ENTITY_TYPE_MANIFEST_HASH).toBe(PROTOCOL_LITE_MANIFEST_HASH);

    const overCap = {
      roots: [
        { entityType: "document", entityIds: Array.from({ length: 25_000 }, (_, i) => `doc_${i}`) },
        { entityType: "task", entityIds: Array.from({ length: 25_001 }, (_, i) => `tsk_${i}`) },
      ],
    };
    const pureIssues = collectIssues((sink) => validateSyncPullCvrRoots(overCap, sink));
    const zodResult = syncPullCvrRootsSchema.safeParse(overCap);
    expect(zodResult.success).toBe(false);
    if (!zodResult.success) {
      expect(zodResult.error.issues.some((i) => i.message === pureIssues[0]?.message)).toBe(true);
    }
  });

  test("shared predicates enforce strict keys, prose XOR, lifecycle params, protected fields, and CVR limits", () => {
    expect(isKnownSyncEntityType("document")).toBe(true);
    expect(isKnownSyncEntityType("custom:note")).toBe(true);
    expect(isKnownSyncEntityType("entity_property_index")).toBe(false);

    expect(
      collectIssues((sink) => checkStrictAllowedKeys({ a: 1, bad: 2 }, new Set(["a"]), sink)),
    ).toHaveLength(1);
    expect(
      collectIssues((sink) => checkStrictAllowedKeys({ a: 1 }, new Set(["a"]), sink)),
    ).toEqual([]);

    expect(
      collectIssues((sink) =>
        validateExclusiveProseBody({ contentMarkdown: "a", contentBlobSha256: SHA_A }, "prose.patch", sink),
      )[0]?.path,
    ).toEqual(["contentBlobSha256"]);
    expect(
      collectIssues((sink) => validateExclusiveProseBody({}, "Document upsert", sink))[0]?.path,
    ).toEqual(["contentMarkdown"]);
    expect(
      collectIssues((sink) => validateExclusiveProseBody({ contentMarkdown: "ok" }, "prose.patch", sink)),
    ).toEqual([]);

    expect(ALLOWED_LIFECYCLE_TRANSITIONS.document?.has("trash")).toBe(true);
    expect(
      collectIssues((sink) =>
        validateLifecycleParams({ entityType: "workflow_state", entityId: "wst_1", transition: "delete" }, sink),
      ).some((i) => i.path?.join(".") === "transitionParams.fallbackStateId"),
    ).toBe(true);
    expect(
      collectIssues((sink) =>
        validateLifecycleParams({ entityType: "project_milestone", entityId: "mls_1", transition: "delete" }, sink),
      ).some((i) => i.path?.join(".") === "transitionParams.projectId"),
    ).toBe(true);
    expect(
      collectIssues((sink) =>
        validateLifecycleParams({ entityType: "document_asset", entityId: "ast_1", transition: "delete" }, sink),
      ).some((i) => i.path?.join(".") === "transitionParams"),
    ).toBe(true);
    expect(
      collectIssues((sink) =>
        validateLifecycleParams({ entityType: "document", entityId: "doc_1", transition: "hard_delete" }, sink),
      ).some((i) => i.path?.join(".") === "transitionParams.expectedTrashGeneration"),
    ).toBe(true);
    expect(
      collectIssues((sink) =>
        validateLifecycleParams(
          {
            entityType: "task",
            entityId: "tsk_1",
            transition: "hard_delete",
            transitionParams: { expectedTrashGeneration: UUID_V4 },
          },
          sink,
        ),
      ).some((i) => i.path?.join(".") === "transitionParams.expectedTrashGeneration"),
    ).toBe(true);

    expect(
      collectIssues((sink) =>
        validateRawProtectedFields({ op: "object.patch", patch: { trustTier: "owner_authored" } }, sink),
      ),
    ).toHaveLength(1);
    expect(
      collectIssues((sink) =>
        validateSyncPullCvrRoots(
          { roots: [{ entityIds: Array.from({ length: 50_001 }, () => "d") }] },
          sink,
        ),
      ),
    ).toHaveLength(1);
  });

  test("differential parity: object.upsert covers all 11 built-in entity types and custom:*", () => {
    const upsert = (entityType: string, entityId: string, payload: unknown) => ({
      op: "object.upsert", entityType, entityId, payload,
    });
    const cases: (readonly [string, unknown, boolean])[] = [
      // object_type
      ["object_type empty patch", upsert("object_type", "custom:note", {}), true],
      ["object_type full create", upsert("object_type", "custom:note", {
        name: "Note", pluralName: "Notes", icon: "file-text", description: "d",
        capabilities: ["tags", "ProseBody"], defaultLayout: "cards", allowAgentWrite: true, expectedVersion: 2,
      }), true],
      ["object_type bad icon", upsert("object_type", "custom:note", { icon: "not-an-icon" }), false],
      ["object_type bad capability", upsert("object_type", "custom:note", { capabilities: ["bogus"] }), false],
      ["object_type desc too long", upsert("object_type", "custom:note", { description: "x".repeat(501) }), false],
      ["object_type unknown key", upsert("object_type", "custom:note", { extra: 1 }), false],
      ["object_type bad version", upsert("object_type", "custom:note", { expectedVersion: 0 }), false],
      // space
      ["space create minimal", upsert("space", "spc_1", { name: "Work" }), true],
      ["space update full nulls", upsert("space", "spc_1", {
        parentId: null, icon: null, color: null, defaultKind: null, guidanceDocId: null, sortOrder: -3,
      }), true],
      ["space forbidden icon", upsert("space", "spc_1", { name: "Work", icon: "__proto__" }), false],
      ["space bad icon casing", upsert("space", "spc_1", { name: "Work", icon: "ToString" }), false],
      ["space bad parentId", upsert("space", "spc_1", { name: "Work", parentId: "doc_1" }), false],
      ["space bad sortOrder float", upsert("space", "spc_1", { name: "Work", sortOrder: 1.5 }), false],
      ["space unknown key", upsert("space", "spc_1", { name: "Work", extra: 1 }), false],
      // workflow_state
      ["workflow_state create workspace", upsert("workflow_state", "wst_1", { name: "Todo", category: "unstarted" }), true],
      ["workflow_state create space", upsert("workflow_state", "wst_1", {
        scopeType: "space", scopeId: " spc_1 ", name: "Todo", category: "started", position: 100, isDefault: true,
      }), true],
      ["workflow_state create project", upsert("workflow_state", "wst_1", {
        scopeType: "project", scopeId: "prj_1", name: "Done", category: "completed",
      }), true],
      ["workflow_state update empty", upsert("workflow_state", "wst_1", {}), true],
      ["workflow_state workspace with scopeId", upsert("workflow_state", "wst_1", {
        scopeType: "workspace", scopeId: "spc_1", name: "Bad", category: "unstarted",
      }), false],
      ["workflow_state space with prj scopeId", upsert("workflow_state", "wst_1", {
        scopeType: "space", scopeId: "prj_1", name: "Bad", category: "unstarted",
      }), false],
      ["workflow_state missing scopeId", upsert("workflow_state", "wst_1", {
        scopeType: "project", name: "Bad", category: "unstarted",
      }), false],
      ["workflow_state position out of range", upsert("workflow_state", "wst_1", { position: 10_001 }), false],
      ["workflow_state unknown key", upsert("workflow_state", "wst_1", { name: "A", category: "backlog", extra: 1 }), false],
      // project
      ["project minimal", upsert("project", "prj_1", { spaceId: "spc_1", name: "Launch" }), true],
      ["project full", upsert("project", "prj_1", {
        spaceId: "spc_1", slug: "my-launch", keyPrefix: "ln1", name: "Launch", summary: "s",
        icon: "folder", color: "indigo", status: "in_progress", leadId: "usr_1",
        descriptionDocId: "doc_1", guidanceDocId: null, startDate: "2026-12-01", targetDate: "2026-12-31",
        properties: { tier: 1 }, sortOrder: 2,
      }), true],
      ["project missing name", upsert("project", "prj_1", { spaceId: "spc_1" }), false],
      ["project bad keyPrefix", upsert("project", "prj_1", { spaceId: "spc_1", name: "P", keyPrefix: "1AB" }), false],
      ["project bad slug", upsert("project", "prj_1", { spaceId: "spc_1", name: "P", slug: "Bad--Slug" }), false],
      ["project forbidden icon", upsert("project", "prj_1", { spaceId: "spc_1", name: "P", icon: "prototype" }), false],
      ["project bad targetDate", upsert("project", "prj_1", { spaceId: "spc_1", name: "P", targetDate: "2026-02-30" }), false],
      ["project Date properties", upsert("project", "prj_1", { spaceId: "spc_1", name: "P", properties: new Date() }), false],
      ["project unknown key", upsert("project", "prj_1", { spaceId: "spc_1", name: "P", extra: 1 }), false],
      // project_milestone
      ["milestone create", upsert("project_milestone", "mls_1", { projectId: "prj_1", name: "M1" }), true],
      ["milestone update", upsert("project_milestone", "mls_1", {
        projectId: "prj_1", completed: true, expectedVersion: 3, targetDate: null,
      }), true],
      ["milestone missing projectId", upsert("project_milestone", "mls_1", { name: "M1" }), false],
      ["milestone bad completed", upsert("project_milestone", "mls_1", { projectId: "prj_1", completed: "yes" }), false],
      ["milestone unknown key", upsert("project_milestone", "mls_1", { projectId: "prj_1", extra: 1 }), false],
      // document
      ["document minimal", upsert("document", asDocumentId("doc_1"), {
        spaceId: asSpaceId("spc_1"), kind: "article", contentMarkdown: "hi",
      }), true],
      ["document full", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "clip", title: "Clip", icon: "star", docStatus: "evergreen",
        slug: "Hello World", dailyDate: "2026-12-23", tags: ["focus"], sourceUrl: " https://example.com ",
        sourceMeta: { a: 1 }, properties: { k: "v" }, pinned: true,
        referencedAttachmentIds: ["att_1"], contentBlobSha256: SHA_A,
      }), true],
      ["document neither body", upsert("document", "doc_1", { spaceId: "spc_1", kind: "article" }), false],
      ["document both bodies", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", contentMarkdown: "a", contentBlobSha256: SHA_A,
      }), false],
      ["document title too long", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", title: "t".repeat(301), contentMarkdown: "a",
      }), false],
      ["document bad docStatus", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", docStatus: "published", contentMarkdown: "a",
      }), false],
      ["document bad slug", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", slug: "///", contentMarkdown: "a",
      }), false],
      ["document blank tag", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", tags: ["   "], contentMarkdown: "a",
      }), false],
      ["document sourceUrl null", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", sourceUrl: null, contentMarkdown: "a",
      }), false],
      ["document sourceUrl js", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", sourceUrl: "javascript:alert(1)", contentMarkdown: "a",
      }), false],
      ["document sourceUrl entity", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", sourceUrl: "https&colon;//example.com", contentMarkdown: "a",
      }), false],
      ["document sourceMeta array", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", sourceMeta: [], contentMarkdown: "a",
      }), false],
      ["document properties Date", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", properties: new Date(), contentMarkdown: "a",
      }), false],
      ["document pinned string", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", pinned: "true", contentMarkdown: "a",
      }), false],
      ["document bad icon empty", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", icon: "  ", contentMarkdown: "a",
      }), false],
      ["document unknown key", upsert("document", "doc_1", {
        spaceId: "spc_1", kind: "article", contentMarkdown: "a", extra: 1,
      }), false],
      // task
      ["task minimal", upsert("task", "tsk_1", { spaceId: "spc_1", title: "Ship" }), true],
      ["task full", upsert("task", "tsk_1", {
        spaceId: "spc_1", projectId: "prj_1", milestoneId: "mls_1", parentTaskId: null, orderKey: ORDER_KEY,
        title: "Ship", descriptionMarkdown: "desc", statusId: "wst_1", priority: "p1", assigneeId: "usr_1",
        estimate: 3.5, scheduledDate: "2026-12-23", scheduledEndDate: "2026-12-25", scheduledSlot: "morning",
        scheduledStartMin: 540, durationMin: 60, dueDate: "2026-12-26", dueTimeMin: 1439, timezone: "UTC",
        recurrenceRule: "RRULE:FREQ=DAILY;INTERVAL=2", recurrenceMode: "schedule", sourceKind: "native",
        properties: { p: 1 }, tags: ["v1"], parseQuickSyntax: false, referenceDate: "2026-12-23",
      }), true],
      ["task missing title", upsert("task", "tsk_1", { spaceId: "spc_1" }), false],
      ["task inverted schedule span", upsert("task", "tsk_1", {
        spaceId: "spc_1", title: "Bad", scheduledDate: "2026-12-25", scheduledEndDate: "2026-12-20",
      }), false],
      ["task estimate NaN", upsert("task", "tsk_1", { spaceId: "spc_1", title: "Bad", estimate: Number.NaN }), false],
      ["task bad startMin", upsert("task", "tsk_1", { spaceId: "spc_1", title: "Bad", scheduledStartMin: 1440 }), false],
      ["task bad durationMin", upsert("task", "tsk_1", { spaceId: "spc_1", title: "Bad", durationMin: 0 }), false],
      ["task bad rrule", upsert("task", "tsk_1", { spaceId: "spc_1", title: "Bad", recurrenceRule: "hourly" }), false],
      ["task too many tags", upsert("task", "tsk_1", {
        spaceId: "spc_1", title: "Bad", tags: Array.from({ length: 101 }, (_, i) => `t${i}`),
      }), false],
      ["task unknown key", upsert("task", "tsk_1", { spaceId: "spc_1", title: "Bad", extra: 1 }), false],
      // document_template
      ["template create", upsert("document_template", "tpl_1", { name: "Daily", kind: "outline" }), true],
      ["template update empty", upsert("document_template", "tpl_1", {}), true],
      ["template bad kind", upsert("document_template", "tpl_1", { name: "T", kind: "pdf" }), false],
      ["template unknown key", upsert("document_template", "tpl_1", { name: "T", kind: "article", extra: 1 }), false],
      // saved_view
      ["saved_view create full", upsert("saved_view", "view_1", {
        targetEntityType: "document", name: "My View", icon: "star", color: "blue",
        filter: {
          target: "documents", spaceId: "spc_1", kind: "article", tag: "focus", pinnedOnly: true,
          viewMode: "table", sortBy: "updatedAt", sortDir: "desc", propertyFilter: { a: 1 },
          rules: [{ dimId: "tag", operator: "is_any_of", values: ["a", "b"] }],
          taskFilter: { viewMode: "board", boardGroup: "priority", status: "open", priority: "p2" },
          extraNonStrict: true,
        },
        displayMode: "table", groupByField: "status", visibleColumns: ["title"],
        columnWidths: { title: 240 }, sortRules: [{ field: "updatedAt", dir: "asc" }], sortOrder: 1,
      }), true],
      ["saved_view update nulls", upsert("saved_view", "view_1", {
        icon: null, color: null, groupByField: null, visibleColumns: null, columnWidths: null, sortRules: null,
      }), true],
      ["saved_view bad displayMode", upsert("saved_view", "view_1", { name: "V", displayMode: "kanban" }), false],
      ["saved_view bad filter rule op", upsert("saved_view", "view_1", {
        name: "V", filter: { rules: [{ dimId: "d", operator: "contains", values: ["a"] }] },
      }), false],
      ["saved_view bad columnWidth low", upsert("saved_view", "view_1", {
        name: "V", columnWidths: { title: 47 },
      }), false],
      ["saved_view bad columnWidth float", upsert("saved_view", "view_1", {
        name: "V", columnWidths: { title: 120.5 },
      }), false],
      ["saved_view bad columnWidth blank key", upsert("saved_view", "view_1", {
        name: "V", columnWidths: { "   ": 120 },
      }), false],
      ["saved_view unknown key", upsert("saved_view", "view_1", { name: "V", extra: 1 }), false],
      // workspace_tag
      ["workspace_tag normalized hash id", upsert("workspace_tag", "###focus", {
        displayName: "Focus", color: null, icon: null, description: "d", renameTo: "#deep", mergeInto: "core",
      }), true],
      ["workspace_tag max 120 after strip", upsert("workspace_tag", `#${"a".repeat(120)}`, {}), true],
      ["workspace_tag empty after strip", upsert("workspace_tag", "###", {}), false],
      ["workspace_tag bad renameTo", upsert("workspace_tag", "focus", { renameTo: "###" }), false],
      ["workspace_tag unknown key", upsert("workspace_tag", "focus", { extra: 1 }), false],
      // document_asset
      ["document_asset create", upsert("document_asset", "ast_1", {
        page: 1, rects: [{ ...PDF_RECT, extraNonStrict: 1 }], quote: "quote", color: "amber",
        createCompanionNode: true, parentNodeId: "nod_1", annotationId: "ann_1", documentId: "doc_1", noteNodeId: null,
      }), true],
      ["document_asset update", upsert("document_asset", "ast_1", {
        annotationId: "ann_1", documentId: "doc_1", quote: "edited", noteNodeId: null,
      }), true],
      ["document_asset empty rects", upsert("document_asset", "ast_1", {
        page: 1, rects: [], quote: "q", annotationId: "ann_1", documentId: "doc_1",
      }), false],
      ["document_asset rect out of range", upsert("document_asset", "ast_1", {
        page: 1, rects: [{ x: 1.2, y: 0, width: 0.5, height: 0.5 }], quote: "q", annotationId: "ann_1", documentId: "doc_1",
      }), false],
      ["document_asset unknown key", upsert("document_asset", "ast_1", {
        annotationId: "ann_1", documentId: "doc_1", extra: 1,
      }), false],
      // custom:*
      ["custom minimal", upsert("custom:note", "obj_1", { title: "Card" }), true],
      ["custom full", upsert("custom:note", "obj_1", {
        spaceId: "spc_1", parentId: "obj_parent", title: "Card", summary: "s", icon: "box",
        coverBlobId: "att_1", data: { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } },
      }), true],
      ["custom missing title", upsert("custom:note", "obj_1", { summary: "no title" }), false],
      ["custom data array", upsert("custom:note", "obj_1", { title: "Card", data: [] }), false],
      ["custom unknown key", upsert("custom:note", "obj_1", { title: "Card", extra: 1 }), false],
      ["readonly workspace", upsert("workspace", "ws_1", {}), false],
    ];

    expect(assertDifferential(cases)).toBe(cases.length);

    // Non-JSON custom data, depth > 8, and >256 KiB: pure fails closed cleanly (Zod .transform throws InkadeError).
    expect(validateSyncMutationOpPure(upsert("custom:note", "obj_1", { title: "T", data: { a: undefined } })).ok).toBe(false);
    expect(validateSyncMutationOpPure(upsert("custom:note", "obj_1", {
      title: "T", data: { a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } },
    })).ok).toBe(false);
    const oversizeCustom = upsert("custom:note", "obj_1", { title: "Card", data: { s: "x".repeat(262_145) } });
    expect(validateSyncMutationOpPure(oversizeCustom).ok).toBe(false);
    expect(() => syncMutationOpSchema.safeParse(oversizeCustom)).toThrow(/256 KiB/);
  });

  test("differential parity: object.patch and object.lifecycle cover all entities and strict bounds", () => {
    const patch = (entityType: string, entityId: string, p: unknown, expectedVersion?: number) => ({
      op: "object.patch", entityType, entityId, ...(expectedVersion !== undefined ? { expectedVersion } : {}), patch: p,
    });
    const lifecycle = (entityType: string, entityId: string, transition: string, transitionParams?: unknown) => ({
      op: "object.lifecycle", entityType, entityId, transition, ...(transitionParams !== undefined ? { transitionParams } : {}),
    });

    const cases: (readonly [string, unknown, boolean])[] = [
      ["doc patch full", patch("document", "doc_1", {
        title: "Updated", icon: null, docStatus: "draft", slug: "updated-slug", spaceId: "spc_1",
        pinned: false, sourceUrl: null, sourceMeta: { k: 1 }, addTags: ["a"], removeTags: ["b"],
        propertiesPatch: { x: 1 },
        triagePatch: { archived: true, snoozedUntil: ISO_OFFSET, markedUnread: false, noteMarkdown: null },
        syncBacklinks: true,
      }, 2), true],
      ["doc patch triage unknown key", patch("document", "doc_1", { triagePatch: { extra: 1 } }), false],
      ["doc patch triage bad iso no offset", patch("document", "doc_1", { triagePatch: { snoozedUntil: "2026-12-23T00:00:00" } }), false],
      ["doc patch triage bad calendar date", patch("document", "doc_1", { triagePatch: { snoozedUntil: "2026-02-30T00:00:00Z" } }), false],
      ["doc patch propertiesPatch null", patch("document", "doc_1", { propertiesPatch: null }), false],
      ["doc patch protected field", patch("document", "doc_1", { trustTier: "owner_authored" }), false],
      ["doc patch addTags too long", patch("document", "doc_1", { addTags: ["x".repeat(121)] }), false],
      ["doc patch unknown key", patch("document", "doc_1", { extra: 1 }), false],
      ["task patch full", patch("task", "tsk_1", {
        title: "T", completed: true, canceled: false, trashed: false, expectedVersion: 4,
      }), true],
      ["task patch forbids sourceKind", patch("task", "tsk_1", { sourceKind: "native" }), false],
      ["task patch inverted span", patch("task", "tsk_1", { scheduledDate: "2026-12-23", scheduledEndDate: "2026-12-20" }), false],
      ["project patch full", patch("project", "prj_1", { name: "P", archived: true, expectedVersion: 2 }), true],
      ["project patch forbids keyPrefix", patch("project", "prj_1", { keyPrefix: "AB" }), false],
      ["prefs patch full", patch("user_preferences", "usr_1", {
        tasks: { viewMode: "board", extraIgnored: true },
        daily: { viewMode: "outline", focusRailOpen: true },
        agenda: { defaultView: "timeGridDay", workHoursStart: "09:00", workHoursEnd: "18:00", secondaryTimezone: null },
        library: { viewMode: "list", sortBy: "space", sortDir: "asc", displayOptions: { density: "compact" } },
        threads: { viewMode: "status", hostFilter: "all" },
        inbox: { defaultTab: "exceptions" },
        layout: { workspaceCanvasWidth: "fluid", sidebarMode: "tree", sendMessageKey: "enter", weekStartDay: "sunday" },
        reader: { fontFamily: "serif", fontSize: "lg", measure: "72ch", paper: "sepia" },
        sidebar: { primaryNavOrder: ["daily"], hiddenPrimaryNav: ["inbox"], badgeStyle: "dot" },
        appearance: {},
        personalPrompts: { templates: [{ id: "p1", title: "T", prompt: "P", builtInKey: "quiz" }] },
      }), true],
      ["prefs patch bad workHoursStart", patch("user_preferences", "usr_1", { agenda: { workHoursStart: "24:00" } }), false],
      ["prefs patch hiddenPrimaryNav max 4", patch("user_preferences", "usr_1", {
        sidebar: { hiddenPrimaryNav: ["inbox", "daily", "tasks", "projects", "library"] },
      }), false],
      ["prefs patch unknown top section", patch("user_preferences", "usr_1", { unknownSection: {} }), false],
      ["prefs patch bad template", patch("user_preferences", "usr_1", { personalPrompts: { templates: [{ id: "p1" }] } }), false],
      ["object_type patch valid", patch("object_type", "custom:note", { name: "Note", allowAgentWrite: false }), true],
      ["object_type patch bad layout", patch("object_type", "custom:note", { defaultLayout: "list" }), false],
      ["custom patch valid", patch("custom:note", "obj_1", { title: "New", expectedVersion: 1 }), true],
      ["custom patch bad version", patch("custom:note", "obj_1", { expectedVersion: 0 }), false],
      ["custom patch unknown key", patch("custom:note", "obj_1", { extra: 1 }), false],
      // lifecycle
      ["doc hard_delete valid v4 uuid", lifecycle("document", "doc_1", "hard_delete", { expectedTrashGeneration: UUID_V4 }), true],
      ["doc hard_delete nil uuid", lifecycle("document", "doc_1", "hard_delete", { expectedTrashGeneration: "00000000-0000-0000-0000-000000000000" }), true],
      ["doc hard_delete bad uuid version", lifecycle("document", "doc_1", "hard_delete", { expectedTrashGeneration: "30a8082f-42be-04f2-8ef6-761aa38baac2" }), false],
      ["doc hard_delete bad uuid variant", lifecycle("document", "doc_1", "hard_delete", { expectedTrashGeneration: "30a8082f-42be-44f2-0ef6-761aa38baac2" }), false],
      ["doc hard_delete missing param", lifecycle("document", "doc_1", "hard_delete"), false],
      ["doc trash rejects expectedTrashGeneration", lifecycle("document", "doc_1", "trash", { expectedTrashGeneration: UUID_V4 }), false],
      ["workflow_state delete requires fallback", lifecycle("workflow_state", "wst_1", "delete"), false],
      ["workflow_state delete valid", lifecycle("workflow_state", "wst_1", "delete", { fallbackStateId: "wst_2" }), true],
      ["milestone delete requires projectId", lifecycle("project_milestone", "mls_1", "delete"), false],
      ["document_asset delete requires params", lifecycle("document_asset", "ast_1", "delete"), false],
      ["custom trash valid", lifecycle("custom:note", "obj_1", "trash"), true],
      ["custom delete invalid", lifecycle("custom:note", "obj_1", "delete"), false],
    ];

    expect(assertDifferential(cases)).toBe(cases.length);
  });

  test("differential parity: relation.mutate covers all 14 actions", () => {
    const cases: (readonly [string, unknown, boolean])[] = [
      // entity_tag
      ["entity_tag:attach valid", { op: "relation.mutate", relation: "entity_tag", action: "attach", entityId: "etg_1", spaceId: "spc_1", targetType: "document", targetId: "doc_1", tagKey: "#focus" }, true],
      ["entity_tag:attach empty hash tag", { op: "relation.mutate", relation: "entity_tag", action: "attach", entityId: "etg_1", targetType: "document", targetId: "doc_1", tagKey: "###" }, false],
      ["entity_tag:detach valid", { op: "relation.mutate", relation: "entity_tag", action: "detach", entityId: "etg_1", targetType: "custom:note", targetId: "obj_1", tagKey: "core" }, true],
      ["entity_tag:detach bad entityId", { op: "relation.mutate", relation: "entity_tag", action: "detach", entityId: "doc_1", targetType: "document", targetId: "doc_1", tagKey: "core" }, false],
      // entity_link
      ["entity_link:create valid", { op: "relation.mutate", relation: "entity_link", action: "create", entityId: "lnk_1", input: { srcType: "document", srcId: "doc_1", dstType: "task", dstId: "tsk_1", relationKind: "relates_to", anchor: { lineNumber: 0, nodeId: "nod_1" } } }, true],
      ["entity_link:create missing dst", { op: "relation.mutate", relation: "entity_link", action: "create", entityId: "lnk_1", input: { srcType: "document", srcId: "doc_1", dstType: "task" } }, false],
      ["entity_link:create bad relationKind", { op: "relation.mutate", relation: "entity_link", action: "create", entityId: "lnk_1", input: { srcType: "document", srcId: "doc_1", dstType: "task", dstId: "tsk_1", relationKind: "unknown" } }, false],
      ["entity_link:update valid", { op: "relation.mutate", relation: "entity_link", action: "update", entityId: "lnk_1", expectedVersion: 1, patch: { reanchorStatus: "reanchored", dstUnresolvedKey: "missing" } }, true],
      ["entity_link:update unknown patch key", { op: "relation.mutate", relation: "entity_link", action: "update", entityId: "lnk_1", patch: { extra: 1 } }, false],
      ["entity_link:delete valid", { op: "relation.mutate", relation: "entity_link", action: "delete", entityId: "lnk_1" }, true],
      // entity_comment
      ["entity_comment:create entity valid", { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: "cmt_1", targetType: "document", targetId: "doc_1", spaceId: "spc_1", input: { targetType: "document", targetId: "doc_1", bodyMarkdown: "Note" } }, true],
      ["entity_comment:create entity blank body", { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: "cmt_1", targetType: "document", targetId: "doc_1", input: { targetType: "document", targetId: "doc_1", bodyMarkdown: "   " } }, false],
      ["entity_comment:create text_quote valid", { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: "cmt_1", targetType: "document", targetId: "doc_1", input: { targetType: "document", targetId: "doc_1", anchorKind: "text_quote", anchor: { quote: "hi" } } }, true],
      ["entity_comment:create text_quote missing quote", { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: "cmt_1", targetType: "document", targetId: "doc_1", input: { targetType: "document", targetId: "doc_1", anchorKind: "text_quote", anchor: {} } }, false],
      ["entity_comment:create pdf_region valid", { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: "cmt_1", targetType: "document", targetId: "doc_1", input: { targetType: "document", targetId: "doc_1", anchorKind: "pdf_region", anchor: { page: 2, rects: [PDF_RECT] } } }, true],
      ["entity_comment:create pdf_region missing rects", { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: "cmt_1", targetType: "document", targetId: "doc_1", input: { targetType: "document", targetId: "doc_1", anchorKind: "pdf_region", anchor: { page: 2 } } }, false],
      ["entity_comment:create forbids authorType", { op: "relation.mutate", relation: "entity_comment", action: "create", entityId: "cmt_1", targetType: "document", targetId: "doc_1", input: { targetType: "document", targetId: "doc_1", bodyMarkdown: "x", authorType: "human" } }, false],
      ["entity_comment:update valid", { op: "relation.mutate", relation: "entity_comment", action: "update", entityId: "cmt_1", patch: { status: "resolved", color: "emerald" } }, true],
      ["entity_comment:update bad status", { op: "relation.mutate", relation: "entity_comment", action: "update", entityId: "cmt_1", patch: { status: "closed" } }, false],
      ["entity_comment:delete valid", { op: "relation.mutate", relation: "entity_comment", action: "delete", entityId: "cmt_1" }, true],
      // object_blob
      ["object_blob:bind valid", { op: "relation.mutate", relation: "object_blob", action: "bind", entityId: "eat_1", blobId: "att_1", targetType: "document", targetId: "doc_1", role: "inline", source: "inline_ref", sourceRefId: "ref_1" }, true],
      ["object_blob:bind missing role", { op: "relation.mutate", relation: "object_blob", action: "bind", entityId: "eat_1", blobId: "att_1", targetType: "document", targetId: "doc_1" }, false],
      ["object_blob:bind bad source", { op: "relation.mutate", relation: "object_blob", action: "bind", entityId: "eat_1", blobId: "att_1", targetType: "document", targetId: "doc_1", role: "cover", source: "auto" }, false],
      ["object_blob:unbind without role valid", { op: "relation.mutate", relation: "object_blob", action: "unbind", entityId: "eat_1", blobId: "att_1", targetType: "document", targetId: "doc_1" }, true],
      ["object_blob:unbind rejects source", { op: "relation.mutate", relation: "object_blob", action: "unbind", entityId: "eat_1", blobId: "att_1", targetType: "document", targetId: "doc_1", source: "explicit" }, false],
      // entity_property_schema
      ["entity_property_schema:upsert valid", { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: "eps_1", entityType: "document", scopeType: "space", scopeId: "spc_1", fields: [{ key: "status", label: "Status", type: "select", options: [{ value: "open", label: "Open", color: "teal" }], numberFormat: "plain", numberUnit: "ms", defaultValue: ["open"] }] }, true],
      ["entity_property_schema:upsert missing scopeType", { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: "eps_1", entityType: "document", fields: [] }, false],
      ["entity_property_schema:upsert duplicate key", { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: "eps_1", entityType: "document", scopeType: "workspace", fields: [{ key: "a", label: "A", type: "text" }, { key: " a ", label: "A2", type: "text" }] }, false],
      ["entity_property_schema:upsert bad key", { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: "eps_1", entityType: "document", scopeType: "workspace", fields: [{ key: "1bad", label: "A", type: "text" }] }, false],
      ["entity_property_schema:upsert bad defaultValue", { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: "eps_1", entityType: "document", scopeType: "workspace", fields: [{ key: "a", label: "A", type: "text", defaultValue: { bad: 1 } }] }, false],
      ["entity_property_schema:upsert bad option color", { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: "eps_1", entityType: "document", scopeType: "workspace", fields: [{ key: "a", label: "A", type: "select", options: [{ value: "x", label: "X", color: "neon" }] }] }, false],
      ["entity_property_schema:delete valid", { op: "relation.mutate", relation: "entity_property_schema", action: "delete", entityId: "eps_1" }, true],
      // thread_binding
      ["thread_binding:upsert create valid", {
        op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1",
        targetType: "document", targetId: "doc_1", spaceId: "spc_1",
        input: {
          adeKind: "claude-code", externalThreadId: "thr_1", title: "Review", status: "running",
          progressSteps: [{ id: "stp_1", label: "Read", status: "completed", durationMs: 10, sources: [{ label: "a.ts" }] }],
          activities: [{ id: "act_1", kind: "action", summary: "Ran check", createdAt: ISO_TS, meta: { ok: true } }],
          pendingApproval: { id: "apr_1", action: "Deploy", risk: "medium", options: ["yes", "no"], diffPreview: { oldSnippet: "a", newSnippet: "b" } },
          steeringQueue: [{ id: "str_1", text: "pause", mode: "queued", createdAt: ISO_TS }],
        },
      }, true],
      ["thread_binding:upsert update valid", {
        op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1",
        targetType: "task", targetId: "tsk_1",
        input: { lastSyncedAt: ISO_TS, appendActivity: { id: "a1", kind: "thought", summary: "ok", createdAt: ISO_TS } },
      }, true],
      ["thread_binding:upsert update bad lastSyncedAt", {
        op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1",
        targetType: "task", targetId: "tsk_1",
        input: { lastSyncedAt: "any-non-iso-string" },
      }, false],
      ["thread_binding:upsert missing targetType", { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetId: "doc_1", input: { title: "T" } }, false],
      ["thread_binding:upsert missing targetId", { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", input: { title: "T" } }, false],
      ["thread_binding:upsert bad adeKind", { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: { adeKind: "bad kind!", externalThreadId: "t", title: "T" } }, false],
      ["thread_binding:upsert bad step id slash", { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: { progressSteps: [{ id: "a/b", label: "L", status: "pending" }] } }, false],
      ["thread_binding:upsert bad activity ts", { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: { activities: [{ id: "a1", kind: "action", summary: "s", createdAt: "bad" }] } }, false],
      ["thread_binding:upsert too many approval options", { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: { pendingApproval: { id: "a1", action: "x", risk: "low", options: ["1", "2", "3", "4", "5", "6", "7", "8", "9"] } } }, false],
      ["thread_binding:upsert unknown input key", { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: { extra: 1 } }, false],
      ["thread_binding:delete optional targets", { op: "relation.mutate", relation: "thread_binding", action: "delete", entityId: "bnd_1" }, true],
    ];

    expect(assertDifferential(cases)).toBe(cases.length);
  });

  test("differential parity: prose.patch, outline.batch (tempId refs + PAYLOAD_TOO_LARGE), and daily.append", () => {
    const cases: (readonly [string, unknown, boolean])[] = [
      ["prose.patch valid", { op: "prose.patch", documentId: asDocumentId("doc_1"), baseVersion: 0, baseContentSha256: SHA_A, contentBlobSha256: SHA_B, referencedAttachmentIds: [] }, true],
      ["prose.patch bad baseVersion", { op: "prose.patch", documentId: "doc_1", baseVersion: -1, baseContentSha256: SHA_A, contentMarkdown: "x", referencedAttachmentIds: [] }, false],
      ["prose.patch dual bodies", { op: "prose.patch", documentId: "doc_1", baseVersion: 0, baseContentSha256: SHA_A, contentMarkdown: "x", contentBlobSha256: SHA_B, referencedAttachmentIds: [] }, false],
      // outline.batch
      ["outline.batch create with tempId refs", {
        op: "outline.batch", entityId: asDocumentId("doc_1"),
        operations: [
          { op: "create", tempId: "tmp_parent", id: asOutlineNodeId("nod_1"), contentMarkdown: "parent", checked: false, collapsed: true, authorType: "agent", authorId: "usr_1", sourceBindingId: "bnd_1", orderKey: ORDER_KEY, explicitOrderKey: ORDER_KEY, embeddedEntity: { entityType: "custom:note", entityId: "obj_1" } },
          { op: "create", parentNodeId: "tmp_parent", afterNodeId: "tmp_prev", beforeNodeId: "tmp_next", mirrorOfNodeId: "tmp_mirror", contentMarkdown: "child", extraNonStrict: true },
        ],
      }, true],
      ["outline.batch move with tempId parent", {
        op: "outline.batch", entityId: "doc_1",
        operations: [{ op: "move", nodeId: "nod_1", parentNodeId: "tmp_parent", afterNodeId: "tmp_a", beforeNodeId: "tmp_b", orderKey: ORDER_KEY, explicitOrderKey: ORDER_KEY }],
      }, true],
      ["outline.batch move null parent", {
        op: "outline.batch", entityId: "doc_1",
        operations: [{ op: "move", nodeId: "nod_1", parentNodeId: null }],
      }, true],
      ["outline.batch move missing parentNodeId", {
        op: "outline.batch", entityId: "doc_1",
        operations: [{ op: "move", nodeId: "nod_1" }],
      }, false],
      ["outline.batch update full with baseFields", {
        op: "outline.batch", entityId: "doc_1",
        operations: [{
          op: "update", nodeId: "nod_1", documentId: "doc_1", mirrorOfNodeId: "tmp_m", checked: null, collapsed: false,
          rolledOverToDocId: "doc_2", embeddedEntity: null, baseUpdatedAt: ISO_TS, baseDeletedAt: null,
          baseFields: { contentMarkdown: "a", noteMarkdown: null, checked: true, collapsed: false, embeddedEntity: null, mirrorOfNodeId: "tmp_m", rolledOverToDocId: "doc_2" },
        }],
      }, true],
      ["outline.batch delete with baseline", {
        op: "outline.batch", entityId: "doc_1",
        operations: [{ op: "delete", nodeId: "nod_1", documentId: "doc_1", baseUpdatedAt: ISO_TS, baseDeletedAt: null }],
      }, true],
      ["outline.batch update rejects non-nod nodeId", {
        op: "outline.batch", entityId: "doc_1", operations: [{ op: "update", nodeId: "tmp_1", contentMarkdown: "x" }],
      }, false],
      ["outline.batch move rejects non-nod nodeId", {
        op: "outline.batch", entityId: "doc_1", operations: [{ op: "move", nodeId: "tmp_1", parentNodeId: null }],
      }, false],
      ["outline.batch delete rejects non-nod nodeId", {
        op: "outline.batch", entityId: "doc_1", operations: [{ op: "delete", nodeId: "tmp_1" }],
      }, false],
      ["outline.batch create bad checked", {
        op: "outline.batch", entityId: "doc_1", operations: [{ op: "create", contentMarkdown: "x", checked: "yes" }],
      }, false],
      ["outline.batch create bad authorType", {
        op: "outline.batch", entityId: "doc_1", operations: [{ op: "create", contentMarkdown: "x", authorType: "system" }],
      }, false],
      ["outline.batch create bad embeddedEntity", {
        op: "outline.batch", entityId: "doc_1", operations: [{ op: "create", contentMarkdown: "x", embeddedEntity: { entityType: "invalid", entityId: "x" } }],
      }, false],
      ["outline.batch update noteMarkdown null", {
        op: "outline.batch", entityId: "doc_1", operations: [{ op: "update", nodeId: "nod_1", noteMarkdown: null }],
      }, false],
      ["outline.batch update bad baseFields rolledOverToDocId", {
        op: "outline.batch", entityId: "doc_1", operations: [{ op: "update", nodeId: "nod_1", baseFields: { rolledOverToDocId: "bad" } }],
      }, false],
      // daily.append
      ["daily.append full", {
        op: "daily.append", entityId: "daily:2026-12-23", date: "2026-12-23", nodeId: asOutlineNodeId("nod_1"),
        input: { contentMarkdown: "log", noteMarkdown: "n", checked: null, collapsed: true, parentNodeId: "nod_2", orderKey: ORDER_KEY, embeddedEntity: { entityType: "document", entityId: "doc_1" } },
      }, true],
      ["daily.append bad checked", { op: "daily.append", entityId: "daily:2026-12-23", date: "2026-12-23", nodeId: "nod_1", input: { contentMarkdown: "log", checked: "yes" } }, false],
      ["daily.append bad collapsed", { op: "daily.append", entityId: "daily:2026-12-23", date: "2026-12-23", nodeId: "nod_1", input: { contentMarkdown: "log", collapsed: 1 } }, false],
      ["daily.append rejects temp parentNodeId", { op: "daily.append", entityId: "daily:2026-12-23", date: "2026-12-23", nodeId: "nod_1", input: { contentMarkdown: "log", parentNodeId: "tmp_1" } }, false],
      ["daily.append bad embeddedEntity", { op: "daily.append", entityId: "daily:2026-12-23", date: "2026-12-23", nodeId: "nod_1", input: { contentMarkdown: "log", embeddedEntity: { entityType: "workspace", entityId: "" } } }, false],
      ["daily.append unknown input key", { op: "daily.append", entityId: "daily:2026-12-23", date: "2026-12-23", nodeId: "nod_1", input: { contentMarkdown: "log", extra: 1 } }, false],
      // legacy & non-object
      ["null op", null, false],
      ["legacy kind op", { kind: "legacy.op" }, false],
    ];

    expect(assertDifferential(cases)).toBe(cases.length);

    // P2-4 regression: PAYLOAD_TOO_LARGE scans ALL issues, never only issues[0].
    const badNodeAndTooBig = validateSyncMutationOpPure({
      op: "outline.batch",
      entityId: "doc_1",
      operations: [{ op: "update", nodeId: "bad", contentMarkdown: "x".repeat(300_000) }],
    });
    expect(badNodeAndTooBig.ok).toBe(false);
    if (!badNodeAndTooBig.ok) {
      expect(badNodeAndTooBig.isPayloadTooLarge).toBe(true);
      expect(isSingleOutlineFieldPayloadTooLarge("outline.batch", badNodeAndTooBig.issues[0])).toBe(true);
      expect(isSingleOutlineFieldPayloadTooLarge("prose.patch", badNodeAndTooBig.issues[0])).toBe(false);
    }

    const badRootAndTooBig = validateSyncMutationOpPure({
      op: "outline.batch",
      entityId: "bad_doc",
      operations: [{ op: "update", nodeId: "nod_1", noteMarkdown: "y".repeat(OUTLINE_NODE_MAX_MARKDOWN_LENGTH + 1) }],
    });
    expect(badRootAndTooBig.ok).toBe(false);
    if (!badRootAndTooBig.ok) {
      expect(badRootAndTooBig.issues[0]?.path).toEqual(["entityId"]);
      expect(badRootAndTooBig.isPayloadTooLarge).toBe(true);
    }

    const tooManyOps = validateSyncMutationOpPure({
      op: "outline.batch",
      entityId: "doc_1",
      operations: Array.from({ length: 501 }, (_, i) => ({ op: "delete", nodeId: `nod_${i}` })),
    });
    expect(tooManyOps.ok).toBe(false);
    if (!tooManyOps.ok) {
      expect(tooManyOps.isPayloadTooLarge).toBe(false);
    }

    const badEnv = validateSyncMutationEnvelopePure({
      mutationId: "mut_1",
      clientId: "cli_1",
      clientSeq: 0,
      partitionKey: "doc:doc_1",
      createdAt: ISO_TS,
      op: cases[0]![1],
    });
    expect(badEnv.ok).toBe(false);
  });

  test("differential parity: every mirrored literal vocabulary member matches Zod exactly", async () => {
    const core = await import("../index.ts");
    const cases: (readonly [string, unknown, boolean])[] = [];

    for (const v of core.DOCUMENT_STATUSES.values) {
      cases.push([`docStatus:${v}`, { op: "object.patch", entityType: "document", entityId: "doc_1", patch: { docStatus: v } }, true]);
    }
    for (const v of core.PROJECT_STATUSES.values) {
      cases.push([`projectStatus:${v}`, { op: "object.patch", entityType: "project", entityId: "prj_1", patch: { status: v } }, true]);
    }
    for (const v of core.TASK_SCHEDULE_SLOTS.values) {
      cases.push([`taskSlot:${v}`, { op: "object.patch", entityType: "task", entityId: "tsk_1", patch: { scheduledSlot: v } }, true]);
    }
    for (const v of core.TASK_RECURRENCE_MODES.values) {
      cases.push([`recurrenceMode:${v}`, { op: "object.patch", entityType: "task", entityId: "tsk_1", patch: { recurrenceMode: v } }, true]);
    }
    for (const v of core.TASK_SOURCE_KINDS.values) {
      cases.push([`sourceKind:${v}`, { op: "object.upsert", entityType: "task", entityId: "tsk_1", payload: { spaceId: "spc_1", title: "T", sourceKind: v } }, true]);
    }
    for (const v of core.TASK_RECURRENCE_RULES.values) {
      cases.push([`recurrenceRule:${v}`, { op: "object.patch", entityType: "task", entityId: "tsk_1", patch: { recurrenceRule: v } }, true]);
    }
    for (const v of core.OBJECT_CAPABILITIES.values) {
      cases.push([`objectCapability:${v}`, { op: "object.patch", entityType: "object_type", entityId: "custom:note", patch: { capabilities: [v] } }, true]);
    }
    for (const v of core.OBJECT_TYPE_ICONS) {
      cases.push([`objectTypeIcon:${v}`, { op: "object.patch", entityType: "object_type", entityId: "custom:note", patch: { icon: v } }, true]);
    }
    for (const v of core.OBJECT_BLOB_ROLES.values) {
      cases.push([`blobRole:${v}`, { op: "relation.mutate", relation: "object_blob", action: "bind", entityId: "eat_1", blobId: "att_1", targetType: "document", targetId: "doc_1", role: v }, true]);
    }
    for (const v of core.ENTITY_LINK_RELATION_KINDS.values) {
      cases.push([`linkKind:${v}`, { op: "relation.mutate", relation: "entity_link", action: "update", entityId: "lnk_1", patch: { relationKind: v } }, true]);
    }
    for (const v of core.PROPERTY_OPTION_COLORS.values) {
      cases.push([`propOptionColor:${v}`, { op: "relation.mutate", relation: "entity_property_schema", action: "upsert", entityId: "eps_1", entityType: "document", scopeType: "workspace", fields: [{ key: "k", label: "K", type: "select", options: [{ value: "v", label: "V", color: v }] }] }, true]);
    }
    for (const v of core.SAVED_VIEW_DISPLAY_MODES.values) {
      cases.push([`savedViewDisplayMode:${v}`, { op: "object.upsert", entityType: "saved_view", entityId: "view_1", payload: { name: "V", displayMode: v } }, true]);
    }
    for (const v of core.AGENT_ACTIVITY_KINDS.values) {
      cases.push([`activityKind:${v}`, { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: { appendActivity: { id: "a1", kind: v, summary: "s", createdAt: ISO_TS } } }, true]);
    }
    for (const v of core.AGENT_APPROVAL_RISKS.values) {
      cases.push([`approvalRisk:${v}`, { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: { pendingApproval: { id: "ap1", action: "x", risk: v } } }, true]);
    }
    for (const v of core.AGENT_APPROVAL_DECISIONS.values) {
      cases.push([`approvalDecision:${v}`, { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: { pendingApproval: { id: "ap1", action: "x", risk: "low", decision: v } } }, true]);
    }
    for (const v of core.HUMAN_DECISION_URGENCIES.values) {
      cases.push([`urgency:${v}`, { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: { pendingApproval: { id: "ap1", action: "x", risk: "low", urgency: v } } }, true]);
    }
    for (const v of core.AGENT_PENDING_REQUEST_KINDS.values) {
      cases.push([`requestKind:${v}`, { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: { pendingApproval: { id: "ap1", action: "x", risk: "low", requestKind: v } } }, true]);
    }
    for (const v of core.AGENT_STEERING_MODES.values) {
      cases.push([`steeringMode:${v}`, { op: "relation.mutate", relation: "thread_binding", action: "upsert", entityId: "bnd_1", targetType: "document", targetId: "doc_1", input: { steeringQueue: [{ id: "st1", text: "t", mode: v, createdAt: ISO_TS }] } }, true]);
    }
    for (const v of core.FORBIDDEN_SPACE_ICON_KEYS) {
      cases.push([`forbiddenSpaceIcon:${v}`, { op: "object.upsert", entityType: "space", entityId: "spc_1", payload: { name: "S", icon: v } }, false]);
    }

    expect(assertDifferential(cases)).toBe(cases.length);
  });
});
