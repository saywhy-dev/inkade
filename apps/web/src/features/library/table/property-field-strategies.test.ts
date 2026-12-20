import { describe, expect, it } from "bun:test";
import { PROPERTY_FIELD_TYPES, type PropertyFieldDefinition } from "@inkade/core";
import {
  PERSISTABLE_SORT_FIELDS,
  RESERVED_BUILT_IN_COLS,
  TOGGLEABLE_BUILTIN_COLS,
  isPersistableSortField,
} from "./column-registry.ts";
import { parseNumericProperty, sumNumericField } from "./numeric.ts";
import { PROPERTY_FIELD_STRATEGIES } from "./property-field-strategies.ts";

describe("PROPERTY_FIELD_STRATEGIES & column-registry", () => {
  it("covers every PropertyFieldType exhaustively with consistent table/csv/editor metadata", () => {
    expect(Object.keys(PROPERTY_FIELD_STRATEGIES).sort()).toEqual([...PROPERTY_FIELD_TYPES.values].sort());

    expect(PROPERTY_FIELD_STRATEGIES.number.aggregationFn).toBe("sum");
    expect(PROPERTY_FIELD_STRATEGIES.number.defaultColumnSize).toBe(110);
    expect(PROPERTY_FIELD_STRATEGIES.checkbox.aggregationFn).toBe("count");
    expect(PROPERTY_FIELD_STRATEGIES.checkbox.defaultColumnSize).toBe(88);
    expect(PROPERTY_FIELD_STRATEGIES.select.defaultColumnSize).toBe(150);
    expect(PROPERTY_FIELD_STRATEGIES.select.isBoardGroupable).toBe(true);
    expect(PROPERTY_FIELD_STRATEGIES.number.isBoardGroupable).toBe(false);
    expect(PROPERTY_FIELD_STRATEGIES.text.isBoardGroupable).toBe(false);
  });

  it("formats multi_select and scalar values consistently for CSV export", () => {
    const multiField: PropertyFieldDefinition = {
      key: "topics",
      label: "Topics",
      type: "multi_select",
      options: [
        { value: "eng", label: "Engineering" },
        { value: "ux", label: "Design" },
      ],
      showInTable: true,
      showInCard: false,
      requiredByAgent: false,
    };
    const textField: PropertyFieldDefinition = {
      key: "notes",
      label: "Notes",
      type: "text",
      options: [],
      showInTable: true,
      showInCard: false,
      requiredByAgent: false,
    };

    expect(PROPERTY_FIELD_STRATEGIES.multi_select.formatCsvValue(["eng", "unknown"], multiField)).toBe(
      "Engineering, unknown",
    );
    expect(PROPERTY_FIELD_STRATEGIES.text.formatCsvValue("alpha", textField)).toBe("alpha");
    expect(PROPERTY_FIELD_STRATEGIES.number.formatCsvValue(42.5, { ...textField, type: "number" })).toBe(
      "42.5",
    );
  });

  it("centralizes built-in column registries and persistable sort field type guards", () => {
    expect(RESERVED_BUILT_IN_COLS.has("__select__")).toBe(true);
    expect(RESERVED_BUILT_IN_COLS.has("title")).toBe(true);
    expect(RESERVED_BUILT_IN_COLS.has("properties")).toBe(true);

    expect(TOGGLEABLE_BUILTIN_COLS).not.toContain("__select__");
    expect(TOGGLEABLE_BUILTIN_COLS).not.toContain("title");
    expect(TOGGLEABLE_BUILTIN_COLS).toContain("kind");
    expect(TOGGLEABLE_BUILTIN_COLS).toContain("updatedAt");

    expect(PERSISTABLE_SORT_FIELDS.has("updatedAt")).toBe(true);
    expect(isPersistableSortField("updatedAt")).toBe(true);
    expect(isPersistableSortField("createdAt")).toBe(true);
    expect(isPersistableSortField("title")).toBe(true);
    expect(isPersistableSortField("kind")).toBe(true);
    expect(isPersistableSortField("space")).toBe(true);
    expect(isPersistableSortField("__select__")).toBe(false);
    expect(isPersistableSortField("tags")).toBe(false);
  });

  it("parses and sums numeric fields with 2-decimal rounding", () => {
    expect(parseNumericProperty("12.34")).toBe(12.34);
    expect(Number.isNaN(parseNumericProperty(NaN))).toBe(true);
    expect(
      sumNumericField(
        [
          { properties: { score: 1.115 } },
          { properties: { score: "2.225" } },
          { properties: { score: "invalid" } },
        ],
        (doc) => doc.properties?.score,
      ),
    ).toEqual({ sum: 3.34, count: 2 });
  });
});
