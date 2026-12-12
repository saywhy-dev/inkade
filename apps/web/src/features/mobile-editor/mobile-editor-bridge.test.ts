import "../../test-utils/bootstrap-dom.ts";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asOutlineNodeId,
  MOBILE_BRIDGE_SESSION_TOKEN_PARAM,
  parseMobileCanvasMessage,
  type MobileCanvasToHostMessage,
  type MobileHostToCanvasMessage,
} from "@inkade/core";
import type { ArticleEditorHandle } from "@inkade/editor/article";
import { createInkadeClient } from "@inkade/sdk";
import { InkadeSdkProvider } from "@inkade/sdk/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import React, { act } from "react";
import {
  createRoot,
  installWebDomHarness,
  type WebDomHarness,
} from "../../test-utils/dom-harness.ts";
import { MobileEditorCanvasPage } from "./MobileEditorCanvasPage.tsx";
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
  MOBILE_PRELOAD_DOC_ID,
  parseInitialThemeFromSearch,
  postMobileCanvasMessage,
  registerMobileCanvasBridge,
  resolveMobileBridgeSessionToken,
  resolveMobileCanvasSkinId,
  syncProseMirrorImeSuppression,
} from "./mobile-editor-protocol.ts";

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

describe("mobile-editor-protocol helpers", () => {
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

    const dom = installWebDomHarness({ locale: "en-US" });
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

  test("resolveMobileCanvasSkinId, clampMobileFontScale, and parseInitialThemeFromSearch enforce defaults and bounds", () => {
    expect(
      resolveMobileCanvasSkinId({
        ...DEFAULT_MOBILE_CANVAS_THEME,
        uiSkinId: "non-existent-skin" as typeof DEFAULT_MOBILE_CANVAS_THEME.uiSkinId,
      }),
    ).toBe("inkade");

    expect(clampMobileFontScale(undefined)).toBe(1);
    expect(clampMobileFontScale(Number.NaN)).toBe(1);
    expect(clampMobileFontScale(Number.POSITIVE_INFINITY)).toBe(1);
    expect(clampMobileFontScale(0.5)).toBe(0.8);
    expect(clampMobileFontScale(2.4)).toBe(1.6);

    expect(parseInitialThemeFromSearch(undefined)).toEqual(DEFAULT_MOBILE_CANVAS_THEME);
    expect(parseInitialThemeFromSearch("")).toEqual(DEFAULT_MOBILE_CANVAS_THEME);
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
      uiSkinId: "linear",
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
  let harness: WebDomHarness | null = null;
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

  test("applies uiSkinId, surface, accent, paperMode, and fontScale to document root", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const effective = applyMobileCanvasTheme({
      surface: "dark-dimmed",
      accent: "sage",
      paperMode: "sepia",
      readerFont: "serif",
      fontSize: "lg",
      typeset: "relaxed",
      motionProfile: "reduced-pulse",
      uiSkinId: "linear",
      fontScale: 1.25,
    });

    expect(effective).toBe("dark");
    expect(document.documentElement.classList.contains("dark")).toBe(true);
    expect(document.documentElement.dataset.surface).toBe("dark-dimmed");
    expect(document.documentElement.dataset.accent).toBe("sage");
    expect(document.documentElement.dataset.paper).toBe("sepia");
    expect(document.documentElement.dataset.mobileEditor).toBe("true");
    expect(document.documentElement.dataset.mobileFontSize).toBe("lg");
    expect(document.documentElement.dataset.mobileSkin).toBe("linear");
    expect(document.documentElement.style.getPropertyValue("--inkade-mobile-font-scale")).toBe("1.25");
    expect(
      resolveMobileCanvasSkinId({
        surface: "light",
        accent: "indigo",
        paperMode: "default",
        readerFont: "sans",
        fontSize: "base",
        uiSkinId: "windows-98",
      }),
    ).toBe("windows-98");
  });

  test("rejects cross-origin/cross-source messages and restricts the native receive hook to trusted callers", () => {
    harness = installWebDomHarness({ locale: "en-US" });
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
    harness = installWebDomHarness({ locale: "en-US" });
    const received: MobileHostToCanvasMessage[] = [];
    const cleanup = registerMobileCanvasBridge((msg) => received.push(msg));

    window.dispatchEvent(
      new window.MessageEvent("message", {
        data: JSON.stringify({ kind: "set_mode", mode: "edit" }),
        origin: window.location.origin,
        source: window,
      }),
    );
    document.dispatchEvent(
      new window.MessageEvent("message", {
        data: JSON.stringify({ kind: "scroll_to_heading", headingId: "intro" }),
        origin: window.location.origin,
        source: null,
      }),
    );
    expect(typeof window.__INKADE_MOBILE_CANVAS_RECEIVE__).toBe("function");
    expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "flush_now", requestId: "req_1" })).toBe(true);
    expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "unknown_noise" })).toBe(false);

    expect(received).toEqual([
      { kind: "set_mode", mode: "edit" },
      { kind: "scroll_to_heading", headingId: "intro" },
      { kind: "flush_now", requestId: "req_1" },
    ]);

    cleanup();
    expect(window.__INKADE_MOBILE_CANVAS_RECEIVE__).toBeUndefined();
  });

  test("mounts in prewarm mode, applies init theme/skin, guards unedited flush_now, executes commands, and saves edited markdown on flush_now", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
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

    const queryClient = new QueryClient();
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:1" });
    const root = createRoot(harness.container);
    activeRoot = root;

    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(InkadeSdkProvider, {
            client,
            queryClient,
            children: React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID }),
          }),
        ),
      );
      await Promise.resolve();
    });

    expect(posted.some((m) => m.kind === "ready" && m.documentId === "__preload__")).toBe(true);
    expect(document.documentElement.dataset.mobileEditor).toBe("true");
    expect(harness.container.querySelector('[data-slot="mobile-editor-canvas"]')).not.toBeNull();
    expect(harness.container.querySelector(".inkade-shell-root")).toBeNull();

    await act(async () => {
      const accepted = window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
          uiSkinId: "sketch",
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

    expect(harness.container.querySelector('[data-skin="sketch"]')).not.toBeNull();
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "flush_now", requestId: "unedited_check" });
      await Promise.resolve();
    });
    expect(posted.filter((m) => m.kind === "save_markdown").length).toBe(saveCountBefore);

    // Switch to Edit Mode, run exec_command + insert_at_trigger, then flush_now MUST emit save_markdown
    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "set_mode", mode: "edit" });
      await Promise.resolve();
    });
    const pmEl = harness.container.querySelector<HTMLElement>(".ProseMirror");
    expect(pmEl).not.toBeNull();

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "exec_command", command: "bold" });
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "insert_at_trigger",
        text: "Edited mobile sentence.",
      });
      await Promise.resolve();
    });

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "flush_now", requestId: "edited_check" });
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
      const accepted = window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "set_mode", mode: "read" });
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "set_mode", mode: "edit" });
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "set_mode", mode: "read" });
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "exec_command",
        command: "zoomIn",
        payload: { nodeId: "nod_ship_1" },
      });
      await Promise.resolve();
    });
    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
  });

  test("renders zero duplicate outline undo/redo inside the host-owned canvas while keeping structural navigation", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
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

    const queryClient = new QueryClient();
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:1" });
    const root = createRoot(harness.container);
    activeRoot = root;

    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(InkadeSdkProvider, {
            client,
            queryClient,
            children: React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID }),
          }),
        ),
      );
      await Promise.resolve();
    });

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
    harness = installWebDomHarness({ locale: "en-US" });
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

    const queryClient = new QueryClient();
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:1" });
    const root = createRoot(harness.container);
    activeRoot = root;

    const renderCanvas = async (): Promise<void> => {
      await act(async () => {
        root.render(
          React.createElement(
            QueryClientProvider,
            { client: queryClient },
            React.createElement(InkadeSdkProvider, {
              client,
              queryClient,
              children: React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID }),
            }),
          ),
        );
        await Promise.resolve();
      });
    };
    const initOutline = async (): Promise<void> => {
      await act(async () => {
        window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
        window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "exec_command", command });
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
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(InkadeSdkProvider, {
            client,
            queryClient,
            children: React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID }),
          }),
        ),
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
    harness = installWebDomHarness({ locale: "en-US" });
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

    const queryClient = new QueryClient();
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:1" });
    const root = createRoot(harness.container);
    activeRoot = root;

    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(InkadeSdkProvider, {
            client,
            queryClient,
            children: React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID }),
          }),
        ),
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "find_set_query", query: "inkade" });
      await Promise.resolve();
    });
    const readMarks = harness.container.querySelectorAll('mark[data-inkade-mobile-find="true"]');
    expect(readMarks.length).toBeGreaterThanOrEqual(2);
    expect(readMarks[0]?.classList.contains("inkade-search-match-active")).toBe(true);

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "find_step", direction: "next" });
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "find_step", direction: "prev" });
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "find_close" });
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "set_mode", mode: "edit" });
      await Promise.resolve();
    });

    const editFindStart = posted.length;
    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "find_set_query", query: "inkade" });
      await Promise.resolve();
    });
    expect(harness.container.querySelectorAll(".inkade-search-match").length).toBe(2);
    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "find_step", direction: "next" });
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "find_close" });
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "exec_command",
        command: "insert_date",
        payload: { date: "2026-12-08" },
      });
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "exec_command", command: "insert_newline" });
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "exec_command",
        command: "insert_callout",
        payload: { kind: "tip" },
      });
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "exec_command", command: "insert_divider" });
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "exec_command",
        command: "insert_table",
        payload: { rows: 2, cols: 2 },
      });
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "exec_command",
        command: "toggle_highlight",
        payload: { color: "emerald" },
      });
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
        kind: "exec_command",
        command: "edit_link",
        payload: { href: "https://inkade.dev", text: "Inkade Home" },
      });
      await Promise.resolve();
    });
    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "flush_now", requestId: "aa_cmds" });
      await Promise.resolve();
    });
    const lastSaved = [...posted].reverse().find((m) => m.kind === "save_markdown");
    expect(lastSaved?.kind === "save_markdown" && lastSaved.markdown).toContain("2026-12-08");
    expect(lastSaved?.kind === "save_markdown" && lastSaved.markdown).toContain("[!TIP]");
    expect(lastSaved?.kind === "save_markdown" && lastSaved.markdown).toContain("Inkade Home");

    // Outline mode In-Note Find: matches visible nodes, skips collapsed descendants, cleans on close
    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "find_set_query", query: "target" });
      await Promise.resolve();
    });
    expect(harness.container.querySelectorAll('[data-mobile-find-match="true"]').length).toBe(2);
    expect(
      harness.container
        .querySelector('[data-node-id="nod_f1"]')
        ?.getAttribute("data-mobile-find-active"),
    ).toBe("true");

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "find_step", direction: "next" });
      await Promise.resolve();
    });
    expect(
      harness.container
        .querySelector('[data-node-id="nod_f2"]')
        ?.getAttribute("data-mobile-find-active"),
    ).toBe("true");

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "find_close" });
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
    harness = installWebDomHarness({ locale: "en-US" });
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

    const queryClient = new QueryClient();
    const client = createInkadeClient({ baseUrl: "http://127.0.0.1:1" });
    const root = createRoot(harness.container);
    activeRoot = root;

    await act(async () => {
      root.render(
        React.createElement(
          QueryClientProvider,
          { client: queryClient },
          React.createElement(InkadeSdkProvider, {
            client,
            queryClient,
            children: React.createElement(MobileEditorCanvasPage, { docId: MOBILE_PRELOAD_DOC_ID }),
          }),
        ),
      );
      await Promise.resolve();
    });

    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
      const ok = window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
        window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
          kind: "exec_command",
          command: "bold",
          payload: { preserveBlur: true },
        });
        window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
          kind: "exec_command",
          command: "toggle_highlight",
          payload: { color: "amber", preserveBlur: true },
        });
        window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
          kind: "exec_command",
          command: "insert_date",
          payload: { date: "2026-12-08" },
        });
        window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
          kind: "exec_command",
          command: "backspace",
        });
        window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "flush_now", requestId: "ime_article" });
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
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "exec_command", command: "blur" });
      await Promise.resolve();
    });
    expect(externalBlurred).toBe(true);
    externalInput.remove();

    // Switching to an Outline document while IME is still suppressed propagates inputmode="none" to the new ProseMirror node
    await act(async () => {
      window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
      const ok = window.__INKADE_MOBILE_CANVAS_RECEIVE__?.({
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
): void {
  const EventCtor =
    (win as unknown as { readonly __inkadeFakeEventCtor?: typeof Event }).__inkadeFakeEventCtor ??
    Event;
  const event = new EventCtor("message");
  Object.defineProperties(event, {
    data: { value: JSON.stringify(data) },
    origin: { value: origin },
    source: { value: source },
  });
  win.dispatchEvent(event);
}

describe("mobile-editor-protocol preload, IME and session-token helpers", () => {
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
    const harness = installWebDomHarness({ locale: "en-US" });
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
    const win = createFakeBridgeWindow({ origin: "https://app.inkade.test", protocol: "https:" });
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

    expect(receive?.({ kind: "set_mode", mode: "edit" })).toBe(true);
    // No requestId: failure must return false without fabricating an ack payload
    expect(receive?.({ kind: "flush_now" })).toBe(false);
    expect(posted).toHaveLength(0);

    expect(receive?.({ kind: "flush_now", requestId: "req_fail" })).toBe(false);
    expect(posted).toHaveLength(1);
    expect(JSON.parse(posted[0]!)).toMatchObject({
      kind: "flush_ack",
      requestId: "req_fail",
      ok: false,
      error: "flush exploded",
    });

    cleanup();

    const okWin = createFakeBridgeWindow({ origin: "https://app.inkade.test", protocol: "https:" });
    const cleanupOk = registerMobileCanvasBridge(() => undefined, { win: okWin, doc: null }, { sink });
    posted.length = 0;
    expect(okWin.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "flush_now" })).toBe(true);
    expect(posted).toHaveLength(0);
    expect(okWin.__INKADE_MOBILE_CANVAS_RECEIVE__?.({ kind: "flush_now", requestId: "req_ok" })).toBe(
      true,
    );
    expect(posted).toHaveLength(1);
    expect(JSON.parse(posted[0]!)).toMatchObject({
      kind: "flush_ack",
      requestId: "req_ok",
      ok: true,
    });
    cleanupOk();
  });

  test("same-origin gating rejects cross-origin or foreign-source events even with a valid payload", () => {
    const win = createFakeBridgeWindow({ origin: "https://app.inkade.test", protocol: "https:" });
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

    const appShell = createFakeBridgeWindow({
      origin: "inkade-app://localhost",
      protocol: "inkade-app:",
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
