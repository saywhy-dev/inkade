import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { Markdown } from "@tiptap/markdown";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { act, useMemo, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  flushEditorTasks,
  installEditorDomEnv,
  waitForCondition,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import type { AdeInlineActionSelection } from "../menus/AdeInlineActionMenu.tsx";
import { sanitizeSerializedMarkdown } from "../markdown-utils.ts";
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
  readonly editor: Editor;
  readonly onChangeMarkdown?: ((markdown: string) => void) | undefined;
  readonly onSourceDraft?: ((next: string) => void) | undefined;
  readonly onTriggerCleared?: (() => void) | undefined;
}

describe("useArticleEditorSync conflict lock, doc switch isolation, dirty replay, upload errors & pagehide flush", () => {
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
        setLookupSelectionRange: () => {},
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

  it("replays deferred remote updates with full Markdown formatting once isDirty flips back to false", () => {
    const localMarkdown = "# Local Title\n\n**v1** local";
    const remoteMarkdown = "# Remote Title\n\n**v2** *remote*\n\n- bullet one";
    const editor = createLiveEditor(localMarkdown);
    const root = createRoot(domEnv!.container);
    activeRoot = root;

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
        setLookupSelectionRange: () => {},
      });
      return <div data-testid="draft">{sourceDraft}</div>;
    }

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
  });

  it("invokes onUploadError with the thrown error and File when onUploadFile rejects", async () => {
    const root = createRoot(domEnv!.container);
    activeRoot = root;
    const uploadErr = new Error("Upload quota exceeded");
    const failedFile = new domEnv!.window.File(["binary"], "diagram.png", {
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

      const editor = useMemo(() => createLiveEditor("Initial"), []);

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
        setLookupSelectionRange: () => {},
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

  it("applies remote sync updates on clean documents even when initial markdown has trailing newline", async () => {
    const editor = createLiveEditor("Initial collaborative paragraph.\n");

    const mounted = await mountSyncHook({
      docId: "doc_trailing_nl",
      docVersion: 1,
      serverSyncToken: "2026-12-07T00:00:00.000Z",
      incomingMarkdown: "Initial collaborative paragraph.\n",
      editor,
    });

    await mounted.render({
      docVersion: 2,
      serverSyncToken: "2026-12-07T00:01:00.000Z",
      incomingMarkdown: "Initial collaborative paragraph.\n\nRemote sync payload.\n",
    });

    expect(editor.getMarkdown()).toContain("Remote sync payload.");
  });

  it("suppresses ghost emits across debounce, flushMarkdown, and pagehide teardown when only serializer normalization differs", async () => {
    const rawIncoming = "* Bullet item";
    const editor = createLiveEditor(rawIncoming);
    expect(sanitizeSerializedMarkdown(editor.getMarkdown())).not.toBe(rawIncoming);
    const emitted: string[] = [];

    const mounted = await mountSyncHook({
      docId: "doc_no_ghost_emit",
      docVersion: 1,
      incomingMarkdown: rawIncoming,
      editor,
      onChangeMarkdown: (md) => emitted.push(md),
    });

    // 1. Debounced emit without any real user edit
    mounted.getApi().markdownEmitter.emitDebounced(editor);
    await new Promise((r) => setTimeout(r, 310));
    expect(emitted).toEqual([]);

    // 2. Imperative flushMarkdown returns sanitized canonical markdown without emitting a ghost save
    expect(mounted.getApi().flushMarkdown().trim()).toBe("- Bullet item");
    expect(emitted).toEqual([]);

    // 3. pagehide teardown while pendingEmitRef is true
    mounted.getApi().markdownEmitter.emitDebounced(editor);
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(emitted).toEqual([]);

    // 4. Real user edit must still emit normally
    editor.commands.setContent("- Bullet item edited", {
      contentType: "markdown",
      emitUpdate: false,
    });
    mounted.getApi().flushMarkdown();
    expect(emitted).toHaveLength(1);
    expect(emitted[0]?.trim()).toBe("- Bullet item edited");
  });

  it("emits undo back to the initial content after a saved edit is echoed back by the server", async () => {
    const initial = "Initial paragraph";
    const modified = "Modified paragraph";
    const editor = createLiveEditor(initial);
    const emitted: string[] = [];

    const mounted = await mountSyncHook({
      docId: "doc_undo_after_echo",
      docVersion: 1,
      incomingMarkdown: initial,
      editor,
      onChangeMarkdown: (md) => emitted.push(md),
    });

    // User edits -> emit modified
    editor.commands.setContent(modified, { contentType: "markdown", emitUpdate: false });
    mounted.getApi().flushMarkdown();
    expect(emitted.map((m) => m.trim())).toEqual([modified]);

    // Server echoes back the saved edit (version 2)
    await mounted.render({ docVersion: 2, incomingMarkdown: modified, serverSyncToken: "v2" });

    // User presses Undo back to the initial text -> MUST emit across flushMarkdown, debounce, and pagehide
    emitted.length = 0;
    editor.commands.setContent(initial, { contentType: "markdown", emitUpdate: false });
    mounted.getApi().flushMarkdown();
    expect(emitted.map((m) => m.trim())).toEqual([initial]);

    // Reset echo state back to v2 modified, undo again, verify debounced emit fires
    await mounted.render({ docVersion: 3, incomingMarkdown: modified, serverSyncToken: "v3" });
    emitted.length = 0;
    editor.commands.setContent(modified, { contentType: "markdown", emitUpdate: false });
    mounted.getApi().flushMarkdown();
    await mounted.render({ docVersion: 4, incomingMarkdown: modified, serverSyncToken: "v4" });
    emitted.length = 0;
    editor.commands.setContent(initial, { contentType: "markdown", emitUpdate: false });
    mounted.getApi().markdownEmitter.emitDebounced(editor);
    await new Promise((r) => setTimeout(r, 310));
    expect(emitted.map((m) => m.trim())).toEqual([initial]);

    // Verify pagehide teardown also emits undo after server echo
    editor.commands.setContent(modified, { contentType: "markdown", emitUpdate: false });
    mounted.getApi().flushMarkdown();
    await mounted.render({ docVersion: 5, incomingMarkdown: modified, serverSyncToken: "v5" });
    emitted.length = 0;
    editor.commands.setContent(initial, { contentType: "markdown", emitUpdate: false });
    mounted.getApi().markdownEmitter.emitDebounced(editor);
    act(() => {
      window.dispatchEvent(new Event("pagehide"));
    });
    expect(emitted.map((m) => m.trim())).toEqual([initial]);
  });
});
