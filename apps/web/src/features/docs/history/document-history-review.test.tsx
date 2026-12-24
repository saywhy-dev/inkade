import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";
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
import { inkadeNotifier } from "../../shell/notifier.ts";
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
  readonly revisionsByOffset?: Readonly<Record<number, readonly DocumentRevision[]>>;
  readonly revisionsError?: boolean;
  readonly revisionsGate?: Promise<void>;
  readonly patchGate?: Promise<void>;
  readonly patchStatus?: number;
  readonly patchErrorCode?: string;
  readonly onPatch?: (body: unknown) => void;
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
      if (fetchOptions?.revisionsError) {
        return Promise.resolve(
          new Response(JSON.stringify({ error: { code: "INTERNAL", message: "revisions unavailable" } }), {
            status: 500,
            headers: { "content-type": "application/json" },
          }),
        );
      }
      const parsedUrl = new URL(url, "http://inkade.test");
      const reqCursor = parsedUrl.searchParams.get("cursor");
      const offset = reqCursor ? Number(reqCursor.replace(/^cur_offset_/, "")) : Number(parsedUrl.searchParams.get("offset") ?? "0");
      const byOffset = fetchOptions?.revisionsByOffset;
      const page = byOffset?.[offset] ?? fetchOptions?.revisions ?? REVISIONS;
      const nextOffset = offset + page.length;
      const hasMore = Boolean(byOffset && byOffset[nextOffset]);
      body = {
        revisions: page,
        total: byOffset ? Object.values(byOffset).reduce((sum, items) => sum + items.length, 0) : page.length,
        hasMore,
        nextCursor: hasMore ? `cur_offset_${nextOffset}` : null,
      };
      const makeResponse = () => new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
      return fetchOptions?.revisionsGate ? fetchOptions.revisionsGate.then(makeResponse) : Promise.resolve(makeResponse());
    } else if (url.includes("/revisions/")) {
      body = { document: makeTestDoc() };
    } else if (url.includes("/documents/") && init?.method === "PATCH") {
      fetchOptions?.onPatch?.(typeof init.body === "string" ? JSON.parse(init.body) : init.body);
      if (fetchOptions?.patchStatus && fetchOptions.patchStatus >= 400) {
        return Promise.resolve(
          new Response(
            JSON.stringify({
              error: {
                code: fetchOptions.patchErrorCode ?? "VERSION_CONFLICT",
                message: "Document version changed on another device",
              },
            }),
            {
              status: fetchOptions.patchStatus,
              headers: { "content-type": "application/json" },
            },
          ),
        );
      }
      body = { document: makeTestDoc({ version: 8 }) };
      const makePatchResponse = () => new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
      return fetchOptions?.patchGate ? fetchOptions.patchGate.then(makePatchResponse) : Promise.resolve(makePatchResponse());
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
      readonly revisionsByOffset?: Readonly<Record<number, readonly DocumentRevision[]>>;
      readonly revisionsError?: boolean;
      readonly revisionsGate?: Promise<void>;
      readonly patchGate?: Promise<void>;
      readonly patchStatus?: number;
      readonly patchErrorCode?: string;
      readonly onPatch?: (body: unknown) => void;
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
    }, {
      reviewRequest: { documentId: doc.id, version: 7, seq: 1 },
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

  it("leaves the pending skeleton and consumes the request when revisions fail terminally", async () => {
    const diffUrls: string[] = [];
    let clearCount = 0;
    const doc = makeTestDoc({
      version: 7,
      contentMarkdown: "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change.",
    });
    const mounted = await mount(doc, diffUrls, () => {}, {
      reviewRequest: { documentId: doc.id, version: 3, seq: 1 },
      onClearReviewRequest: () => {
        clearCount += 1;
      },
      revisionsError: true,
    });

    await waitForCondition(() => clearCount === 1, { label: "failed revisions request consumed" });
    await waitForCondition(
      () => mounted.container.querySelector('[data-slot="history-review-pending"]') === null,
      { label: "history review pending skeleton cleared" },
    );
    expect(clearCount).toBe(1);
    expect(mounted.container.querySelector('[data-slot="history-review-pending"]')).toBeNull();
    expect(mounted.container.querySelector('[data-slot="revision-snapshot"]')).not.toBeNull();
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
    // Snapshot mode shares the single outer diff ScrollArea instead of nesting a second scroller.
    expect(
      mounted.container.querySelectorAll(
        '[data-testid="history-review-diff-scroll"] [data-control-ui="scroll-area"][data-slot="viewport"]',
      ),
    ).toHaveLength(1);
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

  it("synthesizes current doc version node when doc.version lacks a revision row (no v1 vs empty diff) and enables middle-pane vertical scrolling", async () => {
    const diffUrls: string[] = [];
    const doc = makeTestDoc({
      version: 6,
      contentMarkdown: "# Title\n\nOriginal body.\n\nAdded v6 paragraph.",
    });
    const mounted = await mount(doc, diffUrls, () => {}, {
      reviewRequest: null,
      revisions: [makeRevision(1, "# Title\n\nOriginal body.")],
    });

    await waitForCondition(
      () => [...mounted.container.querySelectorAll<HTMLElement>("[data-review-version]")].length >= 2,
      { label: "synthetic v6 + v1 timeline loaded" },
    );

    expect(mounted.container.textContent).toContain("From version v1");
    expect(mounted.container.textContent).toContain("To version v6");
    expect(mounted.container.textContent).toContain("Added v6 paragraph.");
    expect(diffUrls.some((url) => url.includes("from=1") && url.includes("to=6"))).toBe(true);

    // Middle pane must scroll vertically via Control UI ScrollArea rather than clipping tall diffs
    const middleScrollRoot = mounted.container.querySelector<HTMLElement>(
      '[data-testid="history-review-diff-scroll"]',
    );
    expect(middleScrollRoot).not.toBeNull();
    const middleViewport = middleScrollRoot?.querySelector<HTMLElement>(
      '[data-control-ui="scroll-area"][data-slot="viewport"]',
    );
    expect(middleViewport).not.toBeNull();
    expect(middleViewport?.className).toContain("overflow-y-auto");
    expect(middleViewport?.className).not.toContain("overflow-hidden");

    // Switching source/target still works with synthetic v6 as `from`
    const v6Row = mounted.container.querySelector<HTMLElement>('[data-review-version="6"]');
    const v1Row = mounted.container.querySelector<HTMLElement>('[data-review-version="1"]');
    const fromV6 = [...(v6Row?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.includes("From version"));
    const toV1 = [...(v1Row?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.includes("To version"));
    await act(async () => {
      fromV6?.click();
      toV1?.click();
      await Promise.resolve();
    });
    await waitForCondition(
      () => diffUrls.some((url) => url.includes("from=6") && url.includes("to=1")),
      { label: "synthetic from=6 to=1 diff request" },
    );
  });

  it("guards historical target Apply with overwrite confirmation, disables Apply while hunks are pending, and shows Applying copy", async () => {
    const diffUrls: string[] = [];
    const patchCalls: unknown[] = [];
    let releasePatch: (() => void) | null = null;
    const patchGate = new Promise<void>((resolve) => {
      releasePatch = resolve;
    });
    const doc = makeTestDoc({
      version: 7,
      contentMarkdown: "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change.",
    });
    const mounted = await mount(doc, diffUrls, () => {}, {
      reviewRequest: null,
      patchGate,
      onPatch: (body) => patchCalls.push(body),
    });

    await waitForCondition(
      () => [...mounted.container.querySelectorAll<HTMLElement>("[data-review-version]")].length >= 4,
      { label: "timeline loaded for historical apply guard" },
    );

    const v3Row = mounted.container.querySelector<HTMLElement>('[data-review-version="3"]');
    const v5Row = mounted.container.querySelector<HTMLElement>('[data-review-version="5"]');
    const fromV3 = [...(v3Row?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.includes("From version"));
    const toV5 = [...(v5Row?.querySelectorAll("button") ?? [])].find((b) => b.textContent?.includes("To version"));
    await act(async () => {
      fromV3?.click();
      toV5?.click();
      await Promise.resolve();
    });

    await waitForCondition(
      () => mounted.container.querySelector('[data-testid="historical-target-overwrite-warning"]') !== null,
      { label: "historical target overwrite warning visible" },
    );

    const applyButton = [...mounted.container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Apply selected changes"),
    );
    expect(applyButton).toBeDefined();
    expect(applyButton?.disabled).toBe(true);

    const acceptAll = [...mounted.container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Accept All"),
    );
    await act(async () => {
      acceptAll?.click();
      await Promise.resolve();
    });
    expect(applyButton?.disabled).toBe(false);

    await act(async () => {
      applyButton?.click();
      await Promise.resolve();
    });
    expect(patchCalls).toHaveLength(0);

    await waitForCondition(
      () => globalThis.document.body.textContent?.includes("Overwrite newer revisions?") ?? false,
      { label: "historical overwrite AlertDialog opened" },
    );
    const confirmBtn = [...globalThis.document.body.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Confirm overwrite"),
    );
    expect(confirmBtn).toBeDefined();
    await act(async () => {
      confirmBtn?.click();
      await Promise.resolve();
    });

    await waitForCondition(
      () => patchCalls.length === 1 && (mounted.container.textContent?.includes("Applying…") ?? false),
      { label: "applying label shown while PATCH is pending" },
    );
    expect(mounted.container.textContent).not.toContain("Restoring…");

    await act(async () => {
      releasePatch?.();
      await Promise.resolve();
    });
  });

  it("loads older revision pages when clicking Load older revisions", async () => {
    const diffUrls: string[] = [];
    const page1 = Array.from({ length: 50 }, (_, idx) => makeRevision(52 - idx, `# Title\n\nBody v${52 - idx}`));
    const page2 = [makeRevision(2, "# Title\n\nBody v2"), makeRevision(1, "# Title\n\nBody v1")];
    const doc = makeTestDoc({
      version: 52,
      contentMarkdown: "# Title\n\nBody v52",
    });
    const mounted = await mount(doc, diffUrls, () => {}, {
      reviewRequest: null,
      revisionsByOffset: { 0: page1, 50: page2 },
    });

    await waitForCondition(
      () => mounted.container.textContent?.includes("Load older revisions") ?? false,
      { label: "pagination trigger visible for 50-item page" },
    );
    const loadMoreBtn = [...mounted.container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Load older revisions"),
    );
    await act(async () => {
      loadMoreBtn?.click();
      await Promise.resolve();
    });
    await waitForCondition(
      () => mounted.container.querySelector('[data-review-version="1"]') !== null,
      { label: "page 2 older revision rendered" },
    );
  });

  it("collapses 3-column layout below 1024px into compact single-column drawers and uses i18n apply summary", async () => {
    const origWidth = harness!.window.innerWidth;
    Object.defineProperty(harness!.window, "innerWidth", { configurable: true, writable: true, value: 800 });
    const patchBodies: Array<Record<string, unknown>> = [];
    const doc = makeTestDoc({
      version: 7,
      contentMarkdown: "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change.",
    });
    try {
      const diffUrls: string[] = [];
      const mounted = await mount(doc, diffUrls, () => {}, {
        onPatch: (body) => patchBodies.push((body ?? {}) as Record<string, unknown>),
      });

      const rootEl = await waitForCondition(
        () => mounted.container.querySelector<HTMLElement>('[data-slot="document-history-review"]'),
        { label: "compact history review mounted" },
      );
      expect(rootEl.dataset.compactLayout).toBe("true");
      expect(mounted.container.querySelector('[data-testid="history-review-compact-bar"]')).not.toBeNull();

      const toggleTimelineBtn = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="history-review-toggle-timeline"]',
      );
      const toggleSectionsBtn = mounted.container.querySelector<HTMLButtonElement>(
        '[data-testid="history-review-toggle-sections"]',
      );
      expect(toggleTimelineBtn?.getAttribute("aria-expanded")).toBe("false");
      expect(toggleSectionsBtn?.getAttribute("aria-expanded")).toBe("false");

      act(() => {
        toggleTimelineBtn?.click();
      });
      await waitForCondition(() => toggleTimelineBtn?.getAttribute("aria-expanded") === "true", {
        label: "timeline drawer opened",
      });
      expect(mounted.container.querySelector('[data-slot="version-timeline-panel"]')).not.toBeNull();

      act(() => {
        toggleSectionsBtn?.click();
      });
      await waitForCondition(() => toggleSectionsBtn?.getAttribute("aria-expanded") === "true", {
        label: "sections drawer opened",
      });
      expect(mounted.container.querySelector('[data-slot="section-change-minibar"]')).not.toBeNull();

      await waitForCondition(
        () => mounted.container.querySelectorAll("[data-hunk-id]").length > 0,
        { label: "hunks ready for apply summary check" },
      );
      const acceptAllBtn = [...mounted.container.querySelectorAll<HTMLButtonElement>("button")].find(
        (b) => b.textContent?.includes("Accept All"),
      );
      const applyBtn = [...mounted.container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("Apply"),
      );
      await act(async () => {
        acceptAllBtn?.click();
        await Promise.resolve();
      });
      await act(async () => {
        applyBtn?.click();
        await Promise.resolve();
      });
      await waitForCondition(
        () => globalThis.document.body.textContent?.includes("Overwrite newer revisions?") ?? false,
        { label: "compact historical overwrite AlertDialog opened" },
      );
      const confirmOverwriteBtn = [
        ...globalThis.document.body.querySelectorAll<HTMLButtonElement>("button"),
      ].find((b) => b.textContent?.includes("Confirm overwrite"));
      expect(confirmOverwriteBtn).toBeDefined();
      await act(async () => {
        confirmOverwriteBtn?.click();
        await Promise.resolve();
      });
      await waitForCondition(() => patchBodies.length === 1, { label: "apply submitted" });
      const rawSummary = patchBodies[0]?.changeSummary;
      const summaryText = typeof rawSummary === "string" ? rawSummary : "";
      expect(summaryText.length).toBeGreaterThan(0);
      expect(summaryText).not.toContain("Review apply:");
    } finally {
      Object.defineProperty(harness!.window, "innerWidth", { configurable: true, writable: true, value: origWidth });
    }
  });

  it("keeps review view open and preserves selected hunk decisions on 409 VERSION_CONFLICT", async () => {
    const errorSpy = spyOn(inkadeNotifier, "error").mockImplementation(() => {});
    try {
      let closed = false;
      const patchBodies: Array<Record<string, unknown>> = [];
      const doc = makeTestDoc({
        version: 7,
        contentMarkdown: "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change.",
      });
      const revisions = [
        makeRevision(3, "# Title\n\nOriginal body.\n\nSection v3."),
        makeRevision(7, "# Title\n\nOriginal body.\n\nSection v3.\n\nAI change.\n\nFinal change."),
      ];
      const mounted = await mount(
        doc,
        [],
        () => {
          closed = true;
        },
        {
          reviewRequest: { documentId: doc.id, version: 7, seq: 1 },
          revisions,
          patchStatus: 409,
          patchErrorCode: "VERSION_CONFLICT",
          onPatch: (body) => patchBodies.push((body ?? {}) as Record<string, unknown>),
        },
      );

      const hunkEl = await waitForCondition(
        () => mounted.container.querySelector<HTMLElement>("[data-hunk-id]"),
        { label: "hunk card rendered for conflict test" },
      );
      const rejectBtn = [...hunkEl.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("Reject"),
      );
      expect(rejectBtn).toBeDefined();
      await act(async () => {
        rejectBtn?.click();
        await Promise.resolve();
      });
      const applyBtn = [...mounted.container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
        b.textContent?.includes("Apply selected changes"),
      );
      expect(applyBtn).toBeDefined();
      await act(async () => {
        applyBtn?.click();
        await Promise.resolve();
      });

      await waitForCondition(() => errorSpy.mock.calls.length === 1, {
        label: "PATCH conflict error notification fired",
      });
      expect(patchBodies).toHaveLength(1);
      expect(patchBodies[0]?.expectedVersion).toBe(7);
      expect(closed).toBe(false);
      expect(mounted.container.querySelector('[data-slot="document-history-review"]')).not.toBeNull();
      const stillHunkEl = mounted.container.querySelector<HTMLElement>("[data-hunk-id]");
      expect(stillHunkEl).not.toBeNull();
      expect(stillHunkEl?.textContent).toContain("Rejected");
    } finally {
      errorSpy.mockRestore();
    }
  });

  it("never triggers Markdown PATCH write-back for outline documents", async () => {
    const patchBodies: Array<Record<string, unknown>> = [];
    const outlineDoc = makeTestDoc({
      kind: "outline",
      version: 7,
      contentMarkdown: "- Item A\n- Item B",
    });
    const mounted = await mount(outlineDoc, [], () => {}, {
      reviewRequest: { documentId: outlineDoc.id, version: 7, seq: 1 },
      revisions: [
        makeRevision(3, "- Item A"),
        makeRevision(7, "- Item A\n- Item B"),
      ],
      onPatch: (body) => patchBodies.push((body ?? {}) as Record<string, unknown>),
    });

    await waitForCondition(
      () => mounted.container.querySelector('[data-slot="document-history-review"]') !== null,
      { label: "outline history review mounted" },
    );
    const applyBtn = [...mounted.container.querySelectorAll<HTMLButtonElement>("button")].find((b) =>
      b.textContent?.includes("Apply"),
    );
    expect(applyBtn).toBeUndefined();
    expect(patchBodies).toHaveLength(0);
  });

  it("closes on Escape when no overlay or IME composition is active (F-P3-01)", async () => {
    let closeCount = 0;
    const doc = makeTestDoc({
      version: 7,
      contentMarkdown: "# Title\n\nOriginal body.",
    });
    const mounted = await mount(doc, [], () => {
      closeCount += 1;
    });
    await waitForCondition(
      () => mounted.container.querySelector('[data-slot="document-history-review"]') !== null,
      { label: "history review mounted for Escape test" },
    );

    const prevented = new harness!.window.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
    });
    prevented.preventDefault();
    act(() => {
      harness!.window.dispatchEvent(prevented);
    });
    expect(closeCount).toBe(0);

    const composing = new harness!.window.KeyboardEvent("keydown", {
      key: "Escape",
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    act(() => {
      harness!.window.dispatchEvent(composing);
    });
    expect(closeCount).toBe(0);

    act(() => {
      harness!.window.dispatchEvent(
        new harness!.window.KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(closeCount).toBe(1);
  });
});
