import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asProjectId,
  asSpaceId,
  asThreadBindingId,
  type EntityCommentListItem,
  type SpaceSummaryResponse,
} from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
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
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { buildCollaborationGroups, resolveSpaceCollaborationTotal } from "./space-collaboration-groups.ts";
import { SpaceCollaborationTab } from "./SpaceCollaborationTab.tsx";
import { SpaceHubHeader } from "./SpaceHubHeader.tsx";
import { SpaceOverviewDrawer } from "./SpaceOverviewDrawer.tsx";

function installSpaceDom(): WebDomHarness {
  const domHarness = installWebDomHarness({ locale: "en-US" });
  domHarness.window.scrollTo = () => {};
  (globalThis as Record<string, unknown>).scrollTo = () => {};
  domHarness.window.HTMLElement.prototype.scrollTo = () => {};
  return domHarness;
}

function clickEl(el: Element | null | undefined): void {
  if (!el) throw new Error("Expected clickable element");
  act(() => {
    if (el instanceof HTMLElement) el.click();
    else el.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true }));
  });
}

function mountSpaceRouter(ui: React.ReactElement) {
  const rootRoute = createRootRoute({ component: () => ui });
  const routes = [
    "/docs/$docId",
    "/settings/$section",
    "/spaces/$spaceId",
    "/library",
    "/projects/$projectId",
    "/tasks",
  ].map((path) => createRoute({ getParentRoute: () => rootRoute, path, component: () => null }));
  return createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: ["/spaces/spc_research"] }),
  });
}

describe("Spaces V2 collaboration & guidance", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  it("groups polymorphic AdeThreadBinding targets + EntityCommentRecord by entityId", () => {
    const spaceId = asSpaceId("spc_research");
    const doc = makeTestDoc({ id: asDocumentId("doc_1"), spaceId, title: "Spec Doc" });
    const docBinding = makeTestBinding({
      id: asThreadBindingId("bnd_1"),
      spaceId,
      target: { entityType: "document", entityId: doc.id },
      status: "running",
    });
    const projectComment: EntityCommentListItem = {
      ...makeTestComment({
        id: asEntityCommentId("cmt_p1"),
        spaceId,
        targetType: "project",
        targetId: asProjectId("prj_1"),
        anchorKind: "entity",
        bodyMarkdown: "Project review",
      }),
      targetTitle: "Kernel Project",
    };

    const groups = buildCollaborationGroups({
      spaceId,
      spaceDocs: [doc],
      pinnedDocuments: [],
      bindings: [docBinding],
      comments: [projectComment],
      untitledFallback: "Untitled",
    });

    expect(groups).toHaveLength(2);
    expect(resolveSpaceCollaborationTotal({ activeThreadCount: 2, openCommentCount: 5 })).toBe(7);
    expect(
      resolveSpaceCollaborationTotal({
        activeThreadCount: 0,
        waitingThreadCount: 1,
        openCommentCount: 0,
      }),
    ).toBe(1);
    expect(
      resolveSpaceCollaborationTotal({
        activeThreadCount: 2,
        waitingThreadCount: 1,
        openCommentCount: 4,
      }),
    ).toBe(7);
  });

  it("renders SpaceHubHeader projects tab, SpaceCollaborationTab comments, and SpaceOverviewDrawer guidance attest", async () => {
    harness = installSpaceDom();
    const doc = makeTestDoc({
      id: asDocumentId("doc_guide"),
      spaceId: asSpaceId("spc_research"),
      title: "Space Guidance",
      ownerAttestedAt: null,
      ownerAttestedHash: null,
    });
    const space = makeTestSpace({
      id: asSpaceId("spc_research"),
      name: "Research",
      guidanceDocId: doc.id,
    });
    const summary: SpaceSummaryResponse = {
      spaceId: space.id,
      documentCount: 4,
      openTaskCount: 2,
      completedTaskCount: 1,
      activeThreadCount: 1,
      waitingThreadCount: 0,
      openCommentCount: 2,
      pinnedDocuments: [doc],
    };
    const comment: EntityCommentListItem = {
      ...makeTestComment({
        id: asEntityCommentId("cmt_1"),
        spaceId: space.id,
        targetType: "document",
        targetId: doc.id,
        anchorKind: "text_quote",
        anchor: { quote: "Important invariant", anchorStatus: "anchored" },
        bodyMarkdown: "Check lock safety",
      }),
      targetTitle: doc.title,
    };

    let attested = false;
    const client = createTestInkadeClient();
    client.documents.list = () => Promise.resolve([doc]);
    client.documents.get = () => Promise.resolve(doc);
    client.threadBindings.list = () => Promise.resolve([]);
    client.comments.list = () => Promise.resolve([comment]);
    client.guidance.resolve = () =>
      Promise.resolve({
        layers: [],
        rejections: attested
          ? []
          : [
              {
                code: "GUIDANCE_UNATTESTED",
                docId: doc.id,
                layerKind: "space",
                scopeId: space.id,
                reason: "missing_attestation",
              },
            ],
        dropped: [],
        totalTokens: 0,
        maxTokensPerLayer: 1500,
        maxTotalTokens: 6000,
        renderedMarkdown: "",
      });
    client.documents.attestOwner = () => {
      attested = true;
      return Promise.resolve({ ...doc, ownerAttestedAt: WEB_TEST_ISO });
    };

    const router = mountSpaceRouter(
      <div>
        <SpaceHubHeader
          activeTab="projects"
          onOpenOverview={() => undefined}
          onTabChange={() => undefined}
          projectsCount={3}
          space={space}
          summary={summary}
        />
        <SpaceOverviewDrawer
          isReadOnly={false}
          onOpenChange={() => undefined}
          onOpenSchemaDialog={() => undefined}
          onSelectTab={() => undefined}
          open
          projectsCount={3}
          space={space}
          summary={summary}
        />
        <SpaceCollaborationTab pinnedDocuments={[doc]} spaceId={space.id} />
      </div>,
    );

    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    await waitForCondition(
      () => harness!.container.querySelector(`[data-testid="collab-comment-${comment.id}"]`) !== null,
      { label: "collab comment rendered" },
    );

    expect(harness.container.querySelector('[data-testid="space-hub-tab-projects"]')?.textContent).toContain("3");
    expect(harness.container.querySelector('[data-testid="space-hub-collab-link"]')?.textContent).toContain("3");

    const attestBtn = await waitForCondition(
      () => harness!.document.body.querySelector('[data-testid="space-guidance-attest-btn"]'),
      { label: "space guidance attest btn" },
    );
    clickEl(attestBtn);
    await waitForCondition(() => attested, { label: "space guidance attested" });
  });
});
