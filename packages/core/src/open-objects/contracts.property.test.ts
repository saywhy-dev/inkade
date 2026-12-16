import { describe, expect, test } from "bun:test";
import fc from "fast-check";
import {
  CUSTOM_ENTITY_TYPE_RE,
  customEntityTypeSchema,
  isCustomEntityType,
  openEntityTypeSchema,
  propertyFieldsToJsonSchema,
  sanitizeObjectDataJson,
} from "./index.ts";
import { asAttachmentId, type AttachmentId } from "../ids.ts";
import { extractReferencedBlobIds } from "./blob-refs.ts";
import { propertyFieldDefinitionSchema, type PropertyFieldDefinition } from "../types/index.ts";

const FC_OPTIONS = { seed: 20261214, numRuns: 100 } as const;
const arbSlug = fc.stringMatching(/^[a-z][a-z0-9_]{0,20}$/);
const arbCustomType = arbSlug.map((slug) => `custom:${slug}` as const);
const arbInvalidCustomType = fc.constantFrom(
  "custom:",
  "custom:Media",
  "custom:media-asset",
  "custom:media asset",
  "custom:0bad",
  `custom:${"a".repeat(65)}`,
);

type JsonValue = string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };

const arbJsonLeaf: fc.Arbitrary<JsonValue> = fc.oneof(
  fc.string({ maxLength: 12 }),
  fc.integer({ min: -1000, max: 1000 }),
  fc.boolean(),
  fc.constant(null),
);
const arbJsonValue: fc.Arbitrary<JsonValue> = fc.oneof(
  arbJsonLeaf,
  fc.array(arbJsonLeaf, { maxLength: 3 }),
  fc.dictionary(
    fc.constantFrom("a", "b", "__proto__", "constructor", "prototype"),
    arbJsonLeaf,
    { maxKeys: 3 },
  ),
);

function assertNoForbiddenKeys(value: unknown): void {
  if (Array.isArray(value)) {
    for (const item of value) assertNoForbiddenKeys(item);
    return;
  }
  if (typeof value !== "object" || value === null) return;
  for (const key of Object.keys(value)) {
    expect(["__proto__", "constructor", "prototype"]).not.toContain(key);
    assertNoForbiddenKeys((value as Record<string, unknown>)[key]);
  }
}

describe("V3.2 open-object contract properties (fast-check)", () => {
  test("every generated custom:<slug> is accepted and every invalid form is rejected", () => {
    fc.assert(
      fc.property(arbCustomType, (typeId) => {
        expect(CUSTOM_ENTITY_TYPE_RE.test(typeId)).toBe(true);
        expect(isCustomEntityType(typeId)).toBe(true);
        expect(customEntityTypeSchema.safeParse(typeId).success).toBe(true);
        expect(openEntityTypeSchema.safeParse(typeId).success).toBe(true);
      }),
      FC_OPTIONS,
    );
    fc.assert(
      fc.property(arbInvalidCustomType, (typeId) => {
        expect(CUSTOM_ENTITY_TYPE_RE.test(typeId)).toBe(false);
        expect(isCustomEntityType(typeId)).toBe(false);
        expect(customEntityTypeSchema.safeParse(typeId).success).toBe(false);
      }),
      FC_OPTIONS,
    );
  });

  test("sanitizeObjectDataJson always strips pollution keys and is idempotent", () => {
    fc.assert(
      fc.property(arbJsonValue, (value) => {
        const raw = { payload: value };
        const sanitized = sanitizeObjectDataJson(raw);
        assertNoForbiddenKeys(sanitized);
        expect(sanitizeObjectDataJson(sanitized)).toEqual(sanitized);
      }),
      FC_OPTIONS,
    );
  });

  test("propertyFieldsToJsonSchema is permutation-invariant and keeps required keys sorted", () => {
    const field = (key: string, required: boolean): PropertyFieldDefinition =>
      propertyFieldDefinitionSchema.parse({
        key,
        label: key.toUpperCase(),
        type: "text",
        requiredByAgent: required,
      });
    fc.assert(
      fc.property(
        fc.array(fc.tuple(arbSlug, fc.boolean()), { minLength: 1, maxLength: 10 }),
        (entries) => {
          const fields = entries.map(([key, required]) => field(key, required));
          const expected = propertyFieldsToJsonSchema(fields);
          const shuffled = [...fields].reverse();
          expect(propertyFieldsToJsonSchema(shuffled)).toEqual(expected);
          expect(JSON.stringify(propertyFieldsToJsonSchema(shuffled))).toBe(JSON.stringify(expected));
          const required = expected.required as string[];
          expect(required).toEqual([...required].sort((a, b) => a.localeCompare(b)));
          expect(new Set(required)).toEqual(new Set(fields.filter((f) => f.requiredByAgent).map((f) => f.key)));
        },
      ),
      FC_OPTIONS,
    );
  });

  test("extractReferencedBlobIds extracts exactly the legal IDs from arbitrary wrapper layouts", () => {
    const arbId = fc.stringMatching(/^att_[A-Za-z0-9_-]{1,12}$/);
    fc.assert(
      fc.property(fc.array(arbId, { minLength: 1, maxLength: 8 }), fc.boolean(), (ids, includeForged) => {
        const wrappers = [
          (id: string) => id,
          (id: string) => `attachment:${id}`,
          (id: string) => `![x](/api/v1/attachments/${id}/download)`,
          (id: string) => `[x](https://example.com/api/v1/attachments/${id}/download?q=1)`,
        ];
        const expected: AttachmentId[] = [...new Set(ids)].map((id) => asAttachmentId(id));
        const text = ids
          .map((id, idx) => ` ${wrappers[idx % wrappers.length]!(id)} `)
          .join("")
          + (includeForged ? " xatt_forged _att_forged bdv_att_forged att_" : "");
        expect(extractReferencedBlobIds(text)).toEqual(expected);
      }),
      FC_OPTIONS,
    );
  });
});
