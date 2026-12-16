import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asSpaceId } from "@inkade/core/clipper-lite";
import { initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { installWebExtMock, type InstalledWebExtMock } from "../../test-helpers/mock-webext.ts";
import { CLIPPER_MESSAGES } from "../../shared/runtime-protocol.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import { useSidePanelAdeActions } from "./useSidePanelAdeActions.ts";

function setupDom() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "https://example.com/",
  });
  const savedWindow = globalThis.window;
  const savedDocument = globalThis.document;
  const savedAct = (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined })
    .IS_REACT_ACT_ENVIRONMENT;

  (globalThis as unknown as { window: unknown }).window = dom.window;
  (globalThis as unknown as { document: unknown }).document = dom.window.document;
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
    true;

  return {
    rootEl: dom.window.document.getElementById("root")!,
    restore: () => {
      (globalThis as unknown as { window: unknown }).window = savedWindow;
      (globalThis as unknown as { document: unknown }).document = savedDocument;
      (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean | undefined }).IS_REACT_ACT_ENVIRONMENT =
        savedAct;
      dom.window.close();
    },
  };
}

describe("@inkade/clipper useSidePanelAdeActions quick clip guards", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;
  let webExt: InstalledWebExtMock | null = null;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://api.inkade.test",
        token: "tok_sidepanel",
        defaultSpaceId: asSpaceId("spc_inbox"),
      },
    });
    useSidePanelStore.setState({
      activeTab: { id: 1, url: "https://example.com/article", title: "Sample" },
      extracted: makeSampleArticle(),
      spaceId: asSpaceId("spc_inbox"),
      clipping: false,
      status: null,
      lookup: null,
    });
  });

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    webExt?.restore();
    webExt = null;
    restoreDom?.();
    restoreDom = null;
    initInkadeI18n("zh-CN");
  });

  test("re-entrancy lock skips handleQuickClip while state.clipping is true and skips refreshContext when res.queued is true", async () => {
    const env = setupDom();
    restoreDom = env.restore;
    let refreshCount = 0;

    webExt = installWebExtMock({
      runtimeSendMessage: () =>
        Promise.resolve({ ok: true, queued: true, message: "Queued offline", snapshot: [] }),
    });

    let actions!: ReturnType<typeof useSidePanelAdeActions>;
    function Harness() {
      actions = useSidePanelAdeActions({
        isConfigured: true,
        refreshContext: () => {
          refreshCount += 1;
          return Promise.resolve();
        },
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    // While clipping=true, handleQuickClip must bail without dispatching a duplicate clip message.
    act(() => {
      useSidePanelStore.setState({ clipping: true });
    });
    await act(async () => {
      await actions.handleQuickClip();
    });
    expect(webExt.sentMessages).toHaveLength(0);

    // When unlocked and res.queued=true, quick clip succeeds without calling network refreshContext.
    act(() => {
      useSidePanelStore.setState({ clipping: false });
    });
    await act(async () => {
      await actions.handleQuickClip();
    });
    expect(
      webExt.sentMessages.filter(
        (m) => (m as { readonly type?: unknown }).type === CLIPPER_MESSAGES.bgClipPage,
      ),
    ).toHaveLength(1);
    expect(refreshCount).toBe(0);
    expect(useSidePanelStore.getState().clipping).toBe(false);
    expect(useSidePanelStore.getState().status?.kind).toBe("success");
  });
});
