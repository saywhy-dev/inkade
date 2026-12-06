import { afterAll, beforeAll, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type ArticleDocument } from "@inkade/core";
import { initInkadeI18n, InkadeI18nProvider } from "@inkade/i18n";
import { Editor } from "@tiptap/react";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { JSDOM } from "jsdom";
import type React from "react";
import { act, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import * as Y from "yjs";
import { ArticleEditor } from "../ArticleEditor.tsx";
import { EditorMarqueeSelection } from "../EditorMarqueeSelection.tsx";
import { InkadeNodeRangeExtension } from "../extensions/node-range.ts";
import { sanitizeSerializedMarkdown } from "../markdown-utils.ts";
import type { TriggerMatch } from "../types.ts";
import type { AdeInlineActionSelection } from "../menus/AdeInlineActionMenu.tsx";
import { useArticleEditorSync, type ArticleMarkdownEmitter } from "./use-article-editor-sync.ts";

function installDomEnv() {
  const dom = new JSDOM("<!doctype html><html><body><div id='root'></div></body></html>", {
    url: "http://localhost/",
    pretendToBeVisual: true,
  });
  const win = dom.window;
  const prev = {
    IS_REACT_ACT_ENVIRONMENT: (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT,
    window: globalThis.window,
    document: globalThis.document,
    navigator: globalThis.navigator,
    Node: globalThis.Node,
    Element: globalThis.Element,
    HTMLElement: globalThis.HTMLElement,
    Text: globalThis.Text,
    Range: globalThis.Range,
    DOMParser: globalThis.DOMParser,
    MutationObserver: globalThis.MutationObserver,
    ResizeObserver: globalThis.ResizeObserver,
    MouseEvent: globalThis.MouseEvent,
    KeyboardEvent: globalThis.KeyboardEvent,
    getComputedStyle: globalThis.getComputedStyle,
    requestAnimationFrame: globalThis.requestAnimationFrame,
    cancelAnimationFrame: globalThis.cancelAnimationFrame,
  };
  class StubResizeObserver {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  Object.assign(globalThis, {
    IS_REACT_ACT_ENVIRONMENT: true,
    window: win,
    document: win.document,
    navigator: win.navigator,
    Node: win.Node,
    Element: win.Element,
    HTMLElement: win.HTMLElement,
    Text: win.Text,
    Range: win.Range,
    DOMParser: win.DOMParser,
    MutationObserver: win.MutationObserver,
    ResizeObserver: (win as unknown as { ResizeObserver?: typeof ResizeObserver }).ResizeObserver ?? StubResizeObserver,
    MouseEvent: win.MouseEvent,
    KeyboardEvent: win.KeyboardEvent,
    getComputedStyle: win.getComputedStyle.bind(win),
    requestAnimationFrame: win.requestAnimationFrame.bind(win),
    cancelAnimationFrame: win.cancelAnimationFrame.bind(win),
  });
  return {
    dom,
    restore: () => {
      Object.assign(globalThis, prev);
      win.close();
    },
  };
}

function makeArticleDoc(markdown: string, version = 1): ArticleDocument {
  return {
    id: asDocumentId("doc_yjs_1"),
    workspaceId: asWorkspaceId("ws_default"),
    spaceId: asSpaceId("spc_default"),
    kind: "article",
    title: "Test Article",
    slug: "test-article",
    dailyDate: null,
    contentMarkdown: markdown,
    contentText: markdown,
    excerpt: markdown.slice(0, 80),
    tags: [],
    properties: {},
    version,
    pinned: false,
    unreadAgentUpdate: false,
    lastEditedByType: "human",
    trashedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
  };
}

beforeAll(() => {
  initInkadeI18n("en-US");
});
afterAll(() => {
  initInkadeI18n("zh-CN");
});

describe("ArticleEditor Yjs seeding, dirty replay, and marquee 0-reflow", () => {
  it("seeds empty yjsFragment from incomingMarkdown without wiping content, and never re-seeds non-empty fragment", async () => {
    const env = installDomEnv();
    const container = env.dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    try {
      const ydocEmpty = new Y.Doc();
      const emptyFragment = ydocEmpty.getXmlFragment("prosemirror");
      expect(emptyFragment.length).toBe(0);

      const handleRef: { current: { flushMarkdown: () => string } | null } = { current: null };
      act(() => {
        root.render(
          <InkadeI18nProvider locale="en-US">
            <ArticleEditor
              collaborativeDoc={ydocEmpty}
              document={makeArticleDoc("# Seeded Heading\n\nExisting article body.")}
              ref={(r) => {
                handleRef.current = r;
              }}
            />
          </InkadeI18nProvider>,
        );
      });

      expect(emptyFragment.length).toBeGreaterThan(0);
      expect(handleRef.current?.flushMarkdown()).toContain("Existing article body.");

      act(() => {
        root.unmount();
      });

      // Non-empty fragment must NOT be overwritten by incomingMarkdown
      const root2 = createRoot(container);
      const ydocSeeded = new Y.Doc();
      const seededFrag = ydocSeeded.getXmlFragment("prosemirror");
      const seededEl = new Y.XmlElement("paragraph");
      seededEl.insert(0, [new Y.XmlText("Authoritative Yjs content")]);
      seededFrag.insert(0, [seededEl]);
      const initialLen = seededFrag.length;

      const handle2Ref: { current: { flushMarkdown: () => string } | null } = { current: null };
      try {
        act(() => {
          root2.render(
            <InkadeI18nProvider locale="en-US">
              <ArticleEditor
                collaborativeDoc={ydocSeeded}
                document={makeArticleDoc("Stale markdown that must not overwrite")}
                ref={(r) => {
                  handle2Ref.current = r;
                }}
              />
            </InkadeI18nProvider>,
          );
        });

        expect(seededFrag.length).toBe(initialLen);
        expect(handle2Ref.current?.flushMarkdown()).toContain("Authoritative Yjs content");
        expect(handle2Ref.current?.flushMarkdown()).not.toContain("Stale markdown");
      } finally {
        act(() => {
          root2.unmount();
        });
      }
    } finally {
      act(() => {
        root.unmount();
      });
      await new Promise((r) => setTimeout(r, 10));
      env.restore();
    }
  });

  it("replays deferred remote updates once isDirty flips back to false", () => {
    const env = installDomEnv();
    try {
      const container = env.dom.window.document.getElementById("root")!;
      const root = createRoot(container);
      const editor = new Editor({
        extensions: [StarterKit, Markdown],
        content: "v1 local",
        contentType: "markdown",
      });

      function Harness(props: {
        readonly docVersion: number;
        readonly incomingMarkdown: string;
        readonly serverSyncToken: string;
        readonly isDirty: boolean;
      }) {
        const [sourceDraft, setSourceDraft] = useState(props.incomingMarkdown);
        const onChangeMarkdownRef = useRef<((md: string) => void) | undefined>(undefined);
        const lastEmittedMarkdownRef = useRef(props.incomingMarkdown);
        const markdownEmitterRef = useRef<ArticleMarkdownEmitter | null>(null);
        const fileInsertRef = useRef<(files: File[], pos?: number) => void>(() => {});
        const triggerMatchRef = useRef<TriggerMatch | null>(null);
        const [, setTriggerMatch] = useState<TriggerMatch | null>(null);
        const [, setAiSelectionRange] = useState<AdeInlineActionSelection | null>(null);

        useArticleEditorSync({
          docId: "doc_1",
          docVersion: props.docVersion,
          incomingMarkdown: props.incomingMarkdown,
          serverSyncToken: props.serverSyncToken,
          hasVersionConflict: false,
          isDirty: props.isDirty,
          readOnly: false,
          mode: "rich",
          sourceDraft,
          setSourceDraft,
          yjsFragment: null,
          editor,
          onChangeMarkdownRef,
          lastEmittedMarkdownRef,
          markdownEmitterRef,
          fileInsertRef,
          clearTrigger: () => {
            triggerMatchRef.current = null;
            setTriggerMatch(null);
          },
          triggerMatchRef,
          setAiSelectionRange,
        });
        return <div data-testid="draft">{sourceDraft}</div>;
      }

      act(() => {
        root.render(
          <Harness docVersion={1} incomingMarkdown="v1 local" isDirty={false} serverSyncToken="t1" />,
        );
      });
      expect(sanitizeSerializedMarkdown(editor.getText())).toBe("v1 local");

      // While user is dirty, remote v2 arrives -> must NOT overwrite yet
      act(() => {
        root.render(
          <Harness docVersion={2} incomingMarkdown="v2 remote" isDirty={true} serverSyncToken="t2" />,
        );
      });
      expect(sanitizeSerializedMarkdown(editor.getText())).toBe("v1 local");

      // User clears dirty state (e.g. reverts / finishes save check) -> deferred v2 MUST replay automatically
      act(() => {
        root.render(
          <Harness docVersion={2} incomingMarkdown="v2 remote" isDirty={false} serverSyncToken="t2" />,
        );
      });
      expect(sanitizeSerializedMarkdown(editor.getText())).toBe("v2 remote");

      act(() => {
        root.unmount();
      });
      editor.destroy();
    } finally {
      env.restore();
    }
  });

  it("performs 300-block marquee mousemove with 0 getBoundingClientRect calls via rAF batching and cached rects", () => {
    const env = installDomEnv();
    try {
      const container = env.dom.window.document.getElementById("root")!;
      const scrollHost = env.dom.window.document.createElement("div");
      scrollHost.setAttribute("data-slot", "scroll-area-viewport");
      scrollHost.style.overflowY = "auto";
      const surfaceDiv = env.dom.window.document.createElement("div");
      const editorMount = env.dom.window.document.createElement("div");
      scrollHost.appendChild(surfaceDiv);
      surfaceDiv.appendChild(editorMount);
      container.appendChild(scrollHost);

      const blocksHtml = Array.from({ length: 300 }, (_, i) => `<p>Block ${i}</p>`).join("");
      const editor = new Editor({
        element: editorMount,
        extensions: [StarterKit, InkadeNodeRangeExtension.configure({ key: "Mod" })],
        content: blocksHtml,
      });

      // Mock deterministic block layout (each block 20px tall at x=100..600)
      const pmDom = editor.view.dom;
      pmDom.style.paddingLeft = "56px";
      pmDom.style.paddingRight = "56px";
      let rectCallCount = 0;
      const mockRect = (left: number, top: number, width: number, height: number): DOMRect => ({
        left,
        top,
        right: left + width,
        bottom: top + height,
        width,
        height,
        x: left,
        y: top,
        toJSON: () => ({}),
      });

      pmDom.getBoundingClientRect = () => {
        rectCallCount += 1;
        return mockRect(50, 0, 700, 6000);
      };
      const children = Array.from(pmDom.children);
      expect(children.length).toBe(300);
      children.forEach((child, idx) => {
        child.getBoundingClientRect = () => {
          rectCallCount += 1;
          return mockRect(106, idx * 20, 588, 20);
        };
      });

      // Controlled rAF queue for deterministic testing (patch both globalThis and window)
      const rafCallbacks = new Map<number, FrameRequestCallback>();
      let nextRafId = 1;
      let cancelledCount = 0;
      const stubRaf = (cb: FrameRequestCallback) => {
        const id = nextRafId++;
        rafCallbacks.set(id, cb);
        return id;
      };
      const stubCancelRaf = (id: number) => {
        if (rafCallbacks.delete(id)) cancelledCount += 1;
      };
      globalThis.requestAnimationFrame = stubRaf;
      globalThis.cancelAnimationFrame = stubCancelRaf;
      (env.dom.window as unknown as { requestAnimationFrame: typeof stubRaf }).requestAnimationFrame = stubRaf;
      (env.dom.window as unknown as { cancelAnimationFrame: typeof stubCancelRaf }).cancelAnimationFrame = stubCancelRaf;

      const surfaceRef: React.RefObject<HTMLDivElement | null> = { current: surfaceDiv };
      const root = createRoot(container);
      act(() => {
        root.render(<EditorMarqueeSelection editor={editor} surfaceRef={surfaceRef} />);
      });

      // Mousedown in left blank margin (pmRect.left = 50, so x=10 < contentLeft-2)
      act(() => {
        surfaceDiv.dispatchEvent(
          new env.dom.window.MouseEvent("mousedown", {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: 10,
            clientY: 15,
          }),
        );
      });

      const rectCallsAfterMouseDown = rectCallCount;
      expect(rectCallsAfterMouseDown).toBeGreaterThanOrEqual(300);

      // Reset counter before mousemove burst
      rectCallCount = 0;
      act(() => {
        for (let step = 1; step <= 20; step += 1) {
          env.dom.window.dispatchEvent(
            new env.dom.window.MouseEvent("mousemove", {
              buttons: 1,
              clientX: 160,
              clientY: 15 + step * 5,
            }),
          );
        }
      });

      // Coalesced into a single pending rAF and 0 getBoundingClientRect calls during mousemove
      expect(rafCallbacks.size).toBeLessThanOrEqual(1);
      expect(rectCallCount).toBe(0);

      // Flush the rAF frame
      act(() => {
        const cbs = [...rafCallbacks.values()];
        rafCallbacks.clear();
        for (const cb of cbs) cb(16);
      });

      expect(rectCallCount).toBe(0);
      expect(editor.state.selection.from).toBeLessThan(editor.state.selection.to);

      // Schedule one more move and cancel via mouseup before rAF runs
      act(() => {
        env.dom.window.dispatchEvent(
          new env.dom.window.MouseEvent("mousemove", {
            buttons: 1,
            clientX: 180,
            clientY: 250,
          }),
        );
        env.dom.window.dispatchEvent(
          new env.dom.window.MouseEvent("mouseup", { button: 0 }),
        );
      });
      expect(cancelledCount).toBeGreaterThanOrEqual(1);

      act(() => {
        root.unmount();
      });
      editor.destroy();
    } finally {
      env.restore();
    }
  });

  it("invokes onUploadError with the thrown error and File when onUploadFile rejects", async () => {
    const env = installDomEnv();
    const container = env.dom.window.document.getElementById("root")!;
    const root = createRoot(container);
    try {
      const uploadErr = new Error("Upload quota exceeded");
      const failedFile = new env.dom.window.File(["binary"], "diagram.png", {
        type: "image/png",
      });
      const capturedErrors: Array<{ readonly error: unknown; readonly file: File }> = [];
      let triggerFileInsert: ((files: File[], pos?: number) => void) | null = null;
      let latestUploading = false;

      function SyncHarness() {
        const [sourceDraft, setSourceDraft] = useState("Initial");
        const onChangeMarkdownRef = useRef<((md: string) => void) | undefined>(undefined);
        const lastEmittedMarkdownRef = useRef("Initial");
        const markdownEmitterRef = useRef<ArticleMarkdownEmitter | null>(null);
        const fileInsertRef = useRef<(files: File[], pos?: number) => void>(() => {});
        const triggerMatchRef = useRef<TriggerMatch | null>(null);
        const [, setTriggerMatch] = useState<TriggerMatch | null>(null);
        const [, setAiSelectionRange] = useState<AdeInlineActionSelection | null>(null);

        const editor = useMemo(
          () =>
            new Editor({
              element: env.dom.window.document.createElement("div"),
              extensions: [StarterKit, Markdown],
              content: "Initial",
              contentType: "markdown",
            }),
          [],
        );

        const { uploading } = useArticleEditorSync({
          docId: "doc_upload_err",
          docVersion: 1,
          incomingMarkdown: "Initial",
          serverSyncToken: 1,
          hasVersionConflict: false,
          isDirty: false,
          readOnly: false,
          mode: "rich",
          sourceDraft,
          setSourceDraft,
          yjsFragment: null,
          editor,
          onUploadFile: () => Promise.reject(uploadErr),
          onUploadError: (error, file) => {
            capturedErrors.push({ error, file });
          },
          onChangeMarkdownRef,
          lastEmittedMarkdownRef,
          markdownEmitterRef,
          fileInsertRef,
          clearTrigger: () => {
            triggerMatchRef.current = null;
            setTriggerMatch(null);
          },
          triggerMatchRef,
          setAiSelectionRange,
        });

        latestUploading = uploading;
        triggerFileInsert = (files, pos) => fileInsertRef.current(files, pos);
        return null;
      }

      act(() => {
        root.render(<SyncHarness />);
      });

      await act(async () => {
        triggerFileInsert?.([failedFile]);
        await new Promise((resolve) => setTimeout(resolve, 20));
      });

      expect(capturedErrors).toHaveLength(1);
      expect(capturedErrors[0]?.error).toBe(uploadErr);
      expect(capturedErrors[0]?.file).toBe(failedFile);
      expect(latestUploading).toBe(false);

      act(() => {
        root.unmount();
      });
    } finally {
      env.restore();
    }
  });
});
