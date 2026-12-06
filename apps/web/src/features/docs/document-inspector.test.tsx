import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asAttachmentId,
  asDocumentAssetId,
  asDocumentId,
  asLinkId,
  asShareLinkId,
  asSpaceId,
  asSpacePropertySchemaId,
  asWorkspaceId,
  type DocumentAsset,
  type DocumentLink,
  type DocumentRecord,
  type PropertyFieldDefinition,
  type ShareLink,
  type SpacePropertySchema,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc, makeTestSpace, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  buildOutboundRelations,
  getMissingRequiredSchemaFields,
  isSchemaFieldValueMissing,
} from "./inspector/helpers.ts";
import { useDocumentInspectorData } from "./inspector/useDocumentInspectorData.ts";
import { filterActiveShareLinks } from "./share/ShareLinkRow.tsx";
import { useDocumentPdfStudy } from "./useDocumentPdfStudy.ts";

function makeShareLink(overrides: Partial<ShareLink> = {}): ShareLink {
  return {
    id: asShareLinkId("shr_1"),
    workspaceId: asWorkspaceId("ws_default"),
    documentId: asDocumentId("doc_insp_1"),
    token: "tok_share_1",
    expiresAt: null,
    revokedAt: null,
    createdAt: WEB_TEST_ISO,
    ...overrides,
  };
}

function makeField(
  overrides: Partial<PropertyFieldDefinition> & Pick<PropertyFieldDefinition, "key" | "label" | "type">,
): PropertyFieldDefinition {
  return {
    options: [],
    showInTable: true,
    showInCard: true,
    requiredByAgent: false,
    ...overrides,
  };
}

describe("document inspector helpers, relations SSOT, and PDF study query guard", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("filterActiveShareLinks excludes revoked and expired links while keeping never-expiring and future links", () => {
    const nowMs = Date.parse("2026-12-06T12:00:00.000Z");
    const links: ShareLink[] = [
      makeShareLink({ id: asShareLinkId("shr_never"), expiresAt: null, revokedAt: null }),
      makeShareLink({
        id: asShareLinkId("shr_future"),
        expiresAt: "2026-12-07T00:00:00.000Z",
        revokedAt: null,
      }),
      makeShareLink({
        id: asShareLinkId("shr_expired"),
        expiresAt: "2026-12-06T11:59:59.000Z",
        revokedAt: null,
      }),
      makeShareLink({
        id: asShareLinkId("shr_revoked"),
        expiresAt: null,
        revokedAt: "2026-12-06T10:00:00.000Z",
      }),
    ];

    expect(filterActiveShareLinks(undefined, nowMs)).toEqual([]);
    expect(filterActiveShareLinks(links, nowMs).map((l) => l.id)).toEqual([
      asShareLinkId("shr_never"),
      asShareLinkId("shr_future"),
    ]);
  });

  it("isSchemaFieldValueMissing and getMissingRequiredSchemaFields treat blank/empty as missing and keep falsy 0/false", () => {
    const reqText = makeField({ key: "status", label: "Status", type: "text", requiredByAgent: true });
    const reqNumber = makeField({ key: "score", label: "Score", type: "number", requiredByAgent: true });
    const reqBool = makeField({ key: "reviewed", label: "Reviewed", type: "checkbox", requiredByAgent: true });
    const reqTags = makeField({
      key: "topics",
      label: "Topics",
      type: "multi_select",
      requiredByAgent: true,
    });
    const optionalField = makeField({ key: "notes", label: "Notes", type: "text", requiredByAgent: false });

    const props: Record<string, unknown> = {
      status: "",
      score: 0,
      reviewed: false,
      topics: [],
    };

    expect(isSchemaFieldValueMissing(reqText, props)).toBe(true);
    expect(isSchemaFieldValueMissing(reqNumber, props)).toBe(false);
    expect(isSchemaFieldValueMissing(reqBool, props)).toBe(false);
    expect(isSchemaFieldValueMissing(reqTags, props)).toBe(true);
    expect(isSchemaFieldValueMissing(optionalField, props)).toBe(true);
    expect(
      getMissingRequiredSchemaFields(
        { properties: props },
        [reqText, reqNumber, reqBool, reqTags, optionalField],
      ).map((f) => f.key),
    ).toEqual(["status", "topics"]);
  });

  it("buildOutboundRelations and useDocumentInspectorData keep relationCount aligned with outboundRelations + backlinks", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const currentId = asDocumentId("doc_current");
    const relatedDocId = asDocumentId("doc_related");
    const wikiTargetId = asDocumentId("doc_wiki");
    const backlinkSourceId = asDocumentId("doc_backlink_src");
    const spaceId = asSpaceId("spc_research");

    const currentDoc: DocumentRecord = makeTestDoc({
      id: currentId,
      spaceId,
      title: "Current Doc",
      slug: "current-doc",
      contentMarkdown: "Links to [[Wiki Target#Overview|Alias]] and [[Current Doc]] and [[Missing]].",
      properties: { project: relatedDocId },
    });
    const allDocs: DocumentRecord[] = [
      currentDoc,
      makeTestDoc({ id: relatedDocId, spaceId, title: "Related Project", slug: "related-project" }),
      makeTestDoc({ id: wikiTargetId, spaceId, title: "Wiki Target", slug: "wiki-target" }),
      makeTestDoc({
        id: backlinkSourceId,
        spaceId,
        title: "Trashed Wiki Target",
        slug: "trashed-wiki",
        trashedAt: WEB_TEST_ISO,
      }),
    ];
    const schemaFields: PropertyFieldDefinition[] = [
      makeField({ key: "project", label: "Project", type: "relation_doc" }),
    ];

    const pureOutbound = buildOutboundRelations(currentDoc, allDocs, schemaFields);
    expect(pureOutbound.map((item) => [item.key, item.targetId, item.label])).toEqual([
      [`project:${relatedDocId}`, relatedDocId, "Project"],
      [`wiki:${wikiTargetId}`, wikiTargetId, undefined],
    ]);

    const backlinks: DocumentLink[] = [
      {
        id: asLinkId("lnk_1"),
        workspaceId: asWorkspaceId("ws_default"),
        sourceDocumentId: backlinkSourceId,
        sourceNodeId: null,
        targetDocumentId: currentId,
        targetSlugOrTitle: "Current Doc",
        anchorText: "Current Doc",
        contextSnippet: "See [[Current Doc]]",
        createdAt: WEB_TEST_ISO,
      },
    ];
    const schema: SpacePropertySchema = {
      id: asSpacePropertySchemaId("sps_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId,
      templateId: null,
      fields: schemaFields,
      updatedAt: WEB_TEST_ISO,
    };

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(currentId), currentDoc);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [makeTestSpace({ id: spaceId })]);
    queryClient.setQueryData(inkadeQueryKeys.spaceSchema(spaceId), schema);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({ documentId: currentId }), []);
    queryClient.setQueryData(inkadeQueryKeys.backlinks(currentId), backlinks);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), allDocs);
    queryClient.setQueryData(inkadeQueryKeys.attachments({ documentId: currentId }), []);
    queryClient.setQueryData(inkadeQueryKeys.shareLinks(currentId), [
      makeShareLink({ documentId: currentId, id: asShareLinkId("shr_active") }),
      makeShareLink({
        documentId: currentId,
        id: asShareLinkId("shr_stale"),
        expiresAt: "2020-01-01T00:00:00.000Z",
      }),
    ]);

    let latestInspector: ReturnType<typeof useDocumentInspectorData> | null = null;
    function InspectorProbe() {
      latestInspector = useDocumentInspectorData({ documentId: currentId, open: true });
      return null;
    }

    const app = await renderWithApp(<InspectorProbe />, {
      container: harness.container,
      queryClient,
    });

    try {
      await waitForCondition(() => latestInspector?.relationCount === 3);
      expect(latestInspector!.outboundRelations).toHaveLength(2);
      expect(latestInspector!.backlinks).toHaveLength(1);
      expect(latestInspector!.activeShareLinks.map((l) => l.id)).toEqual([asShareLinkId("shr_active")]);
    } finally {
      await app.unmount();
    }
  });

  it("useDocumentPdfStudy skips network fetches when documentId is undefined and updates derived focusPage cleanly", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const requestedUrls: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      return Promise.resolve(
        new Response(JSON.stringify({ asset: null }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );
    });

    const docId = asDocumentId("doc_pdf_1");
    const asset: DocumentAsset = {
      id: asDocumentAssetId("ast_1"),
      workspaceId: asWorkspaceId("ws_default"),
      attachmentId: asAttachmentId("att_1"),
      companionDocumentId: docId,
      assetKind: "pdf",
      pageCount: 5,
      annotations: [
        {
          id: "ann_1",
          page: 4,
          rects: [{ x: 0.1, y: 0.2, width: 0.3, height: 0.05 }],
          quote: "Citation quote",
          color: "amber",
          createdAt: WEB_TEST_ISO,
          updatedAt: WEB_TEST_ISO,
        },
      ],
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
    };

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.pdfAssetByDocument(docId), asset);

    let latestStudy: ReturnType<typeof useDocumentPdfStudy> | null = null;
    function PdfProbe(props: {
      readonly documentId?: typeof docId | undefined;
      readonly focusPage?: number | undefined;
      readonly focusAnnotationId?: string | undefined;
    }) {
      latestStudy = useDocumentPdfStudy(props);
      return null;
    }

    const app = await renderWithApp(<PdfProbe documentId={undefined} />, {
      container: harness.container,
      client,
      queryClient,
    });
    try {
      expect(requestedUrls).toEqual([]);
      expect(latestStudy!.pdfAsset).toBeNull();

      await app.rerender(<PdfProbe documentId={docId} focusPage={2} focusAnnotationId="ann_0" />);
      await waitForCondition(() => latestStudy?.pdfAsset?.id === asDocumentAssetId("ast_1"));
      expect(requestedUrls.some((url) => url.includes("__none__"))).toBe(false);
      expect(latestStudy!.activePdfPage).toBe(2);
      expect(latestStudy!.activePdfAnnotationId).toBe("ann_0");

      act(() => {
        latestStudy!.handleOpenPdfCitation(`inkade://pdf/${docId}#page=4&rect=0.1,0.2,0.3,0.05`);
      });
      expect(latestStudy!.activePdfPage).toBe(4);
      expect(latestStudy!.activePdfAnnotationId).toBe("ann_1");

      await app.rerender(<PdfProbe documentId={docId} focusPage={5} focusAnnotationId="ann_2" />);
      expect(latestStudy!.activePdfPage).toBe(5);
      expect(latestStudy!.activePdfAnnotationId).toBe("ann_2");
    } finally {
      await app.unmount();
    }
  });
});
