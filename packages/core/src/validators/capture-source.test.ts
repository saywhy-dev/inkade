import { describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId, asProjectId, asSpaceId } from "../ids-pure.ts";
import {
  audioMultipartMetadataSchema,
  audioTranscribeRouteJsonInputSchema,
  captureClientSchema,
  captureOriginGroupSchema,
  captureOriginUrlSchema,
  captureSourceMetadataSchema,
  captureSourceSchema,
  controlledSourceMetaRecordSchema,
  createDocumentInputSchema,
  handoffDocumentActionSchema,
  handoffDocumentBodySchema,
  ingestClipUrlInputSchema,
  listDocumentsQuerySchema,
  mobileCaptureSourceSchema,
  updateDocumentInputSchema,
} from "./index.ts";

describe("capture-source & handoff server-only Zod validators", () => {
  test("validates capture source enums, origin URLs, client identifiers, and controlled sourceMeta", () => {
    expect(captureSourceSchema.parse("mobile_quick")).toBe("mobile_quick");
    expect(captureSourceSchema.safeParse("spoofed_source").success).toBe(false);
    expect(mobileCaptureSourceSchema.parse("mobile_voice")).toBe("mobile_voice");
    expect(mobileCaptureSourceSchema.safeParse("web_clipper").success).toBe(false);
    expect(captureOriginGroupSchema.parse("mobile")).toBe("mobile");

    expect(captureOriginUrlSchema.parse(" https://inkade.app/clip ")).toBe("https://inkade.app/clip");
    expect(captureOriginUrlSchema.safeParse("javascript:alert(1)").success).toBe(false);

    expect(captureClientSchema.parse(" inkade-mobile/android ")).toBe("inkade-mobile/android");
    expect(captureClientSchema.safeParse("bad\u0007").success).toBe(false);

    expect(
      captureSourceMetadataSchema.parse({
        captureSource: "mobile_share",
        captureOriginUrl: "https://inkade.app",
        captureClient: "inkade-mobile/ios",
      }),
    ).toEqual({
      captureSource: "mobile_share",
      captureOriginUrl: "https://inkade.app",
      captureClient: "inkade-mobile/ios",
    });

    expect(controlledSourceMetaRecordSchema.safeParse({ domain: "inkade.app" }).success).toBe(true);
    expect(
      controlledSourceMetaRecordSchema.safeParse({
        captureSource: "mobile_share",
        captureOriginUrl: "https://inkade.app",
      }).success,
    ).toBe(true);
    expect(
      controlledSourceMetaRecordSchema.safeParse({
        captureSource: "unknown_source",
      }).success,
    ).toBe(false);
    expect(
      controlledSourceMetaRecordSchema.safeParse({
        captureClient: "inkade-mobile/ios",
      }).success,
    ).toBe(false);
  });

  test("enforces controlled capture metadata on document, clip, audio, and list query validators", () => {
    const validCreate = createDocumentInputSchema.safeParse({
      spaceId: asSpaceId("spc_1"),
      kind: "article",
      title: "Mobile quick capture",
      sourceMeta: {
        captureSource: "mobile_quick",
        captureClient: "inkade-mobile/ios",
      },
    });
    expect(validCreate.success).toBe(true);

    const badCreate = createDocumentInputSchema.safeParse({
      spaceId: asSpaceId("spc_1"),
      kind: "article",
      sourceMeta: {
        captureSource: "mobile_quick",
        captureOriginUrl: "file:///etc/passwd",
      },
    });
    expect(badCreate.success).toBe(false);

    const badUpdate = updateDocumentInputSchema.safeParse({
      sourceMeta: { captureOriginUrl: "https://inkade.app" },
    });
    expect(badUpdate.success).toBe(false);

    const listQuery = listDocumentsQuerySchema.parse({
      captureOriginGroup: "mobile",
      captureSource: "mobile_share",
    });
    expect(listQuery.captureOriginGroup).toBe("mobile");
    expect(listQuery.captureSource).toBe("mobile_share");
    expect(listDocumentsQuerySchema.safeParse({ captureOriginGroup: "invalid" }).success).toBe(false);

    expect(
      ingestClipUrlInputSchema.safeParse({
        url: "https://inkade.app/article",
        captureSource: "mobile_share",
        captureClient: "inkade-mobile/android",
      }).success,
    ).toBe(true);
    expect(
      ingestClipUrlInputSchema.safeParse({
        url: "https://inkade.app/article",
        captureClient: "inkade-mobile/android",
      }).success,
    ).toBe(false);

    expect(
      audioTranscribeRouteJsonInputSchema.safeParse({
        contentBase64: "AQID",
        captureSource: "mobile_voice",
        captureClient: "inkade-mobile/ios",
      }).success,
    ).toBe(true);
    expect(
      audioTranscribeRouteJsonInputSchema.safeParse({
        contentBase64: "AQID",
        captureClient: "inkade-mobile/ios",
      }).success,
    ).toBe(false);
    expect(
      audioMultipartMetadataSchema.safeParse({
        captureSource: "mobile_voice",
        captureClient: "inkade-mobile/ios",
      }).success,
    ).toBe(true);
    expect(
      audioMultipartMetadataSchema.safeParse({
        captureOriginUrl: "https://inkade.app",
      }).success,
    ).toBe(false);
  });

  test("validates action-specific rules for handoffDocumentBodySchema", () => {
    expect(handoffDocumentActionSchema.parse("append_to_outline")).toBe("append_to_outline");

    expect(
      handoffDocumentBodySchema.safeParse({
        action: "move_to_target",
        targetSpaceId: asSpaceId("spc_1"),
        targetProjectId: asProjectId("prj_1"),
        expectedVersion: 1,
      }).success,
    ).toBe(true);
    expect(handoffDocumentBodySchema.safeParse({ action: "move_to_target" }).success).toBe(false);
    expect(
      handoffDocumentBodySchema.safeParse({
        action: "move_to_target",
        targetSpaceId: asSpaceId("spc_1"),
        targetOutlineDocumentId: asDocumentId("doc_2"),
      }).success,
    ).toBe(false);

    expect(
      handoffDocumentBodySchema.safeParse({
        action: "convert_to_article",
        targetSpaceId: asSpaceId("spc_2"),
        title: "Promoted insight",
      }).success,
    ).toBe(true);
    expect(
      handoffDocumentBodySchema.safeParse({
        action: "convert_to_article",
        targetOutlineDocumentId: asDocumentId("doc_2"),
      }).success,
    ).toBe(false);

    expect(
      handoffDocumentBodySchema.safeParse({
        action: "append_to_outline",
        targetOutlineDocumentId: asDocumentId("doc_outline"),
        parentNodeId: asOutlineNodeId("nod_1"),
      }).success,
    ).toBe(true);
    expect(handoffDocumentBodySchema.safeParse({ action: "append_to_outline" }).success).toBe(false);
  });
});
