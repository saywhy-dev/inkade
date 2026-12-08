import { describe, expect, test } from "bun:test";
import { formatInboxExcerptPreview } from "./inbox-helpers.ts";

describe("Inbox excerpt preview normalization", () => {
  test("joins heading and body lines with middle dot instead of gluing words together", () => {
    expect(
      formatInboxExcerptPreview(
        "Designing for Clarity & Deference\nGreat mobile interfaces stay calm and focused.",
        "Apple HIG",
      ),
    ).toBe("Designing for Clarity & Deference · Great mobile interfaces stay calm and focused.");

    expect(
      formatInboxExcerptPreview(
        "# Clip Title\n\n## Key Principle\n\nContent starts here.",
        "Clip Title",
      ),
    ).toBe("Key Principle · Content starts here.");

    expect(
      formatInboxExcerptPreview(
        "First complete sentence.\nSecond sentence follows.",
        "Different Title",
      ),
    ).toBe("First complete sentence. Second sentence follows.");
  });

  test("returns undefined for empty or duplicate-only excerpts", () => {
    expect(formatInboxExcerptPreview(undefined, "Title")).toBeUndefined();
    expect(formatInboxExcerptPreview("   ", "Title")).toBeUndefined();
    expect(formatInboxExcerptPreview("# Exact Title", "Exact Title")).toBeUndefined();
  });
});
