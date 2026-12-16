import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asAuditBatchId,
  asDocumentId,
  asRevisionId,
  asWorkspaceId,
  type DocumentRecord,
  type DocumentRevision,
} from "@inkade/core";
import { act } from "react";
import {
  createTestInkadeClient,
  makeTestDoc,
  WEB_TEST_ISO,
} from "../../../test-utils/factories.ts";
import { installWebDomHarness, waitForCondition, type WebDomHarness } from "../../../test-utils/dom-harness.ts";
import {
  createTestQueryClient,
  renderWithApp,
  type RenderedAppHandle,
} from "../../../test-utils/render-with-app.tsx";
import { DocumentHistoryReviewView } from "./DocumentHistoryReviewView.tsx";

function makeRevision(version: number, markdown: string): DocumentRevision {
  return {
    id: asRevisionId(`rev_v${version}`),
    documentId: asDocumentId("doc_web_test_1"),
    version,
    contentMarkdown: markdown,
    changeSummary: `Revision v${version}`,
    actorType: "human",
    actorId: null,
    createdAt: WEB_TEST_ISO,
    batchId: version === 5 ? asAuditBatchId("bat_agent_001") : null,
  };
}

const REVISIONS = [
  makeRevision(1, "# Title\n\nOriginal body."),
  makeRevision(3, "# Title\n\nOriginal body.\n\nSection v3."),
  makeRevision(5, "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change."),
  makeRevision(7, "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change."),
];

interface FetchOptions {
  readonly revisions?: readonly DocumentRevision[];
  readonly revisionsGate?: Promise<void>;
}

function makeFetch(diffUrls: string[], fetchOptions?: FetchOptions) {
  return (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    let body: unknown = {};
    if (url.includes("/revisions/diff")) {
      diffUrls.push(url);
      body = {
        fromVersion: 3,
        toVersion: 7,
        diff: {
          additions: 2,
          deletions: 0,
          hunks: [{ oldStart: 4, oldLines: 1, newStart: 4, newLines: 3, lines: [" Section v3.", "+AI change.", "+Final change."] }],
          unifiedPatch: "@@ -4,1 +4,3 @@\n Section v3.\n+AI change.\n+Final change.",
        },
      };
    } else if (url.includes("/revisions?") || url.endsWith("/revisions")) {
      body = { revisions: fetchOptions?.revisions ?? REVISIONS };
      const makeResponse = () => new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
      return fetchOptions?.revisionsGate ? fetchOptions.revisionsGate.then(makeResponse) : Promise.resolve(makeResponse());
    } else if (url.includes("/revisions/")) {
      body = { document: makeTestDoc() };
    } else if (url.includes("/documents/") && init?.method === "PATCH") {
      body = { document: makeTestDoc({ version: 8 }) };
    }
    void init;
    return Promise.resolve(
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );
  };
}

describe("DocumentHistoryReviewView dual-engine boundary", () => {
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

  async function mount(
    doc: DocumentRecord,
    diffUrls: string[],
    onClose: () => void = () => {},
    options?: {
      readonly reviewRequest?: { readonly documentId: DocumentRecord["id"]; readonly version: number; readonly seq: number } | null;
      readonly onClearReviewRequest?: () => void;
      readonly revisions?: readonly DocumentRevision[];
      readonly revisionsGate?: Promise<void>;
    },
  ): Promise<RenderedAppHandle> {
    const container = globalThis.document.createElement("div");
    globalThis.document.body.appendChild(container);
    handle = await renderWithApp(
      <DocumentHistoryReviewView
        doc={doc}
        isReadOnly={false}
        onClearReviewRequest={options?.onClearReviewRequest ?? (() => {})}
        onClose={onClose}
        reviewRequest={options && "reviewRequest" in options
          ? options.reviewRequest ?? null
          : { documentId: doc.id, version: 3, seq: 1 }}
      />,
      {
        client: createTestInkadeClient(makeFetch(diffUrls, options)),
        queryClient: createTestQueryClient(),
        container,
      },
    );
    await act(async () => {
      await Promise.resolve();
    });
    return handle;
  }

  it("calls the real revision-diff endpoint with arbitrary vA vs vB (v3 vs v7)", async () => {
    const diffUrls: string[] = [];
    const doc = makeTestDoc({
      version: 7,
      contentMarkdown: "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change.",
    });
    const mounted = await mount(doc, diffUrls);

    // Select v3 as `from` and v7 as `to` explicitly via the timeline buttons.
    await waitForCondition(
      () => [...mounted.container.querySelectorAll<HTMLElement>("[data-review-version]")].length >= 4,
      { label: "revision timeline loaded" },
    );
    const rows = [...mounted.container.querySelectorAll<HTMLElement>("[data-review-version]")];
    const fromRow = rows.find((row) => row.dataset.reviewVersion === "3");
    const toRow = rows.find((row) => row.dataset.reviewVersion === "7");
    expect(fromRow).toBeDefined();
    expect(toRow).toBeDefined();

    await act(async () => {
      [...fromRow!.querySelectorAll("button")].find((b) => b.textContent?.includes("From version"))?.click();
      await Promise.resolve();
    });
    await act(async () => {
      [...toRow!.querySelectorAll("button")].find((b) => b.textContent?.includes("To version"))?.click();
      await Promise.resolve();
    });

    await waitForCondition(
      () => diffUrls.some((u) => u.includes("from=3") && u.includes("to=7")),
      { label: "v3 vs v7 revision-diff request" },
    );
    expect(diffUrls.some((u) => u.includes("from=3") && u.includes("to=7"))).toBe(true);
  });

  it("Article review exposes per-hunk cherry-pick review", async () => {
    const diffUrls: string[] = [];
    const doc = makeTestDoc({
      version: 7,
      contentMarkdown: "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change.",
    });
    const mounted = await mount(doc, diffUrls);
    await waitForCondition(
      () => mounted.container.querySelector('[data-slot="inline-track-changes-viewer"]') !== null,
      { label: "article inline review viewer" },
    );
    expect(mounted.container.querySelector('[data-slot="version-timeline-panel"]')).not.toBeNull();
    expect(mounted.container.querySelector('[data-slot="section-change-minibar"]')).not.toBeNull();
  });

  it("closes review automatically after a successful Markdown write-back", async () => {
    const diffUrls: string[] = [];
    let closeCount = 0;
    const doc = makeTestDoc({
      version: 7,
      contentMarkdown: "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change.",
    });
    const mounted = await mount(doc, diffUrls, () => {
      closeCount += 1;
    });
    const findButtonByText = (label: string): HTMLButtonElement | undefined =>
      [...mounted.container.querySelectorAll("button")].find((candidate) =>
        candidate.textContent?.includes(label),
      );
    await waitForCondition(
      () =>
        mounted.container.querySelector('[data-slot="inline-track-changes-viewer"]') !== null &&
        findButtonByText("Accept All") !== undefined,
      { label: "article inline review viewer with Accept All" },
    );
    await act(async () => {
      findButtonByText("Accept All")!.click();
      await Promise.resolve();
    });
    await waitForCondition(
      () => findButtonByText("Apply selected changes") !== undefined,
      { label: "Apply selected changes button" },
    );
    await act(async () => {
      findButtonByText("Apply selected changes")!.click();
      await Promise.resolve();
    });

    await waitForCondition(() => closeCount === 1, { label: "review closes after apply" });
  });

  it("Outline review is read-only: node-snapshot note + restore button, no Markdown write-back", async () => {
    const diffUrls: string[] = [];
    const doc = makeTestDoc({
      kind: "outline",
      version: 7,
      contentMarkdown: "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change.",
    });
    const mounted = await mount(doc, diffUrls);
    await waitForCondition(
      () => mounted.container.textContent?.includes("Outline documents only support full node-snapshot restore") ?? false,
      { label: "outline review loaded" },
    );
    expect(mounted.container.querySelector('[data-slot="inline-track-changes-viewer"]')).toBeNull();
    expect(mounted.container.textContent).toContain("Outline documents only support full node-snapshot restore");
    expect(mounted.container.textContent).toContain("Restore this node snapshot");
  });

  it("waits for pending revisions before consuming the request and keeps the requested version", async () => {
    const diffUrls: string[] = [];
    let clearCount = 0;
    let releaseRevisions: (() => void) | null = null;
    const revisionsGate = new Promise<void>((resolve) => {
      releaseRevisions = resolve;
    });
    const doc = makeTestDoc({
      version: 7,
      contentMarkdown: "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change.",
    });
    const mounted = await mount(doc, diffUrls, () => {}, {
      reviewRequest: { documentId: doc.id, version: 7, seq: 1 },
      onClearReviewRequest: () => { clearCount += 1; },
      revisionsGate,
    });

    expect(clearCount).toBe(0);
    expect(mounted.container.querySelector('[data-slot="history-review-pending"]')).not.toBeNull();
    expect(mounted.container.textContent).not.toContain("Both revisions contain identical Markdown content.");
    expect(diffUrls.some((url) => url.includes("from=6") && url.includes("to=7"))).toBe(false);

    await act(async () => {
      releaseRevisions?.();
      await Promise.resolve();
    });
    await waitForCondition(
      () => mounted.container.textContent?.includes("From version v5") ?? false,
      { label: "requested v7 resolved with previous v5" },
    );
    expect(mounted.container.textContent).toContain("To version v7");
    expect(clearCount).toBe(1);
    await waitForCondition(
      () => diffUrls.some((url) => url.includes("from=5") && url.includes("to=7")),
      { label: "v5 vs v7 diff request" },
    );
  });

  it("renders a readable v1 snapshot instead of an empty no-changes placeholder", async () => {
    const diffUrls: string[] = [];
    const doc = makeTestDoc({
      version: 7,
      contentMarkdown: "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change.",
    });
    const mounted = await mount(doc, diffUrls, () => {}, {
      reviewRequest: { documentId: doc.id, version: 1, seq: 1 },
    });
    await waitForCondition(
      () => mounted.container.querySelector('[data-slot="revision-snapshot"]') !== null,
      { label: "v1 article snapshot" },
    );
    const snapshot = mounted.container.querySelector<HTMLElement>('[data-slot="revision-snapshot"]');
    expect(snapshot?.dataset.snapshotVersion).toBe("1");
    expect(snapshot?.textContent).toContain("Original body.");
    expect(snapshot?.textContent).toContain("Readable snapshot");
    expect(mounted.container.textContent).not.toContain("Both revisions contain identical Markdown content.");
  });

  it("renders a readable snapshot for a single-version outline document with restore control", async () => {
    const diffUrls: string[] = [];
    const doc = makeTestDoc({
      kind: "outline",
      version: 1,
      contentMarkdown: "# Title\n\nOriginal body.\n\nOnly version body.",
    });
    const mounted = await mount(doc, diffUrls, () => {}, {
      reviewRequest: null,
      revisions: [makeRevision(1, "# Title\n\nOriginal body.\n\nOnly version body.")],
    });
    await waitForCondition(
      () => mounted.container.querySelector('[data-slot="revision-snapshot"]') !== null,
      { label: "single-version outline snapshot" },
    );
    const snapshot = mounted.container.querySelector<HTMLElement>('[data-slot="revision-snapshot"]');
    expect(snapshot?.dataset.snapshotVersion).toBe("1");
    expect(snapshot?.textContent).toContain("Only version body.");
    expect(mounted.container.textContent).toContain("Outline documents only support full node-snapshot restore");
    expect(mounted.container.textContent).toContain("Restore this node snapshot");
  });

  it("workspace id brand is preserved on the document under review", () => {
    const doc = makeTestDoc();
    expect(doc.workspaceId).toBe(asWorkspaceId("ws_default"));
  });
});
