import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asOutlineNodeId,
  asSpaceId,
  asWorkspaceId,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import type React from "react";
import { act, createRef } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestComment,
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import { createTestQueryClient, renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { DocumentInspectorPanel } from "./DocumentInspectorPanel.tsx";

describe("Inspector host container isolation", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("scopes InspectorOutlineTab and InspectorAnnotationsTab scrollIntoView to the active host containerRef", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const dom = harness;
    const space = makeTestSpace({ id: asSpaceId("spc_iso") });
    const docId = asDocumentId("doc_iso_host");
    const outlineDocId = asDocumentId("doc_iso_outline");
    const commentId = asEntityCommentId("cmt_iso_1");
    const nodeId = asOutlineNodeId("nod_iso_1");

    const doc = makeTestDoc({
      id: docId,
      spaceId: space.id,
      title: "Isolation Host Doc",
      contentMarkdown: "# Isolation Host Doc\n\n## Shared Section\n\nBody text.",
      contentText: "Isolation Host Doc Shared Section Body text.",
    });
    const outlineDoc = makeTestDoc({
      id: outlineDocId,
      spaceId: space.id,
      kind: "outline",
      title: "Isolation Outline",
      contentMarkdown: "",
      contentText: "",
    });
    const anchoredComment = makeTestComment({
      id: commentId,
      targetId: docId,
      anchor: { quote: "Body text", anchorStatus: "anchored" },
      bodyMarkdown: "Inspect host mark only",
    });

    const scrolled: string[] = [];
    const hostRef = createRef<HTMLDivElement>();

    const foreignCanvas = dom.document.createElement("div");
    foreignCanvas.setAttribute("data-slot", "document-canvas");
    foreignCanvas.setAttribute("data-testid", "foreign-peek-canvas");
    const foreignProse = dom.document.createElement("div");
    foreignProse.className = "inkade-prose";
    const foreignH2 = dom.document.createElement("h2");
    foreignH2.id = "shared-section";
    foreignH2.textContent = "Shared Section";
    foreignH2.scrollIntoView = () => {
      scrolled.push("foreign:heading");
    };
    const foreignNode = dom.document.createElement("div");
    foreignNode.setAttribute("data-node-id", nodeId);
    foreignNode.scrollIntoView = () => {
      scrolled.push("foreign:node");
    };
    const foreignMark = dom.document.createElement("mark");
    foreignMark.setAttribute("data-comment-id", commentId);
    foreignMark.scrollIntoView = () => {
      scrolled.push("foreign:comment");
    };
    foreignProse.appendChild(foreignH2);
    foreignProse.appendChild(foreignNode);
    foreignProse.appendChild(foreignMark);
    foreignCanvas.appendChild(foreignProse);
    dom.document.body.appendChild(foreignCanvas);

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 5 * 60_000 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.document(docId), doc);
    queryClient.setQueryData(inkadeQueryKeys.document(outlineDocId), outlineDoc);
    queryClient.setQueryData(inkadeQueryKeys.documents({ limit: 300 }), [doc, outlineDoc]);
    queryClient.setQueryData(
      inkadeQueryKeys.propertySchemas({ entityType: "document", scopeType: "space", scopeId: space.id }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({ targetType: "document", targetId: docId }), []);
    queryClient.setQueryData(
      inkadeQueryKeys.threadBindings({ targetType: "document", targetId: outlineDocId }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.backlinks(docId), []);
    queryClient.setQueryData(inkadeQueryKeys.backlinks(outlineDocId), []);
    queryClient.setQueryData(inkadeQueryKeys.attachments({ entityType: "document", entityId: docId }), []);
    queryClient.setQueryData(inkadeQueryKeys.shareLinks(docId), []);
    queryClient.setQueryData(inkadeQueryKeys.bridgeSessions({ status: "online" }), []);
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: docId, limit: 200 }),
      [anchoredComment],
    );
    queryClient.setQueryData(
      inkadeQueryKeys.entityComments({ targetType: "document", targetId: outlineDocId, limit: 200 }),
      [],
    );
    queryClient.setQueryData(inkadeQueryKeys.outlineNodes(outlineDocId), [
      {
        id: nodeId,
        documentId: outlineDocId,
        workspaceId: asWorkspaceId("ws_default"),
        parentNodeId: null,
        sortOrder: 0,
        contentText: "Isolated Root Node",
        contentJson: null,
        collapsed: false,
        trashedAt: null,
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-01T00:00:00.000Z",
      },
    ]);

    const client = createTestInkadeClient();
    client.comments.list = (params) =>
      Promise.resolve(params?.targetId === docId ? [anchoredComment] : []);

    function DualCanvasHarness({
      activeDoc,
      activeTab,
    }: {
      readonly activeDoc: typeof doc;
      readonly activeTab: "outline" | "annotations";
    }): React.ReactElement {
      return (
        <div>
          <div ref={hostRef} data-testid="active-host-canvas">
            <div className="inkade-prose">
              <h2
                id="shared-section"
                ref={(el) => {
                  if (el) el.scrollIntoView = () => scrolled.push("host:heading");
                }}
              >
                Shared Section
              </h2>
              <div
                data-node-id={nodeId}
                ref={(el) => {
                  if (el) el.scrollIntoView = () => scrolled.push("host:node");
                }}
              />
              <mark
                data-comment-id={commentId}
                ref={(el) => {
                  if (el) el.scrollIntoView = () => scrolled.push("host:comment");
                }}
              >
                Body text
              </mark>
            </div>
          </div>
          <DocumentInspectorPanel
            activeTab={activeTab}
            containerRef={hostRef}
            documentId={activeDoc.id}
            fallbackDoc={activeDoc}
            open
          />
        </div>
      );
    }

    rendered = await renderWithApp(<DualCanvasHarness activeDoc={doc} activeTab="outline" />, {
      container: dom.container,
      client,
      queryClient,
    });

    const headingBtn = await waitForCondition(
      () =>
        Array.from(
          dom.container.querySelectorAll<HTMLButtonElement>('[data-testid="inspector-outline-panel"] button'),
        ).find((btn) => btn.textContent?.includes("Shared Section")) ?? null,
      { label: "inspector heading button" },
    );
    act(() => {
      headingBtn.click();
    });
    expect(scrolled).toEqual(["host:heading"]);

    // Outline root node scroll stays inside host containerRef
    scrolled.length = 0;
    await rendered.rerender(<DualCanvasHarness activeDoc={outlineDoc} activeTab="outline" />);
    const rootNodeBtn = await waitForCondition(
      () =>
        Array.from(
          dom.container.querySelectorAll<HTMLButtonElement>('[data-testid="inspector-outline-panel"] button'),
        ).find((btn) => btn.textContent?.includes("Isolated Root Node")) ?? null,
      { label: "outline root node button" },
    );
    act(() => {
      rootNodeBtn.click();
    });
    expect(scrolled).toEqual(["host:node"]);

    // Annotations tab comment click scrolls only host mark
    scrolled.length = 0;
    await rendered.rerender(<DualCanvasHarness activeDoc={doc} activeTab="annotations" />);
    const commentTrigger = await waitForCondition(
      () =>
        dom.container.querySelector<HTMLButtonElement>(
          '[data-testid="inspector-anchored-highlights-list"] button[aria-expanded]',
        ),
      { label: "anchored highlight item rendered" },
    );
    act(() => {
      commentTrigger.click();
    });
    expect(scrolled).toEqual(["host:comment"]);

    // Missing containerRef never falls back to global document.querySelector('[data-slot="document-canvas"]')
    scrolled.length = 0;
    await rendered.rerender(
      <DocumentInspectorPanel activeTab="outline" documentId={doc.id} fallbackDoc={doc} open />,
    );
    const fallbackHeadingBtn = await waitForCondition(
      () =>
        Array.from(
          dom.container.querySelectorAll<HTMLButtonElement>('[data-testid="inspector-outline-panel"] button'),
        ).find((btn) => btn.textContent?.includes("Shared Section")) ?? null,
      { label: "unscoped heading button" },
    );
    act(() => {
      fallbackHeadingBtn.click();
    });
    expect(scrolled).toEqual([]);

    foreignCanvas.remove();
    await queryClient.cancelQueries();
  });
});
