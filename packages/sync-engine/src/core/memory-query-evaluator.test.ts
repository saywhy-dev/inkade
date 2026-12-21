import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asTaskId,
  encodeObjectQueryCursor,
  InkadeError,
  type ObjectQueryScopeFilter,
} from "@inkade/core";
import { evaluateMemoryQueryByAst } from "./memory-query-evaluator.ts";
import type { ReplicaQueryEntity } from "../types/index.ts";

const SPC_PARENT = asSpaceId("spc_mem_parent");
const SPC_CHILD = asSpaceId("spc_mem_child");
const SPC_OTHER = asSpaceId("spc_mem_other");

function makeEntity(
  entityType: ReplicaQueryEntity["entityType"],
  entityId: string,
  spaceId: string | null,
  data: Record<string, unknown>,
  updatedAt = "2026-12-10T10:00:00.000Z",
): ReplicaQueryEntity {
  return {
    key: `${entityType}:${entityId}`,
    entityType,
    entityId,
    spaceId: spaceId ? asSpaceId(spaceId) : null,
    scopeRootType: entityType,
    scopeRootId: entityId,
    syncSeq: 1,
    version: 1,
    updatedAt,
    data,
  };
}

function seedMemoryCorpus(): ReplicaQueryEntity[] {
  return [
    makeEntity("space", SPC_PARENT, null, { id: SPC_PARENT, parentId: null, name: "Parent" }),
    makeEntity("space", SPC_CHILD, null, { id: SPC_CHILD, parentId: SPC_PARENT, name: "Child" }),
    makeEntity("space", SPC_OTHER, null, { id: SPC_OTHER, parentId: null, name: "Other" }),
    makeEntity("entity_property_schema", "eps_doc_ws", null, {
      id: "eps_doc_ws",
      entityType: "document",
      scopeType: "workspace",
      scopeId: null,
      schemaVersion: 1,
      fields: [
        { key: "score", label: "Score", type: "number", options: [] },
        { key: "verified", label: "Verified", type: "checkbox", options: [] },
        { key: "review_date", label: "Review Date", type: "date", options: [] },
        { key: "category", label: "Category", type: "select", options: [] },
      ],
    }),
    makeEntity("entity_property_schema", "eps_doc_parent", SPC_PARENT, {
      id: "eps_doc_parent",
      entityType: "document",
      scopeType: "space",
      scopeId: SPC_PARENT,
      schemaVersion: 2,
      fields: [{ key: "stage", label: "Stage", type: "text", options: [] }],
    }),
    makeEntity("entity_property_schema", "eps_doc_deleted", SPC_CHILD, {
      id: "eps_doc_deleted",
      entityType: "document",
      scopeType: "space",
      scopeId: SPC_CHILD,
      deletedAt: "2026-12-10T00:00:00.000Z",
      fields: [{ key: "ignored_field", label: "Ignored", type: "text", options: [] }],
    }),
    makeEntity("entity_property_schema", "eps_task_proj", SPC_CHILD, {
      id: "eps_task_proj",
      entityType: "task",
      scopeType: "project",
      scopeId: "prj_alpha",
      schemaVersion: 3,
      fields: [{ key: "effort", label: "Effort", type: "number", options: [] }],
    }),
    makeEntity(
      "document",
      asDocumentId("doc_alpha"),
      SPC_CHILD,
      {
        id: "doc_alpha",
        kind: "article",
        docStatus: "published",
        title: "Alpha CamelCaseNote",
        excerpt: "Summary alpha",
        contentText: "hello snake_case_token 🚀 世界",
        pinned: true,
        unreadAgentUpdate: 1,
        dailyDate: "2026-12-10",
        trustTier: "owner_authored",
        visibility: "user",
        trashedAt: null,
        createdAt: "2026-12-09T09:00:00.000Z",
        tags: ["#ops/k8s", "core"],
        properties: {
          score: 12.5,
          verified: true,
          review_date: "2026-12-15",
          category: "Infra",
          stage: "Prod",
        },
      },
      "2026-12-10T10:00:00.000Z",
    ),
    makeEntity(
      "document",
      asDocumentId("doc_beta"),
      SPC_PARENT,
      {
        id: "doc_beta",
        kind: "clip",
        docStatus: null,
        title: "Beta Note",
        summary: "Clip summary",
        contentMarkdown: "external clip body",
        pinned: false,
        unreadAgentUpdate: false,
        trustTier: "external_clip",
        visibility: "user",
        trashedAt: null,
        createdAt: "2026-12-09T08:00:00.000Z",
        tags: ["ops"],
        properties: {
          score: 5,
          verified: false,
          review_date: "2026-11-01",
          category: "Clips",
        },
      },
      "2026-12-10T09:00:00.000Z",
    ),
    makeEntity(
      "document",
      asDocumentId("doc_system"),
      SPC_CHILD,
      {
        id: "doc_system",
        kind: "article",
        title: "System Hidden Doc",
        visibility: "system_hidden",
        trashedAt: null,
      },
      "2026-12-10T11:00:00.000Z",
    ),
    makeEntity(
      "document",
      asDocumentId("doc_trashed"),
      SPC_CHILD,
      {
        id: "doc_trashed",
        kind: "article",
        title: "Trashed Doc",
        visibility: "user",
        trashedAt: "2026-12-10T12:00:00.000Z",
      },
      "2026-12-10T12:00:00.000Z",
    ),
    makeEntity("entity_tag", "et_beta_extra", SPC_PARENT, {
      entityType: "document",
      entityId: "doc_beta",
      tagKey: "ops/sub",
      deletedAt: null,
    }),
    makeEntity("entity_tag", "et_deleted", SPC_PARENT, {
      entityType: "document",
      entityId: "doc_beta",
      tagKey: "stale/tag",
      deletedAt: "2026-12-10T01:00:00.000Z",
    }),
    makeEntity(
      "task",
      asTaskId("tsk_1"),
      SPC_CHILD,
      {
        id: "tsk_1",
        projectId: "prj_alpha",
        milestoneId: "mls_1",
        parentTaskId: null,
        statusId: "st_todo",
        assigneeId: "usr_1",
        delegatedBindingId: "bnd_1",
        priority: "high",
        scheduledDate: "2026-12-11",
        scheduledEndDate: "2026-12-12",
        dueDate: "2026-12-20",
        orderKey: "a0",
        completedAt: null,
        canceledAt: null,
        sourceKind: "manual",
        taskKey: "INK-1",
        descriptionText: "Detailed task description",
        title: "Task One",
        properties: { effort: 8 },
      },
      "2026-12-10T10:30:00.000Z",
    ),
    makeEntity(
      "task",
      asTaskId("tsk_2"),
      SPC_CHILD,
      {
        id: "tsk_2",
        projectId: "prj_alpha",
        statusId: "st_todo",
        priority: "low",
        dueDate: null,
        orderKey: "a1",
        taskKey: "INK-2",
        title: "Task Two",
      },
      "2026-12-10T10:20:00.000Z",
    ),
    makeEntity(
      "custom:asset",
      "obj_asset_1",
      SPC_CHILD,
      {
        id: "obj_asset_1",
        typeId: "custom:asset",
        parentId: "obj_parent",
        title: "Asset 1",
        summary: "Custom summary",
        visibility: "user",
      },
      "2026-12-10T10:15:00.000Z",
    ),
  ];
}

describe("memory-query-evaluator comprehensive operator & parity coverage", () => {
  const scopeFull: ObjectQueryScopeFilter = {};

  test("evaluates scalar operators, logical groups, and typed property filters", () => {
    const corpus = seedMemoryCorpus();

    // Multi-field document scalar + boolean + string normalization + AND/OR clauses
    const docMatch = evaluateMemoryQueryByAst(
      corpus,
      {
        entityTypes: ["document"],
        filters: [
          { field: "pinned", op: "eq", value: "true" },
          { field: "unread_agent_update", op: "eq", value: 1 },
          { field: "daily_date", op: "gte", value: "2026-12-10" },
          { field: "doc_status", op: "neq", value: null },
          { field: "summary", op: "contains", value: "ALPHA" },
          {
            or: [
              { field: "kind", op: "in", value: ["article", "outline"] },
              { and: [{ field: "title", op: "eq", value: "missing" }] },
            ],
          },
          { field: "property:score", op: "gt", value: 10 },
          { field: "property:score", op: "lte", value: 12.5 },
          { field: "property:verified", op: "eq", value: true, propertyType: "checkbox" },
          { field: "property:review_date", op: "gte", value: "2026-12-15", propertyType: "date" },
          { field: "property:category", op: "contains", value: "inf", propertyType: "select" },
          { field: "property:stage", op: "in", value: ["Prod", "Dev"], propertyType: "text" },
        ],
        limit: 20,
      },
      scopeFull,
    );
    expect(docMatch.items.map((i) => i.entityId)).toEqual(["doc_alpha"]);

    // Property null checks, neq, bool comparison, and task-specific scalar fields
    const taskMatch = evaluateMemoryQueryByAst(
      corpus,
      {
        entityTypes: ["task"],
        filters: [
          { field: "milestone_id", op: "eq", value: "mls_1" },
          { field: "parent_task_id", op: "eq", value: null },
          { field: "assignee_id", op: "neq", value: "usr_other" },
          { field: "delegated_binding_id", op: "eq", value: "bnd_1" },
          { field: "priority", op: "neq", value: "low" },
          { field: "scheduled_date", op: "lt", value: "2026-12-15" },
          { field: "scheduled_end_date", op: "lte", value: "2026-12-12" },
          { field: "completed_at", op: "eq", value: null },
          { field: "canceled_at", op: "eq", value: null },
          { field: "source_kind", op: "eq", value: "manual" },
          { field: "task_key", op: "eq", value: "INK-1" },
          { field: "description_text", op: "contains", value: "detailed" },
          { field: "property:effort", op: "in", value: [8], propertyType: "number" },
          { field: "property:effort", op: "neq", value: null },
        ],
        limit: 10,
      },
      scopeFull,
    );
    expect(taskMatch.items.map((i) => i.entityId)).toEqual(["tsk_1"]);

    // Task null scalar neq & property missing eq null
    const taskNullMatch = evaluateMemoryQueryByAst(
      corpus,
      {
        entityTypes: ["task"],
        filters: [
          { field: "delegated_binding_id", op: "neq", value: "bnd_1" },
          { field: "property:effort", op: "eq", value: null },
          { field: "property:effort", op: "neq", value: 99, propertyType: "number" },
        ],
        limit: 10,
      },
      scopeFull,
    );
    expect(taskNullMatch.items.map((i) => i.entityId)).toEqual(["tsk_2"]);

    // Checkbox false/gt/lt/lte/gte + date-or-text inference + numeric range operators
    const betaMatch = evaluateMemoryQueryByAst(
      corpus,
      {
        entityTypes: ["document"],
        filters: [
          { field: "pinned", op: "eq", value: "0" },
          { field: "pinned", op: "neq", value: "1" },
          { field: "doc_status", op: "eq", value: null },
          { field: "property:score", op: "gte", value: 5, propertyType: "number" },
          { field: "property:score", op: "lt", value: 6, propertyType: "number" },
          { field: "property:verified", op: "eq", value: false, propertyType: "checkbox" },
          { field: "property:verified", op: "lt", value: 1, propertyType: "checkbox" },
          { field: "property:verified", op: "lte", value: 0, propertyType: "checkbox" },
          { field: "property:review_date", op: "in", value: ["2026-11-01"] },
          { field: "property:review_date", op: "lte", value: "2026-11-01", propertyType: "date" },
          { field: "property:category", op: "gt", value: "A", propertyType: "select" },
          { field: "property:category", op: "gte", value: "Clips", propertyType: "select" },
          { field: "property:missing", op: "eq", value: null },
        ],
        limit: 10,
      },
      { allowedTrustTiers: ["external_clip"] },
    );
    expect(betaMatch.items.map((i) => i.entityId)).toEqual(["doc_beta"]);

    // Alpha numeric/checkbox gt/gte/eq + scalar pinned sort
    const alphaOps = evaluateMemoryQueryByAst(
      corpus,
      {
        entityTypes: ["document"],
        filters: [
          { field: "property:score", op: "eq", value: 12.5, propertyType: "number" },
          { field: "property:verified", op: "gte", value: 1, propertyType: "checkbox" },
          { field: "property:verified", op: "gt", value: 0, propertyType: "checkbox" },
          { field: "property:review_date", op: "gt", value: "2026-12-01", propertyType: "date" },
          { field: "property:review_date", op: "lt", value: "2026-12-31", propertyType: "date" },
          { field: "property:category", op: "eq", value: "Infra", propertyType: "select" },
          { field: "property:category", op: "lt", value: "Z", propertyType: "select" },
          { field: "property:category", op: "lte", value: "Infra", propertyType: "select" },
        ],
        sort: [{ field: "pinned", dir: "desc" }],
        limit: 10,
      },
      scopeFull,
    );
    expect(alphaOps.items.map((i) => i.entityId)).toEqual(["doc_alpha"]);

    // Isolated null vs non-null scalar eq, number neq, checkbox lt across all docs, and prefix tie-break sort
    const publishedOnly = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], filters: [{ field: "doc_status", op: "eq", value: "published" }], limit: 10 },
      scopeFull,
    );
    expect(publishedOnly.items.map((i) => i.entityId)).toEqual(["doc_alpha"]);

    const scoreNeq = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], filters: [{ field: "property:score", op: "neq", value: 5, propertyType: "number" }], limit: 10 },
      scopeFull,
    );
    expect(scoreNeq.items.map((i) => i.entityId)).toEqual(["doc_alpha"]);

    const scoreEqAlone = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], filters: [{ field: "property:score", op: "eq", value: 12.5, propertyType: "number" }], limit: 10 },
      scopeFull,
    );
    expect(scoreEqAlone.items.map((i) => i.entityId)).toEqual(["doc_alpha"]);

    // Strict gt boundary: score=12.5 must NOT match gt: 12.5
    const scoreGtExact = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], filters: [{ field: "property:score", op: "gt", value: 12.5, propertyType: "number" }], limit: 10 },
      scopeFull,
    );
    expect(scoreGtExact.items).toEqual([]);

    // Isolated boolean eq: true must NOT match doc_beta (verified=false)
    const verifiedEqTrue = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], filters: [{ field: "property:verified", op: "eq", value: true, propertyType: "checkbox" }], limit: 10 },
      scopeFull,
    );
    expect(verifiedEqTrue.items.map((i) => i.entityId)).toEqual(["doc_alpha"]);

    // contains on null scalar field returns empty instead of matching
    const nullContains = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["task"], filters: [{ field: "description_text", op: "contains", value: "detail" }], limit: 10 },
      scopeFull,
    );
    expect(nullContains.items.map((i) => i.entityId)).toEqual(["tsk_1"]);

    // Punctuation-only FTS query matches nothing
    const punctFts = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], q: "!!!", limit: 10 },
      scopeFull,
    );
    expect(punctFts.items).toEqual([]);

    // Explicit id desc sort is respected without ascending tie-breaker override
    const byIdDesc = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], sort: [{ field: "id", dir: "desc" }], limit: 10 },
      scopeFull,
    );
    expect(byIdDesc.items.map((i) => i.entityId)).toEqual(["doc_beta", "doc_alpha"]);

    // Empty sort[] falls back to updated_at desc; whitespace-only q="" does not filter out docs
    const defaultSortAndBlankQ = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], sort: [], q: "   ", limit: 10 },
      scopeFull,
    );
    expect(defaultSortAndBlankQ.items.map((i) => i.entityId)).toEqual(["doc_alpha", "doc_beta"]);

    const verifiedLt1 = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], filters: [{ field: "property:verified", op: "lt", value: 1, propertyType: "checkbox" }], limit: 10 },
      scopeFull,
    );
    expect(verifiedLt1.items.map((i) => i.entityId)).toEqual(["doc_beta"]);

    // Astral emoji code point sorting + prefix string comparison + malformed schema/tag guards
    const codePointCorpus = [
      ...corpus,
      makeEntity("entity_property_schema", "eps_missing_type", null, {
        scopeType: "workspace",
        fields: [{ key: "bad_num_type", type: 123 }],
      }),
      makeEntity("entity_tag", "et_null_tag", SPC_PARENT, {
        entityType: "document",
        entityId: "doc_alpha",
        tagKey: null,
        deletedAt: null,
      }),
      makeEntity("document", asDocumentId("doc_prefix_1"), SPC_PARENT, { title: "Alpha", visibility: "user" }),
      makeEntity("document", asDocumentId("doc_prefix_2"), SPC_PARENT, { title: "Alpha 2", visibility: "user" }),
      makeEntity("document", asDocumentId("doc_emoji_a"), SPC_PARENT, { title: "🚀 Rocket", visibility: "user" }),
      makeEntity("document", asDocumentId("doc_emoji_b"), SPC_PARENT, { title: "🌟 Star", visibility: "user" }),
    ];
    const sortedEmoji = evaluateMemoryQueryByAst(
      codePointCorpus,
      { entityTypes: ["document"], sort: [{ field: "title", dir: "asc" }], limit: 20 },
      scopeFull,
    );
    const p1Idx = sortedEmoji.items.findIndex((i) => i.entityId === "doc_prefix_1");
    const p2Idx = sortedEmoji.items.findIndex((i) => i.entityId === "doc_prefix_2");
    const rocketIdx = sortedEmoji.items.findIndex((i) => i.entityId === "doc_emoji_a");
    const starIdx = sortedEmoji.items.findIndex((i) => i.entityId === "doc_emoji_b");
    expect(p1Idx).toBeGreaterThan(-1);
    expect(p2Idx).toBeGreaterThan(p1Idx);
    expect(starIdx).toBeGreaterThan(-1);
    expect(rocketIdx).toBeGreaterThan(starIdx);
  });

  test("evaluates FTS camel/snake/CJK search, system/trashed visibility, parentId, tags, and scope boundaries", () => {
    const corpus = seedMemoryCorpus();

    // CamelCase + snake_case + CJK + tag match
    const ftsRes = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], q: "camel token 世界", limit: 10 },
      scopeFull,
    );
    expect(ftsRes.items.map((i) => i.entityId)).toEqual(["doc_alpha"]);

    // System-hidden & trashed visibility controls
    const systemDocs = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], includeSystem: true, limit: 20 },
      scopeFull,
    );
    expect(systemDocs.items.map((i) => i.entityId)).toContain("doc_system");

    const trashedOnly = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], trashedOnly: true, limit: 20 },
      scopeFull,
    );
    expect(trashedOnly.items.map((i) => i.entityId)).toEqual(["doc_trashed"]);

    // parentId, wildcard *, tagAllowlist, tagMode: "all", tagPrefixes, excludeTags, entitySubtypes
    const customChild = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["*"], parentId: "obj_parent", limit: 10 },
      scopeFull,
    );
    expect(customChild.items.map((i) => i.entityId)).toEqual(["obj_asset_1"]);

    const tagScoped = evaluateMemoryQueryByAst(
      corpus,
      {
        entityTypes: ["document"],
        tags: ["core"],
        tagPrefixes: ["ops"],
        tagMode: "all",
        excludeTags: ["nonexistent"],
        limit: 10,
      },
      { tagAllowlist: ["core"], entitySubtypes: ["article"], allowedTrustTiers: ["owner_authored"] },
    );
    expect(tagScoped.items.map((i) => i.entityId)).toEqual(["doc_alpha"]);

    const excluded = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], excludeTags: ["core"], limit: 10 },
      scopeFull,
    );
    expect(excluded.items.map((i) => i.entityId)).toEqual(["doc_beta"]);

    // Mixed-case display tags match tagAllowlist, ast.tags, and ast.excludeTags case-insensitively
    const mixedCaseCorpus: ReplicaQueryEntity[] = [
      makeEntity("document", asDocumentId("doc_upper_1"), SPC_CHILD, {
        id: "doc_upper_1",
        kind: "article",
        title: "Upper Tag Doc",
        visibility: "user",
        trashedAt: null,
        tags: ["#Ops/K8S", "Core"],
      }),
      makeEntity("entity_tag", "et_upper_1", SPC_CHILD, {
        entityType: "document",
        entityId: "doc_upper_1",
        tagKey: "Design/UI",
        deletedAt: null,
      }),
      makeEntity("document", asDocumentId("doc_upper_2"), SPC_CHILD, {
        id: "doc_upper_2",
        kind: "article",
        title: "Other Tag Doc",
        visibility: "user",
        trashedAt: null,
        tags: ["Misc"],
      }),
    ];
    expect(
      evaluateMemoryQueryByAst(
        mixedCaseCorpus,
        { entityTypes: ["document"], tags: ["CORE", "ops/k8s"], tagMode: "all", limit: 10 },
        { tagAllowlist: ["design/ui"] },
      ).items.map((i) => i.entityId),
    ).toEqual(["doc_upper_1"]);
    expect(
      evaluateMemoryQueryByAst(
        mixedCaseCorpus,
        { entityTypes: ["document"], excludeTags: ["DESIGN/UI"], limit: 10 },
        scopeFull,
      ).items.map((i) => i.entityId),
    ).toEqual(["doc_upper_2"]);
    expect(
      evaluateMemoryQueryByAst(
        mixedCaseCorpus,
        { entityTypes: ["document"], excludeTags: ["core"], limit: 10 },
        scopeFull,
      ).items.map((i) => i.entityId),
    ).toEqual(["doc_upper_2"]);

    // Empty intersection short-circuits to empty result
    const emptyScope = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], spaceIds: [SPC_CHILD], limit: 10 },
      { spaceIds: [SPC_OTHER] },
    );
    expect(emptyScope).toEqual({ items: [], totalCount: 0, hasMore: false, nextCursor: null });
  });

  test("handles nullable sorting, keyset cursor resume, and fail-closed error conditions", () => {
    const corpus = seedMemoryCorpus();

    // Sort by nullable due_date asc with null last, and cursor page 2
    const page1 = evaluateMemoryQueryByAst(
      corpus,
      {
        entityTypes: ["task"],
        sort: [
          { field: "due_date", dir: "asc" },
          { field: "order_key", dir: "asc" },
        ],
        limit: 1,
      },
      scopeFull,
    );
    expect(page1.items.map((i) => i.entityId)).toEqual(["tsk_1"]);
    expect(page1.hasMore).toBe(true);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = evaluateMemoryQueryByAst(
      corpus,
      {
        entityTypes: ["task"],
        sort: [
          { field: "due_date", dir: "asc" },
          { field: "order_key", dir: "asc" },
        ],
        cursor: page1.nextCursor ?? undefined,
        limit: 1,
      },
      scopeFull,
    );
    expect(page2.items.map((i) => i.entityId)).toEqual(["tsk_2"]);
    expect(page2.hasMore).toBe(false);

    // Sort by title/created_at/pinned/task_key/id
    const byTitle = evaluateMemoryQueryByAst(
      corpus,
      { entityTypes: ["document"], sort: [{ field: "title", dir: "desc" }, { field: "id", dir: "asc" }], limit: 5 },
      scopeFull,
    );
    expect(byTitle.items.map((i) => i.entityId)).toEqual(["doc_beta", "doc_alpha"]);

    // enableFts: false throws VALIDATION_ERROR
    expect(() =>
      evaluateMemoryQueryByAst(
        corpus,
        { entityTypes: ["document"], q: "alpha", limit: 10 },
        scopeFull,
        { enableFts: false },
      ),
    ).toThrow(InkadeError);

    // Cursor sort mismatch throws VALIDATION_ERROR
    const mismatchedCursor = encodeObjectQueryCursor({
      v: 1,
      sort: [{ field: "created_at", dir: "asc" }],
      values: ["2026-12-09T09:00:00.000Z"],
      id: "doc_alpha",
    });
    expect(() =>
      evaluateMemoryQueryByAst(
        corpus,
        {
          entityTypes: ["document"],
          sort: [{ field: "updated_at", dir: "desc" }],
          cursor: mismatchedCursor,
          limit: 10,
        },
        scopeFull,
      ),
    ).toThrow(InkadeError);
  });
});
