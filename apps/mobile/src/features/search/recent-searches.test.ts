import { beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentKind,
  type DocumentSummary,
} from "@inkade/core";
import { readKvString, removeKvKey, writeKvString } from "../../storage/kv.ts";
import { MOBILE_KV_KEYS } from "../../storage/keys.ts";
import {
  clearRecentSearches,
  groupRecentDocumentsByRecency,
  loadRecentSearches,
  recordRecentSearch,
  removeRecentSearch,
} from "./recent-searches.ts";

function makeDoc(
  id: string,
  kind: DocumentKind,
  updatedAt: Date,
  overrides: Partial<DocumentSummary> = {},
): DocumentSummary {
  const iso = updatedAt.toISOString();
  return {
    id: asDocumentId(id),
    workspaceId: asWorkspaceId("ws_search"),
    spaceId: asSpaceId("spc_search"),
    visibility: "user",
    kind,
    title: id,
    slug: id,
    dailyDate: null,
    excerpt: `${id} excerpt`,
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: iso,
    updatedAt: iso,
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

describe("recent searches KV persistence", () => {
  beforeEach(() => {
    removeKvKey(MOBILE_KV_KEYS.recentSearches);
  });

  test("loads empty list when nothing is persisted or persisted payload is malformed", () => {
    expect(loadRecentSearches()).toEqual([]);

    writeKvString(MOBILE_KV_KEYS.recentSearches, "{not-json");
    expect(loadRecentSearches()).toEqual([]);

    writeKvString(MOBILE_KV_KEYS.recentSearches, JSON.stringify({ query: "nope" }));
    expect(loadRecentSearches()).toEqual([]);

    writeKvString(
      MOBILE_KV_KEYS.recentSearches,
      JSON.stringify(["  keep  ", "", 42, "KEEP", "other", "Other"]),
    );
    expect(loadRecentSearches()).toEqual(["keep", "other"]);
  });

  test("recordRecentSearch trims input and rejects empty or whitespace-only queries", () => {
    expect(recordRecentSearch("")).toEqual([]);
    expect(recordRecentSearch("   ")).toEqual([]);
    expect(recordRecentSearch("\n\t  ")).toEqual([]);
    expect(readKvString(MOBILE_KV_KEYS.recentSearches)).toBeNull();

    expect(recordRecentSearch("  architecture  ")).toEqual(["architecture"]);
    expect(readKvString(MOBILE_KV_KEYS.recentSearches)).toBe(JSON.stringify(["architecture"]));
    expect(loadRecentSearches()).toEqual(["architecture"]);
  });

  test("recordRecentSearch dedupes case-insensitively and moves the latest entry to the front", () => {
    recordRecentSearch("Architecture");
    recordRecentSearch("sync");
    recordRecentSearch("Mobile");

    const next = recordRecentSearch("  ARCHITECTURE  ");
    expect(next).toEqual(["ARCHITECTURE", "Mobile", "sync"]);
    expect(loadRecentSearches()).toEqual(["ARCHITECTURE", "Mobile", "sync"]);

    const deduped = recordRecentSearch("mobile");
    expect(deduped).toEqual(["mobile", "ARCHITECTURE", "sync"]);
  });

  test("recordRecentSearch caps stored entries at 8 newest-first", () => {
    for (let i = 1; i <= 10; i += 1) {
      recordRecentSearch(`query-${i}`);
    }

    const stored = loadRecentSearches();
    expect(stored).toHaveLength(8);
    expect(stored).toEqual([
      "query-10",
      "query-9",
      "query-8",
      "query-7",
      "query-6",
      "query-5",
      "query-4",
      "query-3",
    ]);
    expect(JSON.parse(readKvString(MOBILE_KV_KEYS.recentSearches) ?? "[]")).toEqual(stored);
  });

  test("removeRecentSearch removes case-insensitively and deletes the key when empty", () => {
    recordRecentSearch("Architecture");
    recordRecentSearch("Sync");

    expect(removeRecentSearch("  SYNC ")).toEqual(["Architecture"]);
    expect(loadRecentSearches()).toEqual(["Architecture"]);
    expect(removeRecentSearch("missing")).toEqual(["Architecture"]);
    expect(removeRecentSearch("")).toEqual(["Architecture"]);

    expect(removeRecentSearch("architecture")).toEqual([]);
    expect(readKvString(MOBILE_KV_KEYS.recentSearches)).toBeNull();
    expect(loadRecentSearches()).toEqual([]);
  });

  test("clearRecentSearches wipes persisted entries", () => {
    recordRecentSearch("Architecture");
    recordRecentSearch("Sync");
    expect(loadRecentSearches()).toHaveLength(2);

    clearRecentSearches();

    expect(loadRecentSearches()).toEqual([]);
    expect(readKvString(MOBILE_KV_KEYS.recentSearches)).toBeNull();
  });
});

describe("groupRecentDocumentsByRecency", () => {
  const now = new Date(2026, 11, 16, 12, 0, 0);
  const todayMorning = new Date(2026, 11, 16, 9, 0, 0);
  const todayNoon = new Date(2026, 11, 16, 11, 30, 0);
  const yesterday = new Date(2026, 11, 15, 23, 59, 59, 999);
  const threeDaysAgo = new Date(2026, 11, 13, 8, 0, 0);
  const earlier = new Date(2026, 11, 1, 8, 0, 0);

  test("groups non-trashed documents into Today / This Week / Earlier sorted newest updatedAt first", () => {
    const docs = [
      makeDoc("doc_today_old", "article", todayMorning),
      makeDoc("doc_today_new", "article", todayNoon),
      makeDoc("doc_yesterday", "outline", yesterday),
      makeDoc("doc_three_days", "clip", threeDaysAgo),
      makeDoc("doc_earlier", "article", earlier),
      makeDoc("doc_trashed", "article", todayNoon, {
        trashedAt: todayNoon.toISOString(),
      }),
    ];

    const groups = groupRecentDocumentsByRecency(docs, now, "all");

    expect(groups.today.map((d) => d.id)).toEqual([
      asDocumentId("doc_today_new"),
      asDocumentId("doc_today_old"),
    ]);
    expect(groups.thisWeek.map((d) => d.id)).toEqual([
      asDocumentId("doc_yesterday"),
      asDocumentId("doc_three_days"),
    ]);
    expect(groups.earlier.map((d) => d.id)).toEqual([asDocumentId("doc_earlier")]);
  });

  test("respects local-day and rolling 7-day recency boundaries", () => {
    const startOfToday = new Date(2026, 11, 16, 0, 0, 0);
    const endOfYesterday = new Date(2026, 11, 15, 23, 59, 59, 999);
    const startOfWeekWindow = new Date(2026, 11, 10, 0, 0, 0);
    const justBeforeWeekWindow = new Date(2026, 11, 9, 23, 59, 59, 999);

    const docs = [
      makeDoc("doc_start_today", "article", startOfToday),
      makeDoc("doc_end_yesterday", "article", endOfYesterday),
      makeDoc("doc_week_edge", "article", startOfWeekWindow),
      makeDoc("doc_before_week", "article", justBeforeWeekWindow),
    ];

    const groups = groupRecentDocumentsByRecency(docs, now, "all");

    expect(groups.today.map((d) => d.id)).toEqual([asDocumentId("doc_start_today")]);
    expect(groups.thisWeek.map((d) => d.id)).toEqual([
      asDocumentId("doc_end_yesterday"),
      asDocumentId("doc_week_edge"),
    ]);
    expect(groups.earlier.map((d) => d.id)).toEqual([asDocumentId("doc_before_week")]);
  });

  test("filters documents by kindFilter including task/project returning no document groups", () => {
    const docs = [
      makeDoc("doc_article", "article", todayNoon),
      makeDoc("doc_outline", "outline", todayNoon),
      makeDoc("doc_clip", "clip", todayNoon),
    ];

    const all = groupRecentDocumentsByRecency(docs, now, "all");
    expect(all.today.map((d) => d.kind)).toEqual(["article", "outline", "clip"]);

    const articles = groupRecentDocumentsByRecency(docs, now, "article");
    expect(articles.today.map((d) => d.id)).toEqual([asDocumentId("doc_article")]);
    expect(articles.thisWeek).toEqual([]);
    expect(articles.earlier).toEqual([]);

    const outlines = groupRecentDocumentsByRecency(docs, now, "outline");
    expect(outlines.today.map((d) => d.id)).toEqual([asDocumentId("doc_outline")]);

    const clips = groupRecentDocumentsByRecency(docs, now, "clip");
    expect(clips.today.map((d) => d.id)).toEqual([asDocumentId("doc_clip")]);

    const tasks = groupRecentDocumentsByRecency(docs, now, "task");
    expect(tasks).toEqual({ today: [], thisWeek: [], earlier: [] });

    const projects = groupRecentDocumentsByRecency(docs, now, "project");
    expect(projects).toEqual({ today: [], thisWeek: [], earlier: [] });
  });

  test("caps each recency group at 5 documents for scannability", () => {
    const docs = Array.from({ length: 7 }, (_, index) =>
      makeDoc(`doc_today_${index}`, "article", new Date(2026, 11, 16, 11, index, 0)),
    );

    const groups = groupRecentDocumentsByRecency(docs, now, "all");

    expect(groups.today).toHaveLength(5);
    expect(groups.today.map((d) => d.id)).toEqual([
      asDocumentId("doc_today_6"),
      asDocumentId("doc_today_5"),
      asDocumentId("doc_today_4"),
      asDocumentId("doc_today_3"),
      asDocumentId("doc_today_2"),
    ]);
  });
});
