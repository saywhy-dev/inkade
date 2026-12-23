import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { asDocumentId, asSpaceId, unescapeTemplateMustaches } from "@inkade/core";
import { Editor } from "@tiptap/react";
import Link from "@tiptap/extension-link";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { InkadeI18nProvider } from "@inkade/i18n";
import { EditorSurfaceContext } from "../core/editor-surface-context.tsx";
import { InkadeHighlightMark } from "../core/extensions/highlight.ts";
import { InkadeWikilinkExtension } from "../core/extensions/wikilink.ts";
import {
  flushEditorTasks,
  installEditorDomEnv,
  waitForCondition,
  type EditorDomEnv,
} from "../test-utils/dom-env.ts";
import {
  createInkadeSmartPasteExtension,
  extractMentionedDocIds,
  InkadeDocMentionExtension,
  RichMarkdownComposer,
  type BareUrlPastePayload,
  type RichMarkdownComposerHandle,
} from "./index.ts";

let domEnv: EditorDomEnv | null = null;
let mountedRoot: Root | null = null;

describe("@inkade/editor/composer", () => {
  beforeEach(() => {
    domEnv = installEditorDomEnv({ locale: "en-US" });
  });

  afterEach(async () => {
    if (mountedRoot) {
      act(() => {
        mountedRoot!.unmount();
      });
      mountedRoot = null;
    }
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
  });

  it("serializes DocMentionNode as canonical wikilinks including untitled [[slug|Display]] and extracts doc IDs", () => {
    const element = document.createElement("div");
    document.body.appendChild(element);
    const editor = new Editor({
      element,
      extensions: [
        StarterKit.configure({ link: false, codeBlock: false }),
        Link.configure({ openOnClick: false, autolink: true, linkOnPaste: false }),
        InkadeHighlightMark,
        InkadeWikilinkExtension,
        InkadeDocMentionExtension,
        Markdown,
      ],
      content: {
        type: "doc",
        content: [
          {
            type: "paragraph",
            content: [
              { type: "text", text: "Review " },
              {
                type: "inkadeDocMention",
                attrs: {
                  id: "doc_1",
                  kind: "article",
                  title: "Roadmap 2026",
                  slug: "roadmap-2026",
                  spaceId: "spc_1",
                },
              },
              { type: "text", text: " and " },
              {
                type: "inkadeDocMention",
                attrs: {
                  id: "doc_2",
                  kind: "outline",
                  title: "",
                  slug: "untitled-abc",
                  spaceId: "spc_1",
                },
              },
            ],
          },
        ],
      },
    });

    try {
      const md = editor.getMarkdown();
      expect(md).toContain("[[Roadmap 2026]]");
      expect(md).toContain("[[untitled-abc|");
      expect(extractMentionedDocIds(editor)).toEqual(["doc_1", "doc_2"]);
    } finally {
      editor.destroy();
    }
  });

  it("preserves template mustaches like {{date}}, {{space}}, and {{title}} outside code", () => {
    const escaped = String.raw`Daily Log for \{\{date\}\} in \{\{space\}\} — ` + "`\\{\\{date\\}\\}`" + String.raw` and \{\{title\}\}`;
    const restored = unescapeTemplateMustaches(escaped);
    expect(restored).toContain("Daily Log for {{date}} in {{space}}");
    expect(restored).toContain("{{title}}");
    expect(restored).toContain("`\\{\\{date\\}\\}`");

    const element = document.createElement("div");
    document.body.appendChild(element);
    const editor = new Editor({
      element,
      extensions: [StarterKit.configure({ link: false }), Markdown],
      content: "Header for {{date}} and {{space}} / {{title}}",
      contentType: "markdown",
    });
    try {
      const roundTripped = unescapeTemplateMustaches(editor.getMarkdown());
      expect(roundTripped).toContain("{{date}}");
      expect(roundTripped).toContain("{{space}}");
      expect(roundTripped).toContain("{{title}}");
    } finally {
      editor.destroy();
    }
  });

  it("raises bare URL paste payload cleanly without touching rich HTML pastes", () => {
    const captured: BareUrlPastePayload[] = [];
    const element = document.createElement("div");
    document.body.appendChild(element);
    const editor = new Editor({
      element,
      extensions: [
        StarterKit.configure({ link: false, codeBlock: false }),
        createInkadeSmartPasteExtension({
          getOptions: () => ({
            onBareUrlPaste: (payload) => captured.push(payload),
          }),
        }),
        Link.configure({ openOnClick: false, autolink: true, linkOnPaste: false }),
        Markdown,
      ],
      content: "",
      contentType: "markdown",
    });

    try {
      let prevented = false;
      const event = {
        clipboardData: {
          files: [],
          getData: (type: string) =>
            type === "text/plain" ? "https://example.com/article" : "",
        },
        preventDefault: () => {
          prevented = true;
        },
      } as unknown as ClipboardEvent;
      let handled = false;
      editor.view.someProp("handlePaste", (fn) => {
        if (fn(editor.view, event, editor.state.doc.slice(0, 0))) {
          handled = true;
          return true;
        }
        return false;
      });
      expect(handled && prevented).toBe(true);
      expect(captured).toHaveLength(1);
      expect(captured[0]?.url).toBe("https://example.com/article");
      expect(editor.getHTML()).toContain('href="https://example.com/article"');
    } finally {
      editor.destroy();
    }
  });

  it("renders SSR HTML cleanly across bordered and borderless presets", () => {
    const html = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <RichMarkdownComposer
          onChange={() => {}}
          preset="inline"
          value="Hello world"
        />
      </InkadeI18nProvider>,
    );
    expect(html).toContain('data-slot="inkade-rich-composer"');
    expect(html).toContain('data-composer-preset="inline"');
    expect(html).toContain('data-composer-variant="bordered"');

    const borderlessHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <RichMarkdownComposer
          onChange={() => {}}
          preset="inline"
          value="Borderless"
          variant="borderless"
        />
      </InkadeI18nProvider>,
    );
    expect(borderlessHtml).toContain('data-composer-variant="borderless"');
    expect(borderlessHtml).toContain("min-h-7");
    expect(borderlessHtml).not.toMatch(/data-slot="inkade-rich-composer-surface"[^>]*style=/);
  });

  it("uses pure static Tailwind min-height classes with zero inline style and syncs editorClassName at runtime", async () => {
    for (const preset of ["inline", "compact", "composer"] as const) {
      for (const variant of ["bordered", "borderless"] as const) {
        for (const minRows of [1, 2, 4, 6, 12] as const) {
          const html = renderToStaticMarkup(
            <InkadeI18nProvider locale="en-US">
              <RichMarkdownComposer
                minRows={minRows}
                onChange={() => {}}
                preset={preset}
                value=""
                variant={variant}
              />
            </InkadeI18nProvider>,
          );
          const surfaceTag = html.match(/<div[^>]*data-slot="inkade-rich-composer-surface"[^>]*>/)?.[0] ?? "";
          expect(surfaceTag).not.toBe("");
          expect(surfaceTag).not.toContain("style=");
          expect(surfaceTag).toMatch(/\bmin-h-\d+\b/);
        }
      }
    }

    const borderlessOne = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <RichMarkdownComposer
          minRows={1}
          onChange={() => {}}
          preset="inline"
          value=""
          variant="borderless"
        />
      </InkadeI18nProvider>,
    );
    const borderedOne = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <RichMarkdownComposer
          minRows={1}
          onChange={() => {}}
          preset="inline"
          value=""
          variant="bordered"
        />
      </InkadeI18nProvider>,
    );
    const borderlessSurface =
      borderlessOne.match(/<div[^>]*data-slot="inkade-rich-composer-surface"[^>]*>/)?.[0] ?? "";
    const borderedSurface =
      borderedOne.match(/<div[^>]*data-slot="inkade-rich-composer-surface"[^>]*>/)?.[0] ?? "";
    expect(borderlessSurface).toContain("min-h-7");
    expect(borderedSurface).toContain("min-h-11");
    expect(borderlessSurface).not.toContain("style=");
    expect(borderedSurface).not.toContain("style=");

    const overrideHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <RichMarkdownComposer
          minHeightClassName="min-h-[320px]"
          minRows={12}
          onChange={() => {}}
          preset="composer"
          value=""
          variant="borderless"
        />
      </InkadeI18nProvider>,
    );
    const overrideSurface =
      overrideHtml.match(/<div[^>]*data-slot="inkade-rich-composer-surface"[^>]*>/)?.[0] ?? "";
    expect(overrideSurface).toContain("min-h-[320px]");
    expect(overrideSurface).not.toContain("min-h-70");

    const container = domEnv!.container;
    const root = createRoot(container);
    mountedRoot = root;

    const renderWithEditorClass = async (editorClassName: string) => {
      await act(async () => {
        root.render(
          <InkadeI18nProvider locale="en-US">
            <RichMarkdownComposer
              editorClassName={editorClassName}
              minRows={1}
              onChange={() => {}}
              preset="inline"
              value="Live sync"
              variant="borderless"
            />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });
    };

    await renderWithEditorClass("composer-class-alpha");
    const pm = await waitForCondition(
      () => container.querySelector<HTMLElement>(".ProseMirror"),
      { label: "ProseMirror mount for editorClassName sync" },
    );
    expect(pm.classList.contains("composer-class-alpha")).toBe(true);

    await renderWithEditorClass("composer-class-beta");
    await waitForCondition(
      () => (pm.classList.contains("composer-class-beta") ? true : null),
      { label: "runtime editorClassName update" },
    );
    expect(pm.classList.contains("composer-class-alpha")).toBe(false);
    expect(pm.classList.contains("composer-class-beta")).toBe(true);
  });

  it("handles inline Enter submit vs Shift+Enter newline, block Cmd+Enter submit, Escape cancel, and IME isComposing guard", async () => {
    const container = domEnv!.container;
    const root = createRoot(container);
    mountedRoot = root;

    const dispatchKey = (
      target: HTMLElement,
      init: KeyboardEventInit & { readonly isComposing?: boolean; readonly keyCode?: number },
    ) => {
      const ev = new KeyboardEvent("keydown", {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      if (init.isComposing) {
        Object.defineProperty(ev, "isComposing", { configurable: true, value: true });
      }
      if (init.keyCode !== undefined) {
        Object.defineProperty(ev, "keyCode", { configurable: true, value: init.keyCode });
      }
      act(() => {
        target.dispatchEvent(ev);
      });
      return ev;
    };

    // 1. Inline preset: Enter submits and parent resets value; Shift+Enter inserts newline without submitting; Escape cancels; IME blocks submit
    const inlineSubmits: Array<{ readonly markdown: string; readonly mentionedDocIds: string[] }> = [];
    let inlineCancels = 0;
    const inlineRefBox: { current: RichMarkdownComposerHandle | null } = { current: null };

    const renderInline = async (val: string) => {
      await act(async () => {
        root.render(
          <InkadeI18nProvider locale="en-US">
            <RichMarkdownComposer
              onCancel={() => {
                inlineCancels += 1;
              }}
              onChange={() => {}}
              onSubmit={(payload) => inlineSubmits.push(payload)}
              preset="inline"
              ref={(h) => {
                inlineRefBox.current = h;
              }}
              value={val}
            />
          </InkadeI18nProvider>,
        );
        await Promise.resolve();
      });
    };

    await renderInline("Quick capture thought");
    const inlinePm = await waitForCondition(
      () => container.querySelector<HTMLElement>(".ProseMirror"),
      { label: "inline ProseMirror mount" },
    );

    // IME composing Enter must NOT submit
    dispatchKey(inlinePm, { key: "Enter", isComposing: true, keyCode: 229 });
    expect(inlineSubmits).toHaveLength(0);

    // Shift+Enter inserts newline / hardBreak instead of submitting
    dispatchKey(inlinePm, { key: "Enter", shiftKey: true });
    expect(inlineSubmits).toHaveLength(0);

    // Plain Enter submits current markdown
    dispatchKey(inlinePm, { key: "Enter" });
    expect(inlineSubmits).toHaveLength(1);
    expect(inlineSubmits[0]?.markdown).toContain("Quick capture thought");

    // Resetting value to "" clears the mounted composer
    await renderInline("");
    expect(inlineRefBox.current?.flushMarkdown().trim()).toBe("");

    // Escape triggers onCancel (unless composing)
    dispatchKey(inlinePm, { key: "Escape", isComposing: true, keyCode: 229 });
    expect(inlineCancels).toBe(0);
    dispatchKey(inlinePm, { key: "Escape" });
    expect(inlineCancels).toBe(1);

    // 2. Block (composer) preset: plain Enter does NOT submit; Cmd+Enter submits; IME blocks trigger & submit
    const blockSubmits: Array<{ readonly markdown: string; readonly mentionedDocIds: string[] }> = [];
    await act(async () => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <RichMarkdownComposer
            onChange={() => {}}
            onSubmit={(payload) => blockSubmits.push(payload)}
            preset="composer"
            value="Block note body"
            workspaceDocs={[
              {
                id: asDocumentId("doc_mention_1"),
                title: "Design Spec",
                slug: "design-spec",
                kind: "article",
                spaceId: asSpaceId("spc_1"),
                excerpt: "Design spec excerpt",
              },
            ]}
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const blockPm = await waitForCondition(
      () => container.querySelector<HTMLElement>(".ProseMirror"),
      { label: "block ProseMirror mount" },
    );

    dispatchKey(blockPm, { key: "Enter" });
    expect(blockSubmits).toHaveLength(0);

    dispatchKey(blockPm, { key: "Enter", metaKey: true, isComposing: true, keyCode: 229 });
    expect(blockSubmits).toHaveLength(0);

    dispatchKey(blockPm, { key: "Enter", metaKey: true });
    expect(blockSubmits).toHaveLength(1);
    expect(blockSubmits[0]?.markdown).toContain("Block note body");
  });

  it("uploads pasted non-image files (PDF, TXT) and inserts clean [filename](url) markdown links alongside images", async () => {
    const container = domEnv!.container;
    const root = createRoot(container);
    mountedRoot = root;

    const uploadedNames: string[] = [];
    const composerRefBox: { current: RichMarkdownComposerHandle | null } = { current: null };
    let seq = 0;

    await act(async () => {
      root.render(
        <InkadeI18nProvider locale="en-US">
          <RichMarkdownComposer
            onChange={() => {}}
            onUploadFile={(file) => {
              seq += 1;
              uploadedNames.push(file.name);
              return Promise.resolve({
                url: `/api/v1/attachments/att_comp_${seq}/download`,
                filename: file.name,
              });
            }}
            preset="composer"
            ref={(h) => {
              composerRefBox.current = h;
            }}
            value=""
          />
        </InkadeI18nProvider>,
      );
      await Promise.resolve();
    });

    const pm = await waitForCondition(
      () => container.querySelector<HTMLElement>(".ProseMirror"),
      { label: "composer ProseMirror mount" },
    );

    const pdfFile = new File(["%PDF-1.4"], "architecture-spec.pdf", { type: "application/pdf" });
    const txtFile = new File(["plain notes"], "notes.txt", { type: "text/plain" });
    const pngFile = new File(["png"], "diagram.png", { type: "image/png" });

    const pasteEvent = new Event("paste", { bubbles: true, cancelable: true }) as unknown as ClipboardEvent;
    Object.defineProperty(pasteEvent, "clipboardData", {
      value: {
        files: [pdfFile, txtFile, pngFile],
        getData: () => "",
      },
    });
    act(() => {
      pm.dispatchEvent(pasteEvent);
    });

    const md = await waitForCondition(
      () => {
        const current = composerRefBox.current?.flushMarkdown() ?? "";
        return current.includes("diagram.png") ? current : null;
      },
      { label: "all uploaded files inserted into markdown" },
    );

    expect(uploadedNames).toEqual(["architecture-spec.pdf", "notes.txt", "diagram.png"]);
    expect(md).toContain("[architecture-spec.pdf](/api/v1/attachments/att_comp_1/download)");
    expect(md).toContain("[notes.txt](/api/v1/attachments/att_comp_2/download)");
    expect(md).toContain("![diagram.png](/api/v1/attachments/att_comp_3/download)");
    expect(md).not.toContain("\\[architecture-spec.pdf");
    const pdfLink = pm.querySelector<HTMLAnchorElement>('a[href="/api/v1/attachments/att_comp_1/download"]');
    expect(pdfLink?.textContent).toBe("architecture-spec.pdf");
  });

  it("inherits enclosing EditorSurfaceContext paperMode (sepia) onto data-paper without leaking into default mode", () => {
    const sepiaHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <EditorSurfaceContext.Provider
          value={{
            theme: "light",
            paperMode: "sepia",
            readOnly: false,
            workspaceDocs: [],
            spaces: [],
          }}
        >
          <RichMarkdownComposer
            onChange={() => {}}
            preset="composer"
            value="Sepia note"
            variant="borderless"
          />
        </EditorSurfaceContext.Provider>
      </InkadeI18nProvider>,
    );

    const composerTag =
      sepiaHtml.match(/<div[^>]*data-slot="inkade-rich-composer"[^>]*>/)?.[0] ?? "";
    expect(composerTag).toContain('data-paper="sepia"');

    const defaultHtml = renderToStaticMarkup(
      <InkadeI18nProvider locale="en-US">
        <RichMarkdownComposer
          onChange={() => {}}
          preset="composer"
          value="Default note"
          variant="borderless"
        />
      </InkadeI18nProvider>,
    );
    expect(defaultHtml).not.toContain('data-paper="sepia"');
  });
});
