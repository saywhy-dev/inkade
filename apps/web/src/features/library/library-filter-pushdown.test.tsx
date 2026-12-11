import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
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
  waitForCondition,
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
import type { LibraryViewUrlState } from "./types.ts";
import { useLibraryWorkspace } from "./useLibraryWorkspace.ts";

function makeDocSummary(id: string, title: string): DocumentSummary {
  return {
    ...makeTestDoc({
      id: asDocumentId(id),
      workspaceId: asWorkspaceId("ws_1"),
      spaceId: asSpaceId("spc_1"),
      kind: "clip",
      title,
      slug: id,
      excerpt: title,
      tags: ["focus"],
      pinned: true,
      unreadAgentUpdate: true,
      createdAt: "2026-12-04T00:00:00.000Z",
      updatedAt: "2026-12-04T00:00:00.000Z",
    }),
    properties: null,
  };
}

describe("Library server filter pushdown & URL filter reset", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    harness?.cleanup();
    harness = null;
  });

  it("pushes filters (q, kind, tag, pinnedOnly, unreadOnly) to server and writes cleared filters back to URL", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const doc1 = makeDocSummary("doc_lib_1", "Server Matched Clip");
    const space = makeTestSpace({
      id: asSpaceId("spc_1"),
      workspaceId: asWorkspaceId("ws_1"),
      name: "Notes",
      slug: "notes",
      color: "slate",
      defaultKind: "article",
    });

    const requestedUrls: string[] = [];
    const client = createTestInkadeClient((input) => {
      const url =
        typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      requestedUrls.push(url);
      if (url.includes("/api/v1/documents")) {
        return Promise.resolve(
          new Response(JSON.stringify({ documents: [doc1], total: 1, hasMore: false }), {
            status: 200,
          }),
        );
      }
      if (url.includes("/workspace/summary")) {
        return Promise.resolve(new Response(JSON.stringify({ tags: [] }), { status: 200 }));
      }
      return Promise.resolve(new Response("{}", { status: 200 }));
    });

    const queryClient = createTestQueryClient();
    queryClient.setDefaultOptions({
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY, gcTime: 0 },
    });
    queryClient.setQueryData(inkadeQueryKeys.spaces(false), [space]);
    queryClient.setQueryData(inkadeQueryKeys.propertySchemas({ entityType: "document" }), []);
    queryClient.setQueryData(inkadeQueryKeys.threadBindings({}), []);
    queryClient.setQueryData(inkadeQueryKeys.workspaceSummary(), {
      spaces: [],
      inboxCount: 0,
      attentionThreadsCount: 0,
      runningThreadsCount: 0,
      failedThreadsCount: 0,
      waitingThreadsCount: 0,
      unreadDigestDocsCount: 0,
      failedBriefingsCount: 0,
      tags: [],
      dailyActivity: [],
    });

    const urlPatches: Array<Partial<LibraryViewUrlState>> = [];
    let latestWorkspace!: ReturnType<typeof useLibraryWorkspace>;

    function Harness({ urlState }: { urlState: LibraryViewUrlState }) {
      const scrollToDocIdRef = useRef<((docId: DocumentSummary["id"]) => void) | null>(null);
      latestWorkspace = useLibraryWorkspace({
        initialKind: "clip",
        initialTag: "focus",
        initialPinnedOnly: true,
        initialUnreadOnly: true,
        urlState,
        onUrlStateChange: (patch) => {
          urlPatches.push(patch);
        },
        scrollToDocIdRef,
      });
      return <div />;
    }

    const handle = await renderWithApp(<Harness urlState={{ kind: "clip", q: "needle" }} />, {
      container: harness.container,
      client,
      queryClient,
    });

    try {
      const initialDocReq = await waitForCondition(
        () => requestedUrls.find((u) => u.includes("/api/v1/documents")),
        { label: "library filter pushdown request" },
      );

      expect(initialDocReq).toContain("kind=clip");
      expect(initialDocReq).toContain("tag=focus");
      expect(initialDocReq).toContain("pinnedOnly=true");
      expect(initialDocReq).toContain("unreadOnly=true");
      expect(initialDocReq).toContain("q=needle");

      // Clearing filters resets local state AND writes cleared params back via onUrlStateChange
      urlPatches.length = 0;
      act(() => {
        latestWorkspace.handleResetFilters();
      });

      expect(latestWorkspace.tagFilter).toBeNull();
      expect(latestWorkspace.pinnedOnly).toBe(false);
      expect(latestWorkspace.unreadOnly).toBe(false);
      expect(urlPatches.length).toBeGreaterThan(0);
      const resetPatch = urlPatches[urlPatches.length - 1]!;
      expect(resetPatch).toMatchObject({
        kind: undefined,
        q: undefined,
        tag: undefined,
        pinnedOnly: undefined,
        unreadOnly: undefined,
        viewId: undefined,
        spaceId: undefined,
      });
    } finally {
      await queryClient.cancelQueries();
      await handle.unmount();
    }
  });
});
