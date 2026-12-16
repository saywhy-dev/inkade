import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { CLIPPER_OFFLINE_QUEUE_KEY } from "../../shared/storage/area.ts";
import type { ClipperOfflineQueueItem } from "../../shared/storage/types.ts";
import { makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { useClipperThemeAndStorageSync } from "../shared/useSettingsSync.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { usePopupClipActions } from "./usePopupClipActions.ts";

const SCOPE_A = "http://127.0.0.1:4101::alice";
const SCOPE_B = "http://127.0.0.1:4102::bob";

function queuedClip(id: string, targetScope?: string): ClipperOfflineQueueItem {
  return {
    id,
    kind: "clip-page",
    payload: { extracted: makeSampleArticle({ url: `https://example.com/${id}` }) },
    label: id,
    createdAt: "2025-12-01T00:00:00.000Z",
    attempts: 0,
    status: "pending",
    nextRetryAt: null,
    lastError: null,
    ...(targetScope === undefined ? {} : { targetScope }),
  };
}

/** Shape of the background `INKADE_OFFLINE_QUEUE_SNAPSHOT` acknowledgement. */
function snapshotAck(
  revision: number,
  scopeKey: string | null,
  items: readonly ClipperOfflineQueueItem[],
) {
  return {
    ok: true,
    revision,
    scopeKey,
    items,
    counts: {
      pending: items.filter((item) => item.status === "pending").length,
      retryWait: items.filter((item) => item.status === "retry_wait").length,
      deadLetter: items.filter((item) => item.status === "dead_letter").length,
      evicted: items.filter((item) => item.status === "evicted").length,
      total: items.length,
    },
  };
}

function setupDom(): { readonly rootEl: HTMLElement; restore: () => void } {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
  });
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
    .IS_REACT_ACT_ENVIRONMENT;

  // jsdom ships no `matchMedia`; the clipper theme bridge reads both queries on mount.
  (dom.window as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });

  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
    true;

  return {
    rootEl: dom.window.document.getElementById("root") as HTMLElement,
    restore: () => {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
      dom.window.close();
    },
  };
}

/** Flushes the async storage/snapshot round trips started by `storage.onChanged`. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

describe("@inkade/clipper queue badge projection (P2-23)", () => {
  let webExt: InstalledWebExtMock;
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;
  let snapshotResponses: unknown[] = [];
  let queuedAckSnapshot: unknown = null;
  let clip!: (action: "create-new" | "update-body" | "update-meta") => Promise<void>;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    snapshotResponses = [];
    queuedAckSnapshot = null;
    webExt = installWebExtMock({
      runtimeSendMessage: (message: unknown) => {
        const type = (message as { readonly type?: string }).type;
        if (type === CLIPPER_MESSAGES.offlineQueueSnapshot) {
          return Promise.resolve(snapshotResponses.shift() ?? { ok: true });
        }
        if (type === CLIPPER_MESSAGES.bgClipPage) {
          return Promise.resolve({
            ok: true,
            queued: true,
            message: "queued offline",
            ...(queuedAckSnapshot === null ? {} : { snapshot: queuedAckSnapshot }),
          });
        }
        return Promise.resolve({ ok: true });
      },
    });
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://api.inkade.test",
        token: "tok_popup_clip",
      },
      settingsLoaded: true,
      offlineCount: 0,
      deadLetterItems: [],
    });
    usePopupStore.setState({
      extraction: { status: "ready", article: makeSampleArticle() },
      templates: [],
      selectedTemplateId: "",
      submittingClip: false,
      status: null,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    restoreDom?.();
    restoreDom = null;
    webExt.restore();
    initInkadeI18n("zh-CN");
  });

  function Harness() {
    useClipperThemeAndStorageSync();
    clip = usePopupClipActions({
      discardDraft: () => {},
      scheduleAutoCloseIfEnabled: () => {},
    });
    return null;
  }

  function renderHarness(): void {
    const env = setupDom();
    restoreDom = env.restore;
    root = createRoot(env.rootEl);
    act(() => {
      root?.render(createElement(Harness));
    });
  }

  test("storage notification first, enqueue acknowledgement second: a single clip stays 1", async () => {
    const single = queuedClip("oq_single", SCOPE_A);
    // The background single writer already persisted exactly one item.
    await webExt.local.set({ [CLIPPER_OFFLINE_QUEUE_KEY]: [single] });
    snapshotResponses = [snapshotAck(11, SCOPE_A, [single])];
    queuedAckSnapshot = snapshotAck(12, SCOPE_A, [single]);
    renderHarness();

    // 1) `chrome.storage.onChanged` lands first and the surface re-reads the authoritative queue.
    act(() => {
      webExt.emitStorageChanged(
        { [CLIPPER_OFFLINE_QUEUE_KEY]: { newValue: [single] } },
        "local",
      );
    });
    await settle();
    expect(useClipperSettingsStore.getState().offlineCount).toBe(1);

    // 2) The enqueue acknowledgement for that very clip arrives afterwards. The badge must stay
    //    at the real queue length instead of adding the item a second time.
    await act(async () => {
      await clip("create-new");
    });
    expect(useClipperSettingsStore.getState().offlineCount).toBe(1);
  });

  test("enqueue acknowledgement first, stale lower-revision snapshot second: no rollback", async () => {
    const single = queuedClip("oq_single", SCOPE_A);
    const stale = [queuedClip("oq_stale_a", SCOPE_A), queuedClip("oq_stale_b", SCOPE_A)];
    await webExt.local.set({ [CLIPPER_OFFLINE_QUEUE_KEY]: [single] });
    queuedAckSnapshot = snapshotAck(21, SCOPE_A, [single]);
    renderHarness();

    // The authoritative acknowledgement for the newest write lands first.
    await act(async () => {
      await clip("create-new");
    });
    expect(useClipperSettingsStore.getState().offlineCount).toBe(1);

    // A snapshot read that started before that write answers late with revision 20 and two items.
    snapshotResponses = [snapshotAck(20, SCOPE_A, stale)];
    act(() => {
      webExt.emitStorageChanged(
        { [CLIPPER_OFFLINE_QUEUE_KEY]: { newValue: stale } },
        "local",
      );
    });
    await settle();
    expect(useClipperSettingsStore.getState().offlineCount).toBe(1);
  });

  test("popup reopen, retry, flush and connection switch all project the real scope count", async () => {
    const scopeAItems = [queuedClip("oq_a1", SCOPE_A)];
    const scopeBItems = [queuedClip("oq_b1", SCOPE_B), queuedClip("oq_b2", SCOPE_B)];
    let revision = 100;
    const applySnapshot = async (scopeKey: string, items: readonly ClipperOfflineQueueItem[]) => {
      revision += 1;
      snapshotResponses = [snapshotAck(revision, scopeKey, items)];
      await act(async () => {
        await useClipperSettingsStore.getState().refreshOfflineQueueSnapshot();
      });
      return useClipperSettingsStore.getState().offlineCount;
    };

    // Opening the popup with one queued clip.
    expect(await applySnapshot(SCOPE_A, scopeAItems)).toBe(1);
    // A failed retry keeps the same single item visible.
    expect(
      await applySnapshot(SCOPE_A, [{ ...scopeAItems[0]!, status: "retry_wait", attempts: 1 }]),
    ).toBe(1);
    // Recovered send flushes the queue back to zero.
    expect(await applySnapshot(SCOPE_A, [])).toBe(0);
    // Switching the connection re-scopes the badge to the new identity's own queue.
    expect(await applySnapshot(SCOPE_B, scopeBItems)).toBe(2);
    // Returning to the original connection shows only its own item again.
    expect(await applySnapshot(SCOPE_A, scopeAItems)).toBe(1);

    // A snapshot produced before the last scope switch can never leak a foreign count.
    act(() => {
      useClipperSettingsStore
        .getState()
        .applyOfflineQueueSnapshot(snapshotAck(revision - 2, SCOPE_B, scopeBItems));
    });
    expect(useClipperSettingsStore.getState().offlineCount).toBe(1);
  });
});
