import {
  asBridgeSessionId,
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
  type BridgeSessionRecord,
} from "@inkade/core";
import { InkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { afterAll, afterEach, beforeAll, describe, expect, test } from "bun:test";
import { ensureRnModuleMocks } from "../test-utils/rn-module-mocks.ts";
import {
  createMobileSeedState,
  createMockInkadeFetch,
  type MutableMobileSeedState,
} from "../test-utils/rn-mock-client.ts";
import {
  renderMobileScreen,
  type RenderedMobileScreen,
} from "../test-utils/rn-screen-harness.tsx";

let Clipboard: typeof import("expo-clipboard");
let DocumentAiAdeSheet: typeof import("./DocumentAiAdeSheet.tsx").DocumentAiAdeSheet;
let activeScreen: RenderedMobileScreen | null = null;

beforeAll(async () => {
  await ensureRnModuleMocks();
  Clipboard = await import("expo-clipboard");
  DocumentAiAdeSheet = (await import("./DocumentAiAdeSheet.tsx")).DocumentAiAdeSheet;
});

afterEach(async () => {
  await Clipboard.setStringAsync("");
  if (activeScreen) {
    const screen = activeScreen;
    activeScreen = null;
    await screen.unmount();
  }
});

afterAll(() => {
  activeScreen = null;
});

function jsonResponse(payload: unknown): Response {
  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function requestPath(input: string | URL | Request): string {
  const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
  return new URL(url, "http://127.0.0.1:3456").pathname;
}

function parseBody(body: BodyInit | null | undefined): Record<string, unknown> {
  if (typeof body !== "string" || !body.trim()) return {};
  return JSON.parse(body) as Record<string, unknown>;
}

function makeBinding(documentId: string, spaceId: string): AdeThreadBinding {
  return {
    id: asThreadBindingId("bnd_mobile_bridge_live_1"),
    workspaceId: asWorkspaceId("wks_1"),
    spaceId: asSpaceId(spaceId),
    target: { entityType: "document", entityId: asDocumentId(documentId) },
    anchor: null,
    adeKind: "codex",
    externalWorkspaceId: "/tmp/inkade-mobile-bridge",
    externalThreadId: "thr_mobile_bridge_live_1",
    deepLink: null,
    title: "Mobile bridge thread",
    status: "running",
    lastSummary: null,
    unreadResult: false,
    lastSyncedAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
    activities: [],
    lastAckAt: null,
    cancelRequestedAt: null,
    leaseExpiresAt: null,
    releasedAt: null,
  };
}

function makeBridgeSession(document: MutableMobileSeedState["documents"][number]): BridgeSessionRecord {
  return {
    id: asBridgeSessionId("bgs_mobile_live_1"),
    workspaceId: document.workspaceId,
    harnessName: "codex-bridge",
    adeKind: "codex",
    externalThreadId: "thr_mobile_bridge_live_1",
    workspacePath: "/tmp/inkade-mobile-bridge",
    pid: null,
    capabilities: {},
    status: "online",
    lastSeenAt: "2026-01-01T00:00:00.000Z",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

async function renderSheet(client: InkadeClient): Promise<RenderedMobileScreen> {
  const seed = createMobileSeedState();
  const document = seed.documents[0]!;
  const screen = await renderMobileScreen(
    <InkadeSdkProvider client={client}>
      <DocumentAiAdeSheet
        visible
        initialTab="ade"
        document={document}
        displayTitle={document.title}
        selection={{ documentId: document.id, quote: "Offline-first sync notes." }}
        onApplyRewrite={() => Promise.resolve(true)}
        onClearSelection={() => undefined}
        onClose={() => undefined}
      />
    </InkadeSdkProvider>,
  );
  activeScreen = screen;
  return screen;
}

describe("DocumentAiAdeSheet honest external AI dispatch", () => {
  test("standalone dispatch copies structured context and never writes a pending binding", async () => {
    const seed = createMobileSeedState();
    const baseFetch = createMockInkadeFetch(seed);
    let bindingPosts = 0;
    const customFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const path = requestPath(input);
      if (path === "/api/v1/wake/sessions") return Promise.resolve(jsonResponse({ sessions: [] }));
      if (path === "/api/v1/thread-bindings" && (init?.method ?? "GET").toUpperCase() === "POST") {
        bindingPosts += 1;
        return Promise.resolve(jsonResponse({ binding: makeBinding("doc_article_1", "spc_research") }));
      }
      return baseFetch(input, init);
    };
    const client = new InkadeClient({ baseUrl: "http://127.0.0.1:3456", fetch: customFetch });
    const screen = await renderSheet(client);
    await screen.waitFor(() => screen.queryByTestId("doc-ade-submit-btn"));
    expect(screen.queryByTestId("doc-ade-copy-hint")).toBeTruthy();

    await screen.changeText(
      screen.getByTestId("doc-ade-input") as unknown as HTMLInputElement,
      "Verify invariant in this doc",
    );
    await Clipboard.setStringAsync("");
    await screen.press(screen.getByTestId("doc-ade-submit-btn"));
    await screen.waitFor(async () => (await Clipboard.getStringAsync()).length > 0);
    const copied = await Clipboard.getStringAsync();
    expect(copied).toContain("Offline-first sync notes.");
    expect(copied).toContain("Verify invariant in this doc");
    expect(copied).toContain("Track Changes");
    expect(copied).toContain("doc_article_1");
    expect(copied).not.toContain("thr_pending_");
    expect(bindingPosts).toBe(0);

    await Clipboard.setStringAsync("");
    await screen.press(screen.getByTestId("doc-ade-suggestion-toggle"));
    await screen.press(screen.getByTestId("doc-ade-submit-btn"));
    await screen.waitFor(async () => (await Clipboard.getStringAsync()).length > 0);
    expect(await Clipboard.getStringAsync()).not.toContain("Track Changes");
    expect(bindingPosts).toBe(0);
  });

  test("online Bridge dispatch uses the real session thread id and wakes it with the full prompt", async () => {
    const seed = createMobileSeedState();
    const document = seed.documents[0]!;
    const bridgeSession = makeBridgeSession(document);
    const baseFetch = createMockInkadeFetch(seed);
    const upserts: Array<Record<string, unknown>> = [];
    const steers: Array<Record<string, unknown>> = [];
    const customFetch = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const path = requestPath(input);
      const method = (init?.method ?? "GET").toUpperCase();
      if (path === "/api/v1/wake/sessions") {
        return Promise.resolve(jsonResponse({ sessions: [bridgeSession] }));
      }
      if (path === "/api/v1/thread-bindings" && method === "POST") {
        upserts.push(parseBody(init?.body));
        return Promise.resolve(jsonResponse({ binding: makeBinding(document.id, document.spaceId) }));
      }
      if (/^\/api\/v1\/thread-bindings\/[^/]+\/steer$/.test(path) && method === "POST") {
        steers.push(parseBody(init?.body));
        return Promise.resolve(jsonResponse({ binding: makeBinding(document.id, document.spaceId) }));
      }
      return baseFetch(input, init);
    };
    const client = new InkadeClient({ baseUrl: "http://127.0.0.1:3456", fetch: customFetch });
    const screen = await renderSheet(client);
    await screen.waitFor(() => screen.queryByTestId(`doc-ade-bridge-${bridgeSession.id}`));

    await screen.changeText(
      screen.getByTestId("doc-ade-input") as unknown as HTMLInputElement,
      "Verify invariant in this doc",
    );
    await screen.press(screen.getByTestId("doc-ade-submit-btn"));
    await screen.waitFor(() => steers.length === 1);

    expect(upserts).toHaveLength(1);
    expect(upserts[0]).toMatchObject({
      externalThreadId: bridgeSession.externalThreadId,
      externalWorkspaceId: bridgeSession.workspacePath,
      adeKind: bridgeSession.adeKind,
      status: "running",
    });
    expect(upserts[0]?.externalThreadId).not.toContain("thr_pending_");
    expect(steers[0]?.text).toContain("Track Changes");
    expect(steers[0]?.text).toContain("Offline-first sync notes.");
    expect(await Clipboard.getStringAsync()).toBe("");
  });
});
