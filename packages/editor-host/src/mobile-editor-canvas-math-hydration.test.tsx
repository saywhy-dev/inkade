import "./test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  MOBILE_BRIDGE_SESSION_TOKEN_PARAM,
  type MobileCanvasToHostMessage,
} from "@inkade/core/pure";
import { parseMobileCanvasMessage } from "@inkade/core/mobile-bridge";
import { resetKatexStylesheetLoaderForTests } from "@inkade/editor/katex-css";
import {
  getLoadedMathPlugins,
  resetKatexLazyStateForTests,
} from "@inkade/editor/katex-lazy";
import React, { act } from "react";
import {
  createRoot,
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import { wrapWithInkadeI18n } from "./test-utils/render-with-i18n.tsx";
import { MobileEditorCanvasPage } from "./MobileEditorCanvasPage.tsx";
import {
  DEFAULT_MOBILE_CANVAS_THEME,
  MOBILE_PRELOAD_DOC_ID,
} from "./bridge-contract.ts";
import { hydrateMobileCanvasMath } from "./mobile-editor-math-hydration.ts";

const TEST_BRIDGE_TOKEN = "math_hydration_token";
const TEST_BRIDGE_URL = `http://localhost/?${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=${TEST_BRIDGE_TOKEN}`;

function receiveCanvas(payload: unknown): boolean {
  return window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(payload, TEST_BRIDGE_TOKEN) ?? false;
}

describe("MobileEditorCanvasPage math hydration readiness", () => {
  let harness: EditorHostDomHarness | null = null;
  let activeRoot: ReturnType<typeof createRoot> | null = null;
  let prevNodeFilter: typeof globalThis.NodeFilter | undefined;

  beforeEach(() => {
    resetKatexLazyStateForTests();
    resetKatexStylesheetLoaderForTests();
    prevNodeFilter = globalThis.NodeFilter;
  });

  afterEach(async () => {
    if (activeRoot) {
      const toUnmount = activeRoot;
      activeRoot = null;
      await act(async () => {
        toUnmount.unmount();
        await Promise.resolve();
      });
    }
    if (prevNodeFilter === undefined) {
      Reflect.deleteProperty(globalThis, "NodeFilter");
    } else {
      globalThis.NodeFilter = prevNodeFilter;
    }
    prevNodeFilter = undefined;
    harness?.cleanup();
    harness = null;
    resetKatexLazyStateForTests();
    resetKatexStylesheetLoaderForTests();
  });

  async function mountCanvas(posts: MobileCanvasToHostMessage[]): Promise<void> {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posts.push(parsed);
      },
    };
    const root = createRoot(harness.container);
    activeRoot = root;
    await act(async () => {
      root.render(
        wrapWithInkadeI18n(
          React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID }),
        ),
      );
      await Promise.resolve();
    });
  }

  test("cold-load init with math waits for hydration before mounting and never remounts on math updates", async () => {
    expect(getLoadedMathPlugins()).toBeNull();
    const posted: MobileCanvasToHostMessage[] = [];
    await mountCanvas(posted);

    const initMarkdown = "# Math Doc\n\nInline $E = mc^2$";
    act(() => {
      expect(
        receiveCanvas({
          kind: "init",
          documentId: "doc_math_race",
          title: "Math Doc",
          documentKind: "article",
          markdown: initMarkdown,
          version: 1,
          theme: DEFAULT_MOBILE_CANVAS_THEME,
          mode: "edit",
          bindings: [],
          comments: [],
        }),
      ).toBe(true);
    });

    // Before the lazy math chunk resolves, the raw editor body must not mount (no stale ready).
    expect(harness?.container.querySelector('[data-slot="mobile-article-edit-stage"]')).toBeNull();
    expect(harness?.container.textContent ?? "").not.toContain("Inline");

    await act(async () => {
      const pending = hydrateMobileCanvasMath("Inline $E = mc^2$");
      if (pending) await pending;
      for (let index = 0; index < 5; index += 1) await Promise.resolve();
    });

    const stageBefore = harness?.container.querySelector('[data-slot="mobile-article-edit-stage"]');
    expect(stageBefore).not.toBeNull();
    const pmBefore = stageBefore?.querySelector(".ProseMirror");
    expect(pmBefore).not.toBeNull();
    expect(pmBefore?.textContent ?? "").toContain("Inline");

    await act(async () => {
      expect(
        receiveCanvas({
          kind: "document_update",
          documentId: "doc_math_race",
          title: "Math Doc",
          documentKind: "article",
          markdown: "# Math Doc\n\nInline $a^2 + b^2 = c^2$",
          version: 2,
          bindings: [],
          comments: [],
        }),
      ).toBe(true);
      await Promise.resolve();
    });

    const stageAfter = harness?.container.querySelector('[data-slot="mobile-article-edit-stage"]');
    expect(stageAfter).toBe(stageBefore);
    expect(stageAfter?.querySelector(".ProseMirror")).toBe(pmBefore);
    expect(pmBefore?.isConnected).toBe(true);
  });

  test("stripped duplicate title dollars do not trigger unnecessary math hydration", async () => {
    const posted: MobileCanvasToHostMessage[] = [];
    await mountCanvas(posted);
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "init",
          documentId: "doc_title_dollar",
          title: "Cost $5 Deal",
          documentKind: "article",
          markdown: "# Cost $5 Deal\n\nPlain prose without formulas.",
          version: 1,
          theme: DEFAULT_MOBILE_CANVAS_THEME,
          mode: "edit",
          bindings: [],
          comments: [],
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    const stage = harness?.container.querySelector('[data-slot="mobile-article-edit-stage"]');
    expect(stage).not.toBeNull();
    expect(stage?.textContent ?? "").toContain("Plain prose without formulas.");
  });
});
