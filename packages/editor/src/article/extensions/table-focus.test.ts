import { afterEach, describe, expect, it } from "bun:test";
import { TextSelection } from "@tiptap/pm/state";
import { Editor } from "@tiptap/react";
import { flushEditorTasks, installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";
import { createArticleEditorExtensions } from "./create-extensions.ts";

const TABLE_DOC_MARKDOWN = [
  "Intro paragraph before table.",
  "",
  "| Column A | Column B |",
  "| --- | --- |",
  "| Cell 1 | Cell 2 |",
].join("\n");

let domEnv: EditorDomEnv | null = null;
let editor: Editor | null = null;
let savedGlobalMatchMedia: PropertyDescriptor | undefined;

function setCoarsePointer(coarse: boolean): void {
  if (savedGlobalMatchMedia === undefined) {
    savedGlobalMatchMedia = Object.getOwnPropertyDescriptor(globalThis, "matchMedia");
  }
  const stub = (query: string) => ({
    matches: query === "(pointer: coarse)" ? coarse : false,
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  });
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: stub,
  });
  Object.defineProperty(globalThis, "matchMedia", {
    configurable: true,
    writable: true,
    value: stub,
  });
}

function mountTableEditor(options: { readonly editable: boolean; readonly coarsePointer?: boolean }): Editor {
  domEnv = installEditorDomEnv({ locale: "en-US" });
  if (options.coarsePointer !== undefined) {
    setCoarsePointer(options.coarsePointer);
  }
  const host = document.createElement("div");
  document.body.appendChild(host);
  editor = new Editor({
    element: host,
    editable: options.editable,
    extensions: createArticleEditorExtensions({
      emptyDocPlaceholder: "Write...",
      focusedLinePlaceholder: "Slash...",
      getBindingById: () => undefined,
    }),
    content: TABLE_DOC_MARKDOWN,
    contentType: "markdown",
  });
  return editor;
}

describe("FocusableTableView tabindex boundary", () => {
  afterEach(async () => {
    editor?.destroy();
    editor = null;
    await flushEditorTasks();
    domEnv?.cleanup();
    domEnv = null;
    if (savedGlobalMatchMedia) {
      Object.defineProperty(globalThis, "matchMedia", savedGlobalMatchMedia);
    } else {
      Reflect.deleteProperty(globalThis, "matchMedia");
    }
    savedGlobalMatchMedia = undefined;
  });

  it("omits tabindex on .tableWrapper in editable mode so touch taps stay inside table cells", () => {
    const ed = mountTableEditor({ editable: true, coarsePointer: true });
    const wrapper = ed.view.dom.querySelector<HTMLElement>(".tableWrapper");
    expect(wrapper).not.toBeNull();
    expect(wrapper?.hasAttribute("tabindex")).toBe(false);

    const firstTdParagraph = ed.view.dom.querySelector("table tbody td p");
    expect(firstTdParagraph).not.toBeNull();
    const pos = ed.view.posAtDOM(firstTdParagraph!, 0);
    ed.view.dispatch(ed.state.tr.setSelection(TextSelection.near(ed.state.doc.resolve(pos))));
    expect(ed.isActive("table")).toBe(true);
  });

  it("sets tabindex='0' on .tableWrapper in read-only desktop mode and strips it when switched back to editable", () => {
    const ed = mountTableEditor({ editable: false, coarsePointer: false });
    const wrapper = ed.view.dom.querySelector<HTMLElement>(".tableWrapper");
    expect(wrapper).not.toBeNull();
    expect(wrapper?.getAttribute("tabindex")).toBe("0");
    expect(wrapper?.tabIndex).toBe(0);

    ed.setEditable(true, false);
    expect(wrapper?.hasAttribute("tabindex")).toBe(false);

    ed.setEditable(false, false);
    expect(wrapper?.getAttribute("tabindex")).toBe("0");

    // Re-syncs during NodeView/doc updates when editable transitions
    ed.setEditable(true, false);
    ed.commands.setCellAttribute("align", "center");
    expect(wrapper?.hasAttribute("tabindex")).toBe(false);
  });

  it("never sets tabindex on .tableWrapper in read-only coarse-pointer touch mode", () => {
    const ed = mountTableEditor({ editable: false, coarsePointer: true });
    const wrapper = ed.view.dom.querySelector<HTMLElement>(".tableWrapper");
    expect(wrapper).not.toBeNull();
    expect(wrapper?.hasAttribute("tabindex")).toBe(false);
  });
});
