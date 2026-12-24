import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asAttachmentId,
  asBridgeSessionId,
  asDocumentAssetId,
  asDocumentId,
  asEntityCommentId,
  asEntityPropertySchemaId,
  asLinkId,
  asShareLinkId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AttachmentRecord,
  type DocumentAsset,
  type DocumentRecord,
  type EntityCommentRecord,
  type EntityLinkRecord,
  type EntityPropertySchema,
  type PropertyFieldDefinition,
  type RelatedDocumentHit,
  type ShareLink,
  type WorkspaceTagEntry,
} from "@inkade/core";
import { DEFAULT_TYPOGRAPHY_PREFS } from "@inkade/editor/core";
import { InkadeI18nProvider, enUS, initInkadeI18n } from "@inkade/i18n";
import { InkadeApiError, inkadeQueryKeys } from "@inkade/sdk";
import { createSdkSyncTransport, MemoryOutboxStore, MemoryReplicaStore, SyncEngine } from "@inkade/sync-engine";
import { Tabs } from "@inkade/ui";
import { act, createRef } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestBinding,
  makeTestComment,
  makeTestDoc,
  makeTestSpace,
  WEB_TEST_ISO,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp } from "../../test-utils/render-with-app.tsx";
import {
  buildOutboundRelations,
  getMissingRequiredSchemaFields,
  isSchemaFieldValueMissing,
} from "./inspector/helpers.ts";
import { useDocumentInspectorData } from "./inspector/useDocumentInspectorData.ts";
import { InspectorAttachmentsAndShareSection } from "./inspector/InspectorAttachmentsAndShareSection.tsx";
import {
  filterRelatedDocuments,
  InspectorRelationsTab,
} from "./inspector/InspectorRelationsTab.tsx";
import { DocumentHeaderBar } from "./DocumentHeaderBar.tsx";
import { DocumentInspectorPanel } from "./DocumentInspectorPanel.tsx";
import { DocumentPropertiesGrid } from "./DocumentPropertiesGrid.tsx";
import { InlineTagPillEditor } from "./InlineTagPillEditor.tsx";
import {
  buildOutboundRewriteContext,
  uploadDocumentAttachmentWithOfflineFallback,
} from "./DocumentDetailStage.tsx";
import { notifyAttachmentMetaReady } from "../../lib/attachment-resolver.ts";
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

    const backlinks: EntityLinkRecord[] = [
      {
        id: asLinkId("lnk_1"),
        workspaceId: asWorkspaceId("ws_default"),
        srcType: "document",
        srcId: backlinkSourceId,
        srcSpaceId: spaceId,
        dstType: "document",
        dstId: currentId,
        dstSpaceId: spaceId,
        dstUnresolvedKey: null,
        relationKind: "wikilink",
        anchor: {
          anchorText: "Current Doc",
          contextSnippet: "See [[Current Doc]]",
          nodeId: null,
        },
        reanchorStatus: "anchored",
        version: 1,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      },
    ];
    const schema: EntityPropertySchema = {
      id: asEntityPropertySchemaId("eps_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId,
      entityType: "document",
      scopeType: "space",
      scopeId: spaceId,
      fields: schemaFields,
      schemaVersion: 1,
      updatedAt: WEB_TEST_ISO,
    };

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(currentId), currentDoc);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [makeTestSpace({ id: spaceId })]);
    queryClient.setQueryData(
      inkadeQueryKeys.propertySchemas({ entityType: "document", scopeType: "space", scopeId: spaceId }),
      [schema],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.threadBindings({ targetType: "document", targetId: currentId }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.backlinks(currentId), backlinks);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), allDocs);
    queryClient.setQueryData(
      inkadeQueryKeys.attachments({ entityType: "document", entityId: currentId }),
      [],
    );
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
      filename: null,
      mimeType: null,
      byteSize: null,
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

  it("uploadDocumentAttachmentWithOfflineFallback works online without engine, stages blobs offline, and rethrows 413 errors", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const docId = asDocumentId("doc_att_upload_1");
    let uploadOutcome: "ok" | "network_fail" | "too_large" = "ok";

    const client = createTestInkadeClient();
    client.attachments.upload = (input) => {
      if (uploadOutcome === "network_fail") return Promise.reject(new TypeError("Failed to fetch"));
      if (uploadOutcome === "too_large") {
        return Promise.reject(new InkadeApiError(413, "PAYLOAD_TOO_LARGE", "Too big"));
      }
      return Promise.resolve({
        attachment: {
          id: asAttachmentId("att_01JONLINERESULT0001"),
          workspaceId: asWorkspaceId("ws_default"),
          documentId: input.documentId ?? asDocumentId("doc_att_upload_1"),
          filename: input.filename,
          mimeType: input.mimeType ?? "image/png",
          byteSize: input.data instanceof Uint8Array ? input.data.byteLength : 1,
          sha256: "abc",
          storageKey: "att_01JONLINERESULT0001",
          createdAt: WEB_TEST_ISO,
          extractedText: null,
          extractionStatus: "none" as const,
          uploadedByActorKey: null,
          draftLeaseExpiresAt: null,
          deletedAt: null,
        },
        downloadUrl: "/api/v1/attachments/att_01JONLINERESULT0001/download",
      });
    };

    const file = new File([new Uint8Array([1, 2, 3, 4])], "photo.png", { type: "image/png" });
    const noEngineRes = await uploadDocumentAttachmentWithOfflineFallback({
      file,
      targetDocId: docId,
      client,
      offlineEngine: null,
    });
    expect(noEngineRes).toEqual({
      url: "/api/v1/attachments/att_01JONLINERESULT0001/download",
      filename: "photo.png",
    });

    const outbox = new MemoryOutboxStore("ns_att_upload");
    const replica = new MemoryReplicaStore("ns_att_upload");
    const engine = new SyncEngine({
      namespace: "ns_att_upload",
      replicaStore: replica,
      outboxStore: outbox,
      transport: createSdkSyncTransport(client),
      initialOnline: true,
    });

    uploadOutcome = "network_fail";
    const stagedRes = await uploadDocumentAttachmentWithOfflineFallback({
      file,
      targetDocId: docId,
      client,
      offlineEngine: engine,
    });
    expect(stagedRes?.filename).toBe("photo.png");
    expect(stagedRes?.url).toMatch(/^\/api\/v1\/attachments\/att_[A-Za-z0-9_-]+\/download$/);
    expect((await outbox.listPendingBlobs()).length).toBe(1);

    uploadOutcome = "too_large";
    let rejectedErr: unknown = null;
    try {
      await uploadDocumentAttachmentWithOfflineFallback({
        file,
        targetDocId: docId,
        client,
        offlineEngine: engine,
      });
    } catch (err) {
      rejectedErr = err;
    }
    expect(rejectedErr).toMatchObject({ status: 413, code: "PAYLOAD_TOO_LARGE" });
  });

  it("buildOutboundRewriteContext omits full document by default and bounds opt-in excerpts", () => {
    const fullDoc = `${"Intro ".repeat(300)}TARGET SENTENCE${" Outro ".repeat(300)}`;
    expect(buildOutboundRewriteContext(fullDoc, "TARGET SENTENCE", false)).toBeUndefined();

    const optedIn = buildOutboundRewriteContext(fullDoc, "TARGET SENTENCE", true);
    expect(optedIn).toBeDefined();
    expect(optedIn!).toContain("TARGET SENTENCE");
    expect(optedIn!.length).toBeLessThanOrEqual(800 + "TARGET SENTENCE".length);
    expect(optedIn!.length).toBeLessThan(fullDoc.length);

    // A selection mismatch must never leak the document head as context.
    expect(buildOutboundRewriteContext(fullDoc, "NOT IN DOCUMENT", true)).toBeUndefined();
  });

  it("InspectorAttachmentsAndShareSection renders attachment items and reacts to notifyAttachmentMetaReady", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const att = {
      id: asAttachmentId("att_01JINSPECTORATT0001"),
      workspaceId: asWorkspaceId("ws_default"),
      documentId: asDocumentId("doc_insp_att"),
      filename: "diagram.png",
      mimeType: "image/png",
      byteSize: 128,
      sha256: "abc",
      storageKey: "att_01JINSPECTORATT0001",
      createdAt: WEB_TEST_ISO,
      extractedText: null,
      extractionStatus: "none" as const,
      uploadedByActorKey: null,
      draftLeaseExpiresAt: null,
      deletedAt: null,
    };

    const app = await renderWithApp(
      <InspectorAttachmentsAndShareSection
        activeShareLinks={[]}
        attachmentBaseUrl="http://localhost"
        attachments={[att]}
        attachmentsOpen
        attachmentsPending={false}
        buildShareUrl={(tok) => `http://localhost/share/${tok}`}
        creatingShare={false}
        isReadOnly={false}
        onAttachmentsOpenChange={() => {}}
        onCreateShare={() => {}}
        onDownloadAttachment={() => {}}
        onRevokeShare={() => {}}
        onShareExpiryChange={() => {}}
        onShareOpenChange={() => {}}
        shareExpiry="7d"
        shareOpen={false}
      />,
      { container: harness.container, client: createTestInkadeClient() ,  },
    );

    try {
      expect(harness.container.textContent).toContain("diagram.png");
      expect(harness.container.textContent).toContain("image/png");
      notifyAttachmentMetaReady(att.id);
      await waitForCondition(() => harness!.container.querySelector("a[download='diagram.png']") !== null);
    } finally {
      await app.unmount();
    }
  });

  it("InspectorRelationsTab Hide same-tag notes toggle filters overlapping-tag related docs cleanly", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const spaceId = asSpaceId("spc_research");
    const relatedDocs: readonly RelatedDocumentHit[] = [
      {
        documentId: asDocumentId("doc_rel_same"),
        spaceId,
        kind: "article",
        title: "Same Tag Note",
        excerpt: "Shares mobile tag",
        tags: ["Mobile", "ios"],
        similarity: 0.88,
        updatedAt: WEB_TEST_ISO,
      },
      {
        documentId: asDocumentId("doc_rel_cross"),
        spaceId,
        kind: "article",
        title: "Cross Topic Serendipity",
        excerpt: "Different domain insight",
        tags: ["philosophy"],
        similarity: 0.74,
        updatedAt: WEB_TEST_ISO,
      },
    ];

    expect(filterRelatedDocuments(relatedDocs, ["mobile"], false).map((d) => d.documentId)).toEqual([
      asDocumentId("doc_rel_same"),
      asDocumentId("doc_rel_cross"),
    ]);
    expect(filterRelatedDocuments(relatedDocs, ["mobile"], true).map((d) => d.documentId)).toEqual([
      asDocumentId("doc_rel_cross"),
    ]);

    const app = await renderWithApp(
      <Tabs value="relations">
        <InspectorRelationsTab
          activeDocTags={["mobile"]}
          allDocs={[]}
          backlinks={[]}
          backlinksError={false}
          backlinksPending={false}
          backlinksView="links"
          graphData={undefined}
          graphDepth={2}
          graphPending={false}
          linkingMentionKey={null}
          onChangeBacklinksView={() => {}}
          onChangeGraphDepth={() => {}}
          onLinkMention={() => {}}
          onNavigateDoc={() => {}}
          onOpenRelatedDoc={() => {}}
          onRetryBacklinks={() => {}}
          onSelectGraphDoc={() => {}}
          outboundRelations={[]}
          relatedDocs={relatedDocs}
          relatedPending={false}
          spaces={[]}
          unlinkedMentions={[]}
        />
      </Tabs>,
      { container: harness.container, client: createTestInkadeClient() },
    );

    try {
      expect(harness.container.textContent).toContain("Same Tag Note");
      expect(harness.container.textContent).toContain("Cross Topic Serendipity");

      const toggle = harness.container.querySelector<HTMLButtonElement>(
        '[data-testid="inspector-hide-same-tag-toggle"]',
      );
      expect(toggle).not.toBeNull();
      expect(toggle?.getAttribute("aria-pressed")).toBe("false");

      act(() => {
        toggle?.click();
      });

      expect(toggle?.getAttribute("aria-pressed")).toBe("true");
      expect(harness.container.textContent).not.toContain("Same Tag Note");
      expect(harness.container.textContent).toContain("Cross Topic Serendipity");
    } finally {
      await app.unmount();
    }
  });

  it("renders soft-tinted TagPills with workspace colors and Combo Picker suggestions without gray wrappers", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const dom = harness;
    const docId = asDocumentId("doc_tag_combo");
    const spaceId = asSpaceId("spc_tag_combo");
    const doc = makeTestDoc({ id: docId, spaceId, tags: ["architecture"], properties: {} });
    const workspaceTags: readonly WorkspaceTagEntry[] = [
      {
        workspaceId: asWorkspaceId("ws_default"),
        tagKey: "architecture",
        displayName: "architecture",
        color: "blue",
        icon: null,
        description: "",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        count: 4,
      },
      {
        workspaceId: asWorkspaceId("ws_default"),
        tagKey: "convergence",
        displayName: "convergence",
        color: "emerald",
        icon: null,
        description: "",
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
        count: 9,
      },
    ];
    let updatedTags: readonly string[] = doc.tags;
    let clickedTag: string | null = null;
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.tags(), workspaceTags);
    const client = createTestInkadeClient();
    client.tags.list = () => Promise.resolve(workspaceTags);

    const app = await renderWithApp(
      <InlineTagPillEditor
        addButtonTestId="doc-meta-add-tag-btn"
        inputTestId="doc-meta-tag-input"
        listTestId="doc-meta-tags"
        onNavigateTag={(tag) => {
          clickedTag = tag;
        }}
        onUpdateTags={(next) => {
          updatedTags = next;
        }}
        tags={doc.tags}
        variant="strip"
      />,
      { container: dom.container, client, queryClient },
    );

    try {
      await waitForCondition(
        () => dom.container.querySelector('[data-slot="tag-pill"]')?.getAttribute("data-tag-color") === "blue",
      );
      const pill = dom.container.querySelector<HTMLElement>('[data-slot="tag-pill"]');
      expect(pill).not.toBeNull();
      expect(pill?.getAttribute("data-tag-color")).toBe("blue");
      expect(pill?.getAttribute("data-tone")).toBe("tinted");
      expect(pill?.className).not.toContain("bg-transparent");
      expect(pill?.parentElement?.className).not.toContain("bg-muted/45");

      const pillLabelBtn = pill?.querySelector<HTMLButtonElement>("button:not([data-slot='tag-pill-remove'])");
      act(() => {
        (pillLabelBtn ?? pill)?.click();
      });
      expect(clickedTag as unknown).toBe("architecture");

      const addBtn = dom.container.querySelector<HTMLButtonElement>('[data-testid="doc-meta-add-tag-btn"]');
      expect(addBtn).not.toBeNull();
      act(() => {
        addBtn?.click();
      });
      await waitForCondition(() => Boolean(document.querySelector('[data-testid="doc-meta-tag-input"]')));
      const comboOption = Array.from(document.querySelectorAll('[role="option"]')).find((el) =>
        el.textContent?.includes("convergence"),
      ) as HTMLElement | undefined;
      expect(comboOption).not.toBeUndefined();
      act(() => {
        comboOption?.click();
      });
      expect(updatedTags).toEqual(["architecture", "convergence"]);
    } finally {
      await app.unmount();
    }
  });

  it("auto-shows only missing required properties at rest, keeps top props toggle single-track when editable, and preserves compact toggle in read-only mode", () => {
    initInkadeI18n("zh-CN");
    const manyFields: readonly PropertyFieldDefinition[] = [
      makeField({ key: "owner", label: "Owner", type: "text", requiredByAgent: true }),
      makeField({ key: "priority", label: "Priority", type: "text" }),
      makeField({ key: "phase", label: "Phase", type: "text" }),
      makeField({ key: "area", label: "Area", type: "text" }),
      makeField({ key: "extra", label: "Extra", type: "text" }),
    ];
    const optionalFields = manyFields.filter((f) => !f.requiredByAgent);
    const blankDoc = makeTestDoc({ id: asDocumentId("doc_blank_props"), properties: {} });
    const optionalBlankHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <DocumentPropertiesGrid
          addComposerOpen={false}
          doc={blankDoc}
          isReadOnly={false}
          onAddComposerOpenChange={() => {}}
          onUpdateProps={() => {}}
          schemaFields={optionalFields}
          workspaceDocs={[]}
        />
      </InkadeI18nProvider>,
    );
    expect(optionalBlankHtml).toBe("");

    const missingReqBlankHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <DocumentPropertiesGrid
          addComposerOpen={false}
          doc={blankDoc}
          isReadOnly={false}
          onAddComposerOpenChange={() => {}}
          onUpdateProps={() => {}}
          schemaFields={manyFields}
          workspaceDocs={[]}
        />
      </InkadeI18nProvider>,
    );
    expect(missingReqBlankHtml).toContain("prop-required-dot-owner");
    expect(missingReqBlankHtml).not.toContain("schema-prop-priority");

    const filledDoc = makeTestDoc({
      id: asDocumentId("doc_filled_props"),
      properties: { owner: "Alice", priority: "P1", phase: "D2", area: "Web", extra: "Hero" },
    });
    const space = makeTestSpace({ id: filledDoc.spaceId });
    const att: AttachmentRecord = {
      id: asAttachmentId("att_hero_1"),
      workspaceId: asWorkspaceId("ws_default"),
      filename: "diagram.png",
      mimeType: "image/png",
      byteSize: 2048,
      storageKey: "att/diagram.png",
      sha256: "abc",
      extractedText: null,
      createdAt: WEB_TEST_ISO,
      extractionStatus: "none" as const,
      uploadedByActorKey: null,
      draftLeaseExpiresAt: null,
      deletedAt: null,
    };

    const heroHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <DocumentHeaderBar
          attachments={{ items: [att], baseUrl: "http://127.0.0.1:4173" }}
          doc={{ ...filledDoc, icon: "🧪", docStatus: "evergreen" }}
          docActions={{
            onEnterEditMode: () => {},
            onExportDocx: () => {},
            onExportHtml: () => {},
            onExportMd: () => {},
            onImmediateSave: () => {},
            onLockReadMode: () => {},
            onMoveSpace: () => {},
            onOpenDispatch: () => {},
            onOpenPresentation: () => {},
            onOpenShare: () => {},
            onPrintPdf: () => {},
            onSetEditorMode: () => {},
            onToggleAgentDiff: () => {},
            onToggleFind: () => {},
            onToggleFormatBar: () => {},
            onTogglePin: () => {},
            onToggleShareViewerContext: () => {},
            onToggleSplitPane: () => {},
            onToggleSyncBacklinks: () => {},
            onTrash: () => {},
            onUpdateProps: () => {},
            onUpdateTags: () => {},
          }}
          draft={{ onCommitTitle: () => {}, titleRef: createRef() }}
          navActions={{
            onNavigateDocument: () => {},
            onNavigateBack: () => {},
            onNavigateSpace: () => {},
            onOpenMobileToc: () => {},
          }}
          part="hero"
          save={{ autosaveStatus: "idle", hasConflict: false, isDirty: false, pending: false, syncBacklinks: true }}
          space={{ activeSpaces: [space], current: space, name: space.name, schemaFields: manyFields, workspaceDocs: [] }}
          typography={{ onChange: () => {}, onOpenChange: () => {}, open: false, prefs: DEFAULT_TYPOGRAPHY_PREFS }}
          view={{
            editing: true,
            editorMode: "rich",
            embeddedInList: false,
            hideHeaderActions: false,
            isLgUp: true,
            isReadOnly: false,
            listPaneHidden: false,
            shareViewerContext: false,
            showAgentDiff: false,
            showFormatBar: false,
            splitMode: "closed",
            tocCount: 0,
          }}
        />
      </InkadeI18nProvider>,
    );

    expect(heroHtml).not.toContain("hero-required-props-banner");
    expect(heroHtml).toContain("doc-meta-props-toggle");
    expect(heroHtml).toContain('aria-expanded="false"');
    expect(heroHtml).not.toContain("doc-props-overflow-toggle");
    expect(heroHtml).toContain("doc-hero-attachments-pill");
    expect(heroHtml).toContain("🧪");

    const readOnlyFilledHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <DocumentPropertiesGrid
          addComposerOpen={false}
          doc={filledDoc}
          isReadOnly
          onAddComposerOpenChange={() => {}}
          onUpdateProps={() => {}}
          schemaFields={manyFields}
          workspaceDocs={[]}
        />
      </InkadeI18nProvider>,
    );
    expect(readOnlyFilledHtml).toContain("doc-hero-properties-grid");
    expect(readOnlyFilledHtml).toContain("doc-props-overflow-toggle");
    expect(readOnlyFilledHtml).toContain('aria-expanded="false"');

    const composerMissingRequiredHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="zh-CN">
        <DocumentPropertiesGrid
          addComposerOpen
          doc={blankDoc}
          isReadOnly={false}
          onAddComposerOpenChange={() => {}}
          onUpdateProps={() => {}}
          schemaFields={manyFields}
          workspaceDocs={[]}
        />
      </InkadeI18nProvider>,
    );
    expect(composerMissingRequiredHtml).toContain("prop-required-dot-owner");
    expect(composerMissingRequiredHtml).toContain("schema-prop-extra");
    expect(composerMissingRequiredHtml).not.toContain("doc-props-overflow-toggle");
  });

  it("renders orthogonal 4-tab Inspector without duplicate property editors and creates anchorKind=document discussions", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const dom = harness;
    const docId = asDocumentId("doc_insp_4tab");
    const doc = makeTestDoc({
      id: docId,
      contentMarkdown: "# Top Title\n\n## Alpha Section\n\nBody copy",
      properties: { owner: "Euan" },
    });
    const docDiscussion: EntityCommentRecord = {
      id: asEntityCommentId("cmt_doc_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: doc.spaceId,
      targetType: "document",
      targetId: docId,
      parentId: null,
      anchorKind: "entity",
      color: "amber",
      anchor: null,
      bodyMarkdown: "Whole document feedback",
      status: "open",
      trustTier: "owner_authored",
      authorType: "human",
      authorId: null,
      authorName: "Owner",
      bindingId: null,
      wakeEventId: null,
      sentToAgentAt: null,
      resolvedAt: null,
      resolvedByType: null,
      version: 1,
      createdAt: WEB_TEST_ISO,
      updatedAt: WEB_TEST_ISO,
      deletedAt: null,
    };
    let createdPayload: unknown = null;
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(docId), doc);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [makeTestSpace({ id: doc.spaceId })]);
    queryClient.setQueryData(
      inkadeQueryKeys.propertySchemas({ entityType: "document", scopeType: "space", scopeId: doc.spaceId }),
      [],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.threadBindings({ targetType: "document", targetId: docId }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.backlinks(docId), []);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), []);
    queryClient.setQueryData(
      inkadeQueryKeys.attachments({ entityType: "document", entityId: docId }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.shareLinks(docId), []);
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: docId, limit: 200 }),
      [docDiscussion],
    );

    const client = createTestInkadeClient();
    client.documents.get = () => Promise.resolve(doc);
    client.comments.list = () => Promise.resolve([docDiscussion]);
    client.comments.create = (input) => {
      createdPayload = input;
      return Promise.resolve({
        ...docDiscussion,
        id: asEntityCommentId("cmt_doc_2"),
        bodyMarkdown: input.bodyMarkdown ?? "",
      });
    };

    const app = await renderWithApp(
      <DocumentInspectorPanel activeTab="outline" documentId={docId} fallbackDoc={doc} open />,
      { container: dom.container, client, queryClient },
    );

    try {
      await waitForCondition(() =>
        Boolean(dom.container.querySelector('[data-inspector-tab="outline"]')),
      );
      expect(dom.container.querySelector('[data-inspector-tab="outline"]')).not.toBeNull();
      expect(dom.container.querySelector('[data-inspector-tab="annotations"]')).not.toBeNull();
      expect(dom.container.querySelector('[data-inspector-tab="relations"]')).not.toBeNull();
      expect(dom.container.querySelector('[data-inspector-tab="activity"]')).not.toBeNull();
      expect(dom.container.querySelector('[data-inspector-tab="properties"]')).toBeNull();
      expect(dom.container.querySelectorAll("[data-inspector-tab]")).toHaveLength(4);
      expect(dom.container.querySelector('[data-testid="inspector-outline-panel"]')).not.toBeNull();
      expect(dom.container.textContent).toContain("Top Title");
      expect(dom.container.textContent).toContain("Alpha Section");

      const annotationsTab = dom.container.querySelector<HTMLButtonElement>('[data-inspector-tab="annotations"]');
      act(() => {
        annotationsTab?.click();
      });
      await waitForCondition(() =>
        Boolean(dom.container.querySelector('[data-testid="inspector-annotations-panel"]')),
      );
      expect(dom.container.textContent).toContain("Whole document feedback");

      const pm = await waitForCondition(
        () => dom.container.querySelector<HTMLElement>('[data-testid="inspector-doc-discussion-editor"] .ProseMirror'),
        { label: "inspector discussion rich composer mounted" },
      );
      const postBtn = dom.container.querySelector<HTMLButtonElement>(
        '[data-testid="inspector-post-discussion-btn"]',
      );
      await act(async () => {
        const pasteEvent = new dom.window.Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
        Object.defineProperty(pasteEvent, "clipboardData", {
          configurable: true,
          value: { files: [], getData: (type: string) => (type === "text/plain" ? "New overall doc note" : "") },
        });
        pm.dispatchEvent(pasteEvent);
        await Promise.resolve();
      });
      act(() => {
        postBtn?.click();
      });
      await waitForCondition(() => createdPayload !== null);
      expect(createdPayload).toMatchObject({
        targetType: "document",
        targetId: docId,
        anchorKind: "entity",
        bodyMarkdown: "New overall doc note",
      });
    } finally {
      await app.unmount();
    }
  });

  it("defaults the local graph to 1-hop and still supports switching to 2-hop", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const docId = asDocumentId("doc_graph_depth");
    const doc = makeTestDoc({
      id: docId,
      title: "Graph Depth Doc",
      slug: "graph-depth-doc",
    });
    const space = makeTestSpace({ id: doc.spaceId });
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.document(docId), doc);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(
      inkadeQueryKeys.propertySchemas({ entityType: "document", scopeType: "space", scopeId: doc.spaceId }),
      [],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.threadBindings({ targetType: "document", targetId: docId }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.backlinks(docId), []);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc]);
    queryClient.setQueryData(
      inkadeQueryKeys.attachments({ entityType: "document", entityId: docId }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.shareLinks(docId), []);
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: docId, limit: 200 }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.unlinkedMentions(docId), []);
    queryClient.setQueryData(inkadeQueryKeys.relatedDocuments(docId, 8), []);

    const graphDepths: number[] = [];
    const client = createTestInkadeClient();
    client.documents.get = () => Promise.resolve(doc);
    client.documents.graph = (_id, depth) => {
      graphDepths.push(depth ?? 0);
      return Promise.resolve({
        centerDocumentId: docId,
        nodes: [
          {
            id: docId,
            title: doc.title,
            slug: doc.slug,
            spaceId: doc.spaceId,
            kind: doc.kind,
            tags: [],
            depth: 0,
          },
        ],
        edges: [],
      });
    };

    let latestInspector: ReturnType<typeof useDocumentInspectorData> | null = null;
    function InspectorProbe() {
      latestInspector = useDocumentInspectorData({
        documentId: docId,
        open: true,
        activeTab: "relations",
      });
      return null;
    }

    const app = await renderWithApp(<InspectorProbe />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      await waitForCondition(() => latestInspector?.graphDepth === 1);
      expect(latestInspector!.graphDepth).toBe(1);

      act(() => {
        latestInspector!.setBacklinksView("graph");
      });
      await waitForCondition(() => graphDepths.includes(1), { label: "1-hop graph fetch" });
      expect(graphDepths[0]).toBe(1);

      act(() => {
        latestInspector!.setGraphDepth(2);
      });
      await waitForCondition(() => latestInspector?.graphDepth === 2);
      await waitForCondition(() => graphDepths.includes(2), { label: "2-hop graph fetch" });
    } finally {
      await app.unmount();
    }
  });

  it("renders graph error alert with retry button in InspectorRelationsTab and invokes onRetryGraph", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({ id: asDocumentId("doc_graph_err"), title: "Graph Err" });
    let retryCount = 0;

    const app = await renderWithApp(
      <Tabs value="relations">
        <InspectorRelationsTab
          activeDocumentId={doc.id}
          allDocs={[doc]}
          backlinks={[]}
          backlinksError={false}
          backlinksPending={false}
          backlinksView="graph"
          graphData={undefined}
          graphDepth={1}
          graphError
          graphPending={false}
          linkingMentionKey={null}
          onChangeBacklinksView={() => {}}
          onChangeGraphDepth={() => {}}
          onLinkMention={() => {}}
          onNavigateDoc={() => {}}
          onOpenRelatedDoc={() => {}}
          onRetryBacklinks={() => {}}
          onRetryGraph={() => {
            retryCount += 1;
          }}
          onSelectGraphDoc={() => {}}
          outboundRelations={[]}
          relatedDocs={[]}
          relatedPending={false}
          spaces={[makeTestSpace({ id: doc.spaceId })]}
          unlinkedMentions={[]}
        />
      </Tabs>,
      { container: harness.container },
    );
    try {
      const alert = await waitForCondition(
        () => harness!.container.querySelector('[role="alert"]'),
        { label: "graph error callout" },
      );
      const retryBtn = alert.querySelector<HTMLButtonElement>("button");
      expect(retryBtn).not.toBeNull();
      act(() => {
        retryBtn?.click();
      });
      expect(retryCount).toBe(1);
    } finally {
      await app.unmount();
    }
  });

  it("keeps non-revoked expired share links visible and resets DocumentInspectorPanel state on documentId switch", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const active = makeShareLink({ id: asShareLinkId("shr_active_keep"), expiresAt: "2099-01-01T00:00:00.000Z" });
    const expired = makeShareLink({ id: asShareLinkId("shr_expired_keep"), expiresAt: "2020-01-01T00:00:00.000Z" });
    const doc1 = makeTestDoc({ id: asDocumentId("doc_insp_switch_1"), title: "Doc One" });
    const doc2 = makeTestDoc({ id: asDocumentId("doc_insp_switch_2"), title: "Doc Two" });

    const sectionApp = await renderWithApp(
      <InspectorAttachmentsAndShareSection
        activeShareLinks={[active]}
        attachmentBaseUrl="http://localhost"
        attachments={[]}
        attachmentsOpen={false}
        attachmentsPending={false}
        buildShareUrl={(token) => `http://localhost/share/${token}`}
        creatingShare={false}
        isReadOnly={false}
        onAttachmentsOpenChange={() => {}}
        onCreateShare={() => {}}
        onDownloadAttachment={() => {}}
        onRevokeShare={() => Promise.resolve()}
        onShareExpiryChange={() => {}}
        onShareOpenChange={() => {}}
        shareExpiry="7d"
        shareLinks={[active, expired]}
        shareOpen
      />,
      { container: harness.container },
    );
    try {
      expect(harness.container.textContent).toContain("Active");
      expect(harness.container.textContent).toContain("Expired");
      expect(harness.container.textContent).toContain("2099");
      expect(harness.container.textContent).toContain("2020");
    } finally {
      await sectionApp.unmount();
    }

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    for (const d of [doc1, doc2]) {
      queryClient.setQueryData(inkadeQueryKeys.document(d.id), d);
      queryClient.setQueryData(inkadeQueryKeys.threadBindings({ targetType: "document", targetId: d.id }), []);
      queryClient.setQueryData(inkadeQueryKeys.backlinks(d.id), []);
      queryClient.setQueryData(inkadeQueryKeys.attachments({ entityType: "document", entityId: d.id }), []);
      queryClient.setQueryData(inkadeQueryKeys.shareLinks(d.id), []);
      queryClient.setQueryData(inkadeQueryKeys.entityComments({ targetType: "document", targetId: d.id, limit: 200 }), []);
    }
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [makeTestSpace({ id: doc1.spaceId })]);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc1, doc2]);
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);

    const panelApp = await renderWithApp(
      <DocumentInspectorPanel documentId={doc1.id} fallbackDoc={doc1} open />,
      { container: harness.container, queryClient },
    );
    try {
      const relationsTab = await waitForCondition(
        () => harness!.container.querySelector<HTMLButtonElement>('[data-inspector-tab="relations"]'),
        { label: "relations tab on doc1" },
      );
      act(() => {
        relationsTab.click();
      });
      await waitForCondition(
        () => harness!.container.querySelector('[data-inspector-section="backlinks"]'),
        { label: "doc1 relations tab active" },
      );
      await panelApp.rerender(
        <DocumentInspectorPanel documentId={doc2.id} fallbackDoc={doc2} open />,
      );
      await waitForCondition(
        () => harness!.container.querySelector('[data-testid="inspector-outline-panel"]'),
        { label: "inspector tab reset to outline on doc2 switch" },
      );
    } finally {
      await panelApp.unmount();
    }
  });

  it("uses neutral discussion placeholder when idle and supports @agent mention dispatch in InspectorAnnotationsTab", async () => {
    harness = installWebDomHarness({ url: "http://localhost/", locale: "en-US" });
    const dom = harness;
    const docId = asDocumentId("doc_insp_mention");
    const doc = makeTestDoc({ id: docId, title: "Mention Doc" });
    const binding = makeTestBinding({
      id: asThreadBindingId("bnd_insp_1"),
      target: { entityType: "document", entityId: docId },
      adeKind: "codex",
      title: "Codex Reviewer",
      status: "running",
    });

    const createdPayloads: unknown[] = [];
    const dispatchCalls: unknown[] = [];
    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({ queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 } });
    queryClient.setQueryData(inkadeQueryKeys.document(docId), doc);
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [makeTestSpace({ id: doc.spaceId })]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document", scopeType: "space", scopeId: doc.spaceId }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({ targetType: "document", targetId: docId }), []);
    queryClient.setQueryData(inkadeQueryKeys.backlinks(docId), []);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), []);
    queryClient.setQueryData(inkadeQueryKeys.attachments({ entityType: "document", entityId: docId }), []);
    queryClient.setQueryData(inkadeQueryKeys.shareLinks(docId), []);
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);
    queryClient.setQueryData(inkadeQueryKeys.entityComments({ targetType: "document", targetId: docId, limit: 200 }), []);

    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/dispatch")) {
        dispatchCalls.push(url);
        return Promise.resolve(
          new Response(
            JSON.stringify({
              comment: makeTestComment({ id: asEntityCommentId("cmt_new_1"), targetId: docId }),
              binding: null,
              wakeEvent: null,
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          ),
        );
      }
      return Promise.resolve(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    });
    client.comments.create = (input) => {
      createdPayloads.push(input);
      return Promise.resolve(
        makeTestComment({
          id: asEntityCommentId("cmt_new_1"),
          targetId: docId,
          anchorKind: "entity",
          anchor: null,
          bodyMarkdown: input.bodyMarkdown ?? "",
        }),
      );
    };

    const app = await renderWithApp(
      <DocumentInspectorPanel activeTab="annotations" documentId={docId} fallbackDoc={doc} open />,
      { container: dom.container, client, queryClient },
    );

    try {
      const pm = await waitForCondition(
        () => dom.container.querySelector<HTMLElement>('[data-testid="inspector-doc-discussion-editor"] .ProseMirror'),
        { label: "inspector discussion rich composer" },
      );
      const expectedNeutralPlaceholder =
        "addDiscussionNeutralPlaceholder" in enUS.document
          ? String((enUS.document as Readonly<Record<string, unknown>>).addDiscussionNeutralPlaceholder)
          : "document.addDiscussionNeutralPlaceholder";
      expect(pm.getAttribute("aria-label")).toBe(expectedNeutralPlaceholder);
      expect(pm.getAttribute("aria-label")).not.toBe(enUS.document.addDiscussionPlaceholder);

      // Offline active binding keeps neutral placeholder; matching online session flips to Agent prompt.
      act(() => {
        queryClient.setQueryData(inkadeQueryKeys.threadBindings({ targetType: "document", targetId: docId }), [binding]);
      });
      expect(pm.getAttribute("aria-label")).toBe(expectedNeutralPlaceholder);

      act(() => {
        queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), [
          {
            id: asBridgeSessionId("brs_inspector_1"),
            workspaceId: asWorkspaceId("ws_default"),
            harnessName: binding.adeKind,
            adeKind: binding.adeKind,
            externalThreadId: binding.externalThreadId,
            workspacePath: null,
            pid: null,
            capabilities: {},
            status: "online",
            lastSeenAt: WEB_TEST_ISO,
            createdAt: WEB_TEST_ISO,
          },
        ]);
      });
      await waitForCondition(() => pm.getAttribute("aria-label") === enUS.document.addDiscussionPlaceholder, {
        label: "discussion placeholder flips to agent prompt",
      });

      await act(async () => {
        const pasteEvent = new dom.window.Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
        Object.defineProperty(pasteEvent, "clipboardData", {
          configurable: true,
          value: { files: [], getData: (type: string) => (type === "text/plain" ? "Please inspect @codex" : "") },
        });
        pm.dispatchEvent(pasteEvent);
        await Promise.resolve();
      });
      const option = await waitForCondition(
        () => dom.container.querySelector<HTMLButtonElement>(`[data-testid="marginalia-agent-mention-option-${binding.id}"]`),
        { label: "@codex mention menu visible in document discussion" },
      );
      act(() => {
        option.click();
      });
      const postBtn = dom.container.querySelector<HTMLButtonElement>('[data-testid="inspector-post-discussion-btn"]');
      act(() => {
        postBtn?.click();
      });
      await waitForCondition(() => createdPayloads.length === 1 && dispatchCalls.length === 1, {
        label: "discussion created and dispatched to bound session",
      });
      expect(createdPayloads[0]).toMatchObject({ bindingId: binding.id });
    } finally {
      await queryClient.cancelQueries();
      await app.unmount();
    }
  });
});
