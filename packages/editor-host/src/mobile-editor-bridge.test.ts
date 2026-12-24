import "./test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import {
  MOBILE_BRIDGE_SESSION_TOKEN_FIELD,
  MOBILE_BRIDGE_SESSION_TOKEN_PARAM,
  type MobileCanvasToHostMessage,
  type MobileHostToCanvasMessage,
} from "@inkade/core/pure";
import { parseMobileCanvasMessage } from "@inkade/core/mobile-bridge";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import React, { act } from "react";
import {
  createRoot,
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import { wrapWithInkadeI18n } from "./test-utils/render-with-i18n.tsx";
import { MobileEditorCanvasPage } from "./MobileEditorCanvasPage.tsx";
import {
  mountMobileEditor,
  preloadInitialLocale,
  resolveInitialMobileDocId,
  resolveInitialMobileLocale,
} from "./mobile-editor-main.tsx";
import {
  detectArticleTriggerFromHandle,
  executeArticleCommand,
  insertTextAtArticleTrigger,
  readArticleSelectionState,
  scrollToHeadingInContainer,
} from "./mobile-editor-article-commands.ts";
import { createDirtySaveGuard, createScrollDirectionTracker } from "./mobile-editor-guards.ts";
import { executeOutlineCommand } from "./mobile-editor-outline-commands.ts";
import {
  applyOutlineBatchOpsLocally,
  toMobileCanvasOutlineNodes,
} from "./mobile-editor-mappers.ts";
import {
  applyMobileCanvasTheme,
  clampMobileFontScale,
  createInitialCanvasDocumentState,
  DEFAULT_MOBILE_CANVAS_THEME,
  extractTocHeadings,
  isPreloadDocId,
  MOBILE_KEYBOARD_INSET_CSS_VAR,
  MOBILE_PRELOAD_DOC_ID,
  parseInitialThemeFromSearch,
  postMobileCanvasMessage,
  registerMobileCanvasBridge,
  resolveMobileBridgeSessionToken,
  syncProseMirrorImeSuppression,
} from "./bridge-contract.ts";

const TEST_BRIDGE_TOKEN = "bridge_test_token";
const TEST_BRIDGE_URL = `http://localhost/?${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=${TEST_BRIDGE_TOKEN}`;

function receiveCanvas(payload: unknown): boolean {
  return window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(payload, TEST_BRIDGE_TOKEN) ?? false;
}

describe("extractTocHeadings", () => {
  test("extracts deterministic heading slugs, levels, and text while ignoring code fences and duplicate title", () => {
    const markdown = [
      "# Project Spec",
      "",
      "Intro text.",
      "",
      "## Architecture",
      "",
      "```md",
      "# Not A Real Heading",
      "```",
      "",
      "### Bridge v2",
      "",
      "## Architecture",
    ].join("\n");

    const headings = extractTocHeadings(markdown, "Project Spec");
    expect(headings).toEqual([
      { id: "architecture", level: 2, text: "Architecture" },
      { id: "bridge-v2", level: 3, text: "Bridge v2" },
      { id: "architecture-1", level: 2, text: "Architecture" },
    ]);
  });

  test("preserves H1 when title does not match leading heading and filters empty-slug headings", () => {
    const headings = extractTocHeadings("# Overview\n\n## !!!\n\n## Details", "Different Title");
    expect(headings).toEqual([
      { id: "overview", level: 1, text: "Overview" },
      { id: "details", level: 2, text: "Details" },
    ]);
  });
});

describe("bridge-contract helpers", () => {
  // Bun shares one JS realm across test files in a shard; an earlier DOM harness may have left a
  // `window` global behind. Isolate it per test so the "no DOM window" assertion is order-proof.
  let hadWindow = false;
  let previousWindow: Window | undefined;
  beforeEach(() => {
    hadWindow = "window" in globalThis;
    previousWindow = hadWindow ? globalThis.window : undefined;
    Reflect.deleteProperty(globalThis, "window");
  });
  afterEach(() => {
    if (hadWindow) {
      Object.defineProperty(globalThis, "window", {
        configurable: true,
        enumerable: true,
        writable: true,
        value: previousWindow,
      });
    } else {
      Reflect.deleteProperty(globalThis, "window");
    }
  });

  test("postMobileCanvasMessage reports delivery success and failure across sinks and ReactNativeWebView", () => {
    const delivered: string[] = [];
    expect(
      postMobileCanvasMessage(
        { kind: "ready", documentId: "doc_1" },
        { postMessage: (payload) => delivered.push(payload) },
      ),
    ).toBe(true);
    expect(delivered).toHaveLength(1);
    expect(JSON.parse(delivered[0]!)).toEqual({ kind: "ready", documentId: "doc_1" });

    expect(
      postMobileCanvasMessage(
        { kind: "ready", documentId: "doc_1" },
        {
          postMessage: () => {
            throw new Error("sink failed");
          },
        },
      ),
    ).toBe(false);

    // Without DOM window, posting without an explicit sink returns false cleanly
    expect(typeof window).toBe("undefined");
    expect(postMobileCanvasMessage({ kind: "ready", documentId: "doc_1" })).toBe(false);

    const dom = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    try {
      // Missing ReactNativeWebView / non-function postMessage returns false
      expect(postMobileCanvasMessage({ kind: "ready", documentId: "doc_1" })).toBe(false);
      window.ReactNativeWebView = {};
      expect(postMobileCanvasMessage({ kind: "ready", documentId: "doc_1" })).toBe(false);

      // Working ReactNativeWebView.postMessage returns true
      const webViewPayloads: string[] = [];
      window.ReactNativeWebView = {
        postMessage: (data: string) => webViewPayloads.push(data),
      };
      expect(postMobileCanvasMessage({ kind: "ready", documentId: "doc_2" })).toBe(true);
      expect(JSON.parse(webViewPayloads[0]!)).toEqual({ kind: "ready", documentId: "doc_2" });

      // Throwing ReactNativeWebView.postMessage is swallowed and returns false
      window.ReactNativeWebView = {
        postMessage: () => {
          throw new Error("webview torn down");
        },
      };
      expect(postMobileCanvasMessage({ kind: "ready", documentId: "doc_2" })).toBe(false);
    } finally {
      dom.cleanup();
    }
  });

  test("clampMobileFontScale and parseInitialThemeFromSearch enforce defaults, bounds, and ignore legacy skin param", () => {
    expect("uiSkinId" in DEFAULT_MOBILE_CANVAS_THEME).toBe(false);
    expect(clampMobileFontScale(undefined)).toBe(1);
    expect(clampMobileFontScale(Number.NaN)).toBe(1);
    expect(clampMobileFontScale(Number.POSITIVE_INFINITY)).toBe(1);
    expect(clampMobileFontScale(0.5)).toBe(0.8);
    expect(clampMobileFontScale(2.4)).toBe(1.6);

    expect(parseInitialThemeFromSearch(undefined)).toEqual(DEFAULT_MOBILE_CANVAS_THEME);
    expect(parseInitialThemeFromSearch("")).toEqual(DEFAULT_MOBILE_CANVAS_THEME);
    const parsedWithLegacySkin = parseInitialThemeFromSearch("?skin=windows-98");
    expect(parsedWithLegacySkin).toEqual(DEFAULT_MOBILE_CANVAS_THEME);
    expect("uiSkinId" in parsedWithLegacySkin).toBe(false);
    expect(
      parseInitialThemeFromSearch(
        "?surface=dark&accent=sage&paper=sepia&font=serif&size=lg&typeset=relaxed&motion=reduced-pulse&skin=linear&scale=1.35",
      ),
    ).toEqual({
      surface: "dark",
      accent: "sage",
      paperMode: "sepia",
      readerFont: "serif",
      fontSize: "lg",
      typeset: "relaxed",
      motionProfile: "reduced-pulse",
      fontScale: 1.35,
    });

    expect(
      parseInitialThemeFromSearch("?surface=invalid&accent=unknown&skin=invalid&scale=not-a-number"),
    ).toEqual(DEFAULT_MOBILE_CANVAS_THEME);

    expect(parseInitialThemeFromSearch("?surface=dark-dimmed")).toEqual({
      ...DEFAULT_MOBILE_CANVAS_THEME,
      surface: "dark-dimmed",
      fontScale: 1,
    });
  });
});

describe("createScrollDirectionTracker", () => {
  test("suppresses jitter under 12px and emits direction only on deliberate scroll", () => {
    const tracker = createScrollDirectionTracker(12);

    expect(tracker.update(5, 1000).direction).toBeNull();
    expect(tracker.update(11, 1000).direction).toBeNull();

    const down = tracker.update(20, 1000);
    expect(down.direction).toBe("down");
    expect(down.scrollY).toBe(20);
    expect(down.progress).toBeCloseTo(0.02, 4);

    expect(tracker.update(60, 1000).direction).toBeNull();
    expect(tracker.update(54, 1000).direction).toBeNull();
    expect(tracker.update(49, 1000).direction).toBeNull();

    const up = tracker.update(44, 1000);
    expect(up.direction).toBe("up");
    expect(up.scrollY).toBe(44);

    expect(tracker.update(100, 1000).direction).toBe("down");
    expect(tracker.update(2, 1000).direction).toBe("up");
  });
});

describe("createDirtySaveGuard", () => {
  test("never flushes unedited documents even if editor serializer differs, and flushes dirty edits once", () => {
    const guard = createDirtySaveGuard();
    guard.syncClean("doc_123", 4, "Hello world\n");

    expect(guard.flushIfDirty(() => "Hello world", false)).toBeNull();
    expect(guard.isDirty()).toBe(false);

    guard.markDirty();
    guard.recordDraft("Hello edited world");
    expect(guard.isDirty()).toBe(true);

    const flushed = guard.flushIfDirty(() => "Hello edited world", false);
    expect(flushed).toEqual({
      documentId: "doc_123",
      markdown: "Hello edited world",
      expectedVersion: 4,
    });
    expect(guard.isDirty()).toBe(false);
    expect(guard.flushIfDirty(() => "Hello edited world", false)).toBeNull();
  });

  test("never flushes preload placeholder document", () => {
    const guard = createDirtySaveGuard();
    guard.syncClean(MOBILE_PRELOAD_DOC_ID, 1, "");
    guard.markDirty();
    expect(guard.flushIfDirty(() => "Draft", true)).toBeNull();
  });
});

describe("applyOutlineBatchOpsLocally", () => {
  test("preserves existing nodeIds across update, move, create, and delete operations", () => {
    const docId = asDocumentId("doc_outline_1");
    const initial = toMobileCanvasOutlineNodes(docId, [
      {
        id: "nod_alpha",
        documentId: "doc_outline_1",
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Root A",
        checked: null,
        collapsed: false,
      },
      {
        id: "nod_beta",
        documentId: "doc_outline_1",
        parentNodeId: null,
        orderKey: "a1",
        contentMarkdown: "Root B",
        checked: false,
        collapsed: false,
      },
    ]);

    const result = applyOutlineBatchOpsLocally(docId, initial, [
      { op: "update", nodeId: asOutlineNodeId("nod_alpha"), contentMarkdown: "Root A updated" },
      { op: "move", nodeId: asOutlineNodeId("nod_beta"), parentNodeId: "nod_alpha", orderKey: "a0" },
      {
        op: "create",
        tempId: "temp_1",
        parentNodeId: null,
        orderKey: "a2",
        contentMarkdown: "Root C",
        checked: true,
      },
    ]);

    expect(result.nodes.find((n) => n.id === asOutlineNodeId("nod_alpha"))?.contentMarkdown).toBe(
      "Root A updated",
    );
    expect(result.nodes.find((n) => n.id === asOutlineNodeId("nod_beta"))?.parentNodeId).toBe(
      asOutlineNodeId("nod_alpha"),
    );
    expect(result.tempIdMap["temp_1"]).toBeDefined();
    expect(result.nodes.length).toBe(3);
  });
});

describe("ArticleEditorHandle mobile command delegation", () => {
  test("delegates commands, trigger detection/insertion, and selection state exclusively to ArticleEditorHandle", () => {
    const calls: string[] = [];
    const stubHandle: ArticleEditorHandle = {
      focusStart: () => {
        calls.push("focusStart");
      },
      focusEnd: () => {
        calls.push("focusEnd");
      },
      flushMarkdown: () => "# Draft",
      hasPendingChanges: () => false,
      getMode: () => "rich",
      setMode: () => {},
      toggleToolbar: () => {},
      replaceRangeWithWikilink: () => {},
      executeCommand: (command, payload, options) => {
        const color = typeof payload?.color === "string" ? payload.color : "";
        calls.push(`cmd:${command}:${Boolean(options?.preserveBlur)}:${color}`);
        return true;
      },
      getSelectionState: (isDirty) => ({
        activeMarks: ["bold"],
        activeBlock: "heading2",
        isOutline: false,
        canIndent: false,
        canOutdent: false,
        canMoveUp: false,
        canMoveDown: false,
        canUndo: true,
        canRedo: false,
        zoomBreadcrumb: [],
        isDirty: Boolean(isDirty),
      }),
      detectActiveTrigger: () => ({
        kind: "wikilink",
        query: "Spec",
        from: 2,
        to: 8,
      }),
      insertAtTrigger: (input) => {
        calls.push(`insert:${input.text}:${input.activeTrigger?.kind ?? "none"}`);
        return true;
      },
      getSelectionRange: () => null,
      setSelectionRange: () => false,
      setFindQuery: () => ({ current: 0, total: 0 }),
      stepFindMatch: () => ({ current: 0, total: 0 }),
      clearFind: () => {},
      setImeSuppressed: () => {},
      subscribeSelectionChange: () => () => {},
    };

    expect(
      executeArticleCommand(stubHandle, "toggle_highlight", { color: "amber" }, { preserveBlur: true }),
    ).toBe(true);
    expect(
      insertTextAtArticleTrigger(stubHandle, {
        text: "[[Spec]]",
        activeTrigger: { kind: "wikilink", query: "Spec", from: 2, to: 8 },
      }),
    ).toBe(true);
    expect(readArticleSelectionState(stubHandle, true).activeMarks).toEqual(["bold"]);
    expect(readArticleSelectionState(null, false).activeMarks).toEqual([]);
    expect(detectArticleTriggerFromHandle(stubHandle)?.kind).toBe("wikilink");
    expect(detectArticleTriggerFromHandle(null)).toBeNull();
    expect(calls).toEqual(["cmd:toggle_highlight:true:amber", "insert:[[Spec]]:wikilink"]);
  });
});

describe("mobile canvas bridge dispatch, theme application & page integration", () => {
  let harness: EditorHostDomHarness | null = null;
  let activeRoot: ReturnType<typeof createRoot> | null = null;
  let prevNodeFilter: typeof globalThis.NodeFilter | undefined;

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
  });

  test("applies surface, accent, paperMode, and fontScale to document root without setting mobileSkin", () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    const effective = applyMobileCanvasTheme({
      surface: "dark-dimmed",
      accent: "sage",
      paperMode: "sepia",
      readerFont: "serif",
      fontSize: "lg",
      typeset: "relaxed",
      motionProfile: "reduced-pulse",
      fontScale: 1.25,
    });

    expect(effective).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.surface).toBe("dark-dimmed");
    expect(document.documentElement.dataset.accent).toBe("sage");
    expect(document.documentElement.dataset.paper).toBe("sepia");
    expect(document.documentElement.dataset.mobileEditor).toBe("true");
    expect(document.documentElement.dataset.mobileFontSize).toBe("lg");
    expect(document.documentElement.dataset.typeset).toBe("relaxed");
    expect(document.documentElement.dataset.motion).toBe("reduced-pulse");
    expect(document.documentElement.dataset.readerFont).toBe("serif");
    expect(document.documentElement.dataset.readerMeasure).toBe("full");
    expect(document.documentElement.dataset.mobileSkin).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--inkade-mobile-font-scale")).toBe("1.25");

    const lightEffective = applyMobileCanvasTheme({
      surface: "light",
      accent: "indigo",
      paperMode: "default",
      readerFont: "sans",
      fontSize: "base",
      uiSkinId: "windows-98",
    } as Parameters<typeof applyMobileCanvasTheme>[0]);
    expect(lightEffective).toBe("light");
    expect(document.documentElement.classList.contains("dark")).toBe(false);
    expect(document.documentElement.dataset.mobileSkin).toBeUndefined();
  });

  test("rejects cross-origin/cross-source messages and restricts the native receive hook to trusted callers", () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    const received: MobileHostToCanvasMessage[] = [];
    const posted: MobileCanvasToHostMessage[] = [];
    const cleanup = registerMobileCanvasBridge(
      (msg) => received.push(msg),
      undefined,
      {
        sessionToken: "trusted_session",
        sink: {
          postMessage: (payload) => {
            const parsed = parseMobileCanvasMessage(payload);
            if (parsed) posted.push(parsed);
          },
        },
      },
    );
    const message = { kind: "set_mode", mode: "edit" } as const;

    window.dispatchEvent(
      new window.MessageEvent("message", { data: JSON.stringify(message), origin: "https://evil.example" }),
    );
    window.dispatchEvent(
      new window.MessageEvent("message", {
        data: JSON.stringify(message),
        origin: window.location.origin,
        source: {} as MessageEventSource,
      }),
    );
    expect(received).toEqual([]);

    window.dispatchEvent(
      new window.MessageEvent("message", {
        data: JSON.stringify(message),
        origin: window.location.origin,
        source: window,
      }),
    );
    expect(received).toEqual([]);

    window.dispatchEvent(
      new window.MessageEvent("message", {
        data: JSON.stringify({ __inkade_mobile_bridge_token: "trusted_session", message }),
        origin: window.location.origin,
        source: window,
      }),
    );
    expect(received).toEqual([message]);

    expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(message)).toBe(false);
    expect(
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(message, "trusted_session"),
    ).toBe(true);
    expect(received).toEqual([message, message]);

    cleanup();
  });

  test("receives host messages via window message, document message (Android), and __INKADE_MOBILE_CANVAS_RECEIVE__", () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    const received: MobileHostToCanvasMessage[] = [];
    const cleanup = registerMobileCanvasBridge((msg) => received.push(msg));

    const envelope = (message: unknown) =>
      JSON.stringify({ [MOBILE_BRIDGE_SESSION_TOKEN_FIELD]: TEST_BRIDGE_TOKEN, message });

    window.dispatchEvent(
      new window.MessageEvent("message", {
        data: envelope({ kind: "set_mode", mode: "edit" }),
        origin: window.location.origin,
        source: window,
      }),
    );
    document.dispatchEvent(
      new window.MessageEvent("message", {
        data: envelope({ kind: "scroll_to_heading", headingId: "intro" }),
        origin: window.location.origin,
        source: null,
      }),
    );
    expect(typeof window.__INKADE_MOBILE_CANVAS_RECEIVE__).toBe("function");
    expect(receiveCanvas({ kind: "flush_now", requestId: "req_1" })).toBe(true);
    expect(receiveCanvas({ kind: "unknown_noise" })).toBe(false);

    expect(received).toEqual([
      { kind: "set_mode", mode: "edit" },
      { kind: "scroll_to_heading", headingId: "intro" },
      { kind: "flush_now", requestId: "req_1" },
    ]);

    cleanup();
    expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__).toBeUndefined();
  });

  test("mounts in prewarm mode, applies init theme with locked inkade skin, guards unedited flush_now, executes commands, and saves edited markdown on flush_now", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    prevNodeFilter = globalThis.NodeFilter;
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posted.push(parsed);
      },
    };

    const root = createRoot(harness.container);
    activeRoot = root;

    await act(async () => {
      root.render(
        wrapWithInkadeI18n(React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID })),
      );
      await Promise.resolve();
    });

    expect(posted.some((m) => m.kind === "ready" && m.documentId === "__preload__")).toBe(true);
    expect(document.documentElement.dataset.mobileEditor).toBe("true");
    expect(harness.container.querySelector('[data-slot="mobile-editor-canvas"]')).not.toBeNull();
    expect(harness.container.querySelector(".inkade-shell-root")).toBeNull();

    await act(async () => {
      const accepted = receiveCanvas({
        kind: "init",
        documentId: "doc_mobile_42",
        title: "Field Notes",
        documentKind: "article",
        markdown: "## Overview\n\nRead [Inkade](https://inkade.dev) carefully.\n\n### Next Steps",
        version: 3,
        theme: {
          surface: "dark",
          accent: "terracotta",
          paperMode: "default",
          readerFont: "serif",
          fontSize: "base",
          fontScale: 1.15,
        },
        mode: "read",
        bindings: [],
        comments: [
          {
            id: "cmt_1",
            anchorKind: "text_quote",
            quote: "carefully",
            color: "amber",
            bodyMarkdown: "Important detail",
            status: "open",
          },
        ],
      });
      expect(accepted).toBe(true);
      await Promise.resolve();
    });

    expect(harness.container.querySelector('[data-skin="inkade"]')).not.toBeNull();
    expect(harness.container.querySelector('[data-skin="sketch"]')).toBeNull();
    expect(document.documentElement.dataset.mobileSkin).toBeUndefined();
    expect(document.documentElement.dataset.surface).toBe("dark");
    expect(document.documentElement.style.getPropertyValue("--inkade-mobile-font-scale")).toBe("1.15");
    expect(
      posted.some(
        (m) =>
          m.kind === "toc_updated" &&
          m.documentId === "doc_mobile_42" &&
          m.headings.length === 2 &&
          m.headings[0]?.id === "overview",
      ),
    ).toBe(true);

    const hlMark = harness.container.querySelector<HTMLElement>('mark[data-comment-id="cmt_1"]');
    expect(hlMark).not.toBeNull();
    expect(hlMark?.getAttribute("data-has-note")).toBe("true");
    act(() => {
      hlMark?.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(
      posted.some(
        (m) =>
          m.kind === "open_marginalia_sheet" &&
          m.documentId === "doc_mobile_42" &&
          m.commentId === "cmt_1",
      ),
    ).toBe(true);

    const externalAnchor = harness.container.querySelector<HTMLAnchorElement>('a[href="https://inkade.dev"]');
    expect(externalAnchor).not.toBeNull();
    act(() => {
      externalAnchor?.dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    });
    expect(posted.some((m) => m.kind === "open_external_url" && m.url === "https://inkade.dev")).toBe(
      true,
    );

    // Unedited flush_now MUST NOT emit spurious save_markdown
    const saveCountBefore = posted.filter((m) => m.kind === "save_markdown").length;
    await act(async () => {
      receiveCanvas({ kind: "flush_now", requestId: "unedited_check" });
      await Promise.resolve();
    });
    expect(posted.filter((m) => m.kind === "save_markdown").length).toBe(saveCountBefore);

    // Switch to Edit Mode, run exec_command + insert_at_trigger, then flush_now MUST emit save_markdown
    await act(async () => {
      receiveCanvas({ kind: "set_mode", mode: "edit" });
      await Promise.resolve();
    });
    const pmEl = harness.container.querySelector<HTMLElement>(".ProseMirror");
    expect(pmEl).not.toBeNull();

    await act(async () => {
      receiveCanvas({ kind: "exec_command", command: "bold" });
      receiveCanvas({
        kind: "insert_at_trigger",
        text: "Edited mobile sentence.",
      });
      await Promise.resolve();
    });

    await act(async () => {
      receiveCanvas({ kind: "flush_now", requestId: "edited_check" });
      await Promise.resolve();
    });

    const savedMessages = posted.filter((m) => m.kind === "save_markdown");
    expect(savedMessages.length).toBe(1);
    const saved = savedMessages[0];
    expect(saved?.kind === "save_markdown" && saved.documentId).toBe("doc_mobile_42");
    expect(saved?.kind === "save_markdown" && saved.expectedVersion).toBe(3);
    expect(saved?.kind === "save_markdown" && saved.markdown).toContain("Edited mobile sentence.");

    const scrolledTexts: string[] = [];
    const headings = harness.container.querySelectorAll<HTMLElement>("h2, h3");
    for (const h of headings) {
      h.scrollIntoView = () => {
        scrolledTexts.push(h.textContent?.trim() ?? "");
      };
    }
    expect(scrollToHeadingInContainer(harness.container, "next-steps")).toBe(true);
    expect(scrolledTexts).toEqual(["Next Steps"]);

    await act(async () => {
      const accepted = receiveCanvas({
        kind: "document_update",
        documentId: "doc_outline_99",
        title: "Daily Plan",
        documentKind: "outline",
        markdown: "- Ship Wave 2",
        version: 1,
        outlineNodes: [
          {
            id: "nod_ship_1",
            documentId: "doc_outline_99",
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown: "Ship Wave 2",
            checked: false,
            collapsed: false,
          },
        ],
      });
      expect(accepted).toBe(true);
      await Promise.resolve();
    });

    expect(harness.container.querySelector('[data-slot="mobile-outline-stage"]')).not.toBeNull();
    expect(harness.container.querySelector('[data-node-id="nod_ship_1"]')).not.toBeNull();

    // Outline mutation emits nodeId-preserving outline_batch (never save_markdown)
    const saveMarkdownCountBeforeOutline = posted.filter((m) => m.kind === "save_markdown").length;
    const outlineCheckbox = harness.container.querySelector<HTMLButtonElement>('[role="checkbox"]');
    expect(outlineCheckbox).not.toBeNull();
    await act(async () => {
      outlineCheckbox?.dispatchEvent(
        new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
      );
      await new Promise((resolve) => setTimeout(resolve, 420));
    });
    const outlineBatches = posted.filter((m) => m.kind === "outline_batch");
    expect(outlineBatches.length).toBeGreaterThanOrEqual(1);
    const firstBatch = outlineBatches[0];
    expect(firstBatch?.kind === "outline_batch" && firstBatch.documentId).toBe("doc_outline_99");
    expect(
      firstBatch?.kind === "outline_batch" &&
        firstBatch.operations.some(
          (op) => op.op === "update" && op.nodeId === "nod_ship_1" && op.checked === true,
        ),
    ).toBe(true);
    expect(posted.filter((m) => m.kind === "save_markdown").length).toBe(
      saveMarkdownCountBeforeOutline,
    );

    // Outline read -> edit transition updates ProseMirror contenteditable from false -> true
    // and keeps identical mobile outline gutter/guide/content padding geometry in both modes
    await act(async () => {
      receiveCanvas({ kind: "set_mode", mode: "read" });
      await Promise.resolve();
    });
    const outlinePm = harness.container.querySelector<HTMLElement>(
      '[data-slot="mobile-outline-stage"] .ProseMirror',
    );
    expect(outlinePm?.getAttribute("contenteditable")).toBe("false");
    const outlineItemRead = harness.container.querySelector<HTMLElement>('[data-node-id="nod_ship_1"]');
    const outlineGuideRead = outlineItemRead?.querySelector<HTMLElement>('[data-outline-guide="true"]');
    const outlineContentRead = outlineItemRead?.querySelector<HTMLElement>(".inkade-pm-content");
    const readPad = outlineContentRead?.style.paddingLeft;
    const readGuideLeft = outlineGuideRead?.style.left;
    expect(readGuideLeft).toBe("23px");
    expect(readPad).toBe("75px");

    await act(async () => {
      receiveCanvas({ kind: "set_mode", mode: "edit" });
      await Promise.resolve();
    });
    expect(outlinePm?.getAttribute("contenteditable")).toBe("true");
    const outlineItemEdit = harness.container.querySelector<HTMLElement>('[data-node-id="nod_ship_1"]');
    const outlineGuideEdit = outlineItemEdit?.querySelector<HTMLElement>('[data-outline-guide="true"]');
    const outlineContentEdit = outlineItemEdit?.querySelector<HTMLElement>(".inkade-pm-content");
    expect(outlineGuideEdit?.style.left).toBe(readGuideLeft);
    expect(outlineContentEdit?.style.paddingLeft).toBe(readPad);

    // Monotonic read-mode scrolling across 24px / 48px and back <= 16px emits scroll_direction crossings
    await act(async () => {
      receiveCanvas({ kind: "set_mode", mode: "read" });
      await Promise.resolve();
    });
    const scrollEventsBefore = posted.filter((m) => m.kind === "scroll_direction").length;
    Object.defineProperty(document.documentElement, "scrollHeight", {
      configurable: true,
      value: 2000,
    });
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 800 });
    const emitScrollAt = async (y: number): Promise<void> => {
      Object.defineProperty(window, "scrollY", { configurable: true, value: y });
      await act(async () => {
        window.dispatchEvent(new window.Event("scroll"));
        await new Promise((resolve) => setTimeout(resolve, 120));
      });
    };
    await emitScrollAt(14);
    await emitScrollAt(32);
    await emitScrollAt(64);
    await emitScrollAt(40);
    await emitScrollAt(10);
    const scrollDirections = posted
      .filter((m): m is Extract<MobileCanvasToHostMessage, { kind: "scroll_direction" }> => m.kind === "scroll_direction")
      .slice(scrollEventsBefore);
    expect(scrollDirections.some((m) => m.direction === "down" && m.scrollY > 24)).toBe(true);
    expect(scrollDirections.some((m) => m.direction === "down" && m.scrollY > 48)).toBe(true);
    expect(scrollDirections.some((m) => m.direction === "up" && m.scrollY <= 16)).toBe(true);

    await act(async () => {
      receiveCanvas({
        kind: "exec_command",
        command: "zoomIn",
        payload: { nodeId: "nod_ship_1" },
      });
      await Promise.resolve();
    });
    await act(async () => {
      receiveCanvas({
        kind: "exec_command",
        command: "zoomOut",
      });
      await Promise.resolve();
    });

    activeRoot = null;
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    expect(document.documentElement.dataset.mobileEditor).toBeUndefined();
    expect(document.documentElement.dataset.mobileFontSize).toBeUndefined();
    expect(document.documentElement.style.getPropertyValue("--inkade-mobile-font-scale")).toBe("");
  });

  test("renders zero duplicate outline undo/redo inside the host-owned canvas while keeping structural navigation", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    prevNodeFilter = globalThis.NodeFilter;
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posted.push(parsed);
      },
    };

    const root = createRoot(harness.container);
    activeRoot = root;

    await act(async () => {
      root.render(
        wrapWithInkadeI18n(React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID })),
      );
      await Promise.resolve();
    });

    await act(async () => {
      receiveCanvas({
        kind: "init",
        documentId: "doc_outline_host_chrome",
        title: "Host Chrome Outline",
        documentKind: "outline",
        markdown: "- Host owned history",
        version: 1,
        theme: DEFAULT_MOBILE_CANVAS_THEME,
        mode: "edit",
        bindings: [],
        comments: [],
        outlineNodes: [
          {
            id: "nod_host_chrome_1",
            documentId: "doc_outline_host_chrome",
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown: "Host owned history",
            checked: false,
            collapsed: false,
          },
        ],
      });
      await new Promise((resolve) => setTimeout(resolve, 120));
    });

    expect(harness.container.querySelector('[data-slot="mobile-outline-stage"]')).not.toBeNull();
    // The native `DocumentEditChrome` is the single command area: the embedded WebView toolbar
    // must not render a second undo/redo pair.
    expect(
      harness.container.querySelectorAll('button[aria-label="Undo"], button[aria-label="Redo"]')
        .length,
    ).toBe(0);
    // Structural navigation stays available inside the WebView.
    expect(harness.container.querySelector('button[aria-label="Indent"]')).not.toBeNull();
    expect(harness.container.querySelector('button[aria-label="Outdent"]')).not.toBeNull();

    const selectionStates = posted.filter((message) => message.kind === "selection_state");
    const lastSelection = selectionStates[selectionStates.length - 1];
    expect(lastSelection?.kind === "selection_state" && lastSelection.state.canUndo).toBe(false);
    expect(lastSelection?.kind === "selection_state" && lastSelection.state.canRedo).toBe(false);
  });

  test("steps exactly one outline history entry per native undo/redo command and realigns after a canvas reload", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    prevNodeFilter = globalThis.NodeFilter;
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posted.push(parsed);
      },
    };

    const root = createRoot(harness.container);
    activeRoot = root;

    const renderCanvas = async (): Promise<void> => {
      await act(async () => {
        root.render(
          wrapWithInkadeI18n(React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID })),
        );
        await Promise.resolve();
      });
    };
    const initOutline = async (): Promise<void> => {
      await act(async () => {
        receiveCanvas({
          kind: "init",
          documentId: "doc_outline_history",
          title: "History Outline",
          documentKind: "outline",
          markdown: "- History item",
          version: 1,
          theme: DEFAULT_MOBILE_CANVAS_THEME,
          mode: "edit",
          bindings: [],
          comments: [],
          outlineNodes: [
            {
              id: "nod_history_1",
              documentId: "doc_outline_history",
              parentNodeId: null,
              orderKey: "a0",
              contentMarkdown: "History item one",
              checked: false,
              collapsed: false,
            },
            {
              id: "nod_history_2",
              documentId: "doc_outline_history",
              parentNodeId: null,
              orderKey: "a1",
              contentMarkdown: "History item two",
              checked: false,
              collapsed: false,
            },
            {
              id: "nod_history_3",
              documentId: "doc_outline_history",
              parentNodeId: null,
              orderKey: "a2",
              contentMarkdown: "History item three",
              checked: false,
              collapsed: false,
            },
          ],
        });
        await new Promise((resolve) => setTimeout(resolve, 120));
      });
    };
    const checkedAttr = (nodeId: string): string | null =>
      harness?.container
        .querySelector(`[data-node-id="${nodeId}"]`)
        ?.getAttribute("data-checked") ?? null;
    // ProseMirror groups adjacent edits into one history event, so the two edits target
    // non-adjacent rows: each host command must consume exactly one event.
    const toggleCheckbox = async (nodeId: string): Promise<void> => {
      const checkbox = harness?.container.querySelector<HTMLButtonElement>(
        `[data-node-id="${nodeId}"] [role="checkbox"]`,
      );
      expect(checkbox).not.toBeNull();
      await act(async () => {
        checkbox?.dispatchEvent(
          new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }),
        );
        await new Promise((resolve) => setTimeout(resolve, 120));
      });
    };
    const lastSelectionState = () => {
      const states = posted.filter((message) => message.kind === "selection_state");
      const last = states[states.length - 1];
      return last?.kind === "selection_state" ? last.state : null;
    };
    const execHistoryCommand = async (command: "undo" | "redo"): Promise<void> => {
      await act(async () => {
        receiveCanvas({ kind: "exec_command", command });
        await new Promise((resolve) => setTimeout(resolve, 120));
      });
    };

    await renderCanvas();
    await initOutline();

    await toggleCheckbox("nod_history_1"); // history event 1
    await toggleCheckbox("nod_history_3"); // history event 2
    expect(checkedAttr("nod_history_1")).toBe("true");
    expect(checkedAttr("nod_history_3")).toBe("true");
    expect(lastSelectionState()?.canUndo).toBe(true);
    expect(lastSelectionState()?.canRedo).toBe(false);

    await execHistoryCommand("undo");
    // Exactly one event reverted: the first edit survives, the second is undone.
    expect(checkedAttr("nod_history_1")).toBe("true");
    expect(checkedAttr("nod_history_3")).toBe("false");
    expect(lastSelectionState()?.canRedo).toBe(true);

    await execHistoryCommand("redo");
    expect(checkedAttr("nod_history_3")).toBe("true");
    expect(lastSelectionState()?.canRedo).toBe(false);

    // A WebView reload rebuilds a fresh ProseMirror history: the host must be told it is empty
    // again so its single undo/redo pair starts disabled instead of stale-enabled.
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    activeRoot = null;
    const reloadedRoot = createRoot(harness.container);
    activeRoot = reloadedRoot;
    await act(async () => {
      reloadedRoot.render(
        wrapWithInkadeI18n(React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID })),
      );
      await Promise.resolve();
    });
    await initOutline();

    expect(
      harness.container.querySelectorAll('button[aria-label="Undo"], button[aria-label="Redo"]')
        .length,
    ).toBe(0);
    expect(lastSelectionState()?.canUndo).toBe(false);
    expect(lastSelectionState()?.canRedo).toBe(false);

    await execHistoryCommand("undo");
    expect(checkedAttr("nod_history_3")).toBe("false");
  });

  test("handles In-Note Find across Article Read, Article Edit (TipTap SearchReplace), and Outline modes, plus Bear Aa commands and InkadeViewBlock expand", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    prevNodeFilter = globalThis.NodeFilter;
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posted.push(parsed);
      },
    };

    const root = createRoot(harness.container);
    activeRoot = root;

    await act(async () => {
      root.render(
        wrapWithInkadeI18n(React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID })),
      );
      await Promise.resolve();
    });

    const sampleArticle = [
      "Alpha note mentions inkade once.",
      "",
      "Second paragraph mentions Inkade again.",
      "",
      "```inkade-view",
      "mode: table",
      "spaceId: spc_research",
      "query: status:done",
      "```",
    ].join("\n");

    await act(async () => {
      receiveCanvas({
        kind: "init",
        documentId: "doc_find_1",
        title: "Find Spec",
        documentKind: "article",
        markdown: sampleArticle,
        version: 1,
        theme: {
          surface: "dark",
          accent: "indigo",
          paperMode: "default",
          readerFont: "sans",
          fontSize: "base",
        },
        mode: "read",
        bindings: [],
        comments: [],
      });
      await Promise.resolve();
    });

    // InkadeViewBlock inside mobile canvas exposes ⤢ expand button posting open_library_view
    const expandBtn = harness.container.querySelector<HTMLButtonElement>(
      '[data-testid="inkade-view-expand-btn"]',
    );
    expect(expandBtn).not.toBeNull();
    act(() => {
      expandBtn?.click();
    });
    expect(
      posted.some(
        (m) =>
          m.kind === "open_library_view" &&
          m.spaceId === "spc_research" &&
          m.query === "status:done",
      ),
    ).toBe(true);

    // Article Read mode In-Note Find: set query, step next/prev, then close cleans DOM marks
    const readFindStart = posted.length;
    await act(async () => {
      receiveCanvas({ kind: "find_set_query", query: "inkade" });
      await Promise.resolve();
    });
    const readMarks = harness.container.querySelectorAll('mark[data-inkade-mobile-find="true"]');
    expect(readMarks.length).toBeGreaterThanOrEqual(2);
    expect(readMarks[0]?.classList.contains("inkade-search-match-active")).toBe(true);

    await act(async () => {
      receiveCanvas({ kind: "find_step", direction: "next" });
      receiveCanvas({ kind: "find_step", direction: "prev" });
      receiveCanvas({ kind: "find_close" });
      await Promise.resolve();
    });
    expect(harness.container.querySelectorAll('mark[data-inkade-mobile-find="true"]').length).toBe(0);
    const readFindMsgs = posted
      .slice(readFindStart)
      .filter((m): m is Extract<MobileCanvasToHostMessage, { kind: "find_matches" }> => m.kind === "find_matches");
    expect(readFindMsgs[0]?.current).toBe(1);
    expect(readFindMsgs[0]?.total).toBe(readMarks.length);
    expect(readFindMsgs[1]?.current).toBe(2);
    expect(readFindMsgs[2]?.current).toBe(1);
    expect(readFindMsgs[readFindMsgs.length - 1]).toEqual({ kind: "find_matches", current: 0, total: 0 });

    // Switch to Article Edit mode -> InkadeSearchReplaceExtension + Bear Aa commands
    await act(async () => {
      receiveCanvas({ kind: "set_mode", mode: "edit" });
      await Promise.resolve();
    });

    const editFindStart = posted.length;
    await act(async () => {
      receiveCanvas({ kind: "find_set_query", query: "inkade" });
      await Promise.resolve();
    });
    expect(harness.container.querySelectorAll(".inkade-search-match").length).toBe(2);
    await act(async () => {
      receiveCanvas({ kind: "find_step", direction: "next" });
      receiveCanvas({ kind: "find_close" });
      await Promise.resolve();
    });
    expect(harness.container.querySelectorAll(".inkade-search-match").length).toBe(0);
    const editFindMsgs = posted
      .slice(editFindStart)
      .filter((m): m is Extract<MobileCanvasToHostMessage, { kind: "find_matches" }> => m.kind === "find_matches");
    expect(editFindMsgs).toEqual([
      { kind: "find_matches", current: 1, total: 2 },
      { kind: "find_matches", current: 2, total: 2 },
      { kind: "find_matches", current: 0, total: 0 },
    ]);

    // Bear 4x6 Aa format matrix commands in Article Edit mode
    await act(async () => {
      receiveCanvas({
        kind: "exec_command",
        command: "insert_date",
        payload: { date: "2026-12-08" },
      });
      receiveCanvas({ kind: "exec_command", command: "insert_newline" });
      receiveCanvas({
        kind: "exec_command",
        command: "insert_callout",
        payload: { kind: "tip" },
      });
      receiveCanvas({ kind: "exec_command", command: "insert_divider" });
      receiveCanvas({
        kind: "exec_command",
        command: "insert_table",
        payload: { rows: 2, cols: 2 },
      });
      receiveCanvas({
        kind: "exec_command",
        command: "toggle_highlight",
        payload: { color: "emerald" },
      });
      receiveCanvas({
        kind: "exec_command",
        command: "edit_link",
        payload: { href: "https://inkade.dev", text: "Inkade Home" },
      });
      await Promise.resolve();
    });
    await act(async () => {
      receiveCanvas({ kind: "flush_now", requestId: "aa_cmds" });
      await Promise.resolve();
    });
    const lastSaved = [...posted].reverse().find((m) => m.kind === "save_markdown");
    expect(lastSaved?.kind === "save_markdown" && lastSaved.markdown).toContain("2026-12-08");
    expect(lastSaved?.kind === "save_markdown" && lastSaved.markdown).toContain("[!TIP]");
    expect(lastSaved?.kind === "save_markdown" && lastSaved.markdown).toContain("Inkade Home");

    // Outline mode In-Note Find: matches visible nodes, skips collapsed descendants, cleans on close
    await act(async () => {
      receiveCanvas({
        kind: "document_update",
        documentId: "doc_outline_find",
        title: "Outline Find",
        documentKind: "outline",
        markdown: "",
        version: 1,
        outlineNodes: [
          {
            id: "nod_f1",
            documentId: "doc_outline_find",
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown: "Target item one",
            checked: null,
            collapsed: true,
          },
          {
            id: "nod_f1_hidden",
            documentId: "doc_outline_find",
            parentNodeId: "nod_f1",
            orderKey: "a0",
            contentMarkdown: "Target hidden child",
            checked: null,
            collapsed: false,
          },
          {
            id: "nod_f2",
            documentId: "doc_outline_find",
            parentNodeId: null,
            orderKey: "a1",
            contentMarkdown: "Target item two",
            checked: null,
            collapsed: false,
          },
        ],
      });
      await Promise.resolve();
    });

    const outlineFindStart = posted.length;
    await act(async () => {
      receiveCanvas({ kind: "find_set_query", query: "target" });
      await Promise.resolve();
    });
    expect(harness.container.querySelectorAll('[data-mobile-find-match="true"]').length).toBe(2);
    expect(
      harness.container
        .querySelector('[data-node-id="nod_f1"]')
        ?.getAttribute("data-mobile-find-active"),
    ).toBe("true");

    await act(async () => {
      receiveCanvas({ kind: "find_step", direction: "next" });
      await Promise.resolve();
    });
    expect(
      harness.container
        .querySelector('[data-node-id="nod_f2"]')
        ?.getAttribute("data-mobile-find-active"),
    ).toBe("true");

    await act(async () => {
      receiveCanvas({ kind: "find_close" });
      await Promise.resolve();
    });
    expect(harness.container.querySelectorAll('[data-mobile-find-match="true"]').length).toBe(0);
    const outlineFindMsgs = posted
      .slice(outlineFindStart)
      .filter((m): m is Extract<MobileCanvasToHostMessage, { kind: "find_matches" }> => m.kind === "find_matches");
    expect(outlineFindMsgs).toEqual([
      { kind: "find_matches", current: 1, total: 2 },
      { kind: "find_matches", current: 2, total: 2 },
      { kind: "find_matches", current: 0, total: 0 },
    ]);

    activeRoot = null;
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  test("set_ime_suppressed and preserveBlur keep ProseMirror blurred with inputmode=none across Article & Outline commands and restore inputmode on unsuppress", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    prevNodeFilter = globalThis.NodeFilter;
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posted.push(parsed);
      },
    };

    const root = createRoot(harness.container);
    activeRoot = root;

    await act(async () => {
      root.render(
        wrapWithInkadeI18n(React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID })),
      );
      await Promise.resolve();
    });

    await act(async () => {
      receiveCanvas({
        kind: "init",
        documentId: "doc_ime_1",
        title: "IME Suppression Spec",
        documentKind: "article",
        markdown: "Hello Android Gboard world.",
        version: 1,
        theme: {
          surface: "dark",
          accent: "indigo",
          paperMode: "default",
          readerFont: "sans",
          fontSize: "base",
        },
        mode: "edit",
        bindings: [],
        comments: [],
      });
      await Promise.resolve();
    });

    const canvasRoot = harness.container.querySelector<HTMLElement>(
      '[data-slot="mobile-editor-canvas"]',
    );
    const articlePm = harness.container.querySelector<HTMLElement>(".ProseMirror");
    expect(canvasRoot).not.toBeNull();
    expect(articlePm).not.toBeNull();
    if (!articlePm) {
      throw new Error("Expected mounted article ProseMirror editor");
    }

    // Focus editor before opening Format Matrix
    await act(async () => {
      articlePm.focus();
      await Promise.resolve();
    });
    let blurCalls = 0;
    const origPmBlur = articlePm.blur.bind(articlePm);
    articlePm.blur = () => {
      blurCalls += 1;
      origPmBlur();
    };

    await act(async () => {
      const ok = receiveCanvas({
        kind: "set_ime_suppressed",
        suppressed: true,
      });
      expect(ok).toBe(true);
      await Promise.resolve();
    });

    expect(canvasRoot?.getAttribute("data-ime-suppressed")).toBe("true");
    expect(articlePm.getAttribute("inputmode")).toBe("none");
    expect(blurCalls).toBeGreaterThanOrEqual(1);

    // Instrument focus calls: NONE may fire while IME is suppressed or preserveBlur is true
    let focusCalls = 0;
    const origProtoFocus = Reflect.get(window.HTMLElement.prototype, "focus");
    const origPmFocus = articlePm.focus.bind(articlePm);
    articlePm.focus = () => {
      focusCalls += 1;
      origPmFocus();
    };
    window.HTMLElement.prototype.focus = function instrumentedFocus(
      this: HTMLElement,
      options?: FocusOptions,
    ): void {
      if (this === articlePm || articlePm.contains(this)) {
        focusCalls += 1;
      }
      origProtoFocus.call(this, options);
    };

    try {
      await act(async () => {
        receiveCanvas({
          kind: "exec_command",
          command: "bold",
          payload: { preserveBlur: true },
        });
        receiveCanvas({
          kind: "exec_command",
          command: "toggle_highlight",
          payload: { color: "amber", preserveBlur: true },
        });
        receiveCanvas({
          kind: "exec_command",
          command: "insert_date",
          payload: { date: "2026-12-08" },
        });
        receiveCanvas({
          kind: "exec_command",
          command: "backspace",
        });
        receiveCanvas({
          kind: "exec_command",
          command: "insert_newline",
        });
        await Promise.resolve();
      });
    } finally {
      window.HTMLElement.prototype.focus = origProtoFocus;
      articlePm.focus = origPmFocus;
    }

    expect(focusCalls).toBe(0);
    expect(articlePm?.getAttribute("inputmode")).toBe("none");

    await act(async () => {
      receiveCanvas({ kind: "flush_now", requestId: "ime_article" });
      await Promise.resolve();
    });
    const savedArticle = [...posted].reverse().find((m) => m.kind === "save_markdown");
    expect(savedArticle?.kind === "save_markdown" && savedArticle.markdown).toContain("2026-12-0");

    // Explicit exec_command("blur") blurs active element as well
    const externalInput = document.createElement("input");
    document.body.appendChild(externalInput);
    externalInput.focus();
    let externalBlurred = false;
    const origExtBlur = externalInput.blur.bind(externalInput);
    externalInput.blur = () => {
      externalBlurred = true;
      origExtBlur();
    };
    await act(async () => {
      receiveCanvas({ kind: "exec_command", command: "blur" });
      await Promise.resolve();
    });
    expect(externalBlurred).toBe(true);
    externalInput.remove();

    // Switching to an Outline document while IME is still suppressed propagates inputmode="none" to the new ProseMirror node
    await act(async () => {
      receiveCanvas({
        kind: "document_update",
        documentId: "doc_ime_outline",
        title: "IME Outline",
        documentKind: "outline",
        markdown: "",
        version: 1,
        outlineNodes: [
          {
            id: "nod_ime_1",
            documentId: "doc_ime_outline",
            parentNodeId: null,
            orderKey: "a0",
            contentMarkdown: "Bullet item",
            checked: null,
            collapsed: false,
          },
        ],
      });
      await Promise.resolve();
    });

    const outlinePm = harness.container.querySelector<HTMLElement>(
      '[data-slot="mobile-outline-stage"] .ProseMirror',
    );
    expect(outlinePm).not.toBeNull();
    expect(outlinePm?.getAttribute("inputmode")).toBe("none");

    let outlineFocusCalls = 0;
    const origOutlineFocus = outlinePm!.focus.bind(outlinePm!);
    outlinePm!.focus = () => {
      outlineFocusCalls += 1;
      origOutlineFocus();
    };
    await act(async () => {
      executeOutlineCommand({
        container: canvasRoot,
        command: "indent",
        payload: { preserveBlur: true },
        outlineNodes: [],
        focusRootId: null,
        onZoomToNode: () => {},
      });
      executeOutlineCommand({
        container: canvasRoot,
        command: "insert_newline",
        preserveBlur: true,
        outlineNodes: [],
        focusRootId: null,
        onZoomToNode: () => {},
      });
      await Promise.resolve();
    });
    expect(outlineFocusCalls).toBe(0);

    // Unsuppressing restores inputmode and clears data-ime-suppressed
    await act(async () => {
      const ok = receiveCanvas({
        kind: "set_ime_suppressed",
        suppressed: false,
      });
      expect(ok).toBe(true);
      await Promise.resolve();
    });
    expect(canvasRoot?.getAttribute("data-ime-suppressed")).toBeNull();
    expect(outlinePm?.getAttribute("inputmode")).toBeNull();

    activeRoot = null;
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
  });

  test("offline article roundtrip preserves inkade-task embeds, exposes version conflicts, survives suspend/reload, and rejects stale mounts", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    prevNodeFilter = globalThis.NodeFilter;
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posted.push(parsed);
      },
    };

    const articleMarkdown = [
      "## Offline Article",
      "",
      "```inkade-task",
      "id: tsk_offline_1",
      "title: Preserve offline task reference",
      "display: compact",
      "```",
      "",
      "Editable body.",
    ].join("\n");

    const mountCanvas = async (): Promise<ReturnType<typeof createRoot>> => {
      const root = createRoot(harness!.container);
      activeRoot = root;
      await act(async () => {
        root.render(
          wrapWithInkadeI18n(React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID })),
        );
        await Promise.resolve();
      });
      return root;
    };

    const root = await mountCanvas();
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "init",
          documentId: "doc_offline_article",
          title: "Offline Article",
          documentKind: "article",
          markdown: articleMarkdown,
          version: 4,
          theme: DEFAULT_MOBILE_CANVAS_THEME,
          mode: "read",
          bindings: [],
          comments: [],
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    const readTaskCard = harness.container.querySelector('[data-task-id="tsk_offline_1"]');
    expect(readTaskCard?.textContent).toContain("Preserve offline task reference");

    await act(async () => {
      expect(receiveCanvas({ kind: "set_mode", mode: "edit" })).toBe(true);
      await Promise.resolve();
    });
    const editStage = (): HTMLElement | null =>
      harness?.container.querySelector<HTMLElement>('[data-slot="mobile-article-edit-stage"] .ProseMirror') ?? null;
    const pm = editStage();
    expect(pm).not.toBeNull();
    await act(async () => {
      pm?.click();
      expect(
        receiveCanvas({
          kind: "exec_command",
          command: "insert_date",
          payload: { date: "2026-12-20" },
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    expect(posted.some((m) => m.kind === "dirty_state" && m.dirty)).toBe(true);

    // Suspend/background: pagehide flushes the dirty article without losing the task embed fence.
    await act(async () => {
      window.dispatchEvent(new window.Event("pagehide"));
      await Promise.resolve();
    });
    const savesAfterSuspend = posted.filter(
      (m): m is Extract<MobileCanvasToHostMessage, { kind: "save_markdown" }> =>
        m.kind === "save_markdown",
    );
    expect(savesAfterSuspend).toHaveLength(1);
    const saved = savesAfterSuspend[0];
    expect(saved?.documentId).toBe("doc_offline_article");
    expect(saved?.expectedVersion).toBe(4);
    const savedMarkdown = saved?.markdown ?? "";
    expect(savedMarkdown).toContain("```inkade-task");
    expect(savedMarkdown).toContain("id: tsk_offline_1");
    expect(savedMarkdown).toContain("title: Preserve offline task reference");
    expect(savedMarkdown).toContain("2026-12-20");
    expect(savedMarkdown.match(/tsk_offline_1/g)).toHaveLength(1);

    // Reconnect acknowledgement advances the clean base version to 5.
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "document_update",
          documentId: "doc_offline_article",
          title: "Offline Article",
          documentKind: "article",
          markdown: savedMarkdown,
          version: 5,
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    const reopenedPm = editStage();
    expect(reopenedPm).not.toBeNull();
    await act(async () => {
      reopenedPm?.click();
      expect(
        receiveCanvas({
          kind: "exec_command",
          command: "insert_date",
          payload: { date: "2026-12-21" },
        }),
      ).toBe(true);
      await Promise.resolve();
    });

    // A newer server copy arrives while local edits are unsaved: the local buffer must survive and
    // the next save must carry the old expectedVersion (5 vs server 6) so the host exposes conflict.
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "document_update",
          documentId: "doc_offline_article",
          title: "Offline Article",
          documentKind: "article",
          markdown: "## Server concurrent edit\n\nServer body.",
          version: 6,
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    expect(editStage()?.textContent ?? "").toContain("2026-12-21");
    expect(editStage()?.textContent ?? "").not.toContain("Server concurrent edit");

    const savesBeforeConflictFlush = posted.filter((m) => m.kind === "save_markdown").length;
    await act(async () => {
      expect(receiveCanvas({ kind: "flush_now", requestId: "offline_conflict_flush" })).toBe(true);
      await Promise.resolve();
    });
    const conflictSaves = posted.filter(
      (m): m is Extract<MobileCanvasToHostMessage, { kind: "save_markdown" }> =>
        m.kind === "save_markdown",
    );
    expect(conflictSaves).toHaveLength(savesBeforeConflictFlush + 1);
    const conflictSave = conflictSaves.at(-1);
    expect(conflictSave?.expectedVersion).toBe(5);
    expect(conflictSave?.markdown).toContain("2026-12-21");
    expect(conflictSave?.markdown).toContain("tsk_offline_1");
    expect(
      posted.some(
        (m) => m.kind === "flush_ack" && m.requestId === "offline_conflict_flush" && m.ok === true,
      ),
    ).toBe(true);

    // Reload: the old mount becomes stale (ignores late host messages/acks) while the new mount
    // recovers the same task reference and draft content from the host-persisted payload.
    const staleReceive = window.__INKADE_MOBILE_CANVAS_RECEIVE__;
    activeRoot = null;
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__).toBeUndefined();
    expect(staleReceive?.({ kind: "flush_now", requestId: "stale_mount_flush" }, TEST_BRIDGE_TOKEN)).toBe(false);
    expect(
      posted.some((m) => m.kind === "flush_ack" && m.requestId === "stale_mount_flush"),
    ).toBe(false);

    const readyBeforeReload = posted.filter((m) => m.kind === "ready").length;
    const reloadedRoot = await mountCanvas();
    expect(posted.filter((m) => m.kind === "ready").length).toBe(readyBeforeReload + 1);
    expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__).not.toBe(staleReceive);
    expect(staleReceive?.({ kind: "set_mode", mode: "edit" }, TEST_BRIDGE_TOKEN)).toBe(false);
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "init",
          documentId: "doc_offline_article",
          title: "Offline Article",
          documentKind: "article",
          markdown: conflictSave?.markdown ?? savedMarkdown,
          version: 7,
          theme: DEFAULT_MOBILE_CANVAS_THEME,
          mode: "read",
          bindings: [],
          comments: [],
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    expect(harness.container.querySelectorAll('[data-task-id="tsk_offline_1"]')).toHaveLength(1);
    expect(harness.container.querySelector('[data-task-id="tsk_offline_1"]')?.textContent).toContain(
      "Preserve offline task reference",
    );
    expect(harness.container.textContent ?? "").toContain("2026-12-21");

    activeRoot = null;
    await act(async () => {
      reloadedRoot.unmount();
      await Promise.resolve();
    });
  });

  test("offline outline roundtrip preserves stable nodeId + ADE source binding and ignores stale mounts", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    prevNodeFilter = globalThis.NodeFilter;
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posted.push(parsed);
      },
    };
    const bindings = [
      {
        id: "bnd_offline_ade",
        title: "Offline ADE Thread",
        adeKind: "claude-code",
        status: "running",
        deepLink: "https://example.com/ade/offline",
        lastSummary: "Queued while offline",
      },
    ];
    const outlineNodes = [
      {
        id: "nod_offline_root",
        documentId: "doc_offline_outline",
        parentNodeId: null,
        orderKey: "a0",
        contentMarkdown: "Ship offline outline",
        checked: false,
        collapsed: false,
        sourceBindingId: "bnd_offline_ade",
      },
      {
        id: "nod_offline_child",
        documentId: "doc_offline_outline",
        parentNodeId: "nod_offline_root",
        orderKey: "a0",
        contentMarkdown: "Verify ADE binding",
        checked: false,
        collapsed: false,
        sourceBindingId: null,
      },
    ];
    const mountCanvas = async (): Promise<ReturnType<typeof createRoot>> => {
      const root = createRoot(harness!.container);
      activeRoot = root;
      await act(async () => {
        root.render(
          wrapWithInkadeI18n(React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID })),
        );
        await Promise.resolve();
      });
      return root;
    };
    const root = await mountCanvas();
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "init",
          documentId: "doc_offline_outline",
          title: "Offline Outline",
          documentKind: "outline",
          markdown: "- Ship offline outline\n  - Verify ADE binding",
          version: 2,
          theme: DEFAULT_MOBILE_CANVAS_THEME,
          mode: "edit",
          bindings,
          comments: [],
          outlineNodes,
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    const rootNode = harness.container.querySelector<HTMLElement>(
      '[data-node-id="nod_offline_root"]',
    );
    expect(rootNode?.getAttribute("data-source-binding-id")).toBe("bnd_offline_ade");
    expect(harness.container.querySelector('[data-node-id="nod_offline_child"]')).not.toBeNull();

    const checkbox = rootNode?.querySelector<HTMLButtonElement>('[role="checkbox"]') ?? null;
    expect(checkbox).not.toBeNull();
    await act(async () => {
      checkbox?.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      await new Promise((resolve) => setTimeout(resolve, 420));
    });
    const outlineBatches = posted.filter(
      (m): m is Extract<MobileCanvasToHostMessage, { kind: "outline_batch" }> =>
        m.kind === "outline_batch",
    );
    expect(outlineBatches.length).toBeGreaterThanOrEqual(1);
    expect(
      outlineBatches.some((batch) =>
        batch.operations.some(
          (op) => op.op === "update" && op.nodeId === "nod_offline_root" && op.checked === true,
        ),
      ),
    ).toBe(true);
    expect(posted.some((m) => m.kind === "save_markdown")).toBe(false);

    const updatedNodes = outlineNodes.map((node) =>
      node.id === "nod_offline_root" ? { ...node, checked: true } : node,
    );
    const staleReceive = window.__INKADE_MOBILE_CANVAS_RECEIVE__;
    activeRoot = null;
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    expect(
      staleReceive?.({ kind: "flush_now", requestId: "stale_outline_flush" }, TEST_BRIDGE_TOKEN),
    ).toBe(false);
    expect(
      posted.some((m) => m.kind === "flush_ack" && m.requestId === "stale_outline_flush"),
    ).toBe(false);

    const reloadedRoot = await mountCanvas();
    expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__).not.toBe(staleReceive);
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "init",
          documentId: "doc_offline_outline",
          title: "Offline Outline",
          documentKind: "outline",
          markdown: "- Ship offline outline\n  - Verify ADE binding",
          version: 3,
          theme: DEFAULT_MOBILE_CANVAS_THEME,
          mode: "edit",
          bindings,
          comments: [],
          outlineNodes: updatedNodes,
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    const recoveredRoot = harness.container.querySelector<HTMLElement>(
      '[data-node-id="nod_offline_root"]',
    );
    expect(recoveredRoot).not.toBeNull();
    expect(recoveredRoot?.getAttribute("data-source-binding-id")).toBe("bnd_offline_ade");
    expect(recoveredRoot?.getAttribute("data-checked")).toBe("true");
    expect(
      harness.container.querySelector('[data-node-id="nod_offline_child"]')?.textContent,
    ).toContain("Verify ADE binding");

    activeRoot = null;
    await act(async () => {
      reloadedRoot.unmount();
      await Promise.resolve();
    });
  });

  test("set_keyboard_inset syncs the CSS variable, calibrates caret on inset/selectionchange/focusin, resets on read mode/unmount, and rejects unauthenticated or untrusted messages without DOM mutation", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    prevNodeFilter = globalThis.NodeFilter;
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;
    Object.defineProperty(window, "innerHeight", { configurable: true, value: 400 });
    const scrolls: Array<{ readonly x: number; readonly y: number }> = [];
    Object.defineProperty(window, "scrollBy", {
      configurable: true,
      value: (x: number, y: number) => {
        scrolls.push({ x, y });
      },
    });
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posted.push(parsed);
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
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "init",
          documentId: "doc_inset",
          title: "Inset Calibration",
          documentKind: "article",
          markdown: "Keyboard caret calibration body text.",
          version: 1,
          theme: DEFAULT_MOBILE_CANVAS_THEME,
          mode: "edit",
          bindings: [],
          comments: [],
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    expect(
      document.documentElement.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR),
    ).toBe("0px");

    const sentinel = document.createElement("p");
    sentinel.textContent = "caret sentinel text";
    document.body.appendChild(sentinel);
    const textNode = sentinel.firstChild as Text;
    const range = document.createRange();
    range.setStart(textNode, 0);
    range.setEnd(textNode, 6);
    range.getBoundingClientRect = () => ({
      x: 0,
      y: 300,
      top: 300,
      left: 0,
      width: 40,
      height: 20,
      right: 40,
      bottom: 320,
      toJSON: () => ({}),
    });
    const selection = window.getSelection();
    if (!selection) throw new Error("Expected a DOM Selection");
    selection.removeAllRanges();
    selection.addRange(range);

    await act(async () => {
      expect(receiveCanvas({ kind: "set_keyboard_inset", insetPx: 300 })).toBe(true);
      await Promise.resolve();
    });
    expect(
      document.documentElement.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR),
    ).toBe("300px");
    expect(scrolls.at(-1)).toEqual({ x: 0, y: 248 });

    await act(async () => {
      document.dispatchEvent(new Event("selectionchange"));
      sentinel.dispatchEvent(new window.FocusEvent("focusin", { bubbles: true }));
      await Promise.resolve();
    });
    expect(scrolls.filter((scroll) => scroll.y === 248).length).toBeGreaterThanOrEqual(3);

    const receiveHook = window.__INKADE_MOBILE_CANVAS_RECEIVE__;
    expect(receiveHook?.({ kind: "set_keyboard_inset", insetPx: 999 })).toBe(false);
    expect(
      receiveHook?.({ kind: "set_keyboard_inset", insetPx: 999 }, "wrong_token"),
    ).toBe(false);
    expect(receiveHook?.({ kind: "clear_selection" })).toBe(false);
    expect(receiveHook?.({ kind: "clear_selection" }, "wrong_token")).toBe(false);
    window.dispatchEvent(
      new window.MessageEvent("message", {
        data: JSON.stringify({
          [MOBILE_BRIDGE_SESSION_TOKEN_FIELD]: TEST_BRIDGE_TOKEN,
          message: { kind: "set_keyboard_inset", insetPx: 999 },
        }),
        origin: "https://evil.example",
        source: window,
      }),
    );
    window.dispatchEvent(
      new window.MessageEvent("message", {
        data: JSON.stringify({
          [MOBILE_BRIDGE_SESSION_TOKEN_FIELD]: TEST_BRIDGE_TOKEN,
          message: { kind: "clear_selection" },
        }),
        origin: "https://evil.example",
        source: window,
      }),
    );
    expect(receiveCanvas({ kind: "set_keyboard_inset", insetPx: 1201 })).toBe(false);
    expect(
      document.documentElement.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR),
    ).toBe("300px");
    expect(window.getSelection()?.rangeCount ?? 0).toBe(1);
    expect(scrolls.every((scroll) => scroll.y === 248)).toBe(true);

    await act(async () => {
      expect(receiveCanvas({ kind: "clear_selection" })).toBe(true);
      await Promise.resolve();
    });
    expect(window.getSelection()?.rangeCount ?? 0).toBe(0);

    selection.addRange(range);
    await act(async () => {
      expect(receiveCanvas({ kind: "set_keyboard_inset", insetPx: 320 })).toBe(true);
      await Promise.resolve();
    });
    expect(
      document.documentElement.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR),
    ).toBe("320px");
    expect(scrolls.at(-1)).toEqual({ x: 0, y: 268 });

    await act(async () => {
      expect(receiveCanvas({ kind: "set_mode", mode: "read" })).toBe(true);
      await Promise.resolve();
    });
    expect(
      document.documentElement.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR),
    ).toBe("0px");
    await act(async () => {
      expect(receiveCanvas({ kind: "set_keyboard_inset", insetPx: 240 })).toBe(true);
      await Promise.resolve();
    });
    expect(
      document.documentElement.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR),
    ).toBe("0px");

    activeRoot = null;
    await act(async () => {
      root.unmount();
      await Promise.resolve();
    });
    expect(
      document.documentElement.style.getPropertyValue(MOBILE_KEYBOARD_INSET_CSS_VAR),
    ).toBe("");
  });

  test("smart tap-to-edit emits request_edit_mode for article and outline read bodies while excluding clips, links, drags, long presses, and non-collapsed selections", async () => {
    harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    prevNodeFilter = globalThis.NodeFilter;
    globalThis.NodeFilter = window.NodeFilter;
    window.scrollTo = () => undefined;
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posted.push(parsed);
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
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "init",
          documentId: "doc_tap_article",
          title: "Tap Article",
          documentKind: "article",
          markdown: "Tap body text and [Inkade link](https://inkade.dev) here.",
          version: 1,
          theme: DEFAULT_MOBILE_CANVAS_THEME,
          mode: "read",
          bindings: [],
          comments: [],
        }),
      ).toBe(true);
      await Promise.resolve();
    });

    const requestDocs = (): string[] =>
      posted
        .filter((message) => message.kind === "request_edit_mode")
        .map((message) =>
          message.kind === "request_edit_mode" ? message.documentId : "",
        );
    const dispatchPointer = (
      target: EventTarget,
      type: string,
      x = 10,
      y = 10,
    ): void => {
      target.dispatchEvent(
        new window.MouseEvent(type, {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
        }),
      );
    };

    const articleProse = harness.container.querySelector<HTMLElement>(".inkade-prose");
    const articleParagraph = articleProse?.querySelector<HTMLElement>("p");
    expect(articleParagraph).not.toBeNull();
    if (!articleParagraph) throw new Error("Expected article paragraph");
    await act(async () => {
      dispatchPointer(articleParagraph, "pointerdown", 10, 10);
      dispatchPointer(articleParagraph, "pointerup", 14, 12);
      await Promise.resolve();
    });
    expect(requestDocs()).toEqual(["doc_tap_article"]);

    await act(async () => {
      dispatchPointer(articleParagraph, "pointerdown", 10, 10);
      dispatchPointer(articleParagraph, "pointerup", 26, 10);
      await Promise.resolve();
    });
    const realNow = Date.now;
    let fakeNow = 1_000;
    try {
      Date.now = () => fakeNow;
      await act(async () => {
        dispatchPointer(articleParagraph, "pointerdown", 10, 10);
        fakeNow = 1_350;
        dispatchPointer(articleParagraph, "pointerup", 10, 10);
        await Promise.resolve();
      });
    } finally {
      Date.now = realNow;
    }

    const link = articleProse?.querySelector<HTMLAnchorElement>(
      'a[href="https://inkade.dev"]',
    );
    expect(link).not.toBeNull();
    if (link) {
      await act(async () => {
        dispatchPointer(link, "pointerdown", 10, 10);
        dispatchPointer(link, "pointerup", 10, 10);
        await Promise.resolve();
      });
    }

    const selection = window.getSelection();
    if (!selection) throw new Error("Expected a DOM Selection");
    const selectedRange = document.createRange();
    selectedRange.selectNodeContents(articleParagraph);
    selection.removeAllRanges();
    selection.addRange(selectedRange);
    await act(async () => {
      dispatchPointer(articleParagraph, "pointerdown", 10, 10);
      dispatchPointer(articleParagraph, "pointerup", 10, 10);
      await Promise.resolve();
    });
    selection.removeAllRanges();
    expect(requestDocs()).toEqual(["doc_tap_article"]);

    await act(async () => {
      expect(
        receiveCanvas({
          kind: "document_update",
          documentId: "doc_tap_clip",
          title: "Clip",
          documentKind: "clip",
          markdown: "Clip body text",
          version: 1,
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    const clipParagraph = harness.container.querySelector<HTMLElement>(
      ".inkade-prose p",
    );
    expect(clipParagraph).not.toBeNull();
    if (clipParagraph) {
      await act(async () => {
        dispatchPointer(clipParagraph, "pointerdown", 10, 10);
        dispatchPointer(clipParagraph, "pointerup", 10, 10);
        await Promise.resolve();
      });
    }
    expect(requestDocs()).toEqual(["doc_tap_article"]);

    await act(async () => {
      expect(
        receiveCanvas({
          kind: "document_update",
          documentId: "doc_tap_outline",
          title: "Tap Outline",
          documentKind: "outline",
          markdown: "",
          version: 1,
          outlineNodes: [
            {
              id: "nod_tap_1",
              documentId: "doc_tap_outline",
              parentNodeId: null,
              orderKey: "a0",
              contentMarkdown: "Outline body tap",
              checked: false,
              collapsed: false,
            },
          ],
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    const outlineStage = harness.container.querySelector<HTMLElement>(
      '[data-slot="mobile-outline-stage"]',
    );
    expect(outlineStage).not.toBeNull();
    if (outlineStage) {
      await act(async () => {
        dispatchPointer(outlineStage, "pointerdown", 10, 10);
        dispatchPointer(outlineStage, "pointerup", 12, 11);
        await Promise.resolve();
      });
    }
    expect(requestDocs()).toEqual(["doc_tap_article", "doc_tap_outline"]);
  });
});

function createFakeBridgeWindow(options: {
  readonly origin: string;
  readonly protocol: string;
  readonly search?: string;
  readonly nativeHost?: boolean;
}): Window {
  // Build the fake window from one realm. Other suites in the same process install their own JSDOM
  // (which patches `Event` but not `EventTarget`), so mixing the two globals produces an event that
  // `dispatchEvent` rejects as "not an instance of Event".
  const realm = typeof window !== "undefined" ? window : null;
  const TargetCtor = realm?.EventTarget ?? EventTarget;
  const EventCtor = realm?.Event ?? Event;
  const win = new TargetCtor() as unknown as Window;
  Object.defineProperty(win, "__inkadeFakeEventCtor", {
    configurable: true,
    value: EventCtor,
  });
  Object.defineProperty(win, "location", {
    configurable: true,
    value: {
      origin: options.origin,
      protocol: options.protocol,
      search: options.search ?? "",
    },
  });
  if (options.nativeHost) {
    Object.defineProperty(win, "ReactNativeWebView", {
      configurable: true,
      value: { postMessage: () => undefined },
    });
  }
  return win;
}

function dispatchBridgeMessage(
  win: Window,
  data: unknown,
  origin: string,
  source: unknown,
  sessionToken: string | null = TEST_BRIDGE_TOKEN,
): void {
  const EventCtor =
    (win as unknown as { readonly __inkadeFakeEventCtor?: typeof Event }).__inkadeFakeEventCtor ??
    Event;
  const event = new EventCtor("message");
  const envelope =
    sessionToken === null
      ? data
      : { [MOBILE_BRIDGE_SESSION_TOKEN_FIELD]: sessionToken, message: data };
  Object.defineProperties(event, {
    data: { value: JSON.stringify(envelope) },
    origin: { value: origin },
    source: { value: source },
  });
  win.dispatchEvent(event);
}

describe("bridge-contract preload, IME and session-token helpers", () => {
  test("isPreloadDocId and createInitialCanvasDocumentState normalize every preload sentinel to the placeholder", () => {
    expect(isPreloadDocId(undefined)).toBe(true);
    expect(isPreloadDocId(MOBILE_PRELOAD_DOC_ID)).toBe(true);
    expect(isPreloadDocId("preload")).toBe(true);
    expect(isPreloadDocId("doc_01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(false);

    const preloadState = createInitialCanvasDocumentState("preload");
    expect(preloadState.documentId).toBe(MOBILE_PRELOAD_DOC_ID);
    expect(preloadState.hasReceivedDocument).toBe(false);
    expect(createInitialCanvasDocumentState("doc_real_1").documentId).toBe("doc_real_1");
  });

  test("syncProseMirrorImeSuppression toggles inputmode on every ProseMirror node and ignores a missing container", () => {
    const harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    try {
      const container = document.createElement("div");
      container.innerHTML =
        '<div class="ProseMirror"></div><div class="wrap"><div class="ProseMirror"></div></div>';
      const pmNodes = Array.from(container.querySelectorAll<HTMLElement>(".ProseMirror"));
      expect(pmNodes).toHaveLength(2);

      expect(() => syncProseMirrorImeSuppression(null, true)).not.toThrow();
      syncProseMirrorImeSuppression(container, true);
      expect(container.dataset.imeSuppressed).toBe("true");
      for (const pm of pmNodes) {
        expect(pm.getAttribute("inputmode")).toBe("none");
      }

      syncProseMirrorImeSuppression(container, false);
      expect(container.dataset.imeSuppressed).toBeUndefined();
      for (const pm of pmNodes) {
        expect(pm.getAttribute("inputmode")).toBeNull();
      }
    } finally {
      harness.cleanup();
    }
  });

  test("resolveMobileBridgeSessionToken trims the Bridge v2 token and treats absent search as no token", () => {
    expect(resolveMobileBridgeSessionToken(undefined)).toBeNull();
    expect(resolveMobileBridgeSessionToken("")).toBeNull();
    expect(resolveMobileBridgeSessionToken("?other=1")).toBeNull();
    expect(resolveMobileBridgeSessionToken(`?${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=%20tok_bridge%20`)).toBe(
      "tok_bridge",
    );
  });
});

describe("mobile canvas bridge flush acknowledgements and trust gate edge cases", () => {
  test("flush_now never emits a flush_ack without a requestId, and failures with a requestId ack ok:false", () => {
    const posted: string[] = [];
    const sink = { postMessage: (payload: string) => posted.push(payload) };
    const win = createFakeBridgeWindow({
      origin: "https://app.inkade.test",
      protocol: "https:",
      search: `?${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=${TEST_BRIDGE_TOKEN}`,
    });
    const cleanup = registerMobileCanvasBridge(
      (message) => {
        if (message.kind === "flush_now") {
          throw new Error("flush exploded");
        }
      },
      { win, doc: null },
      { sink },
    );
    const receive = win.__INKADE_MOBILE_CANVAS_RECEIVE__;
    expect(typeof receive).toBe("function");

    expect(receive?.({ kind: "set_mode", mode: "edit" }, TEST_BRIDGE_TOKEN)).toBe(true);
    // No requestId: failure must return false without fabricating an ack payload
    expect(receive?.({ kind: "flush_now" }, TEST_BRIDGE_TOKEN)).toBe(false);
    expect(posted).toHaveLength(0);

    expect(receive?.({ kind: "flush_now", requestId: "req_fail" }, TEST_BRIDGE_TOKEN)).toBe(false);
    expect(posted).toHaveLength(1);
    expect(JSON.parse(posted[0]!)).toMatchObject({
      kind: "flush_ack",
      requestId: "req_fail",
      ok: false,
      error: "flush exploded",
    });

    cleanup();

    const okWin = createFakeBridgeWindow({
      origin: "https://app.inkade.test",
      protocol: "https:",
      search: `?${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=${TEST_BRIDGE_TOKEN}`,
    });
    const cleanupOk = registerMobileCanvasBridge(() => undefined, { win: okWin, doc: null }, { sink });
    posted.length = 0;
    expect(okWin.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "flush_now" }, TEST_BRIDGE_TOKEN)).toBe(true);
    expect(posted).toHaveLength(0);
    expect(
      okWin.__INKADE_MOBILE_CANVAS_RECEIVE__?.(
        { kind: "flush_now", requestId: "req_ok" },
        TEST_BRIDGE_TOKEN,
      ),
    ).toBe(true);
    expect(posted).toHaveLength(1);
    expect(JSON.parse(posted[0]!)).toMatchObject({
      kind: "flush_ack",
      requestId: "req_ok",
      ok: true,
    });
    cleanupOk();
  });

  test("same-origin gating rejects cross-origin or foreign-source events even with a valid payload", () => {
    const win = createFakeBridgeWindow({
      origin: "https://app.inkade.test",
      protocol: "https:",
      search: `?${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=${TEST_BRIDGE_TOKEN}`,
    });
    const received: MobileHostToCanvasMessage[] = [];
    const cleanup = registerMobileCanvasBridge((message) => received.push(message), {
      win,
      doc: null,
    });
    const message = { kind: "set_mode", mode: "edit" } as const;

    dispatchBridgeMessage(win, message, "https://evil.example", win);
    expect(received).toEqual([]);
    dispatchBridgeMessage(win, message, "https://app.inkade.test", {});
    expect(received).toEqual([]);

    dispatchBridgeMessage(win, message, "https://app.inkade.test", null);
    expect(received).toEqual([message]);
    dispatchBridgeMessage(win, message, "https://app.inkade.test", win);
    expect(received).toEqual([message, message]);
    cleanup();
  });

  test("offline shells accept opaque-origin events only with a native host at file:/inkade-app: protocols", () => {
    const message = { kind: "set_mode", mode: "edit" } as const;

    const bridgeSearch = `?${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=${TEST_BRIDGE_TOKEN}`;
    const appShell = createFakeBridgeWindow({
      origin: "inkade-app://localhost",
      protocol: "inkade-app:",
      search: bridgeSearch,
      nativeHost: true,
    });
    const appReceived: MobileHostToCanvasMessage[] = [];
    const cleanupApp = registerMobileCanvasBridge((msg) => appReceived.push(msg), {
      win: appShell,
      doc: null,
    });
    dispatchBridgeMessage(appShell, message, "null", appShell);
    expect(appReceived).toEqual([message]);
    dispatchBridgeMessage(appShell, message, "null", null);
    expect(appReceived).toEqual([message, message]);
    dispatchBridgeMessage(appShell, message, "https://evil.example", appShell);
    expect(appReceived).toEqual([message, message]);
    dispatchBridgeMessage(appShell, message, "null", {});
    expect(appReceived).toEqual([message, message]);
    cleanupApp();

    const fileShell = createFakeBridgeWindow({
      origin: "file:///bundle",
      protocol: "file:",
      search: bridgeSearch,
      nativeHost: true,
    });
    const fileReceived: MobileHostToCanvasMessage[] = [];
    const cleanupFile = registerMobileCanvasBridge((msg) => fileReceived.push(msg), {
      win: fileShell,
      doc: null,
    });
    dispatchBridgeMessage(fileShell, message, "null", fileShell);
    expect(fileReceived).toEqual([message]);
    cleanupFile();

    const noNativeShell = createFakeBridgeWindow({
      origin: "inkade-app://localhost",
      protocol: "inkade-app:",
      search: bridgeSearch,
    });
    const noNativeReceived: MobileHostToCanvasMessage[] = [];
    const cleanupNoNative = registerMobileCanvasBridge((msg) => noNativeReceived.push(msg), {
      win: noNativeShell,
      doc: null,
    });
    dispatchBridgeMessage(noNativeShell, message, "null", noNativeShell);
    expect(noNativeReceived).toEqual([]);
    cleanupNoNative();
  });
});

describe("mobile-editor-main bootstrap entry", () => {
  test("resolves locale/doc id from the URL, preloads locale, and mounts/unmounts the prewarm canvas", async () => {
    const harness = installEditorHostDomHarness({
      locale: "en-US",
      url: "http://localhost/mobile-editor/doc_boot_1?bridgeToken=boot_bridge_token_123456",
    });
    try {
      expect(resolveInitialMobileLocale()).toBe("en-US");
      expect(resolveInitialMobileDocId()).toBe("doc_boot_1");

      await act(async () => {
        await preloadInitialLocale("en-US");
      });

      let root: Awaited<ReturnType<typeof mountMobileEditor>> | null = null;
      await act(async () => {
        root = await mountMobileEditor(harness.container, "en-US", "doc_boot_1");
      });
      const canvas = harness.container.querySelector('[data-slot="mobile-editor-canvas"]');
      expect(canvas).not.toBeNull();
      expect(canvas?.getAttribute("data-mobile-canvas-ready")).toBe("true");
      expect(canvas?.getAttribute("data-mobile-canvas-prewarm")).toBe("true");
      expect(canvas?.getAttribute("data-mobile-document-id")).toBe("doc_boot_1");

      await act(async () => {
        root?.unmount();
        await Promise.resolve();
      });

      const win = harness.window;
      win.history.replaceState({}, "", "/mobile-editor/preload?locale=zh-CN");
      expect(resolveInitialMobileLocale()).toBe("zh-CN");
      expect(resolveInitialMobileDocId()).toBe("preload");
      win.history.replaceState({}, "", "/?docId=doc_query_1&locale=en-US");
      expect(resolveInitialMobileLocale()).toBe("en-US");
      expect(resolveInitialMobileDocId()).toBe("doc_query_1");
      win.history.replaceState({}, "", "/");
      expect(resolveInitialMobileDocId()).toBe(MOBILE_PRELOAD_DOC_ID);
    } finally {
      harness.cleanup();
    }
  });
});

describe("Batch 3C cross-document switch: flush, Undo history clear, scroll reset, and mode sync", () => {
  test("document_update clears ArticleEditor Undo history, resets scroll to top, flushes dirty draft, and syncs mode", async () => {
    const harness = installEditorHostDomHarness({
      locale: "en-US",
      url: "http://localhost/mobile-editor/doc_a?bridgeToken=bridge_batch3c_token_1234",
    });
    const scrollCalls: Array<{ readonly x: number; readonly y: number }> = [];
    const posted: MobileCanvasToHostMessage[] = [];
    const prevNodeFilter = globalThis.NodeFilter;
    globalThis.NodeFilter = harness.window.NodeFilter;

    harness.window.scrollTo = ((xOrOpts: ScrollToOptions | number, y?: number) => {
      if (typeof xOrOpts === "number") {
        scrollCalls.push({ x: xOrOpts, y: typeof y === "number" ? y : 0 });
      } else if (xOrOpts && typeof xOrOpts === "object") {
        const opts = xOrOpts as { readonly left?: number; readonly top?: number };
        scrollCalls.push({ x: opts.left ?? 0, y: opts.top ?? 0 });
      }
    }) as typeof harness.window.scrollTo;
    harness.window.ReactNativeWebView = {
      postMessage(raw: string) {
        const parsed = parseMobileCanvasMessage(raw);
        if (parsed) posted.push(parsed);
      },
    };

    const root = createRoot(harness.container);
    const receive = (payload: unknown): boolean =>
      harness.window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(payload, "bridge_batch3c_token_1234") ??
      false;

    try {
      await act(async () => {
        root.render(wrapWithInkadeI18n(React.createElement(MobileEditorCanvasPage, { docId: "doc_a" })));
        await Promise.resolve();
      });

      await act(async () => {
        expect(
          receive({
            kind: "init",
            documentId: "doc_a",
            title: "Doc A",
            documentKind: "article",
            markdown: "# Doc A\n\nAlpha line one.",
            version: 2,
            theme: DEFAULT_MOBILE_CANVAS_THEME,
            mode: "edit",
            bindings: [],
            comments: [],
          }),
        ).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 120));
      });

      // Dirty edit in Doc A to create Undo history before switch
      await act(async () => {
        expect(
          receive({
            kind: "insert_at_trigger",
            text: " Added on Doc A",
          }),
        ).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 90));
      });

      expect(harness.container.textContent).toContain("Added on Doc A");
      expect(harness.container.querySelector('[data-slot="mobile-article-edit-stage"]')).not.toBeNull();

      // Simulate scrolled down Doc A
      harness.window.document.documentElement.scrollTop = 420;
      scrollCalls.length = 0;

      // Switch Doc A (edit) -> Doc B (edit) to assert TipTap Undo history is wiped & scrollY reset
      await act(async () => {
        expect(
          receive({
            kind: "document_update",
            documentId: "doc_b",
            title: "Doc B",
            documentKind: "article",
            markdown: "# Doc B\n\nFresh Doc B paragraph.",
            version: 1,
            mode: "edit",
          }),
        ).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 120));
      });

      // Outgoing dirty Doc A must be flushed before Doc B takes over
      const flushedDocA = posted.filter(
        (m): m is Extract<MobileCanvasToHostMessage, { readonly kind: "save_markdown" }> =>
          m.kind === "save_markdown" && m.documentId === "doc_a",
      );
      expect(flushedDocA.length).toBeGreaterThanOrEqual(1);
      expect(flushedDocA.at(-1)?.markdown).toContain("Added on Doc A");

      // Scroll reset to (0, 0)
      expect(harness.window.document.documentElement.scrollTop).toBe(0);
      expect(scrollCalls.some((c) => c.x === 0 && c.y === 0)).toBe(true);
      expect(harness.container.textContent).toContain("Fresh Doc B paragraph.");
      expect(harness.container.textContent).not.toContain("Alpha line one.");

      // Undo on Doc B must have empty history and MUST NOT resurrect Doc A text
      await act(async () => {
        expect(receive({ kind: "exec_command", command: "undo" })).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 120));
      });
      const selectionStates = posted.filter(
        (m): m is Extract<MobileCanvasToHostMessage, { readonly kind: "selection_state" }> =>
          m.kind === "selection_state",
      );
      expect(selectionStates.at(-1)?.state.canUndo).toBe(false);
      expect(harness.container.textContent).toContain("Fresh Doc B paragraph.");
      expect(harness.container.textContent).not.toContain("Alpha line one.");

      // Switch Doc B (edit) -> Doc C (read) and verify strict mode synchronization
      await act(async () => {
        expect(
          receive({
            kind: "document_update",
            documentId: "doc_c",
            title: "Doc C",
            documentKind: "article",
            markdown: "# Doc C\n\nRead only document.",
            version: 1,
            mode: "read",
          }),
        ).toBe(true);
        await new Promise((resolve) => setTimeout(resolve, 90));
      });
      expect(harness.container.querySelector('[data-slot="mobile-article-edit-stage"]')).toBeNull();
      expect(harness.container.querySelector('[data-slot="mobile-article-read-stage"]')).not.toBeNull();
    } finally {
      await act(async () => {
        root.unmount();
        await Promise.resolve();
      });
      globalThis.NodeFilter = prevNodeFilter;
      harness.cleanup();
    }
  });
});
