import "../../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import type { DocumentId, DocumentRecord } from "@inkade/core";
import type React from "react";
import { act } from "react";
import {
  installWebDomHarness,
  waitForCondition,
  type WebDomHarness,
} from "../../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestDoc } from "../../../test-utils/factories.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../../test-utils/render-with-app.tsx";
import { useHistoryReviewState } from "./useHistoryReviewState.ts";

interface ReviewStateProbeProps {
  readonly doc: DocumentRecord;
  readonly request: {
    readonly documentId: DocumentId;
    readonly version: number;
    readonly seq: number;
  } | null;
  readonly onClearRequest: () => void;
}

function ReviewStateProbe({
  doc,
  request,
  onClearRequest,
}: ReviewStateProbeProps): React.ReactElement {
  const state = useHistoryReviewState(doc, doc.id, request, onClearRequest);
  return (
    <div
      data-has-more={String(state.hasMoreRevisions)}
      data-request-pending={String(state.requestPending)}
      data-revisions-count={String(state.revisions.length)}
      data-revisions-error={String(state.revisionsError)}
      data-revisions-pending={String(state.revisionsPending)}
      data-testid="history-review-state-probe"
    >
      <button
        data-testid="load-more-revisions-btn"
        onClick={() => {
          void state.loadMoreRevisions();
        }}
        type="button"
      >
        more
      </button>
    </div>
  );
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function makeFetch(options: {
  readonly revisionsError?: boolean;
  readonly revisionsGate?: Promise<void>;
}) {
  return (input: RequestInfo | URL): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/revisions/diff")) {
      return Promise.resolve(
        jsonResponse({
          fromVersion: 6,
          toVersion: 7,
          diff: { additions: 0, deletions: 0, hunks: [], unifiedPatch: "" },
        }),
      );
    }
    if (url.includes("/revisions?") || url.endsWith("/revisions")) {
      if (options.revisionsGate) {
        return options.revisionsGate.then(() => jsonResponse({ revisions: [] }));
      }
      if (options.revisionsError) {
        return Promise.resolve(
          jsonResponse({ error: { code: "INTERNAL", message: "revisions unavailable" } }, 500),
        );
      }
      return Promise.resolve(jsonResponse({ revisions: [] }));
    }
    return Promise.resolve(jsonResponse({}));
  };
}

describe("useHistoryReviewState request consumption on revisions query failures", () => {
  let handle: RenderedAppHandle | null = null;
  let harness: WebDomHarness | null = null;

  beforeEach(() => {
    handle = null;
    harness = installWebDomHarness({ locale: "en-US" });
  });

  afterEach(async () => {
    if (handle) await handle.unmount();
    harness?.cleanup();
    harness = null;
  });

  it("consumes the request and clears requestPending when the revisions query fails terminally", async () => {
    const dom = harness;
    if (!dom) throw new Error("DOM harness not installed");
    const doc = makeTestDoc({ version: 7 });
    let clearCount = 0;
    handle = await renderWithApp(
      <ReviewStateProbe
        doc={doc}
        onClearRequest={() => {
          clearCount += 1;
        }}
        request={{ documentId: doc.id, version: 3, seq: 1 }}
      />,
      {
        client: createTestInkadeClient(makeFetch({ revisionsError: true })),
        queryClient: createTestQueryClient(),
        container: dom.container,
      },
    );

    const probe = await waitForCondition(
      () => {
        const el = harness?.container.querySelector<HTMLElement>(
          '[data-testid="history-review-state-probe"]',
        );
        return el?.dataset.requestPending === "false" ? el : null;
      },
      { label: "failed revisions query consumed the pending request" },
    );

    expect(probe.dataset.revisionsPending).toBe("false");
    expect(probe.dataset.revisionsError).toBe("true");
    expect(probe.dataset.requestPending).toBe("false");
    expect(clearCount).toBe(1);
  });

  it("keeps waiting without consuming the request while the revisions query is cold-loading", async () => {
    const dom = harness;
    if (!dom) throw new Error("DOM harness not installed");
    const doc = makeTestDoc({ version: 7 });
    let clearCount = 0;
    let releaseRevisions: (() => void) | null = null;
    const revisionsGate = new Promise<void>((resolve) => {
      releaseRevisions = resolve;
    });
    handle = await renderWithApp(
      <ReviewStateProbe
        doc={doc}
        onClearRequest={() => {
          clearCount += 1;
        }}
        request={{ documentId: doc.id, version: 3, seq: 1 }}
      />,
      {
        client: createTestInkadeClient(makeFetch({ revisionsGate })),
        queryClient: createTestQueryClient(),
        container: dom.container,
      },
    );

    const pendingProbe = await waitForCondition(
      () => {
        const el = harness?.container.querySelector<HTMLElement>(
          '[data-testid="history-review-state-probe"]',
        );
        return el?.dataset.revisionsPending === "true" ? el : null;
      },
      { label: "revisions query pending state rendered" },
    );

    expect(pendingProbe.dataset.requestPending).toBe("true");
    expect(pendingProbe.dataset.revisionsError).toBe("false");
    expect(clearCount).toBe(0);

    await act(async () => {
      await Promise.resolve();
    });
    expect(clearCount).toBe(0);
    expect(pendingProbe.dataset.requestPending).toBe("true");

    await act(async () => {
      releaseRevisions?.();
      await Promise.resolve();
    });
    await waitForCondition(
      () => {
        const el = harness?.container.querySelector<HTMLElement>(
          '[data-testid="history-review-state-probe"]',
        );
        return el?.dataset.requestPending === "false" ? el : null;
      },
      { label: "settled revisions query consumed the pending request" },
    );
    expect(clearCount).toBe(1);
  });

  it("loads page 2 directly using first page nextCursor without repeating page 1", async () => {
    const dom = harness;
    if (!dom) throw new Error("DOM harness not installed");
    const doc = makeTestDoc({ version: 60 });
    const makeRev = (v: number) => ({
      id: `rev_${v}`,
      documentId: doc.id,
      version: v,
      contentMarkdown: `# v${v}`,
      changeSummary: null,
      actorType: "human",
      actorId: null,
      createdAt: "2026-12-20T00:00:00.000Z",
      batchId: null,
    });
    const page1Revs = Array.from({ length: 50 }, (_, i) => makeRev(60 - i));
    const page2Revs = Array.from({ length: 10 }, (_, i) => makeRev(10 - i));
    const revisionUrls: URL[] = [];
    const client = createTestInkadeClient((input) => {
      const raw = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const parsed = new URL(raw, "http://inkade.test");
      if (parsed.pathname.endsWith("/revisions")) {
        revisionUrls.push(parsed);
        const cursor = parsed.searchParams.get("cursor");
        if (!cursor) {
          return Promise.resolve(
            jsonResponse({
              revisions: page1Revs,
              total: 60,
              hasMore: true,
              nextCursor: "cur_rev_p2",
            }),
          );
        }
        return Promise.resolve(
          jsonResponse({
            revisions: page2Revs,
            total: 60,
            hasMore: false,
            nextCursor: null,
          }),
        );
      }
      if (parsed.pathname.endsWith("/revisions/diff")) {
        return Promise.resolve(
          jsonResponse({
            fromVersion: 59,
            toVersion: 60,
            diff: { additions: 0, deletions: 0, hunks: [], unifiedPatch: "" },
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });

    handle = await renderWithApp(
      <ReviewStateProbe doc={doc} onClearRequest={() => undefined} request={null} />,
      {
        client,
        queryClient: createTestQueryClient(),
        container: dom.container,
      },
    );

    await waitForCondition(
      () => {
        const el = harness?.container.querySelector<HTMLElement>(
          '[data-testid="history-review-state-probe"]',
        );
        return el?.dataset.revisionsCount === "50" && el?.dataset.hasMore === "true" ? el : null;
      },
      { label: "first revision page loaded" },
    );
    const btn = dom.container.querySelector<HTMLButtonElement>(
      '[data-testid="load-more-revisions-btn"]',
    );
    expect(btn).not.toBeNull();
    await act(async () => {
      btn?.click();
      await Promise.resolve();
    });
    await waitForCondition(
      () => {
        const el = harness?.container.querySelector<HTMLElement>(
          '[data-testid="history-review-state-probe"]',
        );
        return el?.dataset.revisionsCount === "60" && el?.dataset.hasMore === "false" ? el : null;
      },
      { label: "second revision page appended" },
    );
    const page1Calls = revisionUrls.filter((u) => !u.searchParams.has("cursor"));
    const page2Calls = revisionUrls.filter((u) => u.searchParams.get("cursor") === "cur_rev_p2");
    expect(page1Calls).toHaveLength(1);
    expect(page2Calls).toHaveLength(1);
  });
});
