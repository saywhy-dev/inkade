import { describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  parseWikilinkInner,
  type DocumentId,
  type DocumentSummary,
} from "@inkade/core";
import { findMobileWorkspaceDocByTarget } from "./editor-canvas-mappers.ts";
import {
  buildDocCandidates,
  type MobileDocCandidate,
} from "./document-trigger-candidates.ts";
import { formatMobileWikilinkTarget } from "./document-wikilink-target.ts";

const WORKSPACE_ID = asWorkspaceId("ws_wikilink");
const SPACE_ID = asSpaceId("spc_wikilink");
const UNTITLED = "Untitled";

function makeSummary(input: {
  readonly id: string;
  readonly title: string;
  readonly slug: string;
  readonly excerpt?: string;
}): DocumentSummary {
  return {
    id: asDocumentId(input.id),
    workspaceId: WORKSPACE_ID,
    spaceId: SPACE_ID,
    kind: "article",
    title: input.title,
    slug: input.slug,
    dailyDate: null,
    excerpt: input.excerpt ?? "",
    tags: [],
    version: 1,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-02T00:00:00.000Z",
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
  };
}

const TITLED = makeSummary({ id: "doc_titled", title: "Architecture Spec", slug: "architecture-spec" });
const UNTITLED_A = makeSummary({ id: "doc_untitled_a", title: "", slug: "untitled-a" });
const UNTITLED_B = makeSummary({ id: "doc_untitled_b", title: "   ", slug: "untitled-b" });
const PIPE_TITLE = makeSummary({ id: "doc_pipe", title: "Q3 | Roadmap", slug: "q3-roadmap" });
const HASH_TITLE = makeSummary({ id: "doc_hash", title: "Issue #12", slug: "issue-12" });
const BRACKET_TITLE = makeSummary({ id: "doc_brackets", title: "Weird ]] Title", slug: "weird-title" });
const POOL: readonly DocumentSummary[] = [
  TITLED,
  UNTITLED_A,
  UNTITLED_B,
  PIPE_TITLE,
  HASH_TITLE,
  BRACKET_TITLE,
];

// Mirrors the canvas `navigate_wikilink` payload: the parser hands the host `fullTarget`
// (`target#heading`), which is exactly what `useDocumentActions.handleNavigateWikilink` resolves.
function resolveInsertedWikilink(insertedText: string): DocumentSummary | undefined {
  const match = /^\[\[(?<inner>[\s\S]*?)\]\]/u.exec(insertedText.trim());
  const inner = match?.groups?.inner;
  if (!inner) return undefined;
  const parsed = parseWikilinkInner(inner);
  if (!parsed) return undefined;
  return findMobileWorkspaceDocByTarget(POOL, parsed.fullTarget);
}

describe("mobile wikilink insertion (S12-P1-2)", () => {
  test("emits a canonical wikilink for a normally titled document", () => {
    const inserted = formatMobileWikilinkTarget(TITLED, UNTITLED);

    expect(inserted).toBe("[[Architecture Spec]]");
    expect(resolveInsertedWikilink(inserted)?.id).toBe(TITLED.id);
  });

  test("untitled drafts stay uniquely addressable through the [[slug|Untitled]] alias form", () => {
    const insertedA = formatMobileWikilinkTarget(UNTITLED_A, UNTITLED);
    const insertedB = formatMobileWikilinkTarget(UNTITLED_B, UNTITLED);

    expect(insertedA).toBe("[[untitled-a|Untitled]]");
    expect(insertedB).toBe("[[untitled-b|Untitled]]");
    expect(resolveInsertedWikilink(insertedA)?.id).toBe(UNTITLED_A.id);
    expect(resolveInsertedWikilink(insertedB)?.id).toBe(UNTITLED_B.id);

    // Regression: the previous raw-title concatenation produced the same dead `[[Untitled]]`
    // link for every untitled document.
    expect(findMobileWorkspaceDocByTarget(POOL, "Untitled")).toBeUndefined();
  });

  test("a title containing `|` keeps resolving instead of being parsed as an alias", () => {
    const inserted = formatMobileWikilinkTarget(PIPE_TITLE, UNTITLED);

    expect(inserted).toBe("[[q3-roadmap|Q3 | Roadmap]]");
    expect(resolveInsertedWikilink(inserted)?.id).toBe(PIPE_TITLE.id);

    // Regression: `[[Q3 | Roadmap]]` parses target `Q3`, which resolves to nothing.
    expect(resolveInsertedWikilink("[[Q3 | Roadmap]]")).toBeUndefined();
  });

  test("a title containing `#` does not turn into a dead heading anchor", () => {
    const inserted = formatMobileWikilinkTarget(HASH_TITLE, UNTITLED);

    expect(inserted).toBe("[[issue-12|Issue #12]]");
    const parsed = parseWikilinkInner("issue-12|Issue #12");
    expect(parsed?.target).toBe("issue-12");
    expect(parsed?.heading).toBeNull();
    expect(parsed?.alias).toBe("Issue #12");
    expect(resolveInsertedWikilink(inserted)?.id).toBe(HASH_TITLE.id);
  });

  test("a title containing `]]` stays a single structurally valid link", () => {
    const inserted = formatMobileWikilinkTarget(BRACKET_TITLE, UNTITLED);

    expect(inserted).toBe("[[weird-title|Weird ] ] Title]]");
    expect(inserted.match(/\]\]/g)).toHaveLength(1);
    expect(resolveInsertedWikilink(inserted)?.id).toBe(BRACKET_TITLE.id);
  });

  test("buildDocCandidates carries slug + raw title for local search hits and pool documents", () => {
    const candidates = buildDocCandidates(
      asDocumentId("doc_current"),
      [
        {
          id: "doc_untitled_a",
          slug: "untitled-a",
          title: "",
          excerpt: "Draft first line",
        },
      ],
      POOL,
      "",
      UNTITLED,
    );
    const untitledCandidate = candidates.find((item) => item.id === UNTITLED_A.id);
    expect(untitledCandidate).toBeDefined();
    expect(untitledCandidate?.slug).toBe("untitled-a");
    expect(untitledCandidate?.title).toBe("");
    // Rows still render a human label.
    expect(untitledCandidate?.displayTitle).toBe("Draft first line");

    const candidateIds = new Set(candidates.map((candidate) => candidate.id));
    expect(candidateIds.has(TITLED.id)).toBe(true);
    expect(candidateIds.has(asDocumentId("doc_current"))).toBe(false);
    // Pool documents already covered by an FTS hit are not duplicated.
    expect(candidates.filter((candidate) => candidate.id === UNTITLED_A.id)).toHaveLength(1);
  });

  test("inserting every built candidate resolves back to the picked document", () => {
    const candidates: readonly MobileDocCandidate[] = buildDocCandidates(
      asDocumentId("doc_current"),
      [],
      POOL,
      "",
      UNTITLED,
    );
    expect(candidates).toHaveLength(POOL.length);

    for (const candidate of candidates) {
      const inserted = formatMobileWikilinkTarget(candidate, UNTITLED);
      expect(resolveInsertedWikilink(inserted)?.id).toBe(candidate.id as DocumentId);
    }
  });
});
