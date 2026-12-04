import { describe, expect, test } from "bun:test";
import { coerceCsvCellValue, inferCsvPropertySchema, sanitizePropertyKey } from "./csv-schema.ts";

describe("import CSV schema inference", () => {
  test("sanitizes headers into stable property keys with a positional fallback", () => {
    expect(sanitizePropertyKey("  Book Title ", 0)).toBe("book_title");
    expect(sanitizePropertyKey("2024 Rank", 3)).toBe("rank");
    expect(sanitizePropertyKey("123", 3)).toBe("col_4");
    expect(sanitizePropertyKey("***", 1)).toBe("col_2");
  });

  test("skips the title column and infers checkbox/number/date/url/multi_select types", () => {
    const rows = [
      {
        Name: "A",
        Done: "yes",
        Pages: "12",
        Read: "2024-05-01",
        Link: "https://example.com",
        Tags: "a,b",
      },
      {
        Name: "B",
        Done: "no",
        Pages: "7",
        Read: "2024-06-02",
        Link: "https://example.org",
        Tags: "b,c",
      },
    ];
    const { fields, keyByHeader } = inferCsvPropertySchema(Object.keys(rows[0]!), rows);

    expect(keyByHeader.get("Name")).toBe("name"); // recorded for lookups, but not a field
    expect(fields.map((f) => [f.key, f.type])).toEqual([
      ["done", "checkbox"],
      ["pages", "number"],
      ["read", "date"],
      ["link", "url"],
      ["tags", "multi_select"],
    ]);
    expect(fields[4]?.options.map((o) => o.value)).toEqual(["a", "b", "c"]);
  });

  test("keeps low-cardinality columns as select and coerces cell values for their type", () => {
    const rows = [
      { Name: "A", Status: "todo" },
      { Name: "B", Status: "done" },
      { Name: "C", Status: "todo" },
    ];
    const { fields } = inferCsvPropertySchema(Object.keys(rows[0]!), rows);
    expect(fields[0]?.type).toBe("select");

    expect(coerceCsvCellValue(" YES ", "checkbox")).toBe(true);
    expect(coerceCsvCellValue(" 42 ", "number")).toBe(42);
    expect(coerceCsvCellValue("nope", "number")).toBe("nope");
    expect(coerceCsvCellValue(" a, b ", "multi_select")).toEqual(["a", "b"]);
    expect(coerceCsvCellValue("2024-05-01T10:00", "date")).toBe("2024-05-01");
    expect(coerceCsvCellValue("   ", "text")).toBeUndefined();
  });
});
