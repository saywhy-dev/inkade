import { describe, expect, it } from "bun:test";
import { makeTestDoc } from "../../test-utils/factories.ts";
import { aggregateTagCounts } from "./workspace-documents.ts";

describe("aggregateTagCounts", () => {
  it("counts active document tags, ignores trashed docs, and sorts by count then name", () => {
    const docs = [
      makeTestDoc({ tags: ["alpha", "beta"] }),
      makeTestDoc({ tags: ["alpha", "gamma"] }),
      makeTestDoc({ tags: ["beta"] }),
      makeTestDoc({ tags: ["trashed-only"], trashedAt: "2026-12-01T00:00:00.000Z" }),
    ];

    expect(aggregateTagCounts(docs)).toEqual([
      { tag: "alpha", count: 2 },
      { tag: "beta", count: 2 },
      { tag: "gamma", count: 1 },
    ]);
  });

  it("returns an empty summary for no active documents", () => {
    expect(aggregateTagCounts([])).toEqual([]);
    expect(
      aggregateTagCounts([
        makeTestDoc({ tags: ["hidden"], trashedAt: "2026-12-01T00:00:00.000Z" }),
      ]),
    ).toEqual([]);
  });
});
