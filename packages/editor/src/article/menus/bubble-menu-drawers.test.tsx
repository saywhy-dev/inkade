import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  asDocumentId,
  asSpaceId,
  asThreadBindingId,
  asWorkspaceId,
  type AdeThreadBinding,
} from "@inkade/core";
import { enUS, InkadeI18nProvider, t } from "@inkade/i18n";
import { Editor } from "@tiptap/react";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createInkadeBaseExtensions } from "../../index.ts";
import { COMMENT_COLOR_SPECS } from "../../core/marginalia-colors.ts";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../../test-utils/dom-env.ts";
import { AdeInlineResultBody } from "./AdeInlinePreviewPanel.tsx";
import {
  BubbleMenuDrawer,
  type BubbleDrawerState,
  CLOSED_BUBBLE_DRAWER,
  resolveSelectionBubbleFlipOptions,
  useSelectionBubbleController,
} from "./BubbleMenuDrawers.tsx";

function setNativeInputValue(input: HTMLInputElement, value: string): void {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input, value);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

function findButtonByText(root: ParentNode, text: string): HTMLButtonElement | undefined {
  return [...root.querySelectorAll<HTMLButtonElement>("button")].find((btn) =>
    btn.textContent?.includes(text),
  );
}

describe("BubbleMenuDrawers and AdeInlineResultBody", () => {
  let domEnv: EditorDomEnv | null = null;
  let root: Root | null = null;
  let editor: Editor | null = null;

  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
    domEnv.window.scrollBy = () => {};
  });

  afterEach(async () => {
    if (root) {
      const current = root;
      root = null;
      await act(async () => {
        current.unmount();
        await Promise.resolve();
      });
    }
    editor?.destroy();
    editor = null;
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("drives BubbleMenuDrawer across turn, highlight, link validation/apply/remove, and note panels", async () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Selected text inside article</p>",
    });
    editor.commands.setTextSelection({ from: 1, to: 9 });

    expect(resolveSelectionBubbleFlipOptions(editorHost, editorHost).boundary?.length).toBe(2);
    expect(resolveSelectionBubbleFlipOptions(null, undefined).padding).toBe(12);

    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;

    const highlights: Array<{ quote: string; color: string }> = [];
    const createdComments: Array<{ quote: string; color: string; bodyMarkdown?: string | undefined }> = [];
    let latestDrawer: BubbleDrawerState = CLOSED_BUBBLE_DRAWER;

    function Harness({
      initialDrawer,
      disabled = false,
      hasActiveLink = false,
    }: {
      initialDrawer: BubbleDrawerState;
      disabled?: boolean;
      hasActiveLink?: boolean;
    }): React.ReactElement {
      const controller = useSelectionBubbleController(editor!, disabled, editorHost);
      const [drawer, setDrawer] = React.useState<BubbleDrawerState>(initialDrawer);
      React.useEffect(() => {
        setDrawer(initialDrawer);
      }, [initialDrawer]);
      latestDrawer = controller.drawer;
      return (
        <div data-controller-kind={latestDrawer.kind}>
          <BubbleMenuDrawer
            drawer={drawer}
            editor={editor!}
            hasActiveLink={hasActiveLink}
            onCreateComment={(payload) => createdComments.push(payload)}
            onHighlightSelection={(payload) => highlights.push(payload)}
            setDrawer={setDrawer}
          />
        </div>
      );
    }

    const renderState = async (initialDrawer: BubbleDrawerState, disabled = false, hasActiveLink = false) => {
      await act(async () => {
        mountRoot.render(
          <InkadeI18nProvider locale="en-US">
            <Harness disabled={disabled} hasActiveLink={hasActiveLink} initialDrawer={initialDrawer} />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });
    };

    // 1. Closed & turn panels
    await renderState(CLOSED_BUBBLE_DRAWER, true);
    expect(domEnv!.container.querySelector("[data-slot='editor-bubble-turn-panel']")).toBeNull();

    await renderState({ kind: "turn" }, false);
    const turnPanel = domEnv!.container.querySelector("[data-slot='editor-bubble-turn-panel']");
    expect(turnPanel).not.toBeNull();
    await act(async () => {
      turnPanel!.querySelector("button")?.click();
      await Promise.resolve();
    });

    // 2. Highlight panel (swatch + eraser)
    await renderState({ kind: "highlight" });
    const firstSwatchLabel = t(COMMENT_COLOR_SPECS[0]!.i18nKey);
    const swatchBtn = domEnv!.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${firstSwatchLabel}"]`,
    );
    expect(swatchBtn).not.toBeNull();
    await act(async () => {
      swatchBtn!.click();
      await Promise.resolve();
    });
    expect(createdComments.length).toBeGreaterThanOrEqual(1);

    // Note color picker buttons also work inside "note" panel & direct mark fallback without onCreateComment
    const colorPanelBtn = domEnv!.container.querySelector<HTMLButtonElement>(
      `button[aria-label="${enUS.editor.bubbleHighlightClear}"]`,
    );
    expect(colorPanelBtn).toBeNull();
    await renderState({ kind: "highlight" });
    await act(async () => {
      domEnv!.container
        .querySelector<HTMLButtonElement>(`button[aria-label="${enUS.editor.bubbleHighlightClear}"]`)
        ?.click();
      await Promise.resolve();
    });

    // 3. Link panel (invalid URL shows error, valid URL sets link, remove link clears)
    await renderState({ kind: "link", draft: "javascript:alert(1)", error: null }, false, true);
    const linkPanel = domEnv!.container.querySelector("form[data-slot='editor-bubble-link-panel']");
    expect(linkPanel).not.toBeNull();
    await act(async () => {
      linkPanel!.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(domEnv!.container.textContent).toContain(enUS.validation.urlInvalid);

    const linkInput = linkPanel!.querySelector<HTMLInputElement>(
      `input[placeholder="${enUS.editor.bubbleLinkPlaceholder}"]`,
    );
    await act(async () => {
      setNativeInputValue(linkInput!, "https://inkade.example.com");
      await Promise.resolve();
    });
    await act(async () => {
      domEnv!.container
        .querySelector("form[data-slot='editor-bubble-link-panel']")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(editor.getHTML()).toContain("https://inkade.example.com");

    await renderState({ kind: "link", draft: "https://inkade.example.com", error: null }, false, true);
    await act(async () => {
      findButtonByText(domEnv!.container, enUS.editor.bubbleRemoveLink)?.click();
      await Promise.resolve();
    });

    // 4. Note panel (color select, input, submit, Escape)
    await renderState({
      kind: "note",
      quote: "Selected",
      prefixContext: "",
      suffixContext: " text",
      color: COMMENT_COLOR_SPECS[0]!.color,
      draft: "",
    });
    const noteInput = domEnv!.container.querySelector<HTMLInputElement>(
      `input[placeholder="${enUS.reader.notePlaceholder}"]`,
    );
    expect(noteInput).not.toBeNull();
    await act(async () => {
      setNativeInputValue(noteInput!, "Verify benchmark citation");
      await Promise.resolve();
    });
    await act(async () => {
      noteInput!.closest("form")!.dispatchEvent(
        new Event("submit", { bubbles: true, cancelable: true }),
      );
      await Promise.resolve();
    });
    expect(createdComments.some((c) => c.bodyMarkdown === "Verify benchmark citation")).toBe(true);

    // 5. Note panel supports structured @agent selection when bindings exist
    const noteBinding: AdeThreadBinding = {
      id: asThreadBindingId("bnd_note_1"),
      workspaceId: asWorkspaceId("ws_default"),
      spaceId: asSpaceId("spc_default"),
      target: { entityType: "document", entityId: asDocumentId("doc_1") },
      targetTitle: "Doc 1",
      anchor: null,
      adeKind: "codex",
      externalWorkspaceId: null,
      externalThreadId: "thr_note_1",
      deepLink: null,
      title: "Note Agent",
      status: "running",
      lastSummary: null,
      unreadResult: false,
      lastSyncedAt: "2026-12-01T00:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
      activities: [],
      lastAckAt: null,
      cancelRequestedAt: null,
      leaseExpiresAt: null,
      releasedAt: null,
    };
    const mentionCreated: unknown[] = [];
    function MentionNoteHarness() {
      const [drawer, setDrawer] = React.useState<BubbleDrawerState>({
        kind: "note",
        quote: "Selected",
        prefixContext: "",
        suffixContext: " text",
        color: COMMENT_COLOR_SPECS[0]!.color,
        draft: "",
      });
      return (
        <BubbleMenuDrawer
          bindings={[noteBinding]}
          drawer={drawer}
          editor={editor!}
          hasActiveLink={false}
          onCreateComment={(payload) => mentionCreated.push(payload)}
          setDrawer={setDrawer}
        />
      );
    }
    await act(async () => {
      mountRoot.render(
        <InkadeI18nProvider locale="en-US">
          <MentionNoteHarness />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });
    const mentionNoteInput = domEnv!.container.querySelector<HTMLInputElement>(
      `input[placeholder="${enUS.reader.notePlaceholder}"]`,
    )!;
    await act(async () => {
      setNativeInputValue(mentionNoteInput, "Check @note");
      await Promise.resolve();
    });
    const mentionOpt = domEnv!.container.querySelector<HTMLButtonElement>(
      `[data-testid="marginalia-agent-mention-option-${noteBinding.id}"]`,
    );
    expect(mentionOpt).not.toBeNull();
    await act(async () => {
      mentionOpt?.click();
      await Promise.resolve();
    });
    await act(async () => {
      domEnv!.container
        .querySelector("form[data-slot='editor-bubble-note-panel']")!
        .dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
      await Promise.resolve();
    });
    expect(mentionCreated[0]).toMatchObject({
      mentionBindingId: noteBinding.id,
    });
  });

  it("renders AdeInlineResultBody error/running/preview states and inserts or replaces editor content", async () => {
    const editorHost = domEnv!.document.createElement("div");
    domEnv!.document.body.appendChild(editorHost);
    editor = new Editor({
      element: editorHost,
      extensions: createInkadeBaseExtensions({ preset: "full" }),
      content: "<p>Original paragraph text.</p>",
    });

    const mountRoot = createRoot(domEnv!.container);
    root = mountRoot;
    let openedSettings = 0;
    let discarded = 0;
    let closed = 0;
    const regens: Array<{ action: string; instruction: string }> = [];

    const renderPreview = async (
      requestState: Parameters<typeof AdeInlineResultBody>[0]["requestState"],
    ) => {
      await act(async () => {
        mountRoot.render(
          <InkadeI18nProvider locale="en-US">
            <AdeInlineResultBody
              editor={editor!}
              onClose={() => {
                closed += 1;
              }}
              onDiscard={() => {
                discarded += 1;
              }}
              onOpenAiSettings={() => {
                openedSettings += 1;
              }}
              onRegenerate={(action, instruction) => regens.push({ action, instruction })}
              requestState={requestState}
              selectionRange={{ from: 1, to: 18 }}
            />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });
    };

    // Error state with settings CTA
    await renderPreview({
      phase: "error",
      action: "polish",
      instruction: "Polish",
      message: "API key missing",
      needsSettings: true,
    });
    expect(domEnv!.container.textContent).toContain("API key missing");
    await act(async () => {
      findButtonByText(domEnv!.container, enUS.editor.aiOpenSettingsCta)?.click();
      await Promise.resolve();
    });
    expect(openedSettings).toBe(1);
    expect(closed).toBe(1);

    // Running state
    await renderPreview({
      phase: "running",
      action: "polish",
      instruction: "Polish",
      preview: "Streaming chunk...",
    });
    expect(domEnv!.container.textContent).toContain("Streaming chunk...");

    // Preview state: discard, regenerate, insert below, replace
    await renderPreview({
      phase: "preview",
      action: "concise",
      instruction: "Tighten",
      preview: "Concise rewrite",
    });
    await act(async () => {
      findButtonByText(domEnv!.container, enUS.editor.aiDiscard)?.click();
      findButtonByText(domEnv!.container, enUS.editor.aiRegenerate)?.click();
      findButtonByText(domEnv!.container, enUS.editor.aiInsertBelow)?.click();
      await Promise.resolve();
    });
    expect(discarded).toBe(1);
    expect(regens).toEqual([{ action: "concise", instruction: "Tighten" }]);
    expect(editor.getMarkdown()).toContain("Concise rewrite");

    await renderPreview({
      phase: "preview",
      action: "polish",
      instruction: "Polish",
      preview: "Replaced text",
    });
    await act(async () => {
      findButtonByText(domEnv!.container, enUS.editor.aiAcceptReplace)?.click();
      await Promise.resolve();
    });
    expect(editor.getMarkdown()).toContain("Replaced text");
    expect(closed).toBe(3);
  });
});
