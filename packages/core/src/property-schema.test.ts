import { describe, expect, test } from "bun:test";
import {
  buildDocumentExportFrontmatter,
  extractInkadeViewBlocks,
  importMarkdownWithFrontmatter,
  parseInkadeViewBlock,
  parseMarkdownWithFrontmatter,
  serializeInkadeViewBlock,
  serializeMarkdownWithFrontmatter,
} from "./frontmatter.ts";
import {
  asDocumentId,
  asProjectId,
  asSpaceId,
  asTaskId,
  asUserId,
  asWorkflowStateId,
  asWorkspaceId,
} from "./ids.ts";
import {
  extractEntityPropertyIndexRows,
  resolveEffectivePropertySchema,
} from "./property-index.ts";
import { validatePropertiesAgainstSchema } from "./property-validation.ts";
import {
  propertyFieldDefinitionSchema,
  savedViewFilterSchema,
  viewQueryRequestSchema,
  type DocumentSummary,
  type ProjectRecord,
  type PropertyFieldDefinition,
  type TaskRecord,
} from "./types/index.ts";
import {
  evaluateViewQueryOnDocuments,
  evaluateViewQueryOnProjects,
  evaluateViewQueryOnTasks,
  formatPropertyScalar,
  getSavedViewTarget,
  isDocumentSavedView,
  isOpenObjectSavedView,
  isProjectSavedView,
  isTaskSavedView,
  normalizeSortRules,
  savedViewTargetEntityType,
} from "./view-query.ts";

const BOOK_FIELDS: readonly PropertyFieldDefinition[] = [
  propertyFieldDefinitionSchema.parse({
    key: "status",
    label: "Reading Status",
    type: "select",
    options: [
      { value: "unread", label: "Unread", color: "slate" },
      { value: "reading", label: "Reading", color: "blue" },
      { value: "done", label: "Done", color: "emerald" },
    ],
    requiredByAgent: true,
  }),
  propertyFieldDefinitionSchema.parse({
    key: "rating",
    label: "Rating",
    type: "number",
    numberFormat: "plain",
    numberUnit: "/5",
  }),
  propertyFieldDefinitionSchema.parse({
    key: "topics",
    label: "Topics",
    type: "multi_select",
    options: [
      { value: "systems", label: "Systems", color: "indigo" },
      { value: "ai", label: "AI", color: "violet" },
    ],
  }),
  propertyFieldDefinitionSchema.parse({
    key: "finishedAt",
    label: "Finished At",
    type: "date",
  }),
  propertyFieldDefinitionSchema.parse({
    key: "published",
    label: "Published",
    type: "checkbox",
  }),
  propertyFieldDefinitionSchema.parse({
    key: "sourceUrl",
    label: "Source URL",
    type: "url",
  }),
  propertyFieldDefinitionSchema.parse({
    key: "relatedDoc",
    label: "Related Note",
    type: "relation_doc",
  }),
];

describe("Phase 42: property schema, frontmatter YAML & inkade-view engine", () => {
  test("losslessly parses and serializes YAML Frontmatter while preserving comments and key order", () => {
    const initialMd = `---
# Keep this comment
title: "Designing Data-Intensive Applications"
status: reading
rating: 4.5
tags:
  - systems
  - books
---

# Notes

Great chapter on consensus.
`;

    const parsed = parseMarkdownWithFrontmatter(initialMd);
    expect(parsed.hasFrontmatter).toBe(true);
    expect(parsed.frontmatter.status).toBe("reading");
    expect(parsed.frontmatter.rating).toBe(4.5);
    expect(parsed.bodyMarkdown.trimStart()).toStartWith("# Notes");

    const serialized = serializeMarkdownWithFrontmatter({
      bodyMarkdown: parsed.bodyMarkdown,
      existingMarkdown: initialMd,
      frontmatter: {
        ...parsed.frontmatter,
        rating: 5,
        finishedAt: "2026-11-25",
      },
      keyOrder: ["title", "status", "rating", "finishedAt", "tags"],
    });

    expect(serialized).toContain("# Keep this comment");
    expect(serialized).toContain("rating: 5");
    expect(serialized).toContain("finishedAt: 2026-11-25");
    expect(serialized).toContain("# Notes");

    const imported = importMarkdownWithFrontmatter(serialized);
    expect(imported.title).toBe("Designing Data-Intensive Applications");
    expect(imported.tags).toEqual(["systems", "books"]);
    expect(imported.properties).toEqual({
      status: "reading",
      rating: 5,
      finishedAt: "2026-11-25",
    });
  });

  test("round-trips export frontmatter with schema fields and skips internal system keys", () => {
    const { frontmatter, keyOrder } = buildDocumentExportFrontmatter(
      {
        id: asDocumentId("doc_book1"),
        title: "Staff Engineer",
        kind: "article",
        slug: "staff-engineer",
        dailyDate: null,
        tags: ["leadership"],
        sourceUrl: "https://staffeng.com",
        docStatus: null,
        icon: null,
        properties: {
          rating: 5,
          status: "done",
          customNote: "Must reread",
          inboxArchived: true,
          systemRole: "ignored",
        },
        version: 3,
        createdAt: "2026-11-01T10:00:00.000Z",
        updatedAt: "2026-11-25T10:00:00.000Z",
      },
      "research/reading",
      BOOK_FIELDS,
    );

    const md = serializeMarkdownWithFrontmatter({
      bodyMarkdown: "Summary notes.",
      frontmatter,
      keyOrder,
    });
    expect(md).not.toContain("inboxArchived");
    expect(md).not.toContain("systemRole");

    const statusIdx = md.indexOf("status:");
    const ratingIdx = md.indexOf("rating:");
    const customIdx = md.indexOf("customNote:");
    expect(statusIdx).toBeGreaterThan(-1);
    expect(ratingIdx).toBeGreaterThan(statusIdx);
    expect(customIdx).toBeGreaterThan(ratingIdx);

    const reimported = importMarkdownWithFrontmatter(md);
    expect(reimported.title).toBe("Staff Engineer");
    expect(reimported.sourceUrl).toBe("https://staffeng.com");
    expect(reimported.properties).toEqual({
      status: "done",
      rating: 5,
      customNote: "Must reread",
    });
  });

  test("validates and coerces 8 field types against schema with agent hints", () => {
    const validRes = validatePropertiesAgainstSchema(
      {
        status: "Reading",
        rating: "4.8",
        topics: "systems, ai",
        finishedAt: "2026-11-25",
        published: "true",
        sourceUrl: "https://example.com/paper",
        relatedDoc: "doc_ref_1",
        extraFreeField: "preserved",
      },
      BOOK_FIELDS,
    );

    expect(validRes.valid).toBe(true);
    expect(validRes.errors).toEqual([]);
    expect(validRes.missingRequired).toEqual([]);
    expect(validRes.normalizedProperties).toEqual({
      status: "reading",
      rating: 4.8,
      topics: ["systems", "ai"],
      finishedAt: "2026-11-25",
      published: true,
      sourceUrl: "https://example.com/paper",
      relatedDoc: "doc_ref_1",
      extraFreeField: "preserved",
    });

    const invalidRes = validatePropertiesAgainstSchema(
      {
        rating: "not-a-number",
        sourceUrl: "not-a-url",
        finishedAt: "invalid-date",
      },
      BOOK_FIELDS,
    );
    expect(invalidRes.valid).toBe(false);
    expect(invalidRes.missingRequired).toEqual(["status"]);
    expect(invalidRes.errors.map((e) => e.key).sort()).toEqual([
      "finishedAt",
      "rating",
      "sourceUrl",
    ]);
  });

  test("parses, serializes, and evaluates ```inkade-view``` live query blocks", () => {
    const md = `# Reading Hub

\`\`\`inkade-view
mode: table
spaceId: spc_reading
filter: { status: "reading" }
columns: [title, rating, sourceUrl, updatedAt]
sort: { field: rating, dir: desc }
limit: 12
\`\`\`
`;
    const extracted = extractInkadeViewBlocks(md);
    expect(extracted).toHaveLength(1);
    const first = extracted[0]!;
    expect(first.parsed.ok).toBe(true);
    if (!first.parsed.ok) return;
    expect(first.parsed.spec.mode).toBe("table");
    expect(first.parsed.spec.spaceId).toBe(asSpaceId("spc_reading"));
    expect(first.parsed.spec.filter).toEqual({ status: "reading" });
    expect(first.parsed.spec.limit).toBe(12);

    const roundTripped = serializeInkadeViewBlock(first.parsed.spec);
    const reparsed = parseInkadeViewBlock(roundTripped);
    expect(reparsed.ok).toBe(true);

    const docs: DocumentSummary[] = [
      {
        id: asDocumentId("doc_1"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: asSpaceId("spc_reading"),
        kind: "article",
        title: "Book A",
        slug: "book-a",
        dailyDate: null,
        excerpt: "Notes A",
        tags: ["eng"],
        properties: { status: "reading", rating: 4 },
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: "2026-11-20T00:00:00.000Z",
        updatedAt: "2026-11-22T00:00:00.000Z",
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        trashGeneration: null,
      },
      {
        id: asDocumentId("doc_2"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: asSpaceId("spc_reading"),
        kind: "article",
        title: "Book B",
        slug: "book-b",
        dailyDate: null,
        excerpt: "Notes B",
        tags: ["eng"],
        properties: { status: "reading", rating: 5 },
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: "2026-11-21T00:00:00.000Z",
        updatedAt: "2026-11-23T00:00:00.000Z",
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        trashGeneration: null,
      },
      {
        id: asDocumentId("doc_3"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: asSpaceId("spc_reading"),
        kind: "article",
        title: "Book C",
        slug: "book-c",
        dailyDate: null,
        excerpt: "Notes C",
        tags: [],
        properties: { status: "done", rating: 3 },
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        createdAt: "2026-11-21T00:00:00.000Z",
        updatedAt: "2026-11-24T00:00:00.000Z",
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        trashGeneration: null,
      },
    ];

    const queryResult = evaluateViewQueryOnDocuments(
      docs,
      BOOK_FIELDS,
      viewQueryRequestSchema.parse(first.parsed.spec),
    );
    expect(queryResult.totalCount).toBe(2);
    expect(queryResult.documents.map((d) => d.id)).toEqual([
      asDocumentId("doc_2"),
      asDocumentId("doc_1"),
    ]);
    expect(queryResult.numericAggregates).toEqual([
      { field: "rating", count: 2, sum: 9, avg: 4.5 },
    ]);
  });

  test("SavedViewFilter accepts board mode while still rejecting legacy kanban string", () => {
    expect(savedViewFilterSchema.parse({ viewMode: "board" }).viewMode).toBe("board");
    expect(savedViewFilterSchema.safeParse({ viewMode: "kanban" }).success).toBe(false);
  });

  test("preserves leading horizontal-rule prose without swallowing content as non-mapping frontmatter", () => {
    const ruleWrappedProse = "---\n\nIntro paragraph before rule.\n\n---\n\nMain body section.\n";
    const parsed = parseMarkdownWithFrontmatter(ruleWrappedProse);
    expect(parsed.hasFrontmatter).toBe(false);
    expect(parsed.frontmatter).toEqual({});
    expect(parsed.bodyMarkdown).toBe(ruleWrappedProse);
    expect(parsed.warnings).toContain("Frontmatter root must be a YAML mapping");

    const listBetweenRules = "---\n- first\n- second\n---\n\nAfter rules.\n";
    const parsedList = parseMarkdownWithFrontmatter(listBetweenRules);
    expect(parsedList.hasFrontmatter).toBe(false);
    expect(parsedList.bodyMarkdown).toBe(listBetweenRules);

    const emptyRules = "---\n---\n\nKeep both dividers.\n";
    const parsedEmpty = parseMarkdownWithFrontmatter(emptyRules);
    expect(parsedEmpty.hasFrontmatter).toBe(false);
    expect(parsedEmpty.bodyMarkdown).toBe(emptyRules);
  });

  test("validatePropertiesAgainstSchema rejects overflow calendar dates while allowing leap day and ISO datetimes", () => {
    const invalidDates = [
      "2026-02-31",
      "2026-02-29",
      "2026-13-01",
      "2026-04-31",
      "2026-02-31T10:00:00Z",
      "2026-11-25T25:00:00Z",
    ];
    for (const badDate of invalidDates) {
      const res = validatePropertiesAgainstSchema(
        { status: "done", finishedAt: badDate },
        BOOK_FIELDS,
      );
      expect(res.valid).toBe(false);
      expect(res.errors.some((e) => e.key === "finishedAt" && e.code === "invalid_date")).toBe(
        true,
      );
    }

    for (const validDate of ["2024-02-29", "2026-11-25", "2026-11-25T14:30:00Z"]) {
      const res = validatePropertiesAgainstSchema(
        { status: "done", finishedAt: validDate },
        BOOK_FIELDS,
      );
      expect(res.valid).toBe(true);
      expect(res.normalizedProperties.finishedAt).toBe(validDate);
    }
  });

  test("evaluateViewQueryOnDocuments applies relatedDocIdFilter strictly against relation_doc fields", () => {
    const targetDocId = asDocumentId("doc_project_alpha");
    const otherDocId = asDocumentId("doc_project_beta");
    const baseDoc = {
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_reading"),
      kind: "article" as const,
      dailyDate: null,
      excerpt: "Note",
      tags: [],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human" as const,
      trashedAt: null,
      createdAt: "2026-11-20T00:00:00.000Z",
      updatedAt: "2026-11-22T00:00:00.000Z",
    };

    const docs: DocumentSummary[] = [
      {
        ...baseDoc,
        id: asDocumentId("doc_rel_single"),
        title: "Single Relation Hit",
        slug: "single-rel",
        properties: { status: "reading", relatedDoc: targetDocId },
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        trashGeneration: null,
      },
      {
        ...baseDoc,
        id: asDocumentId("doc_rel_array"),
        title: "Array Relation Hit",
        slug: "array-rel",
        properties: { status: "reading", relatedDoc: [otherDocId, targetDocId] },
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        trashGeneration: null,
      },
      {
        ...baseDoc,
        id: asDocumentId("doc_rel_text_decoy"),
        title: "Text Decoy Only",
        slug: "text-decoy",
        properties: { status: "reading", notes: targetDocId, relatedDoc: otherDocId },
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        trashGeneration: null,
      },
    ];

    const matched = evaluateViewQueryOnDocuments(
      docs,
      BOOK_FIELDS,
      viewQueryRequestSchema.parse({}),
      { relatedDocIdFilter: targetDocId },
    );
    expect(matched.totalCount).toBe(2);
    expect(matched.documents.map((d) => d.id).sort()).toEqual([
      asDocumentId("doc_rel_array"),
      asDocumentId("doc_rel_single"),
    ]);

    // When schema declares no relation_doc fields, relatedDocIdFilter must not leak text decoys
    const noRelationSchema = BOOK_FIELDS.filter((f) => f.type !== "relation_doc");
    const emptyRes = evaluateViewQueryOnDocuments(
      docs,
      noRelationSchema,
      viewQueryRequestSchema.parse({}),
      { relatedDocIdFilter: targetDocId },
    );
    expect(emptyRes.totalCount).toBe(0);
    expect(emptyRes.documents).toEqual([]);
  });

  test("view-query helpers, all filter operators, sorting, and numeric aggregates cover all edge branches", () => {
    expect(getSavedViewTarget({ filter: { target: "tasks" } })).toBe("tasks");
    expect(getSavedViewTarget({ filter: { target: "documents" } })).toBe("documents");
    expect(getSavedViewTarget({})).toBe("documents");
    expect(isTaskSavedView({ filter: { target: "tasks" } })).toBe(true);
    expect(isTaskSavedView({ filter: { target: "documents" } })).toBe(false);
    expect(isDocumentSavedView({ filter: { target: "tasks" } })).toBe(false);
    expect(isDocumentSavedView({})).toBe(true);
    expect(savedViewTargetEntityType({})).toBe("document");
    expect(savedViewTargetEntityType({ targetEntityType: "custom:experiment" })).toBe("custom:experiment");
    expect(savedViewTargetEntityType({ filter: { targetEntityType: "custom:lab_run" } })).toBe("custom:lab_run");
    expect(isOpenObjectSavedView({ targetEntityType: "custom:experiment" })).toBe(true);
    expect(isOpenObjectSavedView({ targetEntityType: "document" })).toBe(false);
    expect(isDocumentSavedView({ targetEntityType: "custom:experiment" })).toBe(false);
    expect(isDocumentSavedView({ filter: { targetEntityType: "custom:experiment" } })).toBe(false);

    expect(formatPropertyScalar(null)).toBe("");
    expect(formatPropertyScalar(undefined)).toBe("");
    expect(formatPropertyScalar("abc")).toBe("abc");
    expect(formatPropertyScalar(42)).toBe("42");
    expect(formatPropertyScalar(true)).toBe("true");
    expect(formatPropertyScalar(BigInt(9))).toBe("9");
    expect(formatPropertyScalar(new Date("2026-12-06T00:00:00.000Z"))).toBe("2026-12-06T00:00:00.000Z");
    expect(formatPropertyScalar(["a", 2])).toBe("a, 2");
    expect(formatPropertyScalar({ k: 1 })).toBe('{"k":1}');
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(formatPropertyScalar(circular)).toBe("");

    expect(normalizeSortRules(undefined, undefined)).toEqual([{ field: "updatedAt", dir: "desc" }]);
    expect(normalizeSortRules({ field: "title", dir: "asc" })).toEqual([{ field: "title", dir: "asc" }]);
    expect(normalizeSortRules([{ field: "rating", dir: "desc" }])).toEqual([{ field: "rating", dir: "desc" }]);
    expect(
      normalizeSortRules(
        { field: "title", dir: "asc" },
        [],
      ),
    ).toEqual([{ field: "title", dir: "asc" }]);
    expect(
      normalizeSortRules(
        { field: "title", dir: "asc" },
        [{ field: "createdAt", dir: "asc" }],
      ),
    ).toEqual([{ field: "createdAt", dir: "asc" }]);

    const schema: PropertyFieldDefinition[] = [
      { key: "score", label: "Score", type: "number", requiredByAgent: false, options: [], showInTable: true, showInCard: true },
      { key: "done", label: "Done", type: "checkbox", requiredByAgent: false, options: [], showInTable: true, showInCard: true },
      { key: "stage", label: "Stage", type: "select", requiredByAgent: false, options: [], showInTable: true, showInCard: true },
      { key: "labels", label: "Labels", type: "multi_select", requiredByAgent: false, options: [], showInTable: true, showInCard: true },
    ];

    const mkDoc = (id: string, overrides: Partial<DocumentSummary>): DocumentSummary => ({
      id: asDocumentId(id),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_research"),
      kind: "article",
      title: `Title ${id}`,
      slug: id,
      dailyDate: null,
      excerpt: `Excerpt ${id}`,
      tags: ["research/ai"],
      version: 1,
      pinned: false,
      unreadAgentUpdate: false,
      lastEditedByType: "human",
      trashedAt: null,
      properties: {},
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-02T00:00:00.000Z",
      visibility: "user",
      trustTier: "owner_authored",
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      triage: null,
      icon: null,
      docStatus: null,
      sourceUrl: null,
      sourceMeta: null,
      trashGeneration: null,
      ...overrides,
    });

    const docs: DocumentSummary[] = [
      mkDoc("doc_a", {
        title: "Alpha 2",
        pinned: true,
        unreadAgentUpdate: true,
        sourceUrl: "https://alpha.example",
        dailyDate: "2026-12-01",
        tags: ["research/ai", "featured"],
        properties: { score: 10, done: false, stage: "draft", labels: ["x", "y"] },
        updatedAt: "2026-12-02T00:00:00.000Z",
      }),
      mkDoc("doc_b", {
        title: "Alpha 10",
        kind: "clip",
        spaceId: asSpaceId("spc_inbox"),
        tags: ["inbox"],
        properties: { score: "20", done: true, stage: "done", labels: ["y", "z"], sourceUrl: "https://prop-fallback.example" },
        updatedAt: "2026-12-02T00:00:00.000Z",
      }),
      mkDoc("doc_c", {
        title: "Beta",
        excerpt: "SpecialNeedleExcerpt",
        properties: { done: null, stage: "" },
        updatedAt: "2026-12-03T00:00:00.000Z",
      }),
    ];

    const resPinned = evaluateViewQueryOnDocuments(
      docs,
      schema,
      viewQueryRequestSchema.parse({
        kind: "article",
        tag: "research",
        pinnedOnly: true,
        unreadOnly: true,
        query: "featured",
      }),
      { matchingSpaceIds: new Set([asSpaceId("spc_research")]) },
    );
    expect(resPinned.documents.map((d) => d.id)).toEqual([asDocumentId("doc_a")]);

    const resExcerpt = evaluateViewQueryOnDocuments(
      docs,
      schema,
      viewQueryRequestSchema.parse({ spaceId: "spc_research", query: "specialneedle" }),
    );
    expect(resExcerpt.documents.map((d) => d.id)).toEqual([asDocumentId("doc_c")]);

    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { stage: { op: "eq", value: "DRAFT" } } }))
        .documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_a")]);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { stage: { op: "neq", value: "draft" } } }))
        .documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_c"), asDocumentId("doc_b")]);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { labels: { op: "contains", value: "Z" } } }))
        .documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_b")]);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { title: { op: "contains", value: "" } } }))
        .totalCount,
    ).toBe(3);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { score: { op: "gt", value: 10 } } }))
        .documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_b")]);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { score: { op: "gte", value: 10 } } }))
        .totalCount,
    ).toBe(2);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { score: { op: "lt", value: 20 } } }))
        .documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_a")]);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { score: { op: "lte", value: 10 } } }))
        .documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_a")]);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { title: { op: "gt", value: "Beta" } } }))
        .totalCount,
    ).toBe(0);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { title: { op: "gt", value: "Alpha 9" } } }))
        .documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_c")]);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { title: { op: "gte", value: "Beta" } } }))
        .documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_c")]);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { title: { op: "lt", value: "Alpha 10" } } }))
        .totalCount,
    ).toBe(0);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { title: { op: "lt", value: "Alpha 2" } } }))
        .documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_b")]);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { title: { op: "lte", value: "Alpha 10" } } }))
        .documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_b")]);
    // Equal-value strict boundary & mixed-type sorting (number vs string, bool vs string, both-empty tie-break)
    const mixedDocs = [
      mkDoc("doc_m1", { properties: { score: 2, done: true }, updatedAt: "2026-12-01T00:00:00.000Z" }),
      mkDoc("doc_m2", { properties: { score: "10", done: "yes" }, updatedAt: "2026-12-02T00:00:00.000Z" }),
      mkDoc("doc_m3", { properties: { score: 10, done: false }, updatedAt: "2026-12-03T00:00:00.000Z" }),
      mkDoc("doc_m4", { properties: { score: null, done: null }, updatedAt: "2026-12-01T00:00:00.000Z" }),
      mkDoc("doc_m5", { properties: { score: "", done: "" }, updatedAt: "2026-12-04T00:00:00.000Z" }),
    ];
    expect(
      evaluateViewQueryOnDocuments(mixedDocs, schema, viewQueryRequestSchema.parse({ sort: { field: "score", dir: "asc" } }))
        .documents.map((d) => d.id),
    ).toEqual([
      asDocumentId("doc_m1"),
      asDocumentId("doc_m3"),
      asDocumentId("doc_m2"),
      asDocumentId("doc_m5"),
      asDocumentId("doc_m4"),
    ]);
    expect(
      evaluateViewQueryOnDocuments(mixedDocs, schema, viewQueryRequestSchema.parse({ sort: { field: "done", dir: "desc" } }))
        .documents.map((d) => d.id),
    ).toEqual([
      asDocumentId("doc_m2"),
      asDocumentId("doc_m1"),
      asDocumentId("doc_m3"),
      asDocumentId("doc_m5"),
      asDocumentId("doc_m4"),
    ]);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { stage: { op: "gt", value: "a" } } }))
        .totalCount,
    ).toBe(2);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { stage: { op: "in", value: ["done"] } } }))
        .documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_b")]);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { stage: { op: "in", value: "not-array" } } }))
        .totalCount,
    ).toBe(0);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { stage: ["draft", "done"] } }))
        .totalCount,
    ).toBe(2);
    expect(
      evaluateViewQueryOnDocuments(docs, schema, viewQueryRequestSchema.parse({ filter: { stage: { op: "bogus", value: "draft" } } }))
        .totalCount,
    ).toBe(0);

    expect(
      evaluateViewQueryOnDocuments(
        docs,
        schema,
        viewQueryRequestSchema.parse({
          filter: {
            id: "doc_a",
            space: "spc_research",
            kind: "article",
            pinned: true,
            unreadAgentUpdate: true,
            sourceUrl: "https://alpha.example",
            dailyDate: "2026-12-01",
            createdAt: "2026-12-01T00:00:00.000Z",
            updatedAt: "2026-12-02T00:00:00.000Z",
            tags: "featured",
          },
        }),
      ).totalCount,
    ).toBe(1);
    expect(
      evaluateViewQueryOnDocuments(
        docs,
        schema,
        viewQueryRequestSchema.parse({ filter: { sourceUrl: "https://prop-fallback.example" } }),
      ).documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_b")]);

    const sortedByBool = evaluateViewQueryOnDocuments(
      docs,
      schema,
      viewQueryRequestSchema.parse({ sort: { field: "done", dir: "asc" } }),
    );
    expect(sortedByBool.documents.map((d) => d.id)).toEqual([
      asDocumentId("doc_a"),
      asDocumentId("doc_b"),
      asDocumentId("doc_c"),
    ]);

    const sortedByScoreDesc = evaluateViewQueryOnDocuments(
      docs,
      schema,
      viewQueryRequestSchema.parse({ sort: { field: "score", dir: "desc" }, limit: 1, offset: 1 }),
    );
    expect(sortedByScoreDesc.totalCount).toBe(3);
    expect(sortedByScoreDesc.documents).toHaveLength(1);
    expect(sortedByScoreDesc.numericAggregates).toEqual([
      { field: "score", count: 2, sum: 30, avg: 15 },
    ]);

    const emptyAgg = evaluateViewQueryOnDocuments([], schema, viewQueryRequestSchema.parse({}));
    expect(emptyAgg.numericAggregates).toEqual([{ field: "score", count: 0, sum: 0, avg: 0 }]);
  });

  test("validatePropertiesAgainstSchema covers all 7 field validators, normalization, empty cleanup, and invalid edges", () => {
    const allFields: PropertyFieldDefinition[] = [
      { key: "textField", label: "Text", type: "text", requiredByAgent: true, options: [], showInTable: true, showInCard: true },
      { key: "numField", label: "Num", type: "number", requiredByAgent: false, options: [], showInTable: true, showInCard: true },
      { key: "boolField", label: "Bool", type: "checkbox", requiredByAgent: false, options: [], showInTable: true, showInCard: true },
      { key: "dateField", label: "Date", type: "date", requiredByAgent: false, options: [], showInTable: true, showInCard: true },
      { key: "urlField", label: "URL", type: "url", requiredByAgent: false, options: [], showInTable: true, showInCard: true },
      {
        key: "selField",
        label: "Select",
        type: "select",
        requiredByAgent: false,
        options: [{ value: "in_progress", label: "In Progress" }],
        showInTable: true,
        showInCard: true,
      },
      {
        key: "selFreeField",
        label: "Free Select",
        type: "select",
        requiredByAgent: false,
        options: [],
        showInTable: true,
        showInCard: true,
      },
      {
        key: "multiField",
        label: "Multi",
        type: "multi_select",
        requiredByAgent: false,
        options: [{ value: "ai", label: "AI Tech" }],
        showInTable: true,
        showInCard: true,
      },
      { key: "relField", label: "Rel", type: "relation_doc", requiredByAgent: false, options: [], showInTable: true, showInCard: true },
    ];

    const okRes = validatePropertiesAgainstSchema(
      {
        textField: 123,
        numField: " 42.5 ",
        boolField: "yes",
        dateField: "2026-12-06T12:30:00.000Z",
        urlField: "/api/v1/attachments/att_123",
        selField: "In Progress",
        selFreeField: "anything",
        multiField: "AI Tech, ai, customTag",
        relField: " doc_1 ",
      },
      allFields,
    );
    expect(okRes.valid).toBe(true);
    expect(okRes.normalizedProperties).toEqual({
      textField: "123",
      numField: 42.5,
      boolField: true,
      dateField: "2026-12-06T12:30:00.000Z",
      urlField: "/api/v1/attachments/att_123",
      selField: "in_progress",
      selFreeField: "anything",
      multiField: ["ai", "customTag"],
      relField: "doc_1",
    });
    expect(okRes.warnings.map((w) => w.code)).toEqual(["unknown_option"]);

    const okRes2 = validatePropertiesAgainstSchema(
      {
        textField: true,
        numField: 7,
        boolField: false,
        dateField: "2026-12-06",
        urlField: "http://example.com/path",
        selField: "unknown_opt",
        multiField: ["ai", "  ", "ai"],
        relField: "doc_2",
      },
      allFields,
    );
    expect(okRes2.valid).toBe(true);
    expect(okRes2.normalizedProperties.textField).toBe("true");
    expect(okRes2.normalizedProperties.multiField).toEqual(["ai"]);
    expect(okRes2.warnings.some((w) => w.key === "selField" && w.code === "unknown_option")).toBe(true);

    const emptyRes = validatePropertiesAgainstSchema(
      { textField: "", numField: "   ", multiField: [], relField: null },
      allFields,
    );
    expect(emptyRes.valid).toBe(true);
    expect("textField" in emptyRes.normalizedProperties).toBe(false);
    expect(emptyRes.missingRequired).toEqual(["textField"]);

    const nullPropsRes = validatePropertiesAgainstSchema(null, allFields);
    expect(nullPropsRes.missingRequired).toEqual(["textField"]);

    const badRes = validatePropertiesAgainstSchema(
      {
        textField: { nested: 1 },
        numField: "not-a-number",
        boolField: "maybe",
        dateField: "2026-02-30",
        urlField: "javascript:alert(1)",
        selField: 99,
        multiField: ["ok", 42],
        relField: 123,
      },
      allFields,
    );
    expect(badRes.valid).toBe(false);
    expect(badRes.errors.map((e) => e.key).sort()).toEqual([
      "boolField",
      "dateField",
      "multiField",
      "numField",
      "relField",
      "selField",
      "textField",
      "urlField",
    ]);

    const badRes2 = validatePropertiesAgainstSchema(
      {
        textField: "ok",
        numField: { a: 1 },
        dateField: 20261206,
        urlField: 123,
        multiField: { a: 1 },
      },
      allFields,
    );
    expect(badRes2.valid).toBe(false);
    expect(badRes2.errors.map((e) => e.key).sort()).toEqual(["dateField", "multiField", "numField", "urlField"]);

    const badDateTs = validatePropertiesAgainstSchema(
      { textField: "ok", dateField: "2026-12-06T99:99:99Z", urlField: "not a url" },
      allFields,
    );
    expect(badDateTs.valid).toBe(false);
    expect(badDateTs.errors.map((e) => e.key).sort()).toEqual(["dateField", "urlField"]);

    const multiRel = validatePropertiesAgainstSchema(
      { textField: "ok", relField: [" doc_1 ", "doc_2", "doc_1", ""] },
      allFields,
    );
    expect(multiRel.valid).toBe(true);
    expect(multiRel.normalizedProperties.relField).toEqual(["doc_1", "doc_2"]);

    const badRelArr = validatePropertiesAgainstSchema(
      { textField: "ok", relField: ["doc_1", 99] },
      allFields,
    );
    expect(badRelArr.valid).toBe(false);
    expect(badRelArr.errors.map((e) => e.key)).toEqual(["relField"]);
  });

  test("resolveEffectivePropertySchema enforces deterministic workspace -> spaceChain -> project -> template inheritance", () => {
    const fBase = propertyFieldDefinitionSchema.parse({ key: "priority_band", label: "WS Band", type: "text" });
    const fExtraWs = propertyFieldDefinitionSchema.parse({ key: "region", label: "Region", type: "select" });
    const fSpaceOuter = propertyFieldDefinitionSchema.parse({
      key: "priority_band",
      label: "Outer Band",
      type: "select",
      options: [{ value: "high", label: "High", color: "rose" }],
    });
    const fSpaceInner = propertyFieldDefinitionSchema.parse({
      key: "priority_band",
      label: "Inner Band",
      type: "select",
      options: [{ value: "critical", label: "Critical", color: "rose" }],
    });
    const fProject = propertyFieldDefinitionSchema.parse({
      key: "budget",
      label: "Project Budget",
      type: "number",
      numberFormat: "currency",
      numberUnit: "USD",
    });
    const fTemplate = propertyFieldDefinitionSchema.parse({
      key: "priority_band",
      label: "Template Band",
      type: "text",
      requiredByAgent: true,
    });

    const resolved = resolveEffectivePropertySchema({
      workspace: [fBase, fExtraWs],
      spaceChain: [[fSpaceOuter], { fields: [fSpaceInner] }],
      project: { fields: [fProject] },
      template: [fTemplate],
    });

    expect(resolved.map((f) => f.key)).toEqual(["priority_band", "region", "budget"]);
    expect(resolved[0]).toEqual(fTemplate);
    expect(resolved[1]).toEqual(fExtraWs);
    expect(resolved[2]).toEqual(fProject);

    expect(resolveEffectivePropertySchema({})).toEqual([]);
  });

  test("extractEntityPropertyIndexRows extracts multi-value rows, fixed-point numbers, ISO dates, URLs, and booleans", () => {
    const schema: PropertyFieldDefinition[] = [
      propertyFieldDefinitionSchema.parse({ key: "summary", label: "Summary", type: "text" }),
      propertyFieldDefinitionSchema.parse({ key: "link", label: "Link", type: "url" }),
      propertyFieldDefinitionSchema.parse({
        key: "stage",
        label: "Stage",
        type: "select",
        options: [{ value: "active", label: "Active", color: "emerald" }],
      }),
      propertyFieldDefinitionSchema.parse({
        key: "labels",
        label: "Labels",
        type: "multi_select",
        options: [{ value: "infra", label: "Infrastructure", color: "blue" }],
      }),
      propertyFieldDefinitionSchema.parse({ key: "refs", label: "Refs", type: "relation_doc" }),
      propertyFieldDefinitionSchema.parse({
        key: "budget",
        label: "Budget",
        type: "number",
        numberFormat: "currency",
        numberUnit: "USD",
      }),
      propertyFieldDefinitionSchema.parse({
        key: "progress",
        label: "Progress",
        type: "number",
        numberFormat: "percent",
      }),
      propertyFieldDefinitionSchema.parse({ key: "targetDate", label: "Target Date", type: "date" }),
      propertyFieldDefinitionSchema.parse({ key: "approved", label: "Approved", type: "checkbox" }),
    ];

    expect(
      extractEntityPropertyIndexRows({
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: asSpaceId("spc_work"),
        entityType: "task",
        entityId: "tsk_1",
        schemaVersion: 3,
        updatedAt: "2026-12-08T00:00:00.000Z",
        properties: null,
        fields: schema,
      }),
    ).toEqual([]);

    const rows = extractEntityPropertyIndexRows({
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_work"),
      entityType: "task",
      entityId: "tsk_1",
      schemaVersion: 3,
      updatedAt: "2026-12-08T00:00:00.000Z",
      fields: schema,
      properties: {
        summary: "  Kernel V2  ",
        link: "https://inkade.dev/spec",
        stage: "Active",
        labels: "Infrastructure, security, infra",
        refs: ["doc_a", " doc_b ", "doc_a"],
        budget: "19.99",
        progress: 0.125,
        targetDate: "2026-12-31",
        approved: "yes",
        unindexedKey: "ignored",
      },
    });

    expect(rows.map((r) => [r.fieldKey, r.valueIndex, r.valueText, r.valueNum, r.valueNumInt, r.valueDate, r.valueBool])).toEqual([
      ["summary", 0, "Kernel V2", null, null, null, null],
      ["link", 0, "https://inkade.dev/spec", null, null, null, null],
      ["stage", 0, "active", null, null, null, null],
      ["labels", 0, "infra", null, null, null, null],
      ["labels", 1, "security", null, null, null, null],
      ["refs", 0, "doc_a", null, null, null, null],
      ["refs", 1, "doc_b", null, null, null, null],
      ["budget", 0, null, 19.99, 199900, null, null],
      ["progress", 0, null, 0.125, 1250, null, null],
      ["targetDate", 0, null, null, null, "2026-12-31", null],
      ["approved", 0, null, null, null, null, true],
    ]);
  });

  test("generalizes SavedView target & ViewQuery across tasks and projects with entityType isolation", () => {
    expect(getSavedViewTarget({ targetEntityType: "project" })).toBe("projects");
    expect(isProjectSavedView({ filter: { target: "projects" } })).toBe(true);
    expect(getSavedViewTarget({ filter: { targetEntityType: "task" } })).toBe("tasks");

    const serialized = serializeInkadeViewBlock({
      mode: "board",
      entityType: "task",
      projectId: asProjectId("prj_kernel"),
      spaceId: asSpaceId("spc_eng"),
    });
    const parsedBlock = parseInkadeViewBlock(serialized);
    expect(parsedBlock.ok).toBe(true);
    if (parsedBlock.ok) {
      expect(parsedBlock.spec.entityType).toBe("task");
      expect(parsedBlock.spec.projectId).toBe(asProjectId("prj_kernel"));
    }

    const schema: PropertyFieldDefinition[] = [
      propertyFieldDefinitionSchema.parse({ key: "points", label: "Points", type: "number" }),
    ];

    const tasks: TaskRecord[] = [
      {
        id: asTaskId("tsk_a"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: asSpaceId("spc_eng"),
        projectId: asProjectId("prj_kernel"),
        milestoneId: null,
        parentTaskId: null,
        treeDepth: 0,
        sequenceNumber: 1,
        taskKey: "KRN-1",
        orderKey: "a0",
        title: "Build sync layer",
        descriptionMarkdown: "Implement SQLite delta sync",
        descriptionText: "Implement SQLite delta sync",
        statusId: asWorkflowStateId("wst_open"),
        cancelRevertStatusId: null,
        priority: "p1",
        assigneeId: null,
        delegatedBindingId: null,
        reporterId: null,
        estimate: 5,
        scheduledDate: "2026-12-08",
        scheduledSlot: "morning",
        scheduledStartMin: 540,
        durationMin: 60,
        dueDate: null,
        dueTimeMin: null,
        timezone: "UTC",
        recurrenceRule: null,
        recurrenceMode: "schedule",
        spawnedNextTaskId: null,
        sourceKind: "native",
        trustTier: "owner_authored",
        properties: { points: 5 },
        tags: ["sync", "backend/db"],
        version: 1,
        completedAt: null,
        canceledAt: null,
        trashedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
      },
      {
        id: asTaskId("tsk_b"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: asSpaceId("spc_eng"),
        projectId: null,
        milestoneId: null,
        parentTaskId: null,
        treeDepth: 0,
        sequenceNumber: null,
        taskKey: null,
        orderKey: "a1",
        title: "Write docs",
        descriptionMarkdown: "",
        descriptionText: "",
        statusId: asWorkflowStateId("wst_done"),
        cancelRevertStatusId: null,
        priority: "p3",
        assigneeId: null,
        delegatedBindingId: null,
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
        recurrenceMode: "completion",
        spawnedNextTaskId: null,
        sourceKind: "markdown_mirror",
        trustTier: "agent_authored",
        properties: { points: 2 },
        tags: ["docs"],
        version: 1,
        completedAt: "2026-12-07T00:00:00.000Z",
        canceledAt: null,
        trashedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-07T00:00:00.000Z",
      },
    ];

    const taskRes = evaluateViewQueryOnTasks(
      tasks,
      schema,
      viewQueryRequestSchema.parse({
        entityType: "task",
        projectId: asProjectId("prj_kernel"),
        tag: "backend",
        query: "delta",
      }),
    );
    expect(taskRes.items.map((t) => t.id)).toEqual([asTaskId("tsk_a")]);
    expect(taskRes.numericAggregates[0]).toEqual({ field: "points", count: 1, sum: 5, avg: 5 });

    const projects: ProjectRecord[] = [
      {
        id: asProjectId("prj_kernel"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: asSpaceId("spc_eng"),
        name: "Enterprise Kernel V2",
        slug: "enterprise-kernel-v2",
        keyPrefix: "KRN",
        summary: "Core entity generalization",
        icon: null,
        color: "#3b82f6",
        status: "in_progress",
        leadId: asUserId("usr_owner"),
        descriptionDocId: null,
        guidanceDocId: null,
        startDate: "2026-12-01",
        targetDate: "2026-12-31",
        properties: { points: 10 },
        sortOrder: 0,
        version: 1,
        archivedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-08T00:00:00.000Z",
      },
    ];

    const projRes = evaluateViewQueryOnProjects(
      projects,
      schema,
      viewQueryRequestSchema.parse({
        entityType: "project",
        query: "krn",
        filter: { status: { op: "eq", value: "in_progress" } },
      }),
    );
    expect(projRes.items.map((p) => p.id)).toEqual([asProjectId("prj_kernel")]);
    expect(
      evaluateViewQueryOnProjects(projects, schema, viewQueryRequestSchema.parse({ entityType: "task" })).items,
    ).toEqual([]);
    expect(
      evaluateViewQueryOnProjects(projects, schema, viewQueryRequestSchema.parse({ projectId: asProjectId("prj_other") })).items,
    ).toEqual([]);
    expect(
      evaluateViewQueryOnTasks(tasks, schema, viewQueryRequestSchema.parse({ entityType: "project" })).items,
    ).toEqual([]);
    expect(
      evaluateViewQueryOnTasks(tasks, schema, viewQueryRequestSchema.parse({})).totalCount,
    ).toBe(2);

    // Kill view-query edge mutants: entityType on documents, mixed type compare, empty sort, non-string relation_doc elements
    const relSchema: PropertyFieldDefinition[] = [
      propertyFieldDefinitionSchema.parse({ key: "rel", label: "Rel", type: "relation_doc" }),
      propertyFieldDefinitionSchema.parse({ key: "val", label: "Val", type: "text" }),
    ];
    const mixedDocs: DocumentSummary[] = [
      {
        id: asDocumentId("doc_m1"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: asSpaceId("spc_eng"),
        kind: "article",
        title: "Mixed 1",
        slug: "mixed-1",
        dailyDate: null,
        excerpt: "Mixed",
        tags: [],
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        properties: { rel: [123, "doc_target"], val: "zeta" },
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-02T00:00:00.000Z",
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        trashGeneration: null,
      },
      {
        id: asDocumentId("doc_m2"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: asSpaceId("spc_eng"),
        kind: "article",
        title: "Mixed 2",
        slug: "mixed-2",
        dailyDate: null,
        excerpt: "Mixed",
        tags: [],
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        properties: { rel: 999, val: "" },
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        trashGeneration: null,
      },
      {
        id: asDocumentId("doc_m3"),
        workspaceId: asWorkspaceId("ws_default"),
        spaceId: asSpaceId("spc_eng"),
        kind: "article",
        title: "Mixed 3",
        slug: "mixed-3",
        dailyDate: null,
        excerpt: "Mixed",
        tags: [],
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        lastEditedByType: "human",
        trashedAt: null,
        properties: { rel: null, val: 10 },
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-03T00:00:00.000Z",
        visibility: "user",
        trustTier: "owner_authored",
        ownerAttestedAt: null,
        ownerAttestedBy: null,
        ownerAttestedHash: null,
        triage: null,
        icon: null,
        docStatus: null,
        sourceUrl: null,
        sourceMeta: null,
        trashGeneration: null,
      },
    ];
    expect(
      evaluateViewQueryOnDocuments(
        mixedDocs,
        relSchema,
        viewQueryRequestSchema.parse({ entityType: "task" }),
      ).documents,
    ).toEqual([]);
    expect(
      evaluateViewQueryOnDocuments(
        mixedDocs,
        relSchema,
        viewQueryRequestSchema.parse({ entityType: "document" }),
        { relatedDocIdFilter: asDocumentId("doc_target") },
      ).documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_m1")]);
    expect(
      evaluateViewQueryOnDocuments(
        mixedDocs,
        relSchema,
        viewQueryRequestSchema.parse({
          filter: { val: { op: "gt", value: 5 } },
          sort: { field: "val", dir: "asc" },
        }),
      ).documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_m3"), asDocumentId("doc_m1")]);
    expect(
      evaluateViewQueryOnDocuments(
        mixedDocs,
        relSchema,
        viewQueryRequestSchema.parse({ sort: { field: "val", dir: "desc" } }),
      ).documents.map((d) => d.id),
    ).toEqual([asDocumentId("doc_m1"), asDocumentId("doc_m3"), asDocumentId("doc_m2")]);
  });
});
