import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Markdown } from "@tiptap/markdown";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import * as Y from "yjs";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import type { TriggerMatch } from "../types.ts";
import { useArticleEditorSync, type ArticleMarkdownEmitter } from "./use-article-editor-sync.ts";

let domEnv: EditorDomEnv | null = null;
let activeRoot: Root | null = null;
let activeEditor: Editor | null = null;

interface SyncProbeProps {
  readonly docId: string;
  readonly docVersion: number;
  readonly incomingMarkdown: string;
  readonly serverSyncToken?: string | number | undefined;
  readonly hasVersionConflict?: boolean | undefined;
  readonly isDirty?: boolean | undefined;
  readonly readOnly?: boolean | undefined;
  readonly yjsFragment?: Y.XmlFragment | null | undefined;
  readonly editor: Editor;
  readonly onChangeMarkdown?: ((markdown: string) => void) | undefined;
  readonly onSourceDraft?: ((next: string) => void) | undefined;
  readonly onTriggerCleared?: (() => void) | undefined;
}

describe("useArticleEditorSync conflict lock, doc switch isolation, yjs guard & pagehide flush", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    if (activeRoot) {
      act(() => {
        activeRoot!.unmount();
      });
      activeRoot = null;
    }
    if (activeEditor) {
      activeEditor.destroy();
      activeEditor = null;
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  function createLiveEditor(initialMarkdown: string): Editor {
    const el = document.createElement("div");
    document.body.appendChild(el);
    const editor = new Editor({
      element: el,
      extensions: [StarterKit.configure({ link: false }), Markdown],
      content: initialMarkdown,
      contentType: "markdown",
    });
    activeEditor = editor;
    return editor;
  }

  async function mountSyncHook(initial: SyncProbeProps) {
    const root = createRoot(domEnv!.container);
    activeRoot = root;
    let hookApi!: ReturnType<typeof useArticleEditorSync>;
    let lastEmittedRefOut!: React.RefObject<string>;

    function Probe(props: SyncProbeProps) {
      const onChangeRef = useRef(props.onChangeMarkdown);
      onChangeRef.current = props.onChangeMarkdown;
      const lastEmittedRef = useRef(props.incomingMarkdown);
      lastEmittedRefOut = lastEmittedRef;
      const markdownEmitterRef = useRef<ArticleMarkdownEmitter | null>(null);
      const fileInsertRef = useRef<(files: File[], pos?: number) => void>(() => {});
      const triggerMatchRef = useRef<TriggerMatch | null>(null);

      hookApi = useArticleEditorSync({
        docId: props.docId,
        docVersion: props.docVersion,
        incomingMarkdown: props.incomingMarkdown,
        serverSyncToken: props.serverSyncToken,
        hasVersionConflict: props.hasVersionConflict ?? false,
        isDirty: props.isDirty ?? false,
        readOnly: props.readOnly ?? false,
        mode: "rich",
        sourceDraft: props.incomingMarkdown,
        setSourceDraft: (next) => props.onSourceDraft?.(next),
        yjsFragment: props.yjsFragment ?? null,
        editor: props.editor,
        onChangeMarkdown: props.onChangeMarkdown,
        onChangeMarkdownRef: onChangeRef,
        lastEmittedMarkdownRef: lastEmittedRef,
        markdownEmitterRef,
        fileInsertRef,
        clearTrigger: () => {
          triggerMatchRef.current = null;
          props.onTriggerCleared?.();
        },
        triggerMatchRef,
        setAiSelectionRange: () => {},
      });

      return null;
    }

    let current = initial;
    const render = async (patch: Partial<SyncProbeProps> = {}) => {
      current = { ...current, ...patch };
      await act(async () => {
        root.render(<Probe {...current} />);
        await Promise.resolve();
      });
    };

    await render();
    return {
      render,
      getApi: () => hookApi,
      getLastEmitted: () => lastEmittedRefOut.current,
    };
  }

  it("blocks external overwrite while hasVersionConflict is true and allows sync once cleared", async () => {
    const editor = createLiveEditor("Local draft v1");
    const mounted = await mountSyncHook({
      docId: "doc_conflict",
      docVersion: 1,
      incomingMarkdown: "Local draft v1",
      hasVersionConflict: true,
      editor,
    });

    // External version bump arrives while conflict banner is active -> must NOT clobber editor
    await mounted.render({
      docVersion: 2,
      incomingMarkdown: "Server overwrite v2",
      hasVersionConflict: true,
    });
    expect(editor.getMarkdown().trim()).toBe("Local draft v1");

    // Once conflict is resolved and a fresh token arrives, server update applies
    await mounted.render({
      docVersion: 3,
      serverSyncToken: "sync_3",
      incomingMarkdown: "Resolved server v3",
      hasVersionConflict: false,
    });
    expect(editor.getMarkdown().trim()).toBe("Resolved server v3");
  });

  it("prevents cross-document content leakage on docId switch and flushes Doc A under its own callback", async () => {
    const editor = createLiveEditor("Doc A initial");
    const docAEmissions: string[] = [];
    const docBEmissions: string[] = [];
    let triggerCleared = 0;

    const mounted = await mountSyncHook({
      docId: "doc_A",
      docVersion: 1,
      incomingMarkdown: "Doc A initial",
      editor,
      onChangeMarkdown: (md) => docAEmissions.push(md),
      onTriggerCleared: () => {
        triggerCleared += 1;
      },
    });

    // Simulate user editing Doc A and scheduling debounced emit
    editor.commands.setContent("Doc A unsaved edit", { contentType: "markdown", emitUpdate: false });
    mounted.getApi().markdownEmitter.emitDebounced(editor);
    expect(mounted.getApi().markdownEmitter.isPending()).toBe(true);

    // Switch immediately to Doc B before the 260ms debounce fires
    await mounted.render({
      docId: "doc_B",
      docVersion: 1,
      incomingMarkdown: "Doc B fresh content",
      onChangeMarkdown: (md) => docBEmissions.push(md),
    });

    expect(editor.getMarkdown().trim()).toBe("Doc B fresh content");
    expect(docBEmissions).toEqual([]);
    expect(triggerCleared).toBeGreaterThanOrEqual(1);
    // Wait past debounce window to ensure no delayed Doc A write leaks into Doc B
    await new Promise((r) => setTimeout(r, 310));
    expect(docBEmissions).toEqual([]);
    // If Doc A flushed on teardown, it only ever went to Doc A's callback, never Doc B's
    for (const md of docAEmissions) {
      expect(md).toContain("Doc A");
    }
  });

  it("skips markdown setContent overwrites when non-empty yjsFragment owns collaborative state", async () => {
    const editor = createLiveEditor("Collaborative Yjs text");
    const ydoc = new Y.Doc();
    const fragment = ydoc.getXmlFragment("default");
    const paragraph = new Y.XmlElement("paragraph");
    paragraph.insert(0, [new Y.XmlText("Live Yjs content")]);
    fragment.insert(0, [paragraph]);

    const mounted = await mountSyncHook({
      docId: "doc_yjs",
      docVersion: 1,
      incomingMarkdown: "Collaborative Yjs text",
      yjsFragment: fragment,
      editor,
    });

    await mounted.render({
      docVersion: 2,
      incomingMarkdown: "Stale HTTP markdown snapshot",
      yjsFragment: fragment,
    });

    expect(editor.getMarkdown().trim()).toBe("Collaborative Yjs text");
  });

  it("flushes pending debounced edits immediately on window pagehide", async () => {
    const editor = createLiveEditor("Initial content");
    const emitted: string[] = [];

    const mounted = await mountSyncHook({
      docId: "doc_pagehide",
      docVersion: 1,
      incomingMarkdown: "Initial content",
      editor,
      onChangeMarkdown: (md) => emitted.push(md),
    });

    editor.commands.setContent("Flushed on pagehide", {
      contentType: "markdown",
      emitUpdate: false,
    });
    mounted.getApi().markdownEmitter.emitDebounced(editor);
    expect(emitted).toEqual([]);

    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });

    expect(emitted).toEqual(["Flushed on pagehide"]);
    expect(mounted.getApi().markdownEmitter.isPending()).toBe(false);
  });
});
