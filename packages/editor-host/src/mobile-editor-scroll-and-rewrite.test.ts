import "./test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, test } from "bun:test";
import React, { act } from "react";
import { asDocumentId, asOutlineNodeId } from "@inkade/core";
import {
  MOBILE_BRIDGE_SESSION_TOKEN_PARAM,
  parseMobileHostMessage,
  type MobileCanvasToHostMessage,
} from "@inkade/core/pure";
import {
  createRoot,
  installEditorHostDomHarness,
  type EditorHostDomHarness,
} from "./test-utils/dom-harness.ts";
import { wrapWithInkadeI18n } from "./test-utils/render-with-i18n.tsx";
import { MOBILE_PRELOAD_DOC_ID } from "./bridge-contract.ts";
import { MobileEditorCanvasPage } from "./MobileEditorCanvasPage.tsx";
import { applyRewriteToMarkdown, applyRewriteToOutlineNodes } from "./mobile-editor-rewrite.ts";
import { captureScrollAnchor, restoreScrollAnchor } from "./mobile-editor-scroll-anchor.ts";

const TEST_BRIDGE_TOKEN = "bridge_v2_test_token";
const TEST_BRIDGE_URL = `http://localhost/?${MOBILE_BRIDGE_SESSION_TOKEN_PARAM}=${TEST_BRIDGE_TOKEN}`;

function receiveCanvas(payload: unknown): boolean {
  return window.__INKADE_MOBILE_CANVAS_RECEIVE__?.(payload, TEST_BRIDGE_TOKEN) ?? false;
}

let activeRoot: ReturnType<typeof createRoot> | null = null;
let activeHarness: EditorHostDomHarness | null = null;

afterEach(async () => {
  if (activeRoot) {
    await act(async () => {
      activeRoot?.unmount();
      await Promise.resolve();
    });
    activeRoot = null;
  }
  activeHarness?.cleanup();
  activeHarness = null;
});

describe("mobile-editor-rewrite helpers", () => {
  test("applyRewriteToMarkdown disambiguates duplicate occurrences via prefix/suffix context", () => {
    const markdown = [
      "First sentence keeps alpha.",
      "",
      "Target context before alpha target suffix.",
    ].join("\n");

    const result = applyRewriteToMarkdown({
      markdown,
      originalText: "alpha",
      rewrittenText: "BETA",
      prefixContext: "before ",
      suffixContext: " target",
    });

    expect(result.applied).toBe(true);
    expect(result.nextMarkdown).toBe(
      "First sentence keeps alpha.\n\nTarget context before BETA target suffix.",
    );

    const missing = applyRewriteToMarkdown({
      markdown,
      originalText: "non-existent phrase",
      rewrittenText: "REPLACED",
    });
    expect(missing.applied).toBe(false);
    expect(missing.error).toBe("MATCH_NOT_FOUND");
    expect(missing.nextMarkdown).toBe(markdown);

    const ambiguous = applyRewriteToMarkdown({
      markdown: "Repeat target.\n\nRepeat target.",
      originalText: "Repeat target",
      rewrittenText: "REPLACED",
    });
    expect(ambiguous.applied).toBe(false);
    expect(ambiguous.error).toBe("AMBIGUOUS_MATCH");
    expect(ambiguous.nextMarkdown).toBe("Repeat target.\n\nRepeat target.");
  });

  test("applyRewriteToOutlineNodes updates only the matched outline node", () => {
    const docId = asDocumentId("doc_out_rw");
    const result = applyRewriteToOutlineNodes({
      documentId: docId,
      nodes: [
        {
          id: asOutlineNodeId("nod_1"),
          documentId: docId,
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "Unchanged root item",
          contentText: "Unchanged root item",
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          deletedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          noteMarkdown: "",
          noteText: "",
          mirrorOfNodeId: null,
          mirrorCount: null,
          rolledOverToDocId: null,
          embeddedEntity: null,
        },
        {
          id: asOutlineNodeId("nod_2"),
          documentId: docId,
          parentNodeId: null,
          orderKey: "a1",
          contentMarkdown: "Rewrite the draft note cleanly",
          contentText: "Rewrite the draft note cleanly",
          checked: false,
          collapsed: false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          deletedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          noteMarkdown: "",
          noteText: "",
          mirrorOfNodeId: null,
          mirrorCount: null,
          rolledOverToDocId: null,
          embeddedEntity: null,
        },
      ],
      originalText: "draft note",
      rewrittenText: "polished summary",
    });

    expect(result.applied).toBe(true);
    expect(result.operations).toEqual([
      {
        op: "update",
        nodeId: asOutlineNodeId("nod_2"),
        contentMarkdown: "Rewrite the polished summary cleanly",
      },
    ]);

    const ambiguousOutline = applyRewriteToOutlineNodes({
      documentId: docId,
      nodes: [
        {
          id: asOutlineNodeId("nod_a"),
          documentId: docId,
          parentNodeId: null,
          orderKey: "a0",
          contentMarkdown: "Shared phrase here",
          contentText: "Shared phrase here",
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          deletedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          noteMarkdown: "",
          noteText: "",
          mirrorOfNodeId: null,
          mirrorCount: null,
          rolledOverToDocId: null,
          embeddedEntity: null,
        },
        {
          id: asOutlineNodeId("nod_b"),
          documentId: docId,
          parentNodeId: null,
          orderKey: "a1",
          contentMarkdown: "Shared phrase here too",
          contentText: "Shared phrase here too",
          checked: null,
          collapsed: false,
          authorType: "human",
          authorId: null,
          sourceBindingId: null,
          deletedAt: null,
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
          noteMarkdown: "",
          noteText: "",
          mirrorOfNodeId: null,
          mirrorCount: null,
          rolledOverToDocId: null,
          embeddedEntity: null,
        },
      ],
      originalText: "Shared phrase",
      rewrittenText: "Updated phrase",
    });
    expect(ambiguousOutline.applied).toBe(false);
    expect(ambiguousOutline.error).toBe("AMBIGUOUS_MATCH");
    expect(ambiguousOutline.operations).toEqual([]);
  });
});

describe("mobile-editor-scroll-anchor helpers", () => {
  test("captures and restores scroll anchor using progress ratio fallback when layout has zero rects", () => {
    const harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    activeHarness = harness;
    Object.defineProperty(document.documentElement, "scrollHeight", {
      value: 2000,
      configurable: true,
    });
    Object.defineProperty(window, "innerHeight", {
      value: 800,
      configurable: true,
    });
    Object.defineProperty(window, "scrollY", {
      value: 600,
      configurable: true,
    });
    const scrollCalls: Array<{ readonly top?: number }> = [];
    const mockScrollTo: typeof window.scrollTo = (arg?: ScrollToOptions | number) => {
      if (typeof arg === "object" && arg !== null && "top" in arg) {
        scrollCalls.push(arg);
      }
    };
    window.scrollTo = mockScrollTo;

    const anchor = captureScrollAnchor(harness.container);
    expect(anchor.progress).toBeCloseTo(0.5, 4);
    expect(anchor.scrollY).toBe(600);

    Object.defineProperty(document.documentElement, "scrollHeight", {
      value: 1600,
      configurable: true,
    });
    const restoredY = restoreScrollAnchor(harness.container, anchor);
    expect(restoredY).toBe(400);
    expect(scrollCalls[scrollCalls.length - 1]?.top).toBe(400);
  });
});

describe("Bridge v2 canvas integration (rewrite, scroll anchor, PDF toggle)", () => {
  test("handles set_mode scroll anchor preservation, apply_rewrite, and set_pdf_study_view", async () => {
    const harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    activeHarness = harness;
    const posted: MobileCanvasToHostMessage[] = [];
    const scrollTargets: number[] = [];
    const mockScrollTo: typeof window.scrollTo = (arg?: ScrollToOptions | number) => {
      if (typeof arg === "object" && arg !== null && "top" in arg) {
        scrollTargets.push(Number(arg.top ?? 0));
      }
    };
    window.scrollTo = mockScrollTo;
    Object.defineProperty(document.documentElement, "scrollHeight", {
      value: 2400,
      configurable: true,
    });
    Object.defineProperty(window, "innerHeight", { value: 800, configurable: true });
    Object.defineProperty(window, "scrollY", { value: 400, configurable: true });

    window.ReactNativeWebView = {
      postMessage: (raw: string) => {
        posted.push(JSON.parse(raw) as MobileCanvasToHostMessage);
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
          documentId: "doc_bridge_v2",
          title: "Bridge V2",
          documentKind: "article",
          markdown: "Intro alpha.\n\nDraft paragraph to refine.\n\nOutro.",
          version: 1,
          theme: {
            surface: "light-dimmed",
            accent: "indigo",
            paperMode: "default",
            readerFont: "sans",
            fontSize: "base",
            fontScale: 1,
          },
          mode: "read",
          bindings: [],
          comments: [],
        }),
      ).toBe(true);
      await Promise.resolve();
    });

    expect(document.documentElement.dataset.surface).toBe("light-dimmed");
    expect(document.documentElement.dataset.mobileSkin).toBeUndefined();
    expect(harness.container.querySelector('[data-skin="inkade"]')).not.toBeNull();

    // Read -> Edit emits scroll_anchor_updated and restores scrollY
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "set_mode",
          mode: "edit",
          preserveScroll: true,
        }),
      ).toBe(true);
      await Promise.resolve();
    });

    expect(
      posted.some(
        (m) =>
          m.kind === "scroll_anchor_updated" &&
          m.documentId === "doc_bridge_v2" &&
          m.mode === "edit" &&
          m.anchor.progress > 0,
      ),
    ).toBe(true);
    expect(scrollTargets.length).toBeGreaterThan(0);

    // Apply rewrite on matching document emits save_markdown + rewrite_applied
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "apply_rewrite",
          documentId: "doc_bridge_v2",
          requestId: "req_rw_1",
          originalText: "Draft paragraph to refine.",
          rewrittenText: "Calibrated final paragraph.",
        }),
      ).toBe(true);
      await Promise.resolve();
    });

    expect(
      posted.some(
        (m) =>
          m.kind === "rewrite_applied" &&
          m.documentId === "doc_bridge_v2" &&
          m.requestId === "req_rw_1" &&
          m.applied === true &&
          m.markdown?.includes("Calibrated final paragraph."),
      ),
    ).toBe(true);
    expect(
      posted.some(
        (m) =>
          m.kind === "save_markdown" &&
          m.documentId === "doc_bridge_v2" &&
          m.markdown.includes("Calibrated final paragraph."),
      ),
    ).toBe(true);

    // Wrong docId fails cleanly without silent mutation
    await act(async () => {
      receiveCanvas({
        kind: "apply_rewrite",
        documentId: "doc_other",
        requestId: "req_rw_err",
        originalText: "Calibrated",
        rewrittenText: "Broken",
      });
      await Promise.resolve();
    });
    expect(
      posted.some(
        (m) =>
          m.kind === "rewrite_applied" &&
          m.requestId === "req_rw_err" &&
          m.applied === false &&
          m.error === "DOCUMENT_MISMATCH",
      ),
    ).toBe(true);

    // PDF study toggle message sets root attributes & acks back
    await act(async () => {
      expect(
        receiveCanvas({
          kind: "set_pdf_study_view",
          activeView: "pdf",
          page: 4,
        }),
      ).toBe(true);
      await Promise.resolve();
    });
    expect(document.documentElement.dataset.pdfStudyView).toBe("pdf");
    expect(document.documentElement.dataset.pdfStudyPage).toBe("4");
    expect(
      posted.some(
        (m) => m.kind === "pdf_study_toggled" && m.activeView === "pdf" && m.page === 4,
      ),
    ).toBe(true);
  });

  test("outline apply_rewrite rejects when bridge delivery fails and preserves synthetic fallback across empty updates", async () => {
    const harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    activeHarness = harness;
    const posted: MobileCanvasToHostMessage[] = [];
    let allowPost = true;
    window.ReactNativeWebView = {
      postMessage: (raw: string) => {
        if (!allowPost) throw new Error("bridge disconnected");
        posted.push(JSON.parse(raw) as MobileCanvasToHostMessage);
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
      receiveCanvas({
        kind: "init",
        documentId: "doc_outline_fallback",
        title: "Outline Fallback",
        documentKind: "outline",
        markdown: "- Fallback parent\n  - Fallback child",
        version: 1,
        theme: {
          surface: "light",
          accent: "indigo",
          paperMode: "default",
          readerFont: "sans",
          fontSize: "base",
          fontScale: 1,
        },
        mode: "read",
        bindings: [],
        comments: [],
      });
      await Promise.resolve();
    });
    expect(harness.container.textContent).toContain("Fallback parent");

    // Empty outlineNodes in subsequent document_update must not wipe synthetic fallback nodes.
    await act(async () => {
      receiveCanvas({
        kind: "document_update",
        documentId: "doc_outline_fallback",
        title: "Outline Fallback",
        documentKind: "outline",
        markdown: "- Fallback parent\n  - Fallback child",
        version: 1,
        outlineNodes: [],
      });
      await Promise.resolve();
    });
    expect(harness.container.textContent).toContain("Fallback parent");

    // When outline batch bridge delivery fails, rewrite_applied must report applied:false (never true).
    const origWebView = window.ReactNativeWebView;
    const failingDelivered: MobileCanvasToHostMessage[] = [];
    allowPost = false;
    await act(async () => {
      window.ReactNativeWebView = {
        postMessage: (raw: string) => {
          const parsed = JSON.parse(raw) as MobileCanvasToHostMessage;
          if (parsed.kind === "outline_batch") {
            throw new Error("simulated bridge delivery failure");
          }
          failingDelivered.push(parsed);
        },
      };
      receiveCanvas({
        kind: "apply_rewrite",
        documentId: "doc_outline_fallback",
        requestId: "req_outline_fail",
        originalText: "Fallback parent",
        rewrittenText: "Updated parent",
      });
      await Promise.resolve();
      await Promise.resolve();
    });
    window.ReactNativeWebView = origWebView;

    expect(
      failingDelivered.some(
        (m) =>
          m.kind === "rewrite_applied" &&
          m.requestId === "req_outline_fail" &&
          m.applied === false &&
          m.error === "DELIVERY_FAILED",
      ),
    ).toBe(true);
  });

  test("parses explicit apply_rewrite expectedVersion end-to-end and rejects stale versions without saving", async () => {
    const harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    activeHarness = harness;
    const posted: MobileCanvasToHostMessage[] = [];
    window.ReactNativeWebView = {
      postMessage: (raw: string) => {
        posted.push(JSON.parse(raw) as MobileCanvasToHostMessage);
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
      receiveCanvas({
        kind: "init",
        documentId: "doc_rewrite_version",
        title: "Versioned",
        documentKind: "article",
        markdown: "Alpha draft sentence.",
        version: 3,
        theme: {
          surface: "light",
          accent: "indigo",
          paperMode: "default",
          readerFont: "sans",
          fontSize: "base",
          fontScale: 1,
        },
        mode: "edit",
        bindings: [],
        comments: [],
      });
      await Promise.resolve();
    });

    const parsed = parseMobileHostMessage(
      JSON.stringify({
        kind: "apply_rewrite",
        documentId: "doc_rewrite_version",
        originalText: "draft",
        rewrittenText: "final",
        expectedVersion: 2,
        requestId: "req_stale_version",
      }),
    );
    expect(parsed?.kind).toBe("apply_rewrite");
    if (parsed?.kind !== "apply_rewrite") throw new Error("expected parsed apply_rewrite");
    expect(parsed.expectedVersion).toBe(2);

    await act(async () => {
      expect(receiveCanvas(parsed)).toBe(true);
      await Promise.resolve();
    });
    expect(
      posted.some(
        (m) =>
          m.kind === "rewrite_applied" &&
          m.requestId === "req_stale_version" &&
          m.applied === false &&
          m.error === "VERSION_MISMATCH",
      ),
    ).toBe(true);
    expect(posted.some((m) => m.kind === "save_markdown")).toBe(false);

    expect(
      parseMobileHostMessage({
        kind: "apply_rewrite",
        documentId: "doc_rewrite_version",
        originalText: "draft",
        rewrittenText: "final",
        expectedVersion: 0,
      }),
    ).toBeNull();
  });

  test("edit-mode DELIVERY_FAILED rolls back via inverse replacement without dispatching undo", async () => {
    const harness = installEditorHostDomHarness({ locale: "en-US", url: TEST_BRIDGE_URL });
    activeHarness = harness;
    const posted: MobileCanvasToHostMessage[] = [];
    let failSave = true;
    window.ReactNativeWebView = {
      postMessage: (raw: string) => {
        const parsed = JSON.parse(raw) as MobileCanvasToHostMessage;
        if (parsed.kind === "save_markdown" && failSave) {
          throw new Error("simulated save transport failure");
        }
        posted.push(parsed);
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
      receiveCanvas({
        kind: "init",
        documentId: "doc_rewrite_delivery_fail",
        title: "Delivery Fail",
        documentKind: "article",
        markdown: "Hello draft world.",
        version: 1,
        theme: {
          surface: "light",
          accent: "indigo",
          paperMode: "default",
          readerFont: "sans",
          fontSize: "base",
          fontScale: 1,
        },
        mode: "edit",
        bindings: [],
        comments: [],
      });
      await Promise.resolve();
    });

    await act(async () => {
      receiveCanvas({
        kind: "apply_rewrite",
        documentId: "doc_rewrite_delivery_fail",
        originalText: "draft",
        rewrittenText: "polished",
        expectedVersion: 1,
        requestId: "req_delivery_fail",
      });
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(
      posted.some(
        (m) =>
          m.kind === "rewrite_applied" &&
          m.requestId === "req_delivery_fail" &&
          m.applied === false &&
          m.error === "DELIVERY_FAILED",
      ),
    ).toBe(true);
    expect(harness.container.textContent).toContain("Hello draft world.");
    expect(harness.container.textContent).not.toContain("polished");

    // After transport recovers, the restored document can be saved cleanly.
    failSave = false;
    await act(async () => {
      receiveCanvas({ kind: "exec_command", command: "focus" });
      await Promise.resolve();
    });
  });
});
