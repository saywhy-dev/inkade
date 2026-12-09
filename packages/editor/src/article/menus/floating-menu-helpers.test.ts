import { describe, expect, test } from "bun:test";
import { installEditorDomEnv } from "../../test-utils/dom-env.ts";
import {
  getActiveInkadeSkin,
  getBubbleMenuPortalTarget,
  resolveEditorDomAnchor,
} from "./floating-menu-helpers.ts";

describe("floating menu skin scoping", () => {
  test("resolves the nearest [data-skin] ancestor of the editor instead of the first in the document", () => {
    const env = installEditorDomEnv({
      html: `<!doctype html><html><body>
        <div data-skin="linear" id="first">
          <div data-skin="sketch" id="second"><div class="ProseMirror" id="editor"></div></div>
        </div>
        <div data-skin="xp" id="third"></div>
      </body></html>`,
    });
    try {
      const editor = env.document.getElementById("editor")!;
      expect(getActiveInkadeSkin(editor)).toBe("sketch");
      expect(getActiveInkadeSkin(env.document.getElementById("third"))).toBe("xp");
      // No anchor keeps the previous document-wide fallback behaviour.
      expect(getActiveInkadeSkin()).toBe("linear");

      const portal = getBubbleMenuPortalTarget(editor);
      expect(portal.getAttribute("data-skin")).toBe("sketch");
      expect(portal.id).toBe("inkade-bubble-portal-root");

      getBubbleMenuPortalTarget(env.document.getElementById("third"));
      expect(getBubbleMenuPortalTarget(editor).getAttribute("data-skin")).toBe("sketch");
    } finally {
      env.cleanup();
    }
  });

  test("radio skin swatches are never picked up as the active surface skin", () => {
    const env = installEditorDomEnv({
      html: `<!doctype html><html><body>
        <div data-skin="inkade" role="radio">swatch</div>
        <div data-skin="mastra"><div id="editor"></div></div>
      </body></html>`,
    });
    try {
      expect(getActiveInkadeSkin(env.document.getElementById("editor"))).toBe("mastra");
      expect(getActiveInkadeSkin()).toBe("mastra");
      expect(resolveEditorDomAnchor(null)).toBeNull();
    } finally {
      env.cleanup();
    }
  });
});
