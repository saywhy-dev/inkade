import { describe, expect, test } from "bun:test";
import { z } from "zod";
import {
  CORE_ENTITY_TYPES,
  ENTITY_REGISTRY,
  ENTITY_TYPE_MANIFEST_HASH,
  INKADE_TOOL_DEFINITIONS_BY_NAME,
  ID_PREFIXES,
  asAttachmentId,
  asBlobDerivativeId,
  asObjectId,
  blobDerivativeIdSchema,
  createBlobDerivativeId,
  createId,
  createObjectId,
  isPrefixedId,
  objectIdSchema,
  parseId,
} from "../index.ts";
import { PROTOCOL_LITE_MANIFEST_HASH } from "../protocol-lite.ts";
import {
  BLOB_DERIVATIVE_KINDS,
  BLOB_EXTRACTION_ERROR_CODES,
  CUSTOM_ENTITY_TYPE_RE,
  OBJECT_BLOB_ROLES,
  OBJECT_BLOB_SOURCES,
  OBJECT_CAPABILITIES,
  OBJECT_DATA_MAX_UTF8_BYTES,
  OBJECT_DEFAULT_LAYOUTS,
  OBJECT_ENGINE_TRAITS,
  OBJECT_TYPE_ICONS,
  bindObjectBlobInputSchema,
  blobDerivativeRecordSchema,
  blobRecordSchema,
  createObjectInputSchema,
  createObjectTypeInputSchema,
  customEntityTypeSchema,
  isCustomEntityType,
  isOpenEntityType,
  objectBlobRecordSchema,
  objectDataJsonSchema,
  objectRecordSchema,
  objectTypeRecordSchema,
  openEntityTypeSchema,
  propertyFieldsToJsonSchema,
  sanitizeObjectDataJson,
  updateObjectInputSchema,
  updateObjectTypeInputSchema,
  upsertBlobDerivativeInputSchema,
} from "./index.ts";
import { extractReferencedBlobIds } from "./blob-refs.ts";
import { propertyFieldDefinitionSchema, type PropertyFieldDefinition } from "../types/index.ts";

const TS = "2026-12-14T00:00:00.000Z";
const WS = "ws_test";
const SPC = "spc_test";
const OBJ = asObjectId("obj_test_1");
const ATT = asAttachmentId("att_test_1");

function field(
  key: string,
  type: PropertyFieldDefinition["type"],
  overrides: Partial<PropertyFieldDefinition> = {},
): PropertyFieldDefinition {
  return propertyFieldDefinitionSchema.parse({ key, label: key.toUpperCase(), type, ...overrides });
}

describe("@inkade/core V3.2 open-object ID & contract SSOT", () => {
  test("exactly 49 unique ID prefixes: obj + bdv added, no otp surrogate", () => {
    const entries = Object.entries(ID_PREFIXES);
    expect(entries.length).toBe(49);
    expect(new Set(entries.map(([, prefix]) => prefix)).size).toBe(49);
    expect(ID_PREFIXES.object).toBe("obj");
    expect(ID_PREFIXES.blobDerivative).toBe("bdv");
    for (const [key, prefix] of entries) {
      expect(key.startsWith("otp")).toBe(false);
      expect(prefix).not.toBe("otp");
      expect(/^[a-z]{2,6}$/.test(prefix)).toBe(true);
    }
  });

  test("branded object/blob-derivative IDs, schemas and helpers stay canonical", () => {
    const objectId = createObjectId();
    const derivativeId = createBlobDerivativeId();
    expect(isPrefixedId("obj", objectId)).toBe(true);
    expect(isPrefixedId("bdv", derivativeId)).toBe(true);
    expect(parseId("obj", objectId)).toBe(objectId);
    expect(asObjectId(OBJ)).toBe(OBJ);
    expect(asBlobDerivativeId("bdv_1")).toBe(asBlobDerivativeId("bdv_1"));
    expect(objectIdSchema.safeParse(objectId).success).toBe(true);
    expect(objectIdSchema.safeParse(ATT).success).toBe(false);
    expect(blobDerivativeIdSchema.safeParse(derivativeId).success).toBe(true);
    expect(blobDerivativeIdSchema.safeParse(objectId).success).toBe(false);
    expect(createId(ID_PREFIXES.object)).toMatch(/^obj_/);
  });

  test("core entity types, registry and sync manifest hash match V3 static registry", () => {
    expect(CORE_ENTITY_TYPES.values.length).toBe(27);
    expect(Object.keys(ENTITY_REGISTRY).length).toBe(27);
    expect(ENTITY_TYPE_MANIFEST_HASH).toBe(PROTOCOL_LITE_MANIFEST_HASH);
    expect(ENTITY_TYPE_MANIFEST_HASH).toBe(
      "e4ed58923b0918a0531c36ad815d7bfaa7fd373a8d1436e0f56c82bdc50164b4",
    );
  });

  test("open entity type regex, schemas and helpers are strict", () => {
    expect(CUSTOM_ENTITY_TYPE_RE.source).toBe("^custom:[a-z][a-z0-9_]{0,63}$");
    expect(customEntityTypeSchema.safeParse("custom:media_asset").success).toBe(true);
    for (const invalid of ["custom:", "custom:Media", "custom:media-asset", "custom:a".padEnd(80, "x")]) {
      expect(customEntityTypeSchema.safeParse(invalid).success).toBe(false);
      expect(isCustomEntityType(invalid)).toBe(false);
    }
    expect(openEntityTypeSchema.safeParse("document").success).toBe(true);
    expect(openEntityTypeSchema.safeParse("custom:invoice").success).toBe(true);
    expect(openEntityTypeSchema.safeParse("task:extra").success).toBe(false);
    expect(isOpenEntityType("outline_node")).toBe(true);
    expect(isOpenEntityType("custom:media_asset")).toBe(true);
    expect(isOpenEntityType("unknown")).toBe(false);
    expect(OBJECT_ENGINE_TRAITS.values).toEqual(["ProseBody", "TreeBody", "WorkItem"]);
    expect(OBJECT_DEFAULT_LAYOUTS.values).toEqual(["table", "cards", "board"]);
    expect(OBJECT_CAPABILITIES.values).toContain("ProseBody");
  });

  test("object type schemas default Agent writes closed and never expose fieldsJson", () => {
    const created = createObjectTypeInputSchema.parse({
      typeId: "custom:media_asset",
      name: "Media Asset",
      pluralName: "Media Assets",
    });
    expect(created.allowAgentWrite).toBe(false);
    expect(created.defaultLayout).toBeUndefined();
    expect(createObjectTypeInputSchema.safeParse({
      typeId: "custom:Bad",
      name: "Bad",
      pluralName: "Bads",
    }).success).toBe(false);
    expect(createObjectTypeInputSchema.safeParse({
      typeId: "custom:media_asset",
      name: "Media Asset",
      pluralName: "Media Assets",
      icon: "not-a-token",
    }).success).toBe(false);
    expect(createObjectTypeInputSchema.safeParse({
      typeId: "custom:media_asset",
      name: "Media Asset",
      pluralName: "Media Assets",
      fieldsJson: "{}",
    }).success).toBe(false);
    expect(OBJECT_TYPE_ICONS).toContain("image");

    const record = objectTypeRecordSchema.parse({
      workspaceId: WS,
      typeId: "custom:media_asset",
      name: "Media Asset",
      pluralName: "Media Assets",
      icon: "image",
      description: "",
      capabilities: ["ProseBody", "customProperties"],
      defaultLayout: "cards",
      builtIn: false,
      allowAgentWrite: true,
      version: 1,
      createdAt: TS,
      updatedAt: TS,
      deletedAt: null,
    });
    expect(record.typeId).toBe("custom:media_asset");
    expect(record.allowAgentWrite).toBe(true);
    expect("fieldsJson" in record).toBe(false);
    expect(updateObjectTypeInputSchema.safeParse({ allowAgentWrite: true, bad: 1 }).success).toBe(false);
  });

  test("sanitizeObjectDataJson strips pollution keys and enforces depth/byte bounds", () => {
    const polluted = JSON.parse(
      '{"__proto__":{"polluted":true},"ok":1,"nested":{"constructor":{"x":1},"prototype":2,"keep":3}}',
    ) as Record<string, unknown>;
    const sanitized = sanitizeObjectDataJson(polluted);
    expect(sanitized).toEqual({ ok: 1, nested: { keep: 3 } });
    expect(Object.hasOwn(sanitized, "__proto__")).toBe(false);
    expect(Object.hasOwn(sanitized.nested as object, "constructor")).toBe(false);

    const atLimit = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    expect(sanitizeObjectDataJson(atLimit)).toEqual(atLimit);
    expect(() => sanitizeObjectDataJson({ a: { b: { c: { d: { e: { f: { g: { h: 1 } } } } } } } })).toThrow();
    expect(() => sanitizeObjectDataJson({ big: "a".repeat(OBJECT_DATA_MAX_UTF8_BYTES) })).toThrow();
    const cyclic: Record<string, unknown> = {};
    cyclic.self = cyclic;
    expect(() => sanitizeObjectDataJson(cyclic)).toThrow();
    expect(objectDataJsonSchema.safeParse(polluted).success).toBe(true);
  });

  test("object create/update/query and object records accept open types", () => {
    const created = createObjectInputSchema.parse({
      typeId: "custom:media_asset",
      title: "Poster",
      coverBlobId: ATT,
      data: { __proto__: 1, tags: ["poster"] },
    });
    expect(created.typeId).toBe("custom:media_asset");
    expect(created.data).toEqual({ tags: ["poster"] });
    expect(createObjectInputSchema.safeParse({ typeId: "bogus", title: "x" }).success).toBe(false);
    expect(updateObjectInputSchema.safeParse({ expectedVersion: 2, coverBlobId: null }).success).toBe(true);

    const record = objectRecordSchema.parse({
      id: OBJ,
      typeId: "custom:media_asset",
      workspaceId: WS,
      spaceId: SPC,
      parentId: null,
      title: "Poster",
      summary: "",
      icon: "image",
      coverBlobId: ATT,
      trustTier: "owner_authored",
      visibility: "user",
      data: { width: 1280 },
      ownerAttestedAt: null,
      ownerAttestedBy: null,
      ownerAttestedHash: null,
      version: 1,
      syncSeq: 0,
      trashedAt: null,
      deletedAt: null,
      createdAt: TS,
      updatedAt: TS,
    });
    expect(record.id).toBe(OBJ);
    expect(record.visibility).toBe("user");
    expect(objectRecordSchema.safeParse({ ...record, visibility: "system" }).success).toBe(false);
  });

  test("blob, derivative and object_blob contracts use closed vocabularies", () => {
    expect(BLOB_DERIVATIVE_KINDS.values).toEqual(["extracted_text", "metadata", "pdf_pages", "transcript"]);
    expect(BLOB_EXTRACTION_ERROR_CODES.values).toEqual([
      "EXTRACTION_TIMEOUT",
      "EXTRACTION_LIMIT_EXCEEDED",
      "EXTRACTION_UNSUPPORTED",
      "EXTRACTION_FAILED",
    ]);
    expect(OBJECT_BLOB_ROLES.values).toEqual([
      "primary", "inline", "cover", "source", "attachment", "source_pdf", "companion",
    ]);
    expect(OBJECT_BLOB_SOURCES.values).toEqual(["explicit", "inline_ref"]);

    const blob = blobRecordSchema.parse({
      id: ATT,
      workspaceId: WS,
      mimeType: "image/png",
      byteSize: 10,
      sha256: "a".repeat(64),
      storageKey: `${WS}/sha256/aa/${"a".repeat(64)}`,
      filename: "poster.png",
      lifecycle: "live",
      uploadedByActorKey: null,
      draftLeaseExpiresAt: null,
      createdAt: TS,
      updatedAt: TS,
      deletedAt: null,
    });
    expect(blob.lifecycle).toBe("live");
    expect(blobRecordSchema.safeParse({ ...blob, lifecycle: "deleted" }).success).toBe(false);

    const derivative = upsertBlobDerivativeInputSchema.parse({
      blobId: ATT,
      kind: "extracted_text",
      payloadJson: "hello",
      errorCode: null,
    });
    expect(derivative.byteSize).toBe(0);
    expect(upsertBlobDerivativeInputSchema.safeParse({
      blobId: ATT,
      kind: "thumbnail",
    }).success).toBe(false);
    expect(upsertBlobDerivativeInputSchema.safeParse({
      blobId: ATT,
      kind: "metadata",
      errorCode: "EXTRACTION_MAYBE",
    }).success).toBe(false);
    expect(blobDerivativeRecordSchema.safeParse({
      id: "bdv_1", blobId: ATT, workspaceId: WS, kind: "metadata", payloadJson: null,
      byteSize: 0, errorCode: "EXTRACTION_UNSUPPORTED", createdAt: TS, updatedAt: TS,
    }).success).toBe(true);

    const binding = bindObjectBlobInputSchema.parse({
      objectType: "custom:media_asset",
      objectId: OBJ,
      blobId: ATT,
      role: "primary",
      source: "inline_ref",
      sourceRefId: "cmt_1",
    });
    expect(binding.source).toBe("inline_ref");
    expect(objectBlobRecordSchema.safeParse({
      id: "eat_1", workspaceId: WS, spaceId: SPC, objectType: "custom:media_asset",
      objectId: OBJ, blobId: ATT, role: "primary", source: "inline_ref", sourceRefId: "cmt_1",
      createdAt: TS, deletedAt: null,
    }).success).toBe(true);
  });

  test("propertyFieldsToJsonSchema is deterministic and covers all implemented field types", () => {
    const fields = [
      field("z_text", "text"),
      field("a_number", "number", { numberFormat: "currency", numberUnit: "USD" }),
      field("select", "select", { options: [{ value: "b", label: "B" }, { value: "a", label: "A" }] }),
      field("multi", "multi_select", { options: [{ value: "x", label: "X" }] }),
      field("date", "date"),
      field("flag", "checkbox", { requiredByAgent: true }),
      field("url", "url"),
      field("relation", "relation_doc"),
    ];
    const forward = propertyFieldsToJsonSchema(fields);
    const reversed = propertyFieldsToJsonSchema([...fields].reverse());
    expect(forward).toEqual(reversed);
    expect(JSON.stringify(forward)).toBe(JSON.stringify(reversed));
    expect(forward.type).toBe("object");
    expect(forward.additionalProperties).toBe(false);
    expect(Object.keys(forward.properties as object)).toEqual([
      "a_number", "date", "flag", "multi", "relation", "select", "url", "z_text",
    ]);
    expect(forward.required).toEqual(["flag"]);
    const props = forward.properties as Record<string, Record<string, unknown>>;
    expect(props.a_number!.type).toBe("number");
    expect(props.a_number!.description).toContain("USD");
    expect(props.date!.type).toBe("string");
    expect(props.flag!.type).toBe("boolean");
    expect((props.select!.enum as string[])).toEqual(["a", "b"]);
    expect(props.multi!.type).toBe("array");
    expect(props.multi!.uniqueItems).toBe(true);
    expect((props.multi!.items as Record<string, unknown>).enum).toEqual(["x"]);
    expect(props.url!.pattern).toContain("attachments");
    expect(props.relation!.pattern).toContain("doc_");

    const defaulted = propertyFieldsToJsonSchema([
      field("prefilled", "text", { defaultValue: "origin" }),
      field("bare", "text"),
      field("empty_select", "select", { options: [] }),
      field("empty_multi", "multi_select", { options: [] }),
    ]);
    const defaults = defaulted.properties as Record<string, Record<string, unknown>>;
    expect(defaults.prefilled!.default).toBe("origin");
    expect(defaults.bare).not.toHaveProperty("default");
    expect(defaults.empty_select).not.toHaveProperty("enum");
    expect(defaults.empty_multi!.items).not.toHaveProperty("enum");
  });

  test("extractReferencedBlobIds uses fast path, deduplicates and rejects forged prefixes", () => {
    expect(extractReferencedBlobIds("no references") ).toEqual([]);
    expect(extractReferencedBlobIds("ATT_uppercase")).toEqual([]);
    expect(extractReferencedBlobIds(`attachment:${ATT} plain ${ATT} and /api/v1/attachments/${ATT}/download`))
      .toEqual([ATT]);
    const second = asAttachmentId("att_second");
    expect(extractReferencedBlobIds(
      `![a](/api/v1/attachments/${ATT}/download) ![b](https://example.com/api/v1/attachments/${second}/download?q=1) attachment:${ATT}`,
    )).toEqual([ATT, second]);
    expect(extractReferencedBlobIds(`x${ATT} _${second} bdv_${ATT} att_ att_*`)).toEqual([]);
    expect(extractReferencedBlobIds(`att_${"x".repeat(130)}`)).toEqual([]);
    expect(extractReferencedBlobIds(`(${ATT}), [${second}]`)).toEqual([ATT, second]);
  });

  test("MCP open-object tools stay within bloat bounds and widened input types", () => {
    const typeTool = INKADE_TOOL_DEFINITIONS_BY_NAME.manage_object_type;
    const objectTool = INKADE_TOOL_DEFINITIONS_BY_NAME.manage_object;
    for (const tool of [typeTool, objectTool]) {
      const optional = Object.values(tool.inputShape).filter((schema) => (schema as z.ZodType).isOptional()).length;
      expect(optional).toBeLessThanOrEqual(12);
      expect(JSON.stringify(z.toJSONSchema(tool.inputSchema)).length).toBeLessThanOrEqual(4000);
    }
    expect(typeTool.requiredEntityTypes).toContain("object_type");
    expect(INKADE_TOOL_DEFINITIONS_BY_NAME.discover_schema.inputShape.entityType.safeParse("custom:media_asset").success).toBe(true);
    expect(INKADE_TOOL_DEFINITIONS_BY_NAME.query_entities.inputShape.entityTypes.safeParse(["custom:media_asset"]).success).toBe(true);
    expect(INKADE_TOOL_DEFINITIONS_BY_NAME.manage_entity_link.inputShape.srcType.safeParse("custom:media_asset").success).toBe(true);
    expect(INKADE_TOOL_DEFINITIONS_BY_NAME.manage_comment.inputShape.targetType.safeParse("custom:media_asset").success).toBe(true);
  });
});
