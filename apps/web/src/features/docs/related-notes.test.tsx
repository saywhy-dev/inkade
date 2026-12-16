import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, type RelatedDocumentHit } from "@inkade/core";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { resolveRelatedNoteReason, RELATED_NOTE_REASON_ORDER } from "./related-notes.tsx";

const ACTIVE_DOC = asDocumentId("doc_active");

function makeHit(documentId: string, tags: readonly string[] = []): RelatedDocumentHit {
  return {
    documentId: asDocumentId(documentId),
    spaceId: asSpaceId("spc_res"),
    kind: "article",
    title: documentId,
    excerpt: "",
    tags,
    similarity: 0.42,
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

describe("related-notes honest match reasons", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("ranks an explicit backlink above tags, and tags above pure scoring", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const backlinked = makeHit("doc_linked", ["philosophy"]);
    const sameTag = makeHit("doc_tagged", ["Mobile"]);
    const scored = makeHit("doc_scored", ["unrelated"]);

    expect(
      resolveRelatedNoteReason({
        hit: backlinked,
        activeDocumentId: ACTIVE_DOC,
        activeTags: ["mobile"],
        backlinkDocumentIds: new Set([asDocumentId("doc_linked")]),
        semanticEnabled: true,
      }),
    ).toBe("backlink");

    expect(
      resolveRelatedNoteReason({
        hit: sameTag,
        activeDocumentId: ACTIVE_DOC,
        activeTags: ["mobile"],
        backlinkDocumentIds: new Set(),
        semanticEnabled: true,
      }),
    ).toBe("same-tag");

    expect(
      resolveRelatedNoteReason({
        hit: scored,
        activeDocumentId: ACTIVE_DOC,
        activeTags: ["mobile"],
        backlinkDocumentIds: new Set(),
        semanticEnabled: false,
      }),
    ).toBe("keyword");
  });

  it("never claims AI semantics for the local hash index", () => {
    const hit = makeHit("doc_scored");
    expect(
      resolveRelatedNoteReason({
        hit,
        activeDocumentId: ACTIVE_DOC,
        activeTags: [],
        backlinkDocumentIds: new Set(),
        semanticEnabled: false,
      }),
    ).toBe("keyword");
    expect(
      resolveRelatedNoteReason({
        hit,
        activeDocumentId: ACTIVE_DOC,
        activeTags: [],
        backlinkDocumentIds: new Set(),
        semanticEnabled: true,
      }),
    ).toBe("semantic");
    // Every reason has a badge label and a stable display order.
    expect(RELATED_NOTE_REASON_ORDER).toEqual(["backlink", "same-tag", "keyword", "semantic"]);
  });
});
