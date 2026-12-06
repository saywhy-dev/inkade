import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { type PropertyFieldDefinition } from "@inkade/core";
import { initInkadeI18n, t } from "@inkade/i18n";
import {
  createEmptyFieldDraft,
  parseOptionsLines,
  sanitizeFieldKey,
  serializeOptionsLines,
  toDraft,
  toFieldDefinition,
  trySanitizeFieldKey,
  validateSpaceSchemaDrafts,
} from "./schema-draft-utils.ts";

beforeAll(() => {
  initInkadeI18n("en-US");
});

afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("schema-draft-utils", () => {
  test("sanitizes keys consistently and generates fallback keys when input has no alphanumerics", () => {
    expect(trySanitizeFieldKey("  Project Status!!  ")).toBe("Project_Status_");
    expect(trySanitizeFieldKey("123_rating")).toBe("_rating");
    expect(trySanitizeFieldKey("---")).toBe("");
    expect(sanitizeFieldKey("---", 2)).toBe("field_3");
  });

  test("round-trips select options lines with pipe separators and deduplicates values", () => {
    const parsed = parseOptionsLines("open|Open|emerald\nopen|Duplicate\ndone|Completed");
    expect(parsed).toHaveLength(2);
    expect(parsed[0]).toEqual({ value: "open", label: "Open", color: "emerald" });
    expect(parsed[1]?.value).toBe("done");
    expect(parsed[1]?.label).toBe("Completed");

    const serialized = serializeOptionsLines(parsed);
    expect(serialized).toContain("open|Open|emerald");
    expect(serialized).toContain("done|Completed|");
  });

  test("round-trips PropertyFieldDefinition <-> EditableFieldDraft cleanly", () => {
    const field: PropertyFieldDefinition = {
      key: "budget",
      label: "Budget",
      type: "number",
      options: [],
      numberFormat: "currency",
      numberUnit: "USD",
      showInTable: true,
      showInCard: false,
      requiredByAgent: true,
    };

    const draft = toDraft(field, 0);
    expect(draft.numberFormat).toBe("currency");
    expect(draft.numberUnit).toBe("USD");

    const normalized = toFieldDefinition(draft, 0);
    expect(normalized).toEqual(field);
  });

  test("validates required labels, valid sanitized keys, and duplicate keys", () => {
    const emptyLabel = { ...createEmptyFieldDraft(0), key: "a", label: "  " };
    const invalidKey = { ...createEmptyFieldDraft(1), key: "***", label: "Priority" };
    const dupA = { ...createEmptyFieldDraft(2), key: "status", label: "Status A" };
    const dupB = { ...createEmptyFieldDraft(3), key: "status", label: "Status B" };

    const errors = validateSpaceSchemaDrafts([emptyLabel, invalidKey, dupA, dupB], t);
    expect(errors[emptyLabel.localId]).toBe(t("schema.validationLabelRequired"));
    expect(errors[invalidKey.localId]).toBe(t("schema.validationKeyRequired"));
    expect(errors[dupA.localId]).toBeUndefined();
    expect(errors[dupB.localId]).toBe(t("schema.validationKeyDuplicate", { key: "status" }));
  });
});
