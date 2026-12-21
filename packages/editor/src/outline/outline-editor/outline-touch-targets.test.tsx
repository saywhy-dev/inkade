import { afterEach, describe, expect, it } from "bun:test";
import { asDocumentId, asOutlineNodeId, type OutlineNode } from "@inkade/core";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";
import { ProseMirrorOutlineEditor } from "../ProseMirrorOutlineEditor.tsx";

let activeEnv: EditorDomEnv | null = null;

function setupOutlineDom(): EditorDomEnv {
  activeEnv = installEditorDomEnv({
    html: "<!doctype html><html><body><div id='outline-root'></div></body></html>",
    locale: "en-US",
  });
  return activeEnv;
}

afterEach(() => {
  activeEnv?.cleanup();
  activeEnv = null;
});

function makeNode(): OutlineNode {
  return {
    id: asOutlineNodeId("nod_touch_1"),
    documentId: asDocumentId("doc_touch_1"),
    parentNodeId: null,
    orderKey: "a0",
    contentMarkdown: "Touch target row",
    noteMarkdown: "",
    contentText: "Touch target row",
    checked: null,
    collapsed: false,
    authorType: "human",
    authorId: null,
    sourceBindingId: null,
    mirrorOfNodeId: null,
    rolledOverToDocId: null,
    deletedAt: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    noteText: "",
    mirrorCount: null,
    embeddedEntity: null,
  };
}

describe("Outline item touch targets", () => {
  it("gives the 16px drag grip a real 24px box on narrow or coarse-pointer viewports", async () => {
    const env = setupOutlineDom();
    const container = env.document.getElementById("outline-root");
    if (!container) throw new Error("missing outline root");
    const root = createRoot(container);
    try {
      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_touch_1")}
            nodes={[makeNode()]}
            onBatchMutate={() => Promise.resolve()}
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });

      const grip = container.querySelector<HTMLButtonElement>("[data-outline-handle]");
      expect(grip).not.toBeNull();
      // A real 24x24 box (not an overlapping ::after halo) keeps the grip 1:1 with the chevron
      // that shares the gutter, so the neighbour never loses its own taps.
      expect(grip?.className).toContain("max-md:min-h-6");
      expect(grip?.className).toContain("max-md:min-w-6");
      expect(grip?.className).toContain("pointer-coarse:min-h-6");
      expect(grip?.className).toContain("pointer-coarse:min-w-6");
      expect(grip?.hasAttribute("data-touch-expand")).toBe(false);

      const menuTrigger = container.querySelector<HTMLButtonElement>("[data-outline-menu-trigger]");
      expect(menuTrigger).not.toBeNull();
      expect(menuTrigger?.getAttribute("aria-haspopup")).toBe("menu");
      await act(async () => {
        menuTrigger?.click();
        await Promise.resolve();
      });
      expect(env.document.querySelector('[data-inkade-node-menu="true"]')).not.toBeNull();

      await act(async () => {
        root.render(
          <ProseMirrorOutlineEditor
            documentId={asDocumentId("doc_touch_1")}
            nodes={[makeNode()]}
            onBatchMutate={() => Promise.resolve()}
            readOnly
            syncDebounceMs={0}
          />,
        );
        await Promise.resolve();
      });
      expect(
        container.querySelector<HTMLButtonElement>("[data-outline-menu-trigger]")?.style.display,
      ).toBe("none");
    } finally {
      act(() => {
        root.unmount();
      });
    }
  });
});
