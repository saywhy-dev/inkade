import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, asWorkspaceId, type ArticleDocument } from "@inkade/core";
import { InkadeI18nProvider } from "@inkade/i18n";
import { Editor } from "@tiptap/react";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import type React from "react";
import { act, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import * as Y from "yjs";
import {
  flushEditorTasks,
  installEditorDomEnv,
  waitForCondition,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { ArticleEditor } from "../ArticleEditor.tsx";
import { EditorMarqueeSelection } from "../EditorMarqueeSelection.tsx";
import { InkadeNodeRangeExtension } from "../extensions/node-range.ts";
import { sanitizeSerializedMarkdown } from "../markdown-utils.ts";
import type { TriggerMatch } from "../types.ts";
import type { AdeInlineActionSelection } from "../menus/AdeInlineActionMenu.tsx";
import { useArticleEditorSync, type ArticleMarkdownEmitter } from "./use-article-editor-sync.ts";

let activeEnv: EditorDomEnv | null = null;

function useTestDom(): EditorDomEnv {
  activeEnv = installEditorDomEnv({ locale: "en-US" });
  return activeEnv;
}

afterEach(async () => {
  if (activeEnv) {
    await act(async () => {
      await flushEditorTasks();
    });
    activeEnv.cleanup();
    activeEnv = null;
  }
});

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

describe("ArticleEditor Yjs seeding, dirty replay, and marquee 0-reflow", () => {
  it("seeds empty yjsFragment from incomingMarkdown without wiping content, and never re-seeds non-empty fragment", async () => {
    const env = useTestDom();
    const container = env.container;
    const root = createRoot(container);
    try {
      const ydocEmpty = new Y.Doc();
      const emptyFragment = ydocEmpty.getXmlFragment("prosemirror");
      expect(emptyFragment.length).toBe(0);

      const handleRef: { current: { flushMarkdown: () => string } | null } = { current: null };
      await act(async () => {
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
        await flushEditorTasks();
      });

      expect(emptyFragment.length).toBeGreaterThan(0);
      expect(handleRef.current?.flushMarkdown()).toContain("Existing article body.");

      await act(async () => {
        root.unmount();
        await flushEditorTasks();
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
        await act(async () => {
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
          await flushEditorTasks();
        });

        expect(seededFrag.length).toBe(initialLen);
        expect(handle2Ref.current?.flushMarkdown()).toContain("Authoritative Yjs content");
        expect(handle2Ref.current?.flushMarkdown()).not.toContain("Stale markdown");
      } finally {
        await act(async () => {
          root2.unmount();
          await flushEditorTasks();
        });
      }
    } finally {
      await act(async () => {
        root.unmount();
        await flushEditorTasks();
      });
    }
  });

  it("replays deferred remote updates with full Markdown formatting once isDirty flips back to false", () => {
    const env = useTestDom();
    const root = createRoot(env.container);
    const localMarkdown = "# Local Title\n\n**v1** local";
    const remoteMarkdown = "# Remote Title\n\n**v2** *remote*\n\n- bullet one";
    const editor = new Editor({
      extensions: [StarterKit, Markdown],
      content: localMarkdown,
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

    try {
      act(() => {
        root.render(
          <Harness docVersion={1} incomingMarkdown={localMarkdown} isDirty={false} serverSyncToken="t1" />,
        );
      });
      expect(sanitizeSerializedMarkdown(editor.getMarkdown())).toBe(localMarkdown);

      // While user is dirty, remote v2 arrives -> must NOT overwrite yet
      act(() => {
        root.render(
          <Harness docVersion={2} incomingMarkdown={remoteMarkdown} isDirty={true} serverSyncToken="t2" />,
        );
      });
      expect(sanitizeSerializedMarkdown(editor.getMarkdown())).toBe(localMarkdown);

      // User clears dirty state -> deferred v2 MUST replay with all Markdown structure intact
      act(() => {
        root.render(
          <Harness docVersion={2} incomingMarkdown={remoteMarkdown} isDirty={false} serverSyncToken="t2" />,
        );
      });
      const replayed = sanitizeSerializedMarkdown(editor.getMarkdown());
      expect(replayed).toContain("# Remote Title");
      expect(replayed).toContain("**v2**");
      expect(replayed).toContain("*remote*");
      expect(replayed).toContain("- bullet one");
    } finally {
      act(() => {
        root.unmount();
      });
      editor.destroy();
    }
  });

  it("performs 300-block marquee mousemove with 0 getBoundingClientRect calls via rAF batching and cached rects", () => {
    const env = useTestDom();
    const container = env.container;
    const scrollHost = env.document.createElement("div");
    scrollHost.setAttribute("data-slot", "scroll-area-viewport");
    scrollHost.style.overflowY = "auto";
    const surfaceDiv = env.document.createElement("div");
    const editorMount = env.document.createElement("div");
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
    (env.window as unknown as { requestAnimationFrame: typeof stubRaf }).requestAnimationFrame =
      stubRaf;
    (env.window as unknown as { cancelAnimationFrame: typeof stubCancelRaf }).cancelAnimationFrame =
      stubCancelRaf;

    const surfaceRef: React.RefObject<HTMLDivElement | null> = { current: surfaceDiv };
    const root = createRoot(container);
    try {
      act(() => {
        root.render(<EditorMarqueeSelection editor={editor} surfaceRef={surfaceRef} />);
      });

      // Mousedown in left blank margin (pmRect.left = 50, so x=10 < contentLeft-2)
      act(() => {
        surfaceDiv.dispatchEvent(
          new env.window.MouseEvent("mousedown", {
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
          env.window.dispatchEvent(
            new env.window.MouseEvent("mousemove", {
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
        env.window.dispatchEvent(
          new env.window.MouseEvent("mousemove", {
            buttons: 1,
            clientX: 180,
            clientY: 250,
          }),
        );
        env.window.dispatchEvent(new env.window.MouseEvent("mouseup", { button: 0 }));
      });
      expect(cancelledCount).toBeGreaterThanOrEqual(1);
    } finally {
      act(() => {
        root.unmount();
      });
      editor.destroy();
    }
  });

  it("invokes onUploadError with the thrown error and File when onUploadFile rejects", async () => {
    const env = useTestDom();
    const root = createRoot(env.container);
    const uploadErr = new Error("Upload quota exceeded");
    const failedFile = new env.window.File(["binary"], "diagram.png", {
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
            element: env.document.createElement("div"),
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

    try {
      act(() => {
        root.render(<SyncHarness />);
      });

      await act(async () => {
        triggerFileInsert?.([failedFile]);
        await flushEditorTasks();
      });
      await waitForCondition(
        async () => {
          await act(async () => {
            await flushEditorTasks();
          });
          return capturedErrors.length === 1 && !latestUploading;
        },
        { label: "upload error callback settled" },
      );

      expect(capturedErrors).toHaveLength(1);
      expect(capturedErrors[0]?.error).toBe(uploadErr);
      expect(capturedErrors[0]?.file).toBe(failedFile);
      expect(latestUploading).toBe(false);
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });
});
