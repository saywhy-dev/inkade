import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { clipperTemplateSchema } from "@inkade/core";
import { initInkadeI18n } from "@inkade/i18n";
import { JSDOM } from "jsdom";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { makeSampleArticle } from "../../test-helpers/fixtures.ts";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { usePopupStore } from "../stores/popup-store.ts";
import { usePopupClipActions } from "./usePopupClipActions.ts";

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

const SAMPLE_ARTICLE = makeSampleArticle();

/** A template whose Liquid body cannot be parsed (`{% if %}` never closed). */
const BROKEN_TEMPLATE = clipperTemplateSchema.parse({
  id: "tpl_broken",
  name: "Broken Liquid",
  triggers: [],
  behavior: "create",
  titleTemplate: "{{title}}",
  tagsTemplate: "",
  contentTemplate: "{% if author %}hello",
});

describe("@inkade/clipper usePopupClipActions template failure recovery", () => {
  let root: Root | null = null;
  let restoreDom: (() => void) | null = null;

  beforeEach(() => {
    initInkadeI18n("zh-CN");
    useClipperSettingsStore.setState({
      settings: {
        ...useClipperSettingsStore.getState().settings,
        serverUrl: "https://api.inkade.test",
        token: "tok_popup_clip",
      },
    });
    usePopupStore.setState({
      extraction: { status: "ready", article: SAMPLE_ARTICLE },
      templates: [BROKEN_TEMPLATE],
      selectedTemplateId: BROKEN_TEMPLATE.id,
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
    initInkadeI18n("zh-CN");
  });

  test("S11-F02: a Liquid syntax error surfaces an error status and always releases submittingClip", async () => {
    const env = setupDom();
    restoreDom = env.restore;

    let clip!: (action: "create-new" | "update-body" | "update-meta") => Promise<void>;
    function Harness() {
      clip = usePopupClipActions({
        discardDraft: () => {},
        scheduleAutoCloseIfEnabled: () => {},
      });
      return null;
    }

    root = createRoot(env.rootEl);
    act(() => {
      root?.render(<Harness />);
    });

    await act(async () => {
      await clip("create-new");
    });

    const state = usePopupStore.getState();
    expect(state.submittingClip).toBe(false);
    expect(state.status?.kind).toBe("error");
    expect(state.status?.text).toContain("{% if author %}");

    // The submit lock is released, so the retry runs instead of being short-circuited by the
    // `state.submittingClip` guard left set by the failed render.
    act(() => {
      usePopupStore.setState({ status: null });
    });
    await act(async () => {
      await clip("create-new");
    });
    expect(usePopupStore.getState().status?.kind).toBe("error");
    expect(usePopupStore.getState().submittingClip).toBe(false);
  });
});
