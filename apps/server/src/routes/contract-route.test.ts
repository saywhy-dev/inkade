import { describe, expect, test } from "bun:test";
import { Hono, type Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { z } from "zod";
import {
  asDocumentId,
  asSpaceId,
  documentIdSchema,
  entityTypeSchema,
  isInkadeError,
  openEntityTypeSchema,
  spaceIdParamSchema,
  spaceIdSchema,
  type DocumentId,
  type OpenEntityType,
  type SpaceId,
} from "@inkade/core";
import {
  ATTEST_DOCUMENT_ENDPOINT,
  ATTACH_ENTITY_TAG_ENDPOINT,
  DELETE_DOCUMENT_ENDPOINT,
  EXPORT_DOCUMENT_ENDPOINT,
  GET_DOCUMENT_ENDPOINT,
  HANDOFF_DOCUMENT_ENDPOINT,
  IMPORT_DOCX_ENDPOINT,
  LIST_DOCUMENT_REVISIONS_ENDPOINT,
  LIST_DOCUMENTS_ENDPOINT,
  LIST_OBJECTS_ENDPOINT,
  QUERY_ENTITIES_ENDPOINT,
  REPLACE_ENTITY_TAGS_ENDPOINT,
  RESTORE_DOCUMENT_REVISION_ENDPOINT,
  UPDATE_TAG_ENDPOINT,
  defineEndpointDescriptor,
} from "@inkade/core/contracts";
import {
  attestDocumentBodySchema,
  documentIdParamSchema,
  documentRevisionRestoreParamSchema,
  exportDocumentQuerySchema,
  httpQueryBooleanSchema,
  httpQueryCsvTagsSchema,
  importDocxJsonBodySchema,
  listDocumentsQuerySchema,
  listObjectsRouteQuerySchema,
  queryEntitiesBodySchema,
  replaceEntityTagsBodySchema,
  restoreRevisionBodySchema,
  tagRouteParamSchema,
} from "@inkade/core/validators";
import {
  contractJson,
  parseContractJsonValue,
  parseContractOptionalJson,
  v1Subpath,
  validateContractJson,
  validateContractParam,
  validateContractQuery,
  type ContractJsonSchema,
  type ContractParamSchema,
  type ContractQuerySchema,
  type DeepMutableArrays,
  type ExactKeys,
} from "./contract-route.ts";

type Equal<A, B> =
  (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;
type Expect<T extends true> = T;

describe("contract-route server helpers", () => {
  const sampleEndpoint = defineEndpointDescriptor<
    "POST",
    "/api/v1/items/:id",
    { readonly id: string },
    { readonly dryRun?: boolean | undefined },
    { readonly title: string },
    { readonly id: string; readonly title: string; readonly dryRun: boolean },
    readonly [200, 201]
  >({
    method: "POST",
    path: "/api/v1/items/:id",
    statuses: [200, 201] as const,
  });

  test("v1Subpath strips /api/v1 prefix and rejects non-v1 paths", () => {
    expect(v1Subpath(sampleEndpoint)).toBe("/items/:id");
    const rootV1 = defineEndpointDescriptor<"GET", "/api/v1", Record<never, never>, Record<never, never>, undefined, { readonly ok: true }, readonly [200]>({
      method: "GET",
      path: "/api/v1",
      statuses: [200] as const,
    });
    expect(v1Subpath(rootV1)).toBe("/");

    const badEndpoint = defineEndpointDescriptor<"GET", "/internal/shutdown", Record<never, never>, Record<never, never>, undefined, { readonly ok: true }, readonly [200]>({
      method: "GET",
      path: "/internal/shutdown",
      statuses: [200] as const,
    });
    expect(() => v1Subpath(badEndpoint)).toThrow('Expected /api/v1 prefix on endpoint path "/internal/shutdown"');
  });

  test("validateContract* and contractJson enforce schemas, preserve headers, and support conditional 200/201", async () => {
    const app = new Hono();
    app.post(
      v1Subpath(sampleEndpoint),
      validateContractParam(sampleEndpoint, z.object({ id: z.string().min(1) })),
      validateContractQuery(sampleEndpoint, z.object({ dryRun: httpQueryBooleanSchema.optional() })),
      validateContractJson(sampleEndpoint, z.object({ title: z.string().min(1) })),
      (c) => {
        const { id } = c.req.valid("param");
        const { dryRun } = c.req.valid("query");
        const { title } = c.req.valid("json");
        c.header("X-Inkade-Contract", "ok");
        const isDryRun = dryRun === true;
        return contractJson(
          c,
          sampleEndpoint,
          { id, title, dryRun: isDryRun },
          isDryRun ? 200 : 201,
        );
      },
    );

    const created = await app.request("/items/itm_1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hello" }),
    });
    expect(created.status).toBe(201);
    expect(created.headers.get("x-inkade-contract")).toBe("ok");
    expect(await created.json()).toEqual({ id: "itm_1", title: "Hello", dryRun: false });

    const dry = await app.request("/items/itm_1?dryRun=true", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hello" }),
    });
    expect(dry.status).toBe(200);
    expect(await dry.json()).toEqual({ id: "itm_1", title: "Hello", dryRun: true });
  });

  test("contractJson defaults to 200 without an explicit status and preserves response headers", async () => {
    const app = new Hono();
    app.get("/default-status", (c) => {
      c.header("X-Inkade-Contract", "default-status");
      return contractJson(c, sampleEndpoint, { id: "itm_1", title: "Hello", dryRun: false });
    });

    const res = await app.request("/default-status");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-inkade-contract")).toBe("default-status");
    expect(await res.json()).toEqual({ id: "itm_1", title: "Hello", dryRun: false });
  });

  test("validateContract* rejects invalid param/query/json targets and enforces maxBytes", async () => {
    const app = new Hono();
    app.onError((err, c) => {
      if (isInkadeError(err)) {
        return c.json(
          {
            error: {
              code: err.code,
              message: err.message,
              ...(err.details ? { details: err.details } : {}),
            },
          },
          err.httpStatus as ContentfulStatusCode,
        );
      }
      return c.json({ error: { code: "INTERNAL_ERROR", message: String(err) } }, 500);
    });
    app.post(
      "/items/:id",
      validateContractParam(sampleEndpoint, z.object({ id: z.string().regex(/^itm_/) })),
      validateContractQuery(sampleEndpoint, z.object({ dryRun: httpQueryBooleanSchema.optional() })),
      validateContractJson(sampleEndpoint, z.object({ title: z.string().min(1) }), { maxBytes: 64 }),
      (c) => {
        const { id } = c.req.valid("param");
        const { title } = c.req.valid("json");
        return contractJson(c, sampleEndpoint, { id, title, dryRun: false });
      },
    );

    const invalidParam = await app.request("/items/bad", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hello" }),
    });
    expect(invalidParam.status).toBe(400);
    const invalidParamBody = (await invalidParam.json()) as {
      error: { code: string; details?: { target?: string; issues?: unknown[] } };
    };
    expect(invalidParamBody.error.code).toBe("VALIDATION_ERROR");
    expect(invalidParamBody.error.details?.target).toBe("param");

    const invalidQuery = await app.request("/items/itm_1?dryRun=maybe", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hello" }),
    });
    expect(invalidQuery.status).toBe(400);
    const invalidQueryBody = (await invalidQuery.json()) as {
      error: { code: string; details?: { target?: string; issues?: unknown[] } };
    };
    expect(invalidQueryBody.error.code).toBe("VALIDATION_ERROR");
    expect(invalidQueryBody.error.details?.target).toBe("query");

    const invalidJson = await app.request("/items/itm_1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "" }),
    });
    expect(invalidJson.status).toBe(400);
    const invalidJsonBody = (await invalidJson.json()) as {
      error: { code: string; details?: { target?: string; issues?: unknown[] } };
    };
    expect(invalidJsonBody.error.code).toBe("VALIDATION_ERROR");
    expect(invalidJsonBody.error.details?.target).toBe("json");

    const oversizeBody = await app.request("/items/itm_1", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "This payload is deliberately longer than sixty-four bytes" }),
    });
    expect(oversizeBody.status).toBe(413);
    const oversizeJson = (await oversizeBody.json()) as {
      error: { code: string; message: string; details?: { maxBytes?: number } };
    };
    expect(oversizeJson.error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(oversizeJson.error.message).toContain("exceeds maximum 64 bytes");
    expect(oversizeJson.error.details?.maxBytes).toBe(64);

    const valid = await app.request("/items/itm_1?dryRun=true", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ title: "Hello" }),
    });
    expect(valid.status).toBe(200);
    expect(await valid.json()).toEqual({ id: "itm_1", title: "Hello", dryRun: false });
  });

  test("2-arg validateContractParam/Query/Json bind schemas to descriptors and preserve c.req.valid types", async () => {
    const boundEndpoint = defineEndpointDescriptor<
      "POST",
      "/api/v1/items/:id",
      { readonly id: DocumentId },
      {
        readonly dryRun?: boolean | undefined;
        readonly limit?: number | undefined;
        readonly tags?: readonly string[] | null | undefined;
      },
      {
        readonly title: string;
        readonly tags: readonly string[];
        readonly entityType: OpenEntityType;
      },
      {
        readonly id: DocumentId;
        readonly dryRun: boolean;
        readonly limit: number;
        readonly tags: readonly string[];
        readonly title: string;
        readonly bodyTags: readonly string[];
        readonly entityType: OpenEntityType;
      },
      readonly [201]
    >({
      method: "POST",
      path: "/api/v1/items/:id",
      statuses: [201] as const,
    });

    const app = new Hono();
    app.post(
      v1Subpath(boundEndpoint),
      validateContractParam(boundEndpoint, documentIdParamSchema),
      validateContractQuery(
        boundEndpoint,
        z.object({
          dryRun: httpQueryBooleanSchema.default(false),
          limit: z.coerce.number().int().min(1).max(100).default(20),
          tags: httpQueryCsvTagsSchema.optional(),
        }),
      ),
      validateContractJson(
        boundEndpoint,
        z.object({
          title: z.string().trim().min(1),
          tags: z.array(z.string().min(1)),
          entityType: openEntityTypeSchema,
        }),
      ),
      (c) => {
        const param = c.req.valid("param");
        const query = c.req.valid("query");
        const body = c.req.valid("json");
        type _ParamType = Expect<Equal<typeof param, { id: DocumentId }>>;
        type _QueryType = Expect<
          Equal<
            typeof query,
            { dryRun: boolean; limit: number; tags?: string[] | undefined }
          >
        >;
        type _BodyType = Expect<
          Equal<typeof body, { title: string; tags: string[]; entityType: OpenEntityType }>
        >;
        return contractJson(
          c,
          boundEndpoint,
          {
            id: param.id,
            dryRun: query.dryRun,
            limit: query.limit,
            tags: query.tags ?? [],
            title: body.title,
            bodyTags: body.tags,
            entityType: body.entityType,
          },
          201,
        );
      },
    );

    const res = await app.request("/items/doc_123?dryRun=true&tags=alpha,beta", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        title: "Bound item",
        tags: ["one", "two"],
        entityType: "custom:widget",
      }),
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({
      id: "doc_123",
      dryRun: true,
      limit: 20,
      tags: ["alpha", "beta"],
      title: "Bound item",
      bodyTags: ["one", "two"],
      entityType: "custom:widget",
    });
  });

  test("parseContractOptionalJson handles empty bodies, validates schemas, and enforces streaming maxBytes", async () => {
    const app = new Hono();
    app.onError((err, c) => {
      if (isInkadeError(err)) {
        return c.json(
          { error: { code: err.code, message: err.message, details: err.details } },
          err.httpStatus as ContentfulStatusCode,
        );
      }
      return c.json({ error: { code: "INTERNAL_ERROR", message: String(err) } }, 500);
    });

    app.post("/optional", async (c) => {
      const parsed = await parseContractOptionalJson(
        c,
        RESTORE_DOCUMENT_REVISION_ENDPOINT,
        restoreRevisionBodySchema,
        { maxBytes: 64, message: "Invalid restore revision payload" },
      );
      type _ParsedType = Expect<
        Equal<typeof parsed, { expectedVersion?: number | undefined }>
      >;
      return c.json(parsed);
    });

    const emptyRes = await app.request("/optional", { method: "POST" });
    expect(emptyRes.status).toBe(200);
    expect(await emptyRes.json()).toEqual({});

    const validRes = await app.request("/optional", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: 4 }),
    });
    expect(validRes.status).toBe(200);
    expect(await validRes.json()).toEqual({ expectedVersion: 4 });

    const invalidRes = await app.request("/optional", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: 0 }),
    });
    expect(invalidRes.status).toBe(400);
    const invalidJson = (await invalidRes.json()) as {
      error: { code: string; message: string; details?: { target?: string; issues?: unknown[] } };
    };
    expect(invalidJson.error.code).toBe("VALIDATION_ERROR");
    expect(invalidJson.error.message).toBe("Invalid restore revision payload");
    expect(invalidJson.error.details?.target).toBe("json");
    expect(invalidJson.error.details?.issues?.length).toBeGreaterThan(0);

    const malformedRes = await app.request("/optional", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{bad-json",
    });
    expect(malformedRes.status).toBe(400);

    const oversizeRes = await app.request("/optional", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ expectedVersion: 1, pad: "x".repeat(80) }),
    });
    expect(oversizeRes.status).toBe(413);
    const oversizeJson = (await oversizeRes.json()) as {
      error: { code: string; message: string };
    };
    expect(oversizeJson.error.code).toBe("PAYLOAD_TOO_LARGE");
    expect(oversizeJson.error.message).toContain("exceeds maximum 64 bytes");
  });

  test("parseContractJsonValue validates raw JSON payloads and rejects invalid fields with InkadeError", () => {
    const valid = parseContractJsonValue(
      IMPORT_DOCX_ENDPOINT,
      importDocxJsonBodySchema,
      {
        filename: "  notes.docx ",
        spaceId: "spc_inbox",
        title: "Imported Note",
        tags: ["alpha"],
        conflictPolicy: "rename",
        contentBase64: "AQID",
      },
      "Invalid DOCX import payload",
    );
    expect(valid).toEqual({
      filename: "notes.docx",
      spaceId: asSpaceId("spc_inbox"),
      title: "Imported Note",
      tags: ["alpha"],
      conflictPolicy: "rename",
      contentBase64: "AQID",
    });

    expect(() =>
      parseContractJsonValue(
        IMPORT_DOCX_ENDPOINT,
        importDocxJsonBodySchema,
        { spaceId: "not_a_space_id", contentBase64: "AQID" },
        "Invalid DOCX import payload",
      ),
    ).toThrow("Invalid DOCX import payload");

    try {
      parseContractJsonValue(
        IMPORT_DOCX_ENDPOINT,
        importDocxJsonBodySchema,
        { contentBase64: "" },
        "Invalid DOCX import payload",
      );
    } catch (err) {
      expect(isInkadeError(err)).toBe(true);
      if (isInkadeError(err)) {
        expect(err.code).toBe("VALIDATION_ERROR");
        expect(err.details?.target).toBe("json");
      }
    }
  });

  test("compile-time contract type utilities and negative @ts-expect-error drift proofs hold", () => {
    // 1. Type utility unit assertions (DeepMutableArrays & ExactKeys)
    type _DM1 = Expect<
      Equal<
        DeepMutableArrays<{
          readonly id: DocumentId;
          readonly tags: readonly string[];
          readonly nested: readonly (readonly number[])[];
          readonly tuple: readonly [SpaceId, readonly string[]];
          readonly meta: Record<string, unknown>;
          readonly fn: (x: string) => number;
          readonly kind: OpenEntityType | null | undefined;
        }>,
        {
          readonly id: DocumentId;
          readonly tags: string[];
          readonly nested: number[][];
          readonly tuple: [SpaceId, string[]];
          readonly meta: Record<string, unknown>;
          readonly fn: (x: string) => number;
          readonly kind: OpenEntityType | null | undefined;
        }
      >
    >;
    type _EK1 = Expect<Equal<ExactKeys<{ readonly a: 1; readonly b?: 2 }, { a: string; b?: number }>, true>>;
    type _EK2 = Expect<Equal<ExactKeys<{ readonly a: 1 }, { a: 1; b?: 2 }>, false>>;
    type _EK3 = Expect<Equal<ExactKeys<{ readonly a: 1; readonly b: 2 }, { a: 1 }>, false>>;

    // 2. Positive contract bindings across tricky edge cases
    type _P1 = Expect<Equal<ContractParamSchema<typeof GET_DOCUMENT_ENDPOINT, typeof documentIdParamSchema>, z.ZodType>>;
    type _P2 = Expect<Equal<ContractParamSchema<typeof HANDOFF_DOCUMENT_ENDPOINT, typeof documentIdParamSchema>, z.ZodType>>;
    type _P3 = Expect<Equal<ContractParamSchema<typeof RESTORE_DOCUMENT_REVISION_ENDPOINT, typeof documentRevisionRestoreParamSchema>, z.ZodType>>;
    type _P4 = Expect<Equal<ContractParamSchema<typeof UPDATE_TAG_ENDPOINT, typeof tagRouteParamSchema>, z.ZodType>>;
    type _Q1 = Expect<Equal<ContractQuerySchema<typeof LIST_OBJECTS_ENDPOINT, typeof listObjectsRouteQuerySchema>, z.ZodType>>;
    type _Q2 = Expect<Equal<ContractQuerySchema<typeof LIST_DOCUMENTS_ENDPOINT, typeof listDocumentsQuerySchema>, z.ZodType>>;
    type _Q3 = Expect<Equal<ContractQuerySchema<typeof EXPORT_DOCUMENT_ENDPOINT, typeof exportDocumentQuerySchema>, z.ZodType>>;
    type _J1 = Expect<Equal<ContractJsonSchema<typeof RESTORE_DOCUMENT_REVISION_ENDPOINT, typeof restoreRevisionBodySchema>, z.ZodType>>;
    const restoreDefaultSchema = restoreRevisionBodySchema.default({});
    type _J2 = Expect<Equal<ContractJsonSchema<typeof RESTORE_DOCUMENT_REVISION_ENDPOINT, typeof restoreDefaultSchema>, z.ZodType>>;
    type _J3 = Expect<Equal<ContractJsonSchema<typeof QUERY_ENTITIES_ENDPOINT, typeof queryEntitiesBodySchema>, z.ZodType>>;
    type _J4 = Expect<Equal<ContractJsonSchema<typeof REPLACE_ENTITY_TAGS_ENDPOINT, typeof replaceEntityTagsBodySchema>, z.ZodType>>;

    const preprocessBodySchema = z.object({
      q: z.preprocess((raw) => (raw === "" ? undefined : raw), z.string().optional()),
      limit: z.coerce.number().int().optional(),
    });
    const preprocessBodyEndpoint = defineEndpointDescriptor<
      "POST",
      "/api/v1/test/preprocess",
      Record<never, never>,
      Record<never, never>,
      { readonly q?: string | undefined; readonly limit?: number | undefined },
      { readonly ok: true },
      readonly [200]
    >({
      method: "POST",
      path: "/api/v1/test/preprocess",
      statuses: [200] as const,
    });
    type _J5 = Expect<Equal<ContractJsonSchema<typeof preprocessBodyEndpoint, typeof preprocessBodySchema>, z.ZodType>>;
    expect(restoreDefaultSchema.parse(undefined)).toEqual({});
    expect(preprocessBodySchema.parse({ q: "", limit: "5" })).toEqual({ q: undefined, limit: 5 });
    const preprocessMiddleware = validateContractJson(preprocessBodyEndpoint, preprocessBodySchema);
    expect(typeof preprocessMiddleware).toBe("function");

    const requiredQueryEndpoint = defineEndpointDescriptor<
      "GET",
      "/api/v1/test/required-query",
      Record<never, never>,
      { readonly limit: number },
      undefined,
      { readonly ok: true },
      readonly [200]
    >({
      method: "GET",
      path: "/api/v1/test/required-query",
      statuses: [200] as const,
    });
    const unionBodyEndpoint = defineEndpointDescriptor<
      "POST",
      "/api/v1/test/union-body",
      Record<never, never>,
      Record<never, never>,
      { readonly kind: "a"; readonly a: number } | { readonly kind: "b"; readonly b: string },
      { readonly ok: true },
      readonly [200]
    >({
      method: "POST",
      path: "/api/v1/test/union-body",
      statuses: [200] as const,
    });
    const validUnionBodySchema = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("a"), a: z.number() }),
      z.object({ kind: z.literal("b"), b: z.string() }),
    ]);
    const requiredDefaultBodySchema = z.object({ title: z.string().default("Untitled") });
    type _J6 = Expect<Equal<ContractJsonSchema<typeof unionBodyEndpoint, typeof validUnionBodySchema>, z.ZodType>>;
    type _J7 = Expect<Equal<ContractJsonSchema<typeof sampleEndpoint, typeof requiredDefaultBodySchema>, z.ZodType>>;
    type _Q4 = Expect<
      Equal<
        ContractQuerySchema<typeof requiredQueryEndpoint, z.ZodObject<{ limit: z.ZodDefault<z.ZodCoercedNumber<number>> }>>,
        z.ZodType
      >
    >;
    expect(validUnionBodySchema.parse({ kind: "a", a: 1 })).toEqual({ kind: "a", a: 1 });
    expect(requiredDefaultBodySchema.parse({})).toEqual({ title: "Untitled" });

    // 3. Negative @ts-expect-error compile-time drift proofs (verified by `tsc --noEmit`)
    function verifyNegativeCompileDrift(c: Context): void {
      // --- Unbound 1-arg calls are permanently rejected ---
      // @ts-expect-error 1-arg validateContractParam must be rejected at compile time
      validateContractParam(documentIdParamSchema);
      // @ts-expect-error 1-arg validateContractQuery must be rejected at compile time
      validateContractQuery(listDocumentsQuerySchema);
      // @ts-expect-error 1-arg validateContractJson must be rejected at compile time
      validateContractJson(attestDocumentBodySchema);

      // --- Param drift ---
      // @ts-expect-error param key typo must fail compile-time binding
      validateContractParam(GET_DOCUMENT_ENDPOINT, z.object({ docId: documentIdSchema }));
      // @ts-expect-error param missing key (:version) must fail compile-time binding
      validateContractParam(RESTORE_DOCUMENT_REVISION_ENDPOINT, documentIdParamSchema);
      // @ts-expect-error param extra key must fail compile-time binding
      validateContractParam(GET_DOCUMENT_ENDPOINT, z.object({ id: documentIdSchema, extra: z.string() }));
      // @ts-expect-error param branded ID mismatch (SpaceId vs DocumentId) must fail
      validateContractParam(HANDOFF_DOCUMENT_ENDPOINT, spaceIdParamSchema);
      // @ts-expect-error param unbranded string when descriptor expects DocumentId must fail
      validateContractParam(HANDOFF_DOCUMENT_ENDPOINT, z.object({ id: z.string() }));
      // @ts-expect-error optional param schema must fail
      validateContractParam(GET_DOCUMENT_ENDPOINT, z.object({ id: documentIdSchema.optional() }));
      // @ts-expect-error boolean param output must fail
      validateContractParam(GET_DOCUMENT_ENDPOINT, z.object({ id: z.boolean() }));

      // --- Query drift ---
      // @ts-expect-error query missing key (offset) must fail compile-time binding
      validateContractQuery(LIST_DOCUMENT_REVISIONS_ENDPOINT, z.object({ limit: z.coerce.number().optional() }));
      // @ts-expect-error query extra key must fail compile-time binding
      validateContractQuery(DELETE_DOCUMENT_ENDPOINT, z.object({ hard: httpQueryBooleanSchema.optional(), extra: z.string().optional() }));
      // @ts-expect-error query boolean vs number mismatch must fail compile-time binding
      validateContractQuery(DELETE_DOCUMENT_ENDPOINT, z.object({ hard: z.coerce.number().optional() }));
      // @ts-expect-error query enum drift (missing "md") must fail compile-time binding
      validateContractQuery(EXPORT_DOCUMENT_ENDPOINT, z.object({ format: z.enum(["markdown", "docx"]).default("markdown") }));
      // @ts-expect-error query branded ID mismatch (DocumentId vs SpaceId) must fail
      validateContractQuery(LIST_DOCUMENTS_ENDPOINT, listDocumentsQuerySchema.extend({ spaceId: documentIdSchema.optional() }));
      // @ts-expect-error query OpenEntityType narrowed to closed EntityType must fail
      validateContractQuery(LIST_OBJECTS_ENDPOINT, listObjectsRouteQuerySchema.extend({ typeId: entityTypeSchema.optional() }));
      // @ts-expect-error required query param made optional on server must fail
      validateContractQuery(requiredQueryEndpoint, z.object({ limit: z.coerce.number().optional() }));

      // --- JSON body drift ---
      // @ts-expect-error required JSON body field made optional on server must fail
      validateContractJson(sampleEndpoint, z.object({ title: z.string().optional() }));
      // @ts-expect-error JSON body .transform() changing output type (string -> number) must fail
      validateContractJson(sampleEndpoint, z.object({ title: z.string().transform((s) => s.length) }));
      // @ts-expect-error discriminated union JSON body matched with partial non-union schema must fail
      validateContractJson(unionBodyEndpoint, z.object({ kind: z.enum(["a", "b"]) }));
      // @ts-expect-error JSON body missing key must fail compile-time binding
      validateContractJson(ATTEST_DOCUMENT_ENDPOINT, z.object({ expectedVersion: z.number().optional() }));
      // @ts-expect-error JSON body extra key must fail compile-time binding
      validateContractJson(ATTEST_DOCUMENT_ENDPOINT, attestDocumentBodySchema.extend({ extraFlag: z.boolean().optional() }));
      // @ts-expect-error JSON body making optional client field required on server must fail
      validateContractJson(ATTEST_DOCUMENT_ENDPOINT, z.object({ expectedVersion: z.number(), expectedContentHash: z.string().optional() }));
      // @ts-expect-error JSON body field type mismatch must fail
      validateContractJson(ATTEST_DOCUMENT_ENDPOINT, z.object({ expectedVersion: z.string().optional(), expectedContentHash: z.string().optional() }));
      // @ts-expect-error JSON body OpenEntityType narrowed to closed EntityType must fail
      validateContractJson(ATTACH_ENTITY_TAG_ENDPOINT, z.object({ entityType: entityTypeSchema, entityId: z.string(), tagKey: z.string() }));
      // @ts-expect-error JSON body z.coerce type mismatch (boolean vs number) must fail
      validateContractJson(QUERY_ENTITIES_ENDPOINT, queryEntitiesBodySchema.extend({ limit: z.coerce.boolean().optional() }));
      // @ts-expect-error JSON body z.preprocess type mismatch (number vs string) must fail
      validateContractJson(preprocessBodyEndpoint, z.object({ q: z.preprocess((raw) => raw, z.number().optional()), limit: z.coerce.number().optional() }));
      // @ts-expect-error JSON validator attached to bodyless GET endpoint must fail
      validateContractJson(GET_DOCUMENT_ENDPOINT, z.object({}));
      // @ts-expect-error parseContractOptionalJson key mismatch must fail
      void parseContractOptionalJson(c, RESTORE_DOCUMENT_REVISION_ENDPOINT, z.object({ wrong: z.number().optional() }));
      // @ts-expect-error parseContractJsonValue type mismatch (SpaceId vs DocumentId) must fail
      void parseContractJsonValue(IMPORT_DOCX_ENDPOINT, importDocxJsonBodySchema.extend({ spaceId: documentIdSchema.optional() }), {});
      // @ts-expect-error parseContractJsonValue missing key must fail
      void parseContractJsonValue(IMPORT_DOCX_ENDPOINT, z.object({ contentBase64: z.string() }), {});
    }

    expect(typeof verifyNegativeCompileDrift).toBe("function");
    expect(asDocumentId("doc_1")).toBe(asDocumentId("doc_1"));
    expect(spaceIdSchema.parse("spc_1")).toBe(asSpaceId("spc_1"));
  });
});
