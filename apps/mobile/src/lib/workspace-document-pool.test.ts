import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentId,
  type DocumentSummary,
} from "@inkade/core";
import { collectPopulatedDailyDates } from "../features/daily/daily-helpers.ts";
import { buildResurfacingCandidates } from "../features/daily/daily-activity-helpers.ts";
import { findMobileWorkspaceDocByTarget } from "../editor/editor-canvas-mappers.ts";
import { mergeWorkspaceDocumentPool } from "./workspace-document-pool.ts";

const WORKSPACE_ID = asWorkspaceId("ws_pool");
const SPACE_ID = asSpaceId("spc_pool");

function makeSummary(index: number, overrides: Partial<DocumentSummary> = {}): DocumentSummary {
  const id = `doc_pool_${String(index).padStart(2, "0")}`;
  // Higher index == older document, mirroring `updatedAt DESC` pagination order.
  const updatedMinute = String(59 - index).padStart(2, "0");
  return {
    id: asDocumentId(id),
    workspaceId: WORKSPACE_ID,
    spaceId: SPACE_ID,
    kind: "article",
    title: `Pool Doc ${index}`,
    slug: `pool-doc-${index}`,
    dailyDate: null,
    excerpt: `Excerpt for pool doc ${index}`,
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: `2026-01-01T00:${updatedMinute}:00.000Z`,
    updatedAt: `2026-01-01T00:${updatedMinute}:00.000Z`,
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
    properties: null,
    trashGeneration: null,
    ...overrides,
  };
}

const ALL_DOCS: readonly DocumentSummary[] = Array.from({ length: 60 }, (_, index) =>
  makeSummary(index),
);
const FIRST_PAGE: readonly DocumentSummary[] = ALL_DOCS.slice(0, 50);
const PAGE_SIXTY = ALL_DOCS[59] as DocumentSummary;

describe("workspace document pool (S12-P1-1)", () => {
  test("merges the replica so documents beyond the first 50-document page stay in the pool", () => {
    expect(FIRST_PAGE).toHaveLength(50);
    const pool = mergeWorkspaceDocumentPool(FIRST_PAGE, ALL_DOCS);

    expect(pool).toHaveLength(60);
    expect(new Set(pool.map((doc) => doc.id)).size).toBe(60);
    // Query pages keep their (freshest-first) order; replica-only documents are appended.
    expect(pool[0]?.id).toBe(ALL_DOCS[0]?.id as DocumentId);
    expect(pool.at(-1)?.id).toBe(PAGE_SIXTY.id);
  });

  test("deduplicates by id and prefers the freshly fetched page record", () => {
    const pageDoc = makeSummary(0, { title: "Renamed Live Title" });
    const replicaCopy = makeSummary(0, { title: "Stale Replica Title" });

    const pool = mergeWorkspaceDocumentPool([pageDoc], [replicaCopy, makeSummary(1)]);

    expect(pool).toHaveLength(2);
    expect(pool[0]?.title).toBe("Renamed Live Title");
  });

  test("returns the paged list untouched when the replica is unavailable", () => {
    expect(mergeWorkspaceDocumentPool(FIRST_PAGE, [])).toBe(FIRST_PAGE);
  });

  test("resolves a wikilink to document #60 that only exists in the replica", () => {
    expect(findMobileWorkspaceDocByTarget(FIRST_PAGE, "Pool Doc 59")).toBeUndefined();

    const pool = mergeWorkspaceDocumentPool(FIRST_PAGE, ALL_DOCS);
    expect(findMobileWorkspaceDocByTarget(pool, "Pool Doc 59")?.id).toBe(PAGE_SIXTY.id);
    expect(findMobileWorkspaceDocByTarget(pool, "pool-doc-59")?.id).toBe(PAGE_SIXTY.id);
    expect(findMobileWorkspaceDocByTarget(pool, PAGE_SIXTY.id)?.id).toBe(PAGE_SIXTY.id);
  });

  test("exposes Daily calendar dots for a daily note older than the first page", () => {
    const oldDailyDoc = makeSummary(59, { kind: "outline", dailyDate: "2025-03-04" });
    const replica = [...ALL_DOCS.slice(0, 59), oldDailyDoc];

    expect(collectPopulatedDailyDates(FIRST_PAGE).has("2025-03-04")).toBe(false);

    const pool = mergeWorkspaceDocumentPool(FIRST_PAGE, replica);
    expect(collectPopulatedDailyDates(pool).has("2025-03-04")).toBe(true);
  });

  test("lets Resurfacing reach historical documents beyond the first page", () => {
    const replica = ALL_DOCS.map((doc, index) =>
      index === 59
        ? {
            ...doc,
            createdAt: "2024-01-02T00:00:00.000Z",
            updatedAt: "2024-01-03T00:00:00.000Z",
          }
        : doc,
    );
    const todayIso = "2026-06-01";

    const pagedCandidates = buildResurfacingCandidates({
      relatedHits: [],
      workspaceDocs: FIRST_PAGE,
      todayIso,
      untitledLabel: "Untitled",
    });
    expect(pagedCandidates.some((candidate) => candidate.documentId === PAGE_SIXTY.id)).toBe(false);

    const poolCandidates = buildResurfacingCandidates({
      relatedHits: [],
      workspaceDocs: mergeWorkspaceDocumentPool(FIRST_PAGE, replica),
      todayIso,
      untitledLabel: "Untitled",
    });
    expect(poolCandidates.some((candidate) => candidate.documentId === PAGE_SIXTY.id)).toBe(true);
  });
});
