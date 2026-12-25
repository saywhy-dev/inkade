import "../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  ENTITY_TYPE_MANIFEST_HASH,
  SYNC_MAX_PROTOCOL_VERSION,
  type Space,
} from "@inkade/core";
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
import {
  getProtocolMismatchFlagKey,
  readProtocolMismatchFlag,
  writeProtocolMismatchFlag,
} from "../lib/protocol-mismatch-storage.ts";
import {
  USER_PREFERENCES_STORAGE_KEY,
  usePreferencesStore,
} from "../features/shell/preferences-store.ts";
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
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    workspaceSchemaVersion: 1,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    serverInstanceId: "srv_test_1",
    syncEpoch: "epoch_1",
    serverCurrentSeq: 1,
    bootstrapStartSeq: null,
    scopeHash: "scope_1",
    entries: [],
    hasMore: false,
    nextCursor: null,
    appliedSeq: 1,
    rebootstrapRequired: false,
    rebootstrapReason: null,
  };
}

interface RecordedPushOp {
  readonly op: string;
  readonly entityId?: string;
  readonly documentId?: string;
  readonly entityType?: string;
  readonly operations?: readonly unknown[];
}

function buildSyncPushAck(body: unknown) {
  const payload = body as {
    readonly mutations?: readonly { readonly mutationId: string; readonly op: RecordedPushOp }[];
  };
  return {
    protocolVersion: SYNC_MAX_PROTOCOL_VERSION,
    workspaceSchemaVersion: 1,
    entityTypeManifestHash: ENTITY_TYPE_MANIFEST_HASH,
    syncEpoch: "epoch_1",
    serverCurrentSeq: 2,
    results: (payload.mutations ?? []).map((m) => ({
      mutationId: m.mutationId,
      status: "applied",
      entityId: m.op.entityId ?? m.op.documentId ?? "doc_synced_1",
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
    await waitForCondition(() => pushedOps.some((m) => m.op === "outline.batch"));

    const batchMutation = pushedOps.find((m) => m.op === "outline.batch");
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

    expect(flushedOps.map((m) => m.op)).toEqual(["object.upsert", "daily.append"]);
    expect(host.querySelector('[data-testid="qc-offline-queued-badge"]')).toBeNull();
  });

  it("blocks domain writes when the main tab persists a per-origin D5 flag even after WebSyncProvider mounts", async () => {
    const serverUrl = window.location.origin;
    const otherServerUrl = "https://other.example.com";
    const requests: RecordedRequest[] = [];
    writeProtocolMismatchFlag(serverUrl, { blocked: true, reason: "protocol_version_mismatch" });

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
      if (url.includes("/api/v1/clips/ingest-url")) {
        return Promise.resolve(
          jsonResponse({
            document: makeTestDoc({
              id: asDocumentId("doc_clipped_unblocked"),
              kind: "clip",
              title: "Unblocked Clip",
            }),
            mirroredImages: 0,
          }),
        );
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    }) as unknown as typeof fetch;

    const host = await mountQuickCapture();
    // Standalone /capture must never wipe the main tab's live D5 flag on startup.
    expect(readProtocolMismatchFlag(serverUrl)).toBe(true);
    expect(readProtocolMismatchFlag(otherServerUrl)).toBe(false);

    const pm = await waitForProseMirror(host);
    await act(async () => {
      replaceProseMirrorText(pm, "https://example.com/blocked-by-d5");
      await Promise.resolve();
    });
    await flushUi(6);

    const submitBtn = host.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    await act(async () => {
      submitBtn.click();
      await Promise.resolve();
    });
    await waitForCondition(
      () => (host.querySelector('[data-testid="quick-capture-status"]')?.textContent ?? "").length > 0,
    );

    expect(requests.filter((r) => r.method === "POST" && r.url.includes("/api/v1/clips/ingest-url"))).toHaveLength(0);
    expect(host.querySelector('[data-testid="quick-capture-status"]')?.textContent ?? "").toContain("mismatch");

    // Once the main tab clears the flag and broadcasts storage change, writes resume immediately.
    writeProtocolMismatchFlag(serverUrl, { blocked: false, reason: null });
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: getProtocolMismatchFlagKey(serverUrl),
          newValue: null,
        }),
      );
      await Promise.resolve();
    });
    await flushUi(4);

    await act(async () => {
      host.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click();
      await Promise.resolve();
    });
    await waitForCondition(() =>
      requests.some((r) => r.method === "POST" && r.url.includes("/api/v1/clips/ingest-url")),
    );
    expect(requests.filter((r) => r.method === "POST" && r.url.includes("/api/v1/clips/ingest-url"))).toHaveLength(1);
    expect(host.textContent).toContain("Unblocked Clip");
  });
});

describe("QuickCapturePage — Desktop Local Standalone Sidecar (no Bearer token)", () => {
  const originalFetch = globalThis.fetch;
  const SIDECAR_URL = "http://127.0.0.1:4599";
  const SIDECAR_SECRET = "sidecar_secret_local_42";
  let harness: WebDomHarness | null = null;
  let root: Root | null = null;

  const inboxSpace: Space = makeTestSpace({
    id: asSpaceId("spc_inbox"),
    name: "Inbox",
    slug: "inbox",
  });

  function installSidecarRuntime(invokes: string[]): void {
    (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"] = {
      invoke: (command: string): Promise<unknown> => {
        invokes.push(command);
        if (command === "get_sidecar_status") {
          return Promise.resolve({
            running: true,
            url: SIDECAR_URL,
            port: 4599,
            pid: 4242,
            secret: SIDECAR_SECRET,
            dataDir: "/tmp/inkade-sidecar-data",
            serverInstanceId: "srv_local_sidecar",
            cloudSyncWarning: null,
          });
        }
        return Promise.resolve(null);
      },
      transformCallback: () => 1,
    };
  }

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    window.localStorage.setItem("inkade:desktop:mode", "local");
    window.localStorage.setItem(DESKTOP_SERVER_URL_KEY, SIDECAR_URL);
    window.localStorage.removeItem(DESKTOP_TOKEN_STORAGE_KEY);
    window.localStorage.removeItem("inkade:auth-token");
    window.localStorage.removeItem(DESKTOP_SPACE_ID_KEY);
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
    delete (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"];
    harness?.cleanup();
    harness = null;
  });

  it("binds the running sidecar secret, auto-closes token settings, and submits a note cleanly", async () => {
    const invokes: string[] = [];
    installSidecarRuntime(invokes);

    const requests: RecordedRequest[] = [];
    const pushedOps: RecordedPushOp[] = [];
    const sidecarSecrets: Array<string | null> = [];
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      const method = (init?.method ?? "GET").toUpperCase();
      const body: unknown = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
      const headers = new Headers(init?.headers);
      requests.push({ method, url, body });
      sidecarSecrets.push(headers.get("x-inkade-sidecar-secret"));

      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "token",
            tokenId: "tok_sidecar",
            workspaceId: "ws_default",
            scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
            visibleSpaces: [inboxSpace],
          }),
        );
      }
      if (url.includes("/api/v1/sync/pull")) return Promise.resolve(jsonResponse(buildSyncPullResponse()));
      if (url.includes("/api/v1/clips/ingest-url")) {
        return Promise.resolve(
          jsonResponse({
            document: makeTestDoc({
              id: asDocumentId("doc_sidecar_clip_1"),
              kind: "clip",
              title: "Sidecar Clipped Article",
            }),
            mirroredImages: 0,
          }),
        );
      }
      if (url.includes("/api/v1/sync/push")) {
        const muts = (body as { readonly mutations?: readonly { readonly op: RecordedPushOp }[] }).mutations ?? [];
        pushedOps.push(...muts.map((m) => m.op));
        return Promise.resolve(jsonResponse(buildSyncPushAck(body)));
      }
      return Promise.resolve(jsonResponse({ ok: true }));
    }) as unknown as typeof fetch;

    root = createRoot(harness!.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <QuickCapturePage chromeless />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    await flushUi(8);
    const host = harness!.container;

    // 1. The Tauri runtime was probed instead of trusting an absent Bearer token.
    expect(invokes).toContain("get_sidecar_status");
    // 2. Local Standalone mode never forces the token panel open.
    expect(host.querySelector('input[type="password"]')).toBeNull();
    // 3. Spaces are listed through the secret-authenticated sidecar request.
    await waitForCondition(() => requests.some((r) => r.url.includes("/api/v1/whoami")));
    expect(sidecarSecrets.filter((s) => s !== null)).toContain(SIDECAR_SECRET);
    const whoamiIndex = requests.findIndex((r) => r.url.includes("/api/v1/whoami"));
    expect(whoamiIndex).toBeGreaterThanOrEqual(0);
    expect(sidecarSecrets[whoamiIndex]).toBe(SIDECAR_SECRET);

    // 4. A note capture succeeds against the sidecar without any Bearer token.
    const pm = await waitForProseMirror(host);
    await act(async () => {
      replaceProseMirrorText(pm, "Desktop local standalone quick capture note");
      await Promise.resolve();
    });
    await flushUi(6);
    const submitBtn = host.querySelector<HTMLButtonElement>('form button[type="submit"]');
    expect(submitBtn).not.toBeNull();
    await act(async () => {
      submitBtn!.click();
      await Promise.resolve();
    });
    await waitForCondition(() => (host.querySelector('[data-testid="quick-capture-status"]')?.textContent ?? "").length > 0);
    const noteStatusText = host.querySelector('[data-testid="quick-capture-status"]')?.textContent ?? "";
    expect(noteStatusText).toContain("Desktop local standalone quick capture note");

    // 5. A networked mutation really reaches the sidecar, signed with the secret header.
    await act(async () => {
      replaceProseMirrorText(pm, "https://example.com/sidecar-clip");
      await Promise.resolve();
    });
    await flushUi(6);
    await act(async () => {
      host.querySelector<HTMLButtonElement>('form button[type="submit"]')!.click();
      await Promise.resolve();
    });
    await waitForCondition(() =>
      requests.some((r) => r.method === "POST" && r.url.includes("/api/v1/clips/ingest-url")),
    );
    const ingestIndex = requests.findIndex(
      (r) => r.method === "POST" && r.url.includes("/api/v1/clips/ingest-url"),
    );
    expect(ingestIndex).toBeGreaterThanOrEqual(0);
    expect(sidecarSecrets[ingestIndex]).toBe(SIDECAR_SECRET);

    // 6. The secret never leaks into Web Storage.
    const storedValues = [DESKTOP_TOKEN_STORAGE_KEY, "inkade:auth-token", DESKTOP_SERVER_URL_KEY]
      .map((key) => window.localStorage.getItem(key) ?? "");
    for (const stored of storedValues) {
      expect(stored).not.toContain(SIDECAR_SECRET);
    }
  });
});

describe("QuickCapturePage theme sync and cold-start light flash guard (W1-06)", () => {
  const originalFetch = globalThis.fetch;
  let harness: WebDomHarness | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    window.localStorage.setItem(DESKTOP_SERVER_URL_KEY, "http://localhost:3456");
    window.localStorage.setItem(DESKTOP_TOKEN_STORAGE_KEY, "ink_qc_theme_token");
    usePreferencesStore.setState({
      themePreference: "light",
      surfaceTheme: "light",
      preferredLightSurface: "light",
      preferredDarkSurface: "dark",
      accentPreset: "mono",
    });
    document.documentElement.classList.remove("dark");
    delete document.documentElement.dataset.themePreference;
    globalThis.fetch = (() => Promise.resolve(jsonResponse({ ok: true }))) as unknown as typeof fetch;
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

  it("syncs standalone QuickCapturePage document theme/surface/accent on storage and store changes", async () => {
    root = createRoot(harness!.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <QuickCapturePage chromeless />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    await flushUi(4);

    expect(document.documentElement.dataset.themePreference).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);

    const darkPayload = JSON.stringify({
      state: {
        themePreference: "dark",
        surfaceTheme: "dark-dimmed",
        preferredDarkSurface: "dark-dimmed",
        accentPreset: "indigo",
      },
      version: 1,
    });
    window.localStorage.setItem(USER_PREFERENCES_STORAGE_KEY, darkPayload);
    await act(async () => {
      window.dispatchEvent(
        new StorageEvent("storage", {
          key: USER_PREFERENCES_STORAGE_KEY,
          newValue: darkPayload,
        }),
      );
      await Promise.resolve();
    });
    await flushUi(4);

    expect(document.documentElement.dataset.themePreference).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.surface).toBe("dark-dimmed");
    expect(document.documentElement.dataset.accent).toBe("indigo");

    await act(async () => {
      usePreferencesStore.getState().setSurfaceTheme("light-dimmed");
      await Promise.resolve();
    });
    expect(document.documentElement.dataset.themePreference).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.dataset.surface).toBe("light-dimmed");
  });
});

describe("QuickCapturePage desktop chromeless polish (M2g, D4)", () => {
  const originalFetch = globalThis.fetch;
  let harness: WebDomHarness | null = null;
  let root: Root | null = null;

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    window.localStorage.setItem(DESKTOP_SERVER_URL_KEY, "http://localhost:3456");
    window.localStorage.setItem(DESKTOP_TOKEN_STORAGE_KEY, "ink_qc_desktop_token");
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "token",
            tokenId: "tok_qc",
            workspaceId: "ws_default",
            scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
            visibleSpaces: [makeTestSpace({ id: asSpaceId("spc_desk"), name: "Desktop", slug: "desktop" })],
          }),
        );
      }
      if (url.includes("/api/v1/sync/pull")) return Promise.resolve(jsonResponse(buildSyncPullResponse()));
      return Promise.resolve(jsonResponse({ ok: true }));
    }) as unknown as typeof fetch;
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
    delete (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"];
    harness?.cleanup();
    harness = null;
  });

  it("renders a non-overlapping drag region, rounded shell, scroll container, and refocuses editor on window focus", async () => {
    root = createRoot(harness!.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <QuickCapturePage chromeless />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    await flushUi(6);

    const shell = harness!.container.querySelector<HTMLElement>('[data-slot="quick-capture-shell"]');
    expect(shell?.getAttribute("data-chromeless")).toBe("true");
    expect(shell?.className).toContain("rounded-xl");
    expect(shell?.className).toContain("overflow-hidden");

    const dragRegion = harness!.container.querySelector<HTMLElement>("[data-tauri-drag-region]");
    expect(dragRegion).not.toBeNull();
    expect(dragRegion?.querySelector("button")).toBeNull();

    const scrollBody = harness!.container.querySelector<HTMLElement>('[data-testid="quick-capture-scroll-body"]');
    expect(scrollBody?.className).toContain("overflow-y-auto");
    expect(scrollBody?.contains(dragRegion)).toBe(false);

    const pm = await waitForProseMirror(harness!.container);
    const submitBtn = harness!.container.querySelector<HTMLButtonElement>('form button[type="submit"]')!;
    act(() => {
      submitBtn.focus();
      window.dispatchEvent(new Event("focus"));
    });
    expect(document.activeElement).toBe(pm);

    // Preserve focus when the user was actively typing inside the title input.
    const titleInput = harness!.container.querySelector<HTMLInputElement>('form input[type="text"]')!;
    act(() => {
      titleInput.focus();
      window.dispatchEvent(new Event("focus"));
    });
    expect(document.activeElement).toBe(titleInput);
  });

  it("retries cold-start sidecar probing until running and hydrates spaces without manual token entry", async () => {
    window.localStorage.setItem("inkade:desktop:mode", "local");
    window.localStorage.setItem(DESKTOP_SERVER_URL_KEY, "http://127.0.0.1:4601");
    window.localStorage.removeItem(DESKTOP_TOKEN_STORAGE_KEY);
    window.localStorage.removeItem("inkade:auth-token");

    let statusCalls = 0;
    const SIDECAR_SECRET = "sidecar_retry_secret_99";
    (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"] = {
      invoke: (command: string): Promise<unknown> => {
        if (command === "get_sidecar_status") {
          statusCalls += 1;
          if (statusCalls === 1) {
            return Promise.resolve({ running: false, url: null, port: null, pid: null, secret: null });
          }
          return Promise.resolve({
            running: true,
            url: "http://127.0.0.1:4601",
            port: 4601,
            pid: 5151,
            secret: SIDECAR_SECRET,
            dataDir: "/tmp/inkade-retry",
            serverInstanceId: "srv_retry",
            cloudSyncWarning: null,
          });
        }
        return Promise.resolve(null);
      },
      transformCallback: () => 1,
    };

    let sawSecret = false;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (new Headers(init?.headers).get("x-inkade-sidecar-secret") === SIDECAR_SECRET) {
        sawSecret = true;
      }
      if (url.includes("/api/v1/whoami")) {
        return Promise.resolve(
          jsonResponse({
            principalKind: "token",
            tokenId: "tok_retry",
            workspaceId: "ws_default",
            scope: { permission: "write", spaceIds: "*", includeDescendants: true, denyHardDelete: true },
            visibleSpaces: [makeTestSpace({ id: asSpaceId("spc_cold"), name: "Cold Start Space", slug: "cold" })],
          }),
        );
      }
      if (url.includes("/api/v1/sync/pull")) return Promise.resolve(jsonResponse(buildSyncPullResponse()));
      return Promise.resolve(jsonResponse({ ok: true }));
    }) as unknown as typeof fetch;

    root = createRoot(harness!.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <QuickCapturePage chromeless />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    await waitForCondition(() => statusCalls >= 2 && sawSecret, 2000);
    expect(statusCalls).toBeGreaterThanOrEqual(2);
    expect(sawSecret).toBe(true);
    expect(harness!.container.querySelector('input[type="password"]')).toBeNull();
  });

  it("F-P1-03: pure Web ignores DESKTOP_SERVER_URL_KEY and uses same-origin without writing global desktop URL key", async () => {
    delete (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"];
    window.localStorage.setItem(DESKTOP_SERVER_URL_KEY, "https://stale-desktop.example.com");
    window.localStorage.removeItem(DESKTOP_TOKEN_STORAGE_KEY);
    const seenOrigins: string[] = [];
    globalThis.fetch = ((input: RequestInfo | URL) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      seenOrigins.push(new URL(url, window.location.origin).origin);
      return Promise.resolve(jsonResponse({ ok: false }, 401));
    }) as unknown as typeof fetch;

    const { readQuickCaptureConnection, saveQuickCaptureConnection } = await import(
      "../features/capture/quick-capture-storage.ts"
    );
    const conn = readQuickCaptureConnection(window.location.origin);
    expect(conn.serverUrl).toBe(window.location.origin);

    window.localStorage.removeItem(DESKTOP_SERVER_URL_KEY);
    saveQuickCaptureConnection({
      serverUrl: "https://must-not-persist.example.com",
      token: "",
      spaceId: asSpaceId("spc_inbox"),
    });
    expect(window.localStorage.getItem(DESKTOP_SERVER_URL_KEY)).toBeNull();

    // Tauri host keeps reading/writing DESKTOP_SERVER_URL_KEY
    (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"] = {
      invoke: () => Promise.resolve(null),
      transformCallback: () => 1,
    };
    try {
      saveQuickCaptureConnection({
        serverUrl: "https://tauri-host.example.com",
        token: "",
        spaceId: asSpaceId("spc_inbox"),
      });
      expect(window.localStorage.getItem(DESKTOP_SERVER_URL_KEY)).toBe("https://tauri-host.example.com");
      expect(readQuickCaptureConnection(window.location.origin).serverUrl).toBe(
        "https://tauri-host.example.com",
      );
    } finally {
      delete (globalThis as Record<string, unknown>)["__TAURI_INTERNALS__"];
    }
    expect(seenOrigins).toHaveLength(0);
  });

  it("C-P1-20 & C-P2-15: chromeless header stays outside scroll body, formats shortcut, and avoids composer autofocus while settings are open", async () => {
    window.localStorage.removeItem(DESKTOP_TOKEN_STORAGE_KEY);
    window.localStorage.removeItem("inkade:auth-token");
    globalThis.fetch = (() => Promise.resolve(jsonResponse({ ok: false }, 401))) as unknown as typeof fetch;

    root = createRoot(harness!.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <QuickCapturePage chromeless />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    await flushUi(8);

    const scrollBody = harness!.container.querySelector<HTMLElement>('[data-testid="quick-capture-scroll-body"]');
    const header = harness!.container.querySelector<HTMLElement>("header");
    expect(scrollBody).not.toBeNull();
    expect(header).not.toBeNull();
    expect(scrollBody!.contains(header)).toBe(false);
    expect(header!.textContent ?? "").not.toContain("CommandOrControl+");

    const pm = await waitForProseMirror(harness!.container);
    expect(document.activeElement).not.toBe(pm);
  });

  it("C-P1-24: pure Web probes same-origin session with cookies, hides token settings, and hydrates spaces", async () => {
    window.localStorage.removeItem(DESKTOP_TOKEN_STORAGE_KEY);
    window.localStorage.removeItem("inkade:auth-token");
    window.localStorage.setItem(DESKTOP_SERVER_URL_KEY, window.location.origin);

    let whoamiCredentials: RequestCredentials | undefined;
    let whoamiCalls = 0;
    globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/whoami")) {
        whoamiCalls += 1;
        whoamiCredentials = init?.credentials;
        return Promise.resolve(
          jsonResponse({
            principalKind: "user",
            userId: "usr_web_cookie",
            tokenName: "Web Session",
            workspaceId: "ws_default",
            scope: { permission: "admin", spaceIds: "*", includeDescendants: true, denyHardDelete: false },
            visibleSpaces: [makeTestSpace({ id: asSpaceId("spc_web"), name: "Web Space", slug: "web" })],
          }),
        );
      }
      if (url.includes("/api/v1/sync/pull")) return Promise.resolve(jsonResponse(buildSyncPullResponse()));
      return Promise.resolve(jsonResponse({ ok: true }));
    }) as unknown as typeof fetch;

    root = createRoot(harness!.container);
    await act(async () => {
      root!.render(
        <InkadeI18nProvider locale="en-US">
          <QuickCapturePage chromeless />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    await waitForCondition(
      () => whoamiCredentials === "include" && harness!.container.querySelector('input[type="password"]') === null,
      2000,
    );
    await flushUi(6);
    expect(whoamiCredentials).toBe("include");
    expect(whoamiCalls).toBe(1);
    expect(harness!.container.querySelector('input[type="password"]')).toBeNull();
  });
});
