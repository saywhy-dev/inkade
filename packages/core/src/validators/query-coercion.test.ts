import { describe, expect, test } from "bun:test";
import {
  httpQueryBooleanSchema,
  httpQueryCsvTagsSchema,
  httpQueryPositiveIntSchema,
} from "./index.ts";

describe("@inkade/core/validators HTTP query coercion", () => {
  test("httpQueryBooleanSchema accepts booleans and true/false strings only", () => {
    expect(httpQueryBooleanSchema.parse(true)).toBe(true);
    expect(httpQueryBooleanSchema.parse(false)).toBe(false);
    expect(httpQueryBooleanSchema.parse("true")).toBe(true);
    expect(httpQueryBooleanSchema.parse("false")).toBe(false);
    expect(httpQueryBooleanSchema.parse(" true ")).toBe(true);
    for (const invalid of ["", "1", "0", "yes", "maybe", "TRUE", 1, 0, null]) {
      expect(httpQueryBooleanSchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("httpQueryPositiveIntSchema parses positive integer strings and rejects negatives/NaN/empty", () => {
    expect(httpQueryPositiveIntSchema.parse(1)).toBe(1);
    expect(httpQueryPositiveIntSchema.parse("42")).toBe(42);
    expect(httpQueryPositiveIntSchema.parse(" 7 ")).toBe(7);
    for (const invalid of [
      "0",
      0,
      "-3",
      -1,
      "1.5",
      "abc",
      "",
      "   ",
      "NaN",
      Number.NaN,
      Number.POSITIVE_INFINITY,
      null,
      undefined,
    ]) {
      expect(httpQueryPositiveIntSchema.safeParse(invalid).success).toBe(false);
    }
  });

  test("httpQueryCsvTagsSchema parses CSV/repeated arrays and drops empty items", () => {
    expect(httpQueryCsvTagsSchema.parse("work, urgent,, today ")).toEqual([
      "work",
      "urgent",
      "today",
    ]);
    expect(httpQueryCsvTagsSchema.parse(["alpha", "beta, gamma", "  "])).toEqual([
      "alpha",
      "beta",
      "gamma",
    ]);
    expect(httpQueryCsvTagsSchema.parse("single")).toEqual(["single"]);
    expect(httpQueryCsvTagsSchema.optional().parse(undefined)).toBeUndefined();
    for (const invalid of ["", " , , ", undefined, ["ok", 1], 123]) {
      expect(httpQueryCsvTagsSchema.safeParse(invalid).success).toBe(false);
    }
    expect(httpQueryCsvTagsSchema.safeParse(`${"a".repeat(121)}`).success).toBe(false);
    expect(
      httpQueryCsvTagsSchema.safeParse(Array.from({ length: 21 }, (_, index) => `t${index}`)).success,
    ).toBe(false);
  });
});
