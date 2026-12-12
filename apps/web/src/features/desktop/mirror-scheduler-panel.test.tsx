import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type React from "react";
import { act } from "react";
import {
  disposeAppMirrorSchedulerRuntime,
  writePersistedMirrorState,
} from "../../features/desktop/index.ts";
import { resetInkadeClient } from "../../lib/api.ts";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient, makeTestSpace, WEB_TEST_ISO } from "../../test-utils/factories.ts";
import { renderWithApp, type RenderedAppHandle } from "../../test-utils/render-with-app.tsx";
import { SyncAndMirrorSettings } from "../../pages/settings/SyncAndMirrorSettings.tsx";

const MIRROR_ROOT = "/virtual-mirror";
const FIVE_MINUTES_MS = 5 * 60_000;

function jsonResponse(data: unknown): Response {
  return new Response(JSON.stringify(data), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

function wrapInMemoryRouter(element: React.ReactElement): React.ReactElement {
  const rootRoute = createRootRoute({ component: () => element });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/settings/sync"] }),
  });
  return <RouterProvider router={router} />;
}

interface FakeTauriHost {
  readonly writes: string[];
  readonly files: Map<string, string>;
}

function installFakeTauriHost(): FakeTauriHost {
  const writes: string[] = [];
  const files = new Map<string, string>();
  const invoke = (command: string, args?: Record<string, unknown>): Promise<unknown> => {
    const path = typeof args?.["path"] === "string" ? args["path"] : "";
    switch (command) {
      case "mirror_authorize_root":
        return Promise.resolve(MIRROR_ROOT);
      case "mirror_mkdir":
        return Promise.resolve(undefined);
      case "mirror_read_file":
        return Promise.resolve(files.get(path) ?? null);
      case "mirror_write_file": {
        const content = typeof args?.["content"] === "string" ? args["content"] : "";
        writes.push(path);
        files.set(path, content);
        return Promise.resolve(undefined);
      }
      case "mirror_unlink":
        files.delete(path);
        return Promise.resolve(undefined);
      case "get_sidecar_status":
        return Promise.resolve({
          running: false,
          url: null,
          port: null,
          pid: null,
          secret: null,
          dataDir: null,
          serverInstanceId: null,
          cloudSyncWarning: null,
        });
      default:
        return Promise.resolve(undefined);
    }
  };
  Object.defineProperty(globalThis, "__TAURI__", {
    configurable: true,
    writable: true,
    value: { core: { invoke } },
  });
  return { writes, files };
}

interface FakeClock {
  advance(ms: number): Promise<void>;
  restore(): void;
}

function installFakeIntervals(): FakeClock {
  const originalSetInterval = globalThis.setInterval;
  const originalClearInterval = globalThis.clearInterval;
  let now = 0;
  let nextId = 1;
  const timers = new Map<number, { fn: () => void; interval: number; due: number }>();

  globalThis.setInterval = ((fn: () => void, ms?: number) => {
    const id = nextId;
    nextId += 1;
    const interval = Math.max(1, Number(ms) || 1);
    timers.set(id, { fn, interval, due: now + interval });
    return id as unknown as ReturnType<typeof setInterval>;
  }) as typeof globalThis.setInterval;
  globalThis.clearInterval = ((id: number) => {
    timers.delete(id);
  }) as typeof globalThis.clearInterval;

  return {
    async advance(ms: number): Promise<void> {
      const target = now + ms;
      for (;;) {
        const due = [...timers.entries()]
          .filter(([, timer]) => timer.due <= target)
          .sort((left, right) => left[1].due - right[1].due)[0];
        if (!due) break;
        const [id, timer] = due;
        now = timer.due;
        timer.due = now + timer.interval;
        if (!timers.has(id)) continue;
        timer.fn();
        for (let index = 0; index < 20; index += 1) await act(async () => { await Promise.resolve(); });
      }
      now = target;
      for (let index = 0; index < 8; index += 1) await act(async () => { await Promise.resolve(); });
    },
    restore(): void {
      globalThis.setInterval = originalSetInterval;
      globalThis.clearInterval = originalClearInterval;
    },
  };
}

describe("app-level desktop mirror survives the settings panel lifecycle", () => {
  let harness: WebDomHarness | null = null;
  let mounted: RenderedAppHandle | null = null;
  const originalTauri = Object.getOwnPropertyDescriptor(globalThis, "__TAURI__");

  beforeEach(() => {
    harness = installWebDomHarness({ locale: "en-US" });
    Object.defineProperty(globalThis, "scrollTo", { configurable: true, writable: true, value: () => {} });
    Object.defineProperty(window, "scrollTo", { configurable: true, writable: true, value: () => {} });
    resetInkadeClient();
    localStorage.clear();
  });

  afterEach(async () => {
    if (mounted) {
      await mounted.unmount();
      mounted = null;
    }
    disposeAppMirrorSchedulerRuntime();
    if (originalTauri) Object.defineProperty(globalThis, "__TAURI__", originalTauri);
    else delete (globalThis as Record<string, unknown>).__TAURI__;
    resetInkadeClient();
    harness?.cleanup();
    harness = null;
  });

  it("keeps the persisted schedule running after settings unmounts", async () => {
    const host = installFakeTauriHost();
    const space = makeTestSpace({ id: "spc_desktop" as never, name: "Desktop" });
    const docs = [
      {
        id: "doc_desktop_1",
        workspaceId: "ws_default",
        spaceId: space.id,
        kind: "article" as const,
        visibility: "user" as const,
        title: "Desktop Doc 1",
        slug: "desktop-doc-1",
        dailyDate: null,
        contentMarkdown: "# Desktop Doc 1\n",
        contentJson: null,
        contentText: "Desktop Doc 1",
        excerpt: "Desktop Doc 1",
        tags: [],
        properties: null,
        version: 1,
        pinned: false,
        unreadAgentUpdate: false,
        trashedAt: null,
        createdAt: WEB_TEST_ISO,
        updatedAt: WEB_TEST_ISO,
      },
    ];
    const client = createTestInkadeClient((input) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.includes("/api/v1/spaces")) return Promise.resolve(jsonResponse({ spaces: [space] }));
      if (url.includes(`/api/v1/documents/${docs[0]!.id}`)) {
        return Promise.resolve(jsonResponse({ document: docs[0] }));
      }
      if (url.includes("/api/v1/documents")) return Promise.resolve(jsonResponse({ documents: docs }));
      if (url.includes("/api/v1/workspace/storage-buckets")) {
        return Promise.resolve(
          jsonResponse({
            articleCount: 1,
            outlineCount: 0,
            clipCount: 0,
            totalDocumentCount: 1,
            trashedDocumentCount: 0,
            indexedCount: 0,
            attachmentCount: 0,
            attachmentBytes: 0,
            contentBytes: 16,
            totalUsedBytes: 16,
            quotaLimitBytes: 1024 * 1024,
            usedRatio: 16 / (1024 * 1024),
            remainingPercent: 100,
            buckets: [],
          }),
        );
      }
      return Promise.resolve(jsonResponse({}));
    });

    // Persisted configuration from a previous app session: the app-level service restores it.
    writePersistedMirrorState({
      enabled: true,
      intervalMinutes: "5",
      targetDir: MIRROR_ROOT,
      lastMirroredAt: null,
    });

    const clock = installFakeIntervals();
    try {
      mounted = await renderWithApp(wrapInMemoryRouter(<SyncAndMirrorSettings />), { client });
      await act(async () => { await Promise.resolve(); });

      const panel = mounted.container.querySelector('[data-testid="desktop-markdown-mirror-panel"]');
      expect(panel).not.toBeNull();
      expect(mounted.container.querySelector('[data-testid="mirror-enable-switch"]')).not.toBeNull();
      expect(mounted.container.querySelector('[data-testid="mirror-desktop-scheduler-note"]')).not.toBeNull();
      expect(host.writes).toHaveLength(0);

      // The settings surface is gone: the app-level timer must remain armed.
      await mounted.unmount();
      mounted = null;
      expect(host.writes).toHaveLength(0);

      await clock.advance(FIVE_MINUTES_MS);
      expect(host.writes.length).toBeGreaterThan(0);
      expect(host.writes.some((path) => path.startsWith(`${MIRROR_ROOT}/`))).toBe(true);
      expect(host.files.get(`${MIRROR_ROOT}/_inkade-mirror-manifest.json`)).toContain("doc_desktop_1");

      await clock.advance(FIVE_MINUTES_MS);
      const writesAfterTwoTicks = host.writes.length;
      expect(writesAfterTwoTicks).toBeGreaterThan(0);
    } finally {
      clock.restore();
    }
  });
});
