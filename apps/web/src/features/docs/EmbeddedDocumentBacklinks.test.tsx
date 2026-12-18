import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, type RelatedDocumentHit } from "@inkade/core";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { EmbeddedDocumentBacklinks } from "./EmbeddedDocumentBacklinks.tsx";

const ROW_TEST_ID_PREFIX = "embedded-related-inline-doc_";

function makeRelatedHit(index: number): RelatedDocumentHit {
  return {
    documentId: asDocumentId(`doc_related_${index}`),
    spaceId: asSpaceId("spc_related"),
    kind: "article",
    title: `Related note ${index}`,
    excerpt: "",
    tags: [],
    similarity: 0.5,
    updatedAt: "2026-12-10T00:00:00.000Z",
  };
}

function makeClient(related: readonly RelatedDocumentHit[]) {
  const client = createTestInkadeClient();
  client.documents.related = () => Promise.resolve(related);
  client.documents.listBacklinks = () => Promise.resolve([]);
  client.documents.unlinkedMentions = () => Promise.resolve([]);
  return client;
}

describe("EmbeddedDocumentBacklinks inline related list", () => {
  let harness: WebDomHarness | null = null;
  let rendered: RenderedAppHandle | null = null;

  afterEach(async () => {
    await rendered?.unmount();
    rendered = null;
    harness?.cleanup();
    harness = null;
  });

  async function renderWithRelatedDocs(related: readonly RelatedDocumentHit[]): Promise<void> {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_backlinks_host"),
      spaceId: asSpaceId("spc_related"),
    });
    rendered = await renderWithApp(
      <EmbeddedDocumentBacklinks
        doc={doc}
        isReadOnly={false}
        onNavigate={() => undefined}
        spaces={[]}
        workspaceDocs={[]}
      />,
      { container: harness.container, client: makeClient(related) },
    );
  }

  function visibleRowIds(): string[] {
    return Array.from(
      harness!.container.querySelectorAll(`[data-testid^="${ROW_TEST_ID_PREFIX}"]`),
      (el) => el.getAttribute("data-testid") ?? "",
    );
  }

  it("hides the expand trigger when exactly three related notes exist and there are no backlinks", async () => {
    await renderWithRelatedDocs([1, 2, 3].map(makeRelatedHit));

    await waitForCondition(() => (visibleRowIds().length === 3 ? true : null), {
      label: "three inline related notes",
    });
    expect(harness!.container.querySelector('[data-testid="embedded-relations-toggle"]')).toBeNull();
  });

  it("expands the single list from three to five rows without duplicating any document", async () => {
    await renderWithRelatedDocs([1, 2, 3, 4, 5].map(makeRelatedHit));

    await waitForCondition(() => (visibleRowIds().length === 3 ? true : null), {
      label: "three related notes before expanding",
    });
    const toggle = harness!.container.querySelector('[data-testid="embedded-relations-toggle"]');
    if (!toggle) throw new Error("Expected expand trigger for more than three related notes");

    act(() => {
      toggle.dispatchEvent(new harness!.window.MouseEvent("click", { bubbles: true, cancelable: true }));
    });

    await waitForCondition(() => (visibleRowIds().length === 5 ? true : null), {
      label: "all five related notes after expanding",
    });
    const ids = visibleRowIds();
    expect(new Set(ids).size).toBe(5);
    expect(ids).toEqual([1, 2, 3, 4, 5].map((i) => `${ROW_TEST_ID_PREFIX}related_${i}`));
    expect(
      harness!.container.querySelectorAll('[data-testid="embedded-related-full-list"]'),
    ).toHaveLength(0);
  });

  it("wires RelatedNotesInlineList clicks through the Peek toggle when enabled", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc = makeTestDoc({
      id: asDocumentId("doc_backlinks_host_peek"),
      spaceId: asSpaceId("spc_related"),
    });
    const navCalls: string[] = [];
    const client = makeClient([makeRelatedHit(1), makeRelatedHit(2)]);
    const router = createRouter({
      routeTree: createRootRoute({
        component: () => (
          <EmbeddedDocumentBacklinks
            doc={doc}
            isReadOnly={false}
            onNavigate={(docId) => navCalls.push(docId)}
            spaces={[]}
            workspaceDocs={[]}
          />
        ),
      }),
      history: createMemoryHistory({ initialEntries: [`/docs/${doc.id}`] }),
    });
    rendered = await renderWithApp(<RouterProvider router={router} />, {
      container: harness.container,
      client,
    });

    const toggle = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>('[data-testid="backlinks-side-peek-toggle"]'),
      { label: "backlinks side-peek toggle visible with inline related notes" },
    );
    const firstRelatedBtn = await waitForCondition(
      () => harness!.container.querySelector<HTMLButtonElement>(`[data-testid="${ROW_TEST_ID_PREFIX}related_1"]`),
      { label: "first inline related note rendered" },
    );

    act(() => {
      toggle.click();
    });
    expect(toggle.getAttribute("aria-pressed")).toBe("true");

    act(() => {
      firstRelatedBtn.click();
    });
    await waitForCondition(
      () => (router.state.location.search as { readonly peek?: unknown }).peek === "doc:doc_related_1",
      { label: "RelatedNotesInlineList row opens ?peek=doc:doc_related_1 when Peek toggle is active" },
    );
    expect(navCalls).toEqual([]);
  });
});
