import { describe, expect, it } from "bun:test";
import { Extension } from "@tiptap/react";
import CodeBlock from "@tiptap/extension-code-block";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { installEditorDomEnv } from "../../test-utils/dom-env.ts";
import {
  buildCodeBlockViewportKey,
  InkadeCodeBlockExtension,
  inkadeShikiHighlightKey,
  readCodeBlockSourceText,
} from "./code-block.ts";

interface CapturedObserver {
  callback: IntersectionObserverCallback;
  targets: Element[];
}

/** Same plugin factory as the production extension, without mounting the React NodeView. */
const ShikiPluginProbe = Extension.create({
  name: "shikiPluginProbe",
  addProseMirrorPlugins() {
    return (
      InkadeCodeBlockExtension.config.addProseMirrorPlugins?.call({
        name: "codeBlock",
        options: InkadeCodeBlockExtension.options,
        storage: {},
        editor: this.editor,
        type: this.editor.schema.nodes.codeBlock!,
        parent: () => [],
      }) ?? []
    );
  },
});

function deferredCard(code: string): HTMLDivElement {
  const card = document.createElement("div");
  card.setAttribute("data-type", "inkade-code-block");
  card.setAttribute("data-language", "typescript");
  card.setAttribute("data-code-deferred", "true");
  card.innerHTML =
    '<div data-code-header="true"><span>typescript</span></div>' +
    `<pre><code data-node-view-content="">${code}</code></pre>`;
  return card;
}

function fullCard(code: string): HTMLDivElement {
  const card = deferredCard(code);
  card.removeAttribute("data-code-deferred");
  card.querySelector("[data-code-header]")?.insertAdjacentHTML("beforeend", "<button>Copy</button>");
  return card;
}

describe("lazy Shiki highlight keys must match the NodeView source DOM", () => {
  it("highlights an off-screen TypeScript block after the deferred NodeView card intersects the viewport", async () => {
    const env = installEditorDomEnv({
      html: "<!doctype html><body><div id='editor'></div></body>",
    });
    const observers: CapturedObserver[] = [];
    const originalIO = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, "IntersectionObserver", {
      configurable: true,
      writable: true,
      value: class {
        callback: IntersectionObserverCallback;
        targets: Element[] = [];
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
          observers.push(this);
        }
        observe(target: Element) {
          this.targets.push(target);
        }
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
    });

    const code = "const viewportProbeDeferred = 1;";
    let editor: Editor | null = null;
    try {
      const mount = env.document.getElementById("editor")!;
      editor = new Editor({
        element: mount,
        extensions: [StarterKit.configure({ codeBlock: false }), CodeBlock, ShikiPluginProbe],
        content: `<pre><code class="language-typescript">${code}</code></pre>`,
      });

      const card = deferredCard(code);
      editor.view.dom.appendChild(card);
      const plugin = inkadeShikiHighlightKey.get(editor.state)!;
      plugin.spec.view?.(editor.view);
      expect(observers.length).toBeGreaterThan(0);
      const observer = observers.at(-1)!;
      expect(observer.targets).toContain(card);

      observer.callback(
        [{ isIntersecting: true, target: card } as unknown as IntersectionObserverEntry],
        observer as unknown as IntersectionObserver,
      );

      await Bun.sleep(500);
      const decorations = inkadeShikiHighlightKey.getState(editor.state);
      const found = decorations?.find(0, editor.state.doc.content.size) ?? [];
      expect(JSON.stringify(found)).toContain("inkade-shiki-token");
    } finally {
      editor?.destroy();
      Object.defineProperty(globalThis, "IntersectionObserver", {
        configurable: true,
        writable: true,
        value: originalIO,
      });
      env.cleanup();
    }
  });

  it("re-highlights an already-activated block after switching to an unloaded language", async () => {
    const env = installEditorDomEnv({
      html: "<!doctype html><body><div id='editor'></div></body>",
    });
    const observers: CapturedObserver[] = [];
    const originalIO = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, "IntersectionObserver", {
      configurable: true,
      writable: true,
      value: class {
        callback: IntersectionObserverCallback;
        targets: Element[] = [];
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
          observers.push(this);
        }
        observe(target: Element) {
          this.targets.push(target);
        }
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
    });

    const first = "const switchProbe = 1;";
    const next = "val switchProbe = 2;";
    let editor: Editor | null = null;
    try {
      const mount = env.document.getElementById("editor")!;
      editor = new Editor({
        element: mount,
        extensions: [StarterKit.configure({ codeBlock: false }), CodeBlock, ShikiPluginProbe],
        content: `<pre><code class="language-typescript">${first}</code></pre>`,
      });

      const card = deferredCard(first);
      editor.view.dom.appendChild(card);
      const plugin = inkadeShikiHighlightKey.get(editor.state)!;
      plugin.spec.view?.(editor.view);
      const observer = observers.at(-1)!;
      observer.callback(
        [{ isIntersecting: true, target: card } as unknown as IntersectionObserverEntry],
        observer as unknown as IntersectionObserver,
      );
      await Bun.sleep(500);
      const baseline = inkadeShikiHighlightKey.getState(editor.state)?.find(0, editor.state.doc.content.size) ?? [];
      expect(JSON.stringify(baseline)).toContain("inkade-shiki-token");

      // In-place block update to a grammar that has not been loaded yet.
      editor.commands.setContent(`<pre><code class="language-kotlin">${next}</code></pre>`);
      card.setAttribute("data-language", "kotlin");
      card.querySelector("code")!.textContent = next;
      editor.view.dispatch(editor.state.tr);

      await Bun.sleep(1200);
      const after = inkadeShikiHighlightKey.getState(editor.state)?.find(0, editor.state.doc.content.size) ?? [];
      expect(JSON.stringify(after)).toContain("inkade-shiki-token");
      expect(after.length).toBeGreaterThan(0);
    } finally {
      editor?.destroy();
      Object.defineProperty(globalThis, "IntersectionObserver", {
        configurable: true,
        writable: true,
        value: originalIO,
      });
      env.cleanup();
    }
  });

  it("ignores the language chip and Copy button text of a full NodeView card when building the key", async () => {
    const env = installEditorDomEnv({
      html: "<!doctype html><body><div id='editor'></div></body>",
    });
    const observers: CapturedObserver[] = [];
    const originalIO = globalThis.IntersectionObserver;
    Object.defineProperty(globalThis, "IntersectionObserver", {
      configurable: true,
      writable: true,
      value: class {
        callback: IntersectionObserverCallback;
        targets: Element[] = [];
        constructor(callback: IntersectionObserverCallback) {
          this.callback = callback;
          observers.push(this);
        }
        observe(target: Element) {
          this.targets.push(target);
        }
        unobserve() {}
        disconnect() {}
        takeRecords() {
          return [];
        }
      },
    });

    const code = "const viewportProbeFull = 2;";
    expect(buildCodeBlockViewportKey("typescript", code)).toBe(`typescript\0${code}`);
    expect(readCodeBlockSourceText(fullCard(code))).toBe(code);
    let editor: Editor | null = null;
    try {
      const mount = env.document.getElementById("editor")!;
      editor = new Editor({
        element: mount,
        extensions: [StarterKit.configure({ codeBlock: false }), CodeBlock, ShikiPluginProbe],
        content: `<pre><code class="language-typescript">${code}</code></pre>`,
      });

      const card = fullCard(code);
      editor.view.dom.appendChild(card);
      const plugin = inkadeShikiHighlightKey.get(editor.state)!;
      plugin.spec.view?.(editor.view);
      const observer = observers.at(-1)!;
      expect(observer.targets).toContain(card);

      observer.callback(
        [{ isIntersecting: true, target: card } as unknown as IntersectionObserverEntry],
        observer as unknown as IntersectionObserver,
      );

      await Bun.sleep(500);
      const decorations = inkadeShikiHighlightKey.getState(editor.state);
      const found = decorations?.find(0, editor.state.doc.content.size) ?? [];
      expect(JSON.stringify(found)).toContain("inkade-shiki-token");
    } finally {
      editor?.destroy();
      Object.defineProperty(globalThis, "IntersectionObserver", {
        configurable: true,
        writable: true,
        value: originalIO,
      });
      env.cleanup();
    }
  });
});
