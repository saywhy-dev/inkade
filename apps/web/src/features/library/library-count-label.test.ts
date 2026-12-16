import { describe, expect, test } from "bun:test";
import { formatLibraryCountLabel, resolveLibraryTotalCount } from "./library-count-label.ts";

describe("formatLibraryCountLabel", () => {
  test("shows the server total instead of the silently capped page size", () => {
    expect(formatLibraryCountLabel({ loadedCount: 100, hasNextPage: true, total: 400 })).toBe(
      "100/400",
    );
  });

  test("falls back to an explicit plus when the truncated total is unknown", () => {
    expect(formatLibraryCountLabel({ loadedCount: 100, hasNextPage: true, total: null })).toBe(
      "100+",
    );
  });

  test("renders a plain count for fully loaded views", () => {
    expect(formatLibraryCountLabel({ loadedCount: 42, hasNextPage: false, total: 42 })).toBe("42");
    expect(formatLibraryCountLabel({ loadedCount: 0, hasNextPage: false, total: null })).toBe("0");
  });
});

describe("resolveLibraryTotalCount", () => {
  test("reads the last infinite page total and tolerates array-only pages", () => {
    expect(resolveLibraryTotalCount([{ documents: [], total: 12, hasMore: false }])).toBe(12);
    expect(resolveLibraryTotalCount([[], []])).toBeNull();
    expect(resolveLibraryTotalCount(undefined)).toBeNull();
  });
});
