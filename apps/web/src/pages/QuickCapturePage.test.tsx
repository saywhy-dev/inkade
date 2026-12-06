import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId, asSpaceId, type Space } from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { act } from "react";
import type { Root } from "react-dom/client";
import {
  DESKTOP_SERVER_URL_KEY,
  DESKTOP_SPACE_ID_KEY,
  DESKTOP_TOKEN_STORAGE_KEY,
} from "../lib/api.ts";
import { createRoot } from "../test-utils/bootstrap-dom.ts";
import { installWebDomHarness, type WebDomHarness } from "../test-utils/dom-harness.ts";
import { makeTestDoc, makeTestNode, makeTestSpace } from "../test-utils/factories.ts";
import { QuickCapturePage } from "./QuickCapturePage.tsx";

interface RecordedRequest {
  readonly method: string;
  readonly url: string;
  readonly body: unknown;
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function flushUi(rounds = 6): Promise<void> {
  for (let i = 0; i < rounds; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function waitForProseMirror(container: HTMLElement): Promise<HTMLElement> {
  for (let i = 0; i < 40; i += 1) {
    const pm = container.querySelector<HTMLElement>(".ProseMirror");
    if (pm) return pm;
    await flushUi(1);
  }
  throw new Error("Timed out waiting for ProseMirror in QuickCapturePage");
}

function replaceProseMirrorText(pm: HTMLElement, text: string): void {
  const pmView = (pm as unknown as { pmViewDesc?: { view?: { state: unknown; dispatch: (tr: unknown) => void } } }).pmViewDesc?.view;
  if (pmView) {
    const state = pmView.state as {
      doc: { content: { size: number } };
      tr: { insertText(text: string, from: number, to: number): unknown };
    };
    const tr = state.tr.insertText(text, 1, Math.max(1, state.doc.content.size - 1));
    pmView.dispatch(tr);
    return;
  }
  pm.textContent = text;
  pm.dispatchEvent(new Event("input", { bubbles: true }));
}

function setNavigatorOnline(value: boolean): void {
  Object.defineProperty(navigator, "onLine", {
    configurable: true,
    value,
  });
}

describe("QuickCapturePage URL auto-clip, structured outline submit, and offline queueing", () => {
  const originalFetch = globalThis.fetch;
  let harness: WebDomHarness | null = null;
  let root: Root | null = null;

  const inboxSpace: Space = makeTestSpace({
    id: asSpaceId("spc_inbox"),
    name: "Inbox",
    slug: "inbox",
  });

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    window.localStorage.setItem(DESKTOP_SERVER_URL_KEY, "http://localhost:3456");
    window.localStorage.setItem(DESKTOP_TOKEN_STORAGE_KEY, "ink_qc_test_token");
    window.localStorage.setItem(DESKTOP_SPACE_ID_KEY, inboxSpace.id);
    setNavigatorOnline(true);
  });

  afterEach(async () => {
    if (root) {
      await act(async () => {
        root!.unmount();
        await Promise.resolve();
      });
      root = null;
    }
    globalThis.fetch = originalFetch;
    harness?.cleanup();
    harness = null;
  });

  async function mountQuickCapture(): Promise<HTMLDivElement> {
    const container = harness!.container;
    root = createRoot(container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <QuickCapturePage />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    await flushUi(8);
    return container;
  }

  it("auto-switches from note mode to clip-url when a bare HTTP URL is entered and ingests via clips.ingestUrl", async () => {
    const requests: RecordedRequest[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ method, url, body });

      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "token",
            tokenId: "tok_qc",
            workspaceId: "ws_default",
            scope: {
              permission: "write",
              spaceIds: "*",
              includeDescendants: true,
              denyHardDelete: true,
            },
            visibleSpaces: [inboxSpace],
          }),
        );
      }
      if (url.includes("/api/v1/clips/ingest-url")) {
        return Promise.resolve(
          jsonResponse({
            document: makeTestDoc({
              id: asDocumentId("doc_clipped_1"),
              kind: "clip",
              title: "Clipped Example Article",
            }),
            mirroredImages: 0,
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    }) as unknown as typeof fetch;

    const host = await mountQuickCapture();
    const pm = await waitForProseMirror(host);

    // Entering a bare URL triggers the useEffect auto-switch from "note" -> "clip-url"
    await act(async () => {
      replaceProseMirrorText(pm, "https://example.com/deep-dive");
      await Promise.resolve();
    });
    await flushUi(6);

    const submitBtn = host.querySelector<HTMLButtonElement>('form button[type="submit"]');
    expect(submitBtn).not.toBeNull();
    expect(submitBtn!.disabled).toBe(false);

    await act(async () => {
      submitBtn!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const ingestCall = requests.find(
      (r) => r.method === "POST" && r.url.includes("/api/v1/clips/ingest-url"),
    );
    expect(ingestCall).toBeDefined();
    expect((ingestCall!.body as { url: string; spaceId?: string })).toMatchObject({
      url: "https://example.com/deep-dive",
      spaceId: inboxSpace.id,
    });
    expect(host.textContent).toContain("Clipped Example Article");
  });

  it("submits multi-line indented outline markdown in daily mode via outlineNodes.batch", async () => {
    const requests: RecordedRequest[] = [];
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_today"),
      kind: "outline",
      title: "Daily Note",
    });

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      requests.push({ method, url, body });

      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "token",
            tokenId: "tok_qc",
            workspaceId: "ws_default",
            scope: {
              permission: "write",
              spaceIds: "*",
              includeDescendants: true,
              denyHardDelete: true,
            },
            visibleSpaces: [inboxSpace],
          }),
        );
      }
      if (url.includes("/api/v1/documents/daily/")) {
        return Promise.resolve(
          jsonResponse({
            document: dailyDoc,
            nodes: [],
            created: false,
          }),
        );
      }
      if (url.includes("/api/v1/outline-nodes/batch")) {
        return Promise.resolve(
          jsonResponse({
            documentId: dailyDoc.id,
            tempIdMap: {},
            created: [
              makeTestNode({ id: asOutlineNodeId("nod_p1"), documentId: dailyDoc.id }),
              makeTestNode({ id: asOutlineNodeId("nod_c1"), documentId: dailyDoc.id }),
            ],
            updated: [],
            moved: [],
            deletedIds: [],
            nodes: [],
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    }) as unknown as typeof fetch;

    const host = await mountQuickCapture();

    // Switch to Daily mode (3rd button in mode group)
    const modeButtons = Array.from(
      host.querySelectorAll<HTMLButtonElement>('[role="group"] button'),
    );
    expect(modeButtons).toHaveLength(3);
    await act(async () => {
      modeButtons[2]!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    const pm = await waitForProseMirror(host);
    // Paste multi-line indented outline markdown (triggers smart-paste markdown block parsing)
    const clipboardPayload = "- Sprint planning\n  - Review SDK queue\n  - Verify offline badges";
    await act(async () => {
      const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as ClipboardEvent;
      Object.defineProperty(pasteEvent, "clipboardData", {
        configurable: true,
        value: {
          files: [],
          getData: (type: string) => (type === "text/plain" ? clipboardPayload : ""),
        },
      });
      pm.dispatchEvent(pasteEvent);
      await Promise.resolve();
    });
    await flushUi(6);

    const submitBtn = host.querySelector<HTMLButtonElement>('form button[type="submit"]');
    expect(submitBtn).not.toBeNull();
    expect(submitBtn!.disabled).toBe(false);

    await act(async () => {
      submitBtn!.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const batchCall = requests.find(
      (r) => r.method === "POST" && r.url.includes("/api/v1/outline-nodes/batch"),
    );
    expect(batchCall).toBeDefined();
    const payload = batchCall!.body as {
      readonly documentId: string;
      readonly operations: ReadonlyArray<{
        readonly op: string;
        readonly tempId?: string;
        readonly parentNodeId?: string | null;
        readonly contentMarkdown?: string;
      }>;
    };
    expect(payload.documentId).toBe(dailyDoc.id);
    expect(payload.operations.length).toBeGreaterThanOrEqual(3);
    const childOps = payload.operations.filter((op) => op.parentNodeId != null);
    expect(childOps.length).toBeGreaterThanOrEqual(2);
    // Single-node endpoint must NOT be called for multi-line structured outlines
    expect(requests.some((r) => r.url.endsWith("/api/v1/outline-nodes"))).toBe(false);
  });

  it("enqueues captures offline, increments pending badge count, and flushes on reconnect", async () => {
    let onlineMode = false;
    setNavigatorOnline(false);

    const flushedCreates: unknown[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      if (!onlineMode) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "token",
            tokenId: "tok_qc",
            workspaceId: "ws_default",
            scope: {
              permission: "write",
              spaceIds: "*",
              includeDescendants: true,
              denyHardDelete: true,
            },
            visibleSpaces: [inboxSpace],
          }),
        );
      }
      if (url.endsWith("/api/v1/documents") && method === "POST") {
        const body = (
          typeof init?.body === "string" ? JSON.parse(init.body) : {}
        ) as { readonly title?: string };
        flushedCreates.push(body);
        return Promise.resolve(
          jsonResponse({
            document: makeTestDoc({
              id: asDocumentId(`doc_flushed_${flushedCreates.length}`),
              title: body.title ?? "Flushed",
            }),
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    }) as unknown as typeof fetch;

    const host = await mountQuickCapture();
    const pm = await waitForProseMirror(host);

    // 1. Offline note capture #1
    await act(async () => {
      replaceProseMirrorText(pm, "Offline idea one");
      await Promise.resolve();
    });
    await flushUi(4);

    let submitBtn = host.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    await act(async () => {
      submitBtn.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const badgeAfterFirst = host.querySelector('[data-testid="qc-offline-queued-badge"]');
    expect(badgeAfterFirst).not.toBeNull();
    expect(badgeAfterFirst!.textContent).toContain("1");

    // 2. Offline note capture #2 (simulating online=true but network TypeError fallback)
    setNavigatorOnline(true);
    await act(async () => {
      replaceProseMirrorText(pm, "Offline idea two");
      await Promise.resolve();
    });
    await flushUi(4);

    submitBtn = host.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    await act(async () => {
      submitBtn.click();
      await Promise.resolve();
    });
    await flushUi(8);

    const badgeAfterSecond = host.querySelector('[data-testid="qc-offline-queued-badge"]');
    expect(badgeAfterSecond).not.toBeNull();
    expect(badgeAfterSecond!.textContent).toContain("2");

    const storedRaw = window.localStorage.getItem("inkade:qc-offline-queue:v1");
    expect(storedRaw).not.toBeNull();
    expect(JSON.parse(storedRaw!) as unknown[]).toHaveLength(2);

    // 3. Network returns and `online` event fires -> flushes both queued notes and clears badge
    onlineMode = true;
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await Promise.resolve();
    });
    await flushUi(12);

    expect(flushedCreates).toHaveLength(2);
    expect(host.querySelector('[data-testid="qc-offline-queued-badge"]')).toBeNull();
    expect(window.localStorage.getItem("inkade:qc-offline-queue:v1")).toBeNull();
  });
});
