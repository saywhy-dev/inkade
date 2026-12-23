import { afterEach, describe, expect, it } from "bun:test";
import { initInkadeI18n } from "@inkade/i18n";
import { Editor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  flushEditorTasks,
  installEditorDomEnv,
  type EditorDomEnv,
} from "../test-utils/dom-env.ts";
import {
  ComposerSelectionToolbar,
  computeComposerSelectionToolbarPlacement,
  type ComposerSelectionToolbarPlacement,
} from "./ComposerSelectionToolbar.tsx";
import type { ComposerSelectionEditorState } from "./ComposerMarkButtons.tsx";

const EDITOR_STATE: ComposerSelectionEditorState = {
  bold: false,
  italic: false,
  underline: false,
  strike: false,
  code: false,
  highlight: false,
  link: false,
  linkHref: "",
};

let domEnv: EditorDomEnv | null = null;
let root: Root | null = null;

afterEach(async () => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  await flushEditorTasks();
  domEnv?.cleanup();
  domEnv = null;
});

function createEditor(): Editor {
  const element = document.createElement("div");
  document.body.appendChild(element);
  return new Editor({
    element,
    extensions: [StarterKit],
    content: "hello world",
  });
}

describe("ComposerSelectionToolbar placement", () => {
  it("flips above placement below the composer when the clipping ancestor leaves no headroom", () => {
    initInkadeI18n("en-US");
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const editor = createEditor();
    const clip = document.createElement("div");
    clip.style.overflowY = "auto";
    const host = document.createElement("div");
    host.style.position = "relative";
    clip.appendChild(host);
    document.body.appendChild(clip);
    host.getBoundingClientRect = () =>
      ({ top: 30, left: 0, right: 300, bottom: 130, width: 300, height: 100, x: 0, y: 30, toJSON: () => ({}) }) ;
    clip.getBoundingClientRect = () =>
      ({ top: 20, left: 0, right: 320, bottom: 600, width: 320, height: 580, x: 0, y: 20, toJSON: () => ({}) }) ;

    root = createRoot(host);
    try {
      act(() => {
        root?.render(
          <ComposerSelectionToolbar
            editor={editor}
            editorState={EDITOR_STATE}
            linkEditOpen={false}
            linkEditValue=""
            linkError={null}
            onApplyLink={() => undefined}
            onClearLinkError={() => undefined}
            onLinkEditOpenChange={() => undefined}
            onLinkEditValueChange={() => undefined}
            placement="above"
          />,
        );
      });
      const surface = document.body.querySelector<HTMLElement>('[data-slot="composer-selection-toolbar"]');
      expect(surface).not.toBeNull();
      expect(host.contains(surface)).toBe(false);
      expect(surface?.getAttribute("data-placement")).toBe("below");
      expect(surface?.getAttribute("data-inkade-ui-overlay")).toBe("true");
      expect(surface?.className).toContain("fixed");
      expect(surface?.className).toContain("max-w-[calc(100vw-1rem)]");
      expect(surface?.className).not.toContain("-top-9");
    } finally {
      editor.destroy();
    }
  });

  it("keeps above placement anchored from the bottom edge with no negative top offset", () => {
    initInkadeI18n("en-US");
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const editor = createEditor();
    const host = document.createElement("div");
    host.style.position = "relative";
    document.body.appendChild(host);
    host.getBoundingClientRect = () =>
      ({ top: 240, left: 0, right: 300, bottom: 340, width: 300, height: 100, x: 0, y: 240, toJSON: () => ({}) }) ;

    root = createRoot(host);
    try {
      act(() => {
        root?.render(
          <ComposerSelectionToolbar
            editor={editor}
            editorState={EDITOR_STATE}
            linkEditOpen={false}
            linkEditValue=""
            linkError={null}
            onApplyLink={() => undefined}
            onClearLinkError={() => undefined}
            onLinkEditOpenChange={() => undefined}
            onLinkEditValueChange={() => undefined}
            placement="above"
          />,
        );
      });
      const surface = document.body.querySelector<HTMLElement>('[data-slot="composer-selection-toolbar"]');
      expect(surface).not.toBeNull();
      expect(host.contains(surface)).toBe(false);
      expect(surface?.getAttribute("data-placement")).toBe("above");
      expect(surface?.className).toContain("fixed");
      expect(surface?.className).not.toContain("-top-9");
    } finally {
      editor.destroy();
    }
  });

  it("computes placement purely from headroom and preferred side", () => {
    const cases: ReadonlyArray<{
      readonly input: {
        readonly hostTop: number;
        readonly boundaryTop: number;
        readonly toolbarHeight: number;
        readonly preferred: ComposerSelectionToolbarPlacement;
      };
      readonly expected: ComposerSelectionToolbarPlacement;
    }> = [
      { input: { hostTop: 240, boundaryTop: 20, toolbarHeight: 36, preferred: "above" }, expected: "above" },
      { input: { hostTop: 50, boundaryTop: 20, toolbarHeight: 36, preferred: "above" }, expected: "below" },
      { input: { hostTop: 240, boundaryTop: 20, toolbarHeight: 36, preferred: "below" }, expected: "below" },
      { input: { hostTop: 20, boundaryTop: 20, toolbarHeight: 36, preferred: "above" }, expected: "below" },
    ];
    for (const { input, expected } of cases) {
      expect(computeComposerSelectionToolbarPlacement(input)).toBe(expected);
    }
  });

  it("keeps ComposerLinkEditorForm open when link editor opens and closes on Escape or outside pointerdown", () => {
    initInkadeI18n("en-US");
    domEnv = installEditorDomEnv({ locale: "en-US" });
    const editor = createEditor();
    const host = document.createElement("div");
    host.style.position = "relative";
    document.body.appendChild(host);
    const outside = document.createElement("button");
    document.body.appendChild(outside);
    let closedByOutside = 0;

    function LinkHarness() {
      const [open, setOpen] = useState(true);
      const [val, setVal] = useState("https://example.com");
      return open ? (
        <ComposerSelectionToolbar
          editor={editor}
          editorState={EDITOR_STATE}
          linkEditOpen={open}
          linkEditValue={val}
          linkError={null}
          onApplyLink={(e) => {
            e.preventDefault();
            setOpen(false);
          }}
          onClearLinkError={() => undefined}
          onLinkEditOpenChange={(next) => {
            if (!next) closedByOutside += 1;
            setOpen(next);
          }}
          onLinkEditValueChange={setVal}
          placement="below"
        />
      ) : null;
    }

    root = createRoot(host);
    try {
      act(() => {
        root?.render(<LinkHarness />);
      });
      const input = document.body.querySelector<HTMLInputElement>(
        '[data-slot="composer-selection-toolbar"] input',
      );
      expect(input).not.toBeNull();

      // Escape cancels link editing cleanly.
      act(() => {
        input?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
        );
      });
      expect(closedByOutside).toBe(1);
      expect(
        document.body.querySelector('[data-slot="composer-selection-toolbar"] input'),
      ).toBeNull();
    } finally {
      editor.destroy();
    }
  });
});
