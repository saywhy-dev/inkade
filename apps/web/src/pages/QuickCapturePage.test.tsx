import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, type Space } from "@inkade/core";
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
import { makeTestDoc, makeTestSpace } from "../test-utils/factories.ts";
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
  const pmView = (
    pm as unknown as { pmViewDesc?: { view?: { state: unknown; dispatch: (tr: unknown) => void } } }
  ).pmViewDesc?.view;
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

function buildSyncPullResponse() {
  return {
    protocolVersion: 1,
    serverInstanceId: "srv_test_1",
    syncEpoch: "epoch_1",
    serverCurrentSeq: 1,
    scopeHash: "scope_1",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 1,
  };
}

interface RecordedPushOp {
  readonly kind: string;
  readonly entityId?: string;
  readonly operations?: readonly unknown[];
}

function buildSyncPushAck(body: unknown) {
  const payload = body as {
    readonly mutations?: readonly { readonly mutationId: string; readonly op: RecordedPushOp }[];
  };
  return {
    protocolVersion: 1,
    syncEpoch: "epoch_1",
    serverCurrentSeq: 2,
    results: (payload.mutations ?? []).map((m) => ({
      mutationId: m.mutationId,
      status: "applied",
      entityId: m.op.entityId ?? "doc_synced_1",
      syncSeq: 2,
    })),
  };
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 1500): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 25));
    });
  }
}

describe("QuickCapturePage URL auto-clip, structured outline submit, and Local-First SyncEngine Outbox", () => {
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
            scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
            visibleSpaces: [inboxSpace],
          }),
        );
      }
      if (url.includes("/api/v1/sync/pull")) return Promise.resolve(jsonResponse(buildSyncPullResponse()));
      if (url.includes("/api/v1/sync/push")) return Promise.resolve(jsonResponse(buildSyncPushAck(body)));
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

  it("submits multi-line indented outline markdown in daily mode through SyncEngine outline.batch outbox", async () => {
    const pushedOps: RecordedPushOp[] = [];
    const dailyDoc = makeTestDoc({
      id: asDocumentId("doc_daily_today"),
      kind: "outline",
      title: "Daily Note",
    });

    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;

      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "token",
            tokenId: "tok_qc",
            workspaceId: "ws_default",
            scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
            visibleSpaces: [inboxSpace],
          }),
        );
      }
      if (url.includes("/api/v1/sync/pull")) return Promise.resolve(jsonResponse(buildSyncPullResponse()));
      if (url.includes("/api/v1/sync/push")) {
        const muts = (body as { readonly mutations?: readonly { readonly op: RecordedPushOp }[] }).mutations ?? [];
        pushedOps.push(...muts.map((m) => m.op));
        return Promise.resolve(jsonResponse(buildSyncPushAck(body)));
      }
      if (url.includes("/api/v1/documents/daily/")) {
        return Promise.resolve(jsonResponse({ document: dailyDoc, nodes: [], created: false }));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    }) as unknown as typeof fetch;

    const host = await mountQuickCapture();
    const modeButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="group"] button'));
    expect(modeButtons).toHaveLength(3);
    await act(async () => {
      modeButtons[2]!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    const pm = await waitForProseMirror(host);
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

    const submitBtn = host.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    await act(async () => {
      submitBtn.click();
      await Promise.resolve();
    });
    await waitForCondition(() => pushedOps.some((m) => m.kind === "outline.batch"));

    const batchMutation = pushedOps.find((m) => m.kind === "outline.batch");
    expect(batchMutation).toBeDefined();
    expect(batchMutation!.entityId).toBe(dailyDoc.id);
    expect((batchMutation!.operations ?? []).length).toBeGreaterThanOrEqual(3);
  });

  it("enqueues offline captures into canonical SyncEngine outbox without legacy localStorage queue and flushes on reconnect", async () => {
    let onlineMode = false;
    setNavigatorOnline(false);

    const flushedOps: RecordedPushOp[] = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      if (!onlineMode) {
        return Promise.reject(new TypeError("Failed to fetch"));
      }
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "token",
            tokenId: "tok_qc",
            workspaceId: "ws_default",
            scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
            visibleSpaces: [inboxSpace],
          }),
        );
      }
      if (url.includes("/api/v1/sync/pull")) return Promise.resolve(jsonResponse(buildSyncPullResponse()));
      if (url.includes("/api/v1/sync/push")) {
        const muts = (body as { readonly mutations?: readonly { readonly op: RecordedPushOp }[] }).mutations ?? [];
        flushedOps.push(...muts.map((m) => m.op));
        return Promise.resolve(jsonResponse(buildSyncPushAck(body)));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    }) as unknown as typeof fetch;

    const host = await mountQuickCapture();
    const pm = await waitForProseMirror(host);

    // 1. Offline note capture #1 -> goes through useLocalFirstCreateDocument into SyncEngine outbox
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
    expect(window.localStorage.getItem("inkade:qc-offline-queue:v1")).toBeNull();

    // 2. Offline daily capture #2 -> goes through useLocalFirstDailyAppend into SyncEngine outbox
    const modeButtons = Array.from(host.querySelectorAll<HTMLButtonElement>('[role="group"] button'));
    await act(async () => {
      modeButtons[2]!.click();
      await Promise.resolve();
    });
    await flushUi(4);

    await act(async () => {
      replaceProseMirrorText(pm, "Offline daily item two");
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
    expect(window.localStorage.getItem("inkade:qc-offline-queue:v1")).toBeNull();

    // 3. Reconnect -> SyncEngine flushes both mutations via /api/v1/sync/push and clears badge
    onlineMode = true;
    setNavigatorOnline(true);
    await act(async () => {
      window.dispatchEvent(new Event("online"));
      await Promise.resolve();
    });
    await waitForCondition(
      () => flushedOps.length >= 2 && host.querySelector('[data-testid="qc-offline-queued-badge"]') === null,
    );

    expect(flushedOps.map((m) => m.kind)).toEqual(["document.create", "daily.append"]);
    expect(host.querySelector('[data-testid="qc-offline-queued-badge"]')).toBeNull();
  });
});
