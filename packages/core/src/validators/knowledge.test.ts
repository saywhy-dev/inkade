import { describe, expect, test } from "bun:test";
import { asDocumentId, asSpaceId } from "../ids.ts";
import {
  attestDocumentBodySchema,
  batchTriageDocumentsInputSchema,
  dailyDateParamSchema,
  deleteTypeQuerySchema,
  discoverSchemaQuerySchema,
  documentRevisionRestoreParamSchema,
  importDocxJsonBodySchema,
  listDocumentsQuerySchema,
  listEntityAttachmentsQuerySchema,
  listEntityLinksRouteQuerySchema,
  listEntityTagsQuerySchema,
  listObjectsRouteQuerySchema,
  queryEntitiesBodySchema,
  resolveGuidanceQuerySchema,
  restoreRevisionBodySchema,
  revisionDiffQuerySchema,
  tagRouteParamSchema,
  typeIdParamSchema,
} from "./index.ts";

describe("Domain Slice A server validators", () => {
  test("listObjectsRouteQuerySchema coerces booleans, numbers, and CSV tags with strict bounds", () => {
    expect(
      listObjectsRouteQuerySchema.parse({
        includeTrashed: "false",
        limit: "20",
        tags: "a,b",
      }),
    ).toEqual({ includeTrashed: false, limit: 20, tags: ["a", "b"] });
    expect(listObjectsRouteQuerySchema.parse({})).toEqual({
      includeTrashed: false,
      limit: 50,
    });
    expect(listObjectsRouteQuerySchema.safeParse({ limit: "-1" }).success).toBe(false);
    expect(listObjectsRouteQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(listObjectsRouteQuerySchema.safeParse({ tags: "" }).success).toBe(false);
    expect(listObjectsRouteQuerySchema.safeParse({ includeTrashed: "maybe" }).success).toBe(false);
    expect(listObjectsRouteQuerySchema.safeParse({ unknown: "1" }).success).toBe(false);
    expect(listObjectsRouteQuerySchema.safeParse({ spaceId: null }).success).toBe(false);
    expect(listObjectsRouteQuerySchema.safeParse({ spaceId: "null" }).success).toBe(false);
    expect(listObjectsRouteQuerySchema.safeParse({ limit: null }).success).toBe(false);
    expect(listObjectsRouteQuerySchema.safeParse({ tags: null }).success).toBe(false);
  });

  test("queryEntitiesBodySchema rejects invalid limits and accepts omitted optionals", () => {
    expect(queryEntitiesBodySchema.parse({})).toEqual({});
    expect(queryEntitiesBodySchema.parse({ limit: "10" }).limit).toBe(10);
    expect(
      queryEntitiesBodySchema.parse({
        entityTypes: ["document"],
        tags: ["alpha"],
        sortDir: "asc",
      }),
    ).toMatchObject({ entityTypes: ["document"], tags: ["alpha"], sortDir: "asc" });
    for (const invalid of [-1, 0, 201, "abc", 1.5]) {
      expect(queryEntitiesBodySchema.safeParse({ limit: invalid }).success).toBe(false);
    }
  });

  test("discoverSchemaQuerySchema and resolveGuidanceQuerySchema reject invalid input and allow omission", () => {
    expect(discoverSchemaQuerySchema.parse({})).toEqual({});
    expect(
      discoverSchemaQuerySchema.parse({
        includeGuidanceMeta: "true",
        includeWorkflowStates: "false",
        includePropertySchemas: "true",
      }),
    ).toEqual({
      includeGuidanceMeta: true,
      includeWorkflowStates: false,
      includePropertySchemas: true,
    });
    expect(discoverSchemaQuerySchema.safeParse({ includeGuidanceMeta: "maybe" }).success).toBe(false);
    expect(discoverSchemaQuerySchema.safeParse({ spaceId: "bad" }).success).toBe(false);

    expect(resolveGuidanceQuerySchema.parse({})).toEqual({});
    expect(
      resolveGuidanceQuerySchema.parse({
        maxTokensPerLayer: "1500",
        maxTotalTokens: "6000",
      }),
    ).toEqual({ maxTokensPerLayer: 1500, maxTotalTokens: 6000 });
    for (const invalid of ["0", "-1", "abc", "50001"]) {
      expect(
        resolveGuidanceQuerySchema.safeParse({ maxTotalTokens: invalid }).success,
      ).toBe(false);
    }
    expect(
      resolveGuidanceQuerySchema.safeParse({ maxTokensPerLayer: "10001" }).success,
    ).toBe(false);
  });

  test("dailyDateParamSchema rejects invalid calendar dates", () => {
    expect(dailyDateParamSchema.parse({ date: "2026-02-28" })).toEqual({ date: "2026-02-28" });
    for (const date of ["2026-02-31", "2025-13-01", "2026-00-10", "not-a-date", ""]) {
      expect(dailyDateParamSchema.safeParse({ date }).success).toBe(false);
    }
  });

  test("tagRouteParamSchema decodes URL-encoded tags and rejects empty tags", () => {
    expect(tagRouteParamSchema.parse({ tag: "team%2Fspec" })).toEqual({ tag: "team/spec" });
    expect(tagRouteParamSchema.parse({ tag: " %23alpha%20" })).toEqual({ tag: "alpha" });
    expect(tagRouteParamSchema.parse({ tag: "%E4%B8%AD%E6%96%87" })).toEqual({ tag: "中文" });
    expect(tagRouteParamSchema.safeParse({ tag: "%20%20" }).success).toBe(false);
    expect(tagRouteParamSchema.safeParse({ tag: "" }).success).toBe(false);
  });

  test("remaining query, param, and body schemas preserve route input contracts", () => {
    expect(listDocumentsQuerySchema.parse({ pinnedOnly: "true", limit: "25" })).toEqual({
      pinnedOnly: true,
      limit: 25,
    });
    expect(listDocumentsQuerySchema.safeParse({ limit: "0" }).success).toBe(false);
    expect(listDocumentsQuerySchema.safeParse({ includeTrashed: "maybe" }).success).toBe(false);

    expect(revisionDiffQuerySchema.parse({ from: "1", to: "3" })).toEqual({ from: 1, to: 3 });
    expect(revisionDiffQuerySchema.safeParse({ from: "0", to: "3" }).success).toBe(false);

    expect(deleteTypeQuerySchema.parse({ expectedVersion: "3" })).toEqual({
      expectedVersion: 3,
    });
    expect(deleteTypeQuerySchema.parse({})).toEqual({});
    expect(deleteTypeQuerySchema.safeParse({ expectedVersion: "-1" }).success).toBe(false);

    expect(documentRevisionRestoreParamSchema.parse({ id: "doc_1", version: "2" })).toEqual({
      id: asDocumentId("doc_1"),
      version: 2,
    });
    expect(
      documentRevisionRestoreParamSchema.safeParse({ id: "doc_1", version: "0" }).success,
    ).toBe(false);

    expect(listEntityLinksRouteQuerySchema.parse({ includeUnresolved: "false" })).toEqual({
      includeUnresolved: false,
      limit: 100,
    });
    expect(listEntityLinksRouteQuerySchema.safeParse({ includeUnresolved: "maybe" }).success).toBe(
      false,
    );

    expect(listEntityTagsQuerySchema.parse({ entityType: "document", tagKey: "#Alpha" })).toEqual({
      entityType: "document",
      tagKey: "Alpha",
    });
    expect(listEntityAttachmentsQuerySchema.parse({})).toEqual({});
    expect(listEntityAttachmentsQuerySchema.safeParse({ attachmentId: "bad" }).success).toBe(false);

    expect(typeIdParamSchema.parse({ typeId: "custom:media_asset" })).toEqual({
      typeId: "custom:media_asset",
    });
    expect(typeIdParamSchema.safeParse({ typeId: "custom:Bad" }).success).toBe(false);

    expect(restoreRevisionBodySchema.parse({})).toEqual({});
    expect(restoreRevisionBodySchema.parse({ expectedVersion: 2 })).toEqual({
      expectedVersion: 2,
    });
    expect(restoreRevisionBodySchema.safeParse({ unknown: true }).success).toBe(false);
    expect(restoreRevisionBodySchema.safeParse({ expectedVersion: 0 }).success).toBe(false);

    expect(attestDocumentBodySchema.parse({})).toEqual({});
    expect(
      attestDocumentBodySchema.parse({ expectedContentHash: "  abc  ", expectedVersion: 1 }),
    ).toEqual({ expectedContentHash: "abc", expectedVersion: 1 });
    expect(attestDocumentBodySchema.safeParse({ expectedContentHash: "" }).success).toBe(false);

    const doc1 = asDocumentId("doc_1");
    expect(
      batchTriageDocumentsInputSchema.parse({
        documentIds: [doc1],
        expectedVersions: { [doc1]: 3 },
        triage: { archived: true },
      }),
    ).toEqual({
      documentIds: [doc1],
      expectedVersions: { [doc1]: 3 },
      triage: { archived: true },
    });
    expect(
      batchTriageDocumentsInputSchema.safeParse({
        documentIds: [doc1],
        expectedVersions: { [doc1]: 0 },
        triage: { archived: true },
      }).success,
    ).toBe(false);

    expect(
      importDocxJsonBodySchema.parse({
        filename: "  report.docx  ",
        spaceId: "spc_inbox",
        title: "  Quarterly Report  ",
        tags: ["  q1 ", "finance"],
        conflictPolicy: "overwrite",
        contentBase64: "AQID",
      }),
    ).toEqual({
      filename: "report.docx",
      spaceId: asSpaceId("spc_inbox"),
      title: "Quarterly Report",
      tags: ["q1", "finance"],
      conflictPolicy: "overwrite",
      contentBase64: "AQID",
    });
    expect(
      importDocxJsonBodySchema.parse({
        spaceId: "",
        contentBase64: "AQID",
      }),
    ).toEqual({
      spaceId: undefined,
      contentBase64: "AQID",
    });
    expect(importDocxJsonBodySchema.safeParse({ contentBase64: "" }).success).toBe(false);
    expect(
      importDocxJsonBodySchema.safeParse({ spaceId: "bad_id", contentBase64: "AQID" }).success,
    ).toBe(false);
    expect(
      importDocxJsonBodySchema.safeParse({
        targetSpaceId: "spc_inbox",
        contentBase64: "AQID",
      }).success,
    ).toBe(false);
  });
});
