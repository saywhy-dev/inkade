import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asWorkspaceId,
  type DocumentSummary,
} from "@inkade/core";
import { inkadeQueryKeys } from "@inkade/sdk";
import { act, useRef } from "react";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import {
  createTestInkadeClient,
  makeTestDoc,
  makeTestSpace,
} from "../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
} from "../../test-utils/render-with-app.tsx";
import {
  clearUnsavedNavigationBlocker,
  setUnsavedNavigationBlocker,
} from "../shell/workspace-shell-store.ts";
import type { LibraryViewUrlState } from "./types.ts";
import { useLibraryWorkspace } from "./useLibraryWorkspace.ts";

function makeDocSummary(id: string, title: string): DocumentSummary {
  return {
    ...makeTestDoc({
      id: asDocumentId(id),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      kind: "article",
      title,
      slug: id,
      excerpt: title,
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    }),
    properties: null,
  };
}

describe("Studio doc-switch draft loss prevention", () => {
  let harness: WebDomHarness | null = null;

  beforeEach(() => {
    clearUnsavedNavigationBlocker();
  });

  afterEach(() => {
    clearUnsavedNavigationBlocker();
    harness?.cleanup();
    harness = null;
  });

  it("prevents synchronous selectedDocId switch during unsaved draft in list mode and opens full-page docs directly in table/board mode", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc1 = makeDocSummary("doc_studio_1", "Studio Doc 1");
    const doc2 = makeDocSummary("doc_studio_2", "Studio Doc 2");
    const space = makeTestSpace({
      id: asSpaceId("spc_1"),
      workspaceId: asWorkspaceId("ws_1"),
      name: "Notes",
      slug: "notes",
      color: "slate",
      defaultKind: "article",
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData([...inkadeQueryKeys.documents(), "infinite"], {
      pages: [[doc1, doc2]],
      pageParams: [0],
    });
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);

    const client = createTestInkadeClient(() =>
      Promise.resolve(new Response("[]", { status: 200 })),
    );

    const urlPatches: Array<Partial<LibraryViewUrlState>> = [];
    let latestWorkspace!: ReturnType<typeof useLibraryWorkspace>;

    function Harness({ urlState }: { urlState: LibraryViewUrlState }) {
      const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
      latestWorkspace = useLibraryWorkspace({
        urlState,
        onUrlStateChange: (patch) => {
          urlPatches.push(patch);
        },
        scrollToDocIdRef,
      });
      return <div />;
    }

    const handle = await renderWithApp(<Harness urlState={{ view: "list", doc: doc1.id }} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      expect(latestWorkspace.selectedDocId).toBe(doc1.id);

      // Simulate unsaved edit within debounce window
      let flushed = false;
      setUnsavedNavigationBlocker({
        shouldBlock: true,
        confirmMessage: "unsaved",
        options: {
          onSaveAndLeave: () => {
            flushed = true;
            return Promise.resolve(true);
          },
        },
      });

      // Attempt to switch selectedDocId while blocker is active
      urlPatches.length = 0;
      act(() => {
        latestWorkspace.setSelectedDocId(doc2.id);
      });

      // MUST stay on doc1 until router blocker confirms & updates urlState.doc
      expect(urlPatches.some((p) => p.doc === doc2.id)).toBe(true);
      expect(latestWorkspace.selectedDocId).toBe(doc1.id);

      // Simulate router blocker confirming & updating urlState.doc -> doc2.id
      await handle.rerender(<Harness urlState={{ view: "list", doc: doc2.id }} />);
      expect(latestWorkspace.selectedDocId).toBe(doc2.id);
      expect(flushed).toBe(false);

      // In table/grid/board mode, primary click opens full-page /docs/$docId directly without studio preview
      await handle.rerender(<Harness urlState={{ view: "table" }} />);
      urlPatches.length = 0;
      clearUnsavedNavigationBlocker();
      act(() => {
        latestWorkspace.handleOpenStudioDoc(doc1);
      });
      expect(urlPatches.some((p) => p.doc === doc1.id)).toBe(false);
      expect("studioDocId" in latestWorkspace).toBe(false);

      // Verify non-URL-controlled fallback flushes before switching selectedDocId
      let fallbackWorkspace!: ReturnType<typeof useLibraryWorkspace>;
      function UncontrolledHarness() {
        const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
        fallbackWorkspace = useLibraryWorkspace({
          activeViewId: "sv_1" as never,
          scrollToDocIdRef,
        });
        return <div />;
      }
      await handle.rerender(<UncontrolledHarness />);
      act(() => {
        fallbackWorkspace.handleViewModeChange("list");
        fallbackWorkspace.setSelectedDocId(doc1.id);
      });
      expect(fallbackWorkspace.selectedDocId).toBe(doc1.id);

      let savedBeforeSwitch = false;
      setUnsavedNavigationBlocker({
        shouldBlock: true,
        confirmMessage: "unsaved",
        options: {
          onSaveAndLeave: () => {
            savedBeforeSwitch = true;
            return Promise.resolve(true);
          },
        },
      });
      await act(async () => {
        await fallbackWorkspace.requestSelectedDocChange(doc2.id);
      });
      expect(savedBeforeSwitch).toBe(true);
      expect(fallbackWorkspace.selectedDocId).toBe(doc2.id);
    } finally {
      await handle.unmount();
    }
  });
});
