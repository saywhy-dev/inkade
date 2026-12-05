import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { Editor } from "@tiptap/react";
import Link from "@tiptap/extension-link";
import { Markdown } from "@tiptap/markdown";
import StarterKit from "@tiptap/starter-kit";
import { JSDOM } from "jsdom";
import { renderToStaticMarkup } from "react-dom/server";
import { InkadeI18nProvider } from "@inkade/i18n";
import { InkadeHighlightMark } from "../article/extensions/highlight.ts";
import { InkadeWikilinkExtension } from "../article/extensions/wikilink.ts";
import { unescapeTemplateMustaches } from "../article/markdown-utils.ts";
import {
  createInkadeSmartPasteExtension,
  extractMentionedDocIds,
  InkadeDocMentionExtension,
  RichMarkdownComposer,
  type BareUrlPastePayload,
} from "./index.ts";

let dom: JSDOM | null = null;
const savedGlobals = new Map<string, PropertyDescriptor | undefined>();
const DOM_KEYS = [
  "window",
  "document",
  "navigator",
  "HTMLElement",
  "Element",
  "Node",
  "Text",
  "DocumentFragment",
  "DOMParser",
  "Range",
  "Selection",
  "MutationObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
] as const;

function installJsdom(): void {
  dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  const win = dom.window;
  for (const key of DOM_KEYS) {
    savedGlobals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const val =
      key === "window"
        ? win
        : key === "requestAnimationFrame"
          ? (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0)
          : key === "cancelAnimationFrame"
            ? (id: number) => clearTimeout(id)
            : (win as unknown as Record<string, unknown>)[key];
    Object.defineProperty(globalThis, key, {
      configurable: true,
      writable: true,
      value: val,
    });
  }
}

function uninstallJsdom(): void {
  dom?.window.close();
  dom = null;
  for (const key of DOM_KEYS) {
    const desc = savedGlobals.get(key);
    if (desc) {
      Object.defineProperty(globalThis, key, desc);
    } else {
      delete (globalThis as unknown as Record<string, unknown>)[key];
    }
  }
  savedGlobals.clear();
}

describe("@inkade/editor/composer", () => {
  beforeEach(() => {
    installJsdom();
  });

  afterEach(() => {
    uninstallJsdom();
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

  it("renders SSR HTML cleanly and forbids static heavy engine or @inkade/sdk imports", () => {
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
    expect(html).toContain("rounded-[var(--radius-control)]");
    expect(html).not.toContain("--radius-input");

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
    expect(borderlessHtml).not.toContain("border-input");

    const composerDir = path.resolve(import.meta.dir);
    for (const file of readdirSync(composerDir)) {
      if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue;
      if (file.endsWith(".test.ts") || file.endsWith(".test.tsx")) continue;
      const content = readFileSync(path.join(composerDir, file), "utf8");
      expect(content).not.toMatch(/from\s+["'](?:mermaid|shiki|katex|rehype-katex|remark-math|@inkade\/sdk)/);
      expect(content).not.toContain("markdown-pipeline.ts");
    }
    expect(existsSync(path.join(composerDir, "index.ts"))).toBe(true);
  });
});
