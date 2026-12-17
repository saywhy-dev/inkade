import { afterEach, describe, expect, test } from "bun:test";
import React, { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { EditorPortal } from "../../core/EditorPortal.tsx";
import { stopAtomNodeViewEvent } from "../../core/extensions/atom-node-view-helpers.ts";
import { flushEditorTasks, installEditorDomEnv, type EditorDomEnv } from "../../test-utils/dom-env.ts";
import {
  resolveEditorDomAnchor,
  shouldAllowFloatingMenuFocus,
} from "./floating-menu-helpers.ts";

let activeEnv: EditorDomEnv | null = null;
let activeRoot: Root | null = null;

afterEach(async () => {
  if (activeRoot) {
    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  await flushEditorTasks();
  activeEnv?.cleanup();
  activeEnv = null;
});

describe("EditorPortal skin/contrast/sepia scoping & floating menu focus", () => {
  test("propagates data-skin, data-fixed-light, data-icon-pack, inkade-paper-sepia, and data-inkade-ui-overlay per editor anchor without a global singleton", async () => {
    activeEnv = installEditorDomEnv({
      html: `<!doctype html><html><body>
        <div data-skin="linear" data-icon-pack="solar" id="first">
          <div data-skin="sketch" data-fixed-light="true" data-icon-pack="lucide" class="inkade-paper-sepia" id="second">
            <div class="ProseMirror" id="editor-a"></div>
          </div>
        </div>
        <div data-skin="xp" data-paper="sepia" data-icon-pack="phosphor" id="third">
          <div class="ProseMirror" id="editor-b"></div>
        </div>
        <div id="portal-mount"></div>
      </body></html>`,
    });

    const editorA = activeEnv.document.getElementById("editor-a")!;
    const editorB = activeEnv.document.getElementById("editor-b")!;
    const mount = activeEnv.document.getElementById("portal-mount")!;
    activeRoot = createRoot(mount);

    await act(async () => {
      activeRoot!.render(
        React.createElement(
          React.Fragment,
          null,
          React.createElement(EditorPortal, {
            anchor: editorA,
            testId: "portal-a",
            children: React.createElement("span", null, "A"),
          }),
          React.createElement(EditorPortal, {
            anchor: editorB,
            testId: "portal-b",
            children: React.createElement("span", null, "B"),
          }),
        ),
      );
      await Promise.resolve();
    });

    expect(activeEnv.document.getElementById("inkade-bubble-portal-root")).toBeNull();

    const portalA = activeEnv.document.querySelector('[data-testid="portal-a"]');
    expect(portalA?.getAttribute("data-skin")).toBe("sketch");
    expect(portalA?.getAttribute("data-fixed-light")).toBe("true");
    expect(portalA?.getAttribute("data-icon-pack")).toBe("lucide");
    expect(portalA?.getAttribute("data-inkade-ui-overlay")).toBe("true");
    expect(portalA?.getAttribute("data-inkade-portal")).toBe("true");
    expect(portalA?.className).toContain("inkade-paper-sepia");

    const portalB = activeEnv.document.querySelector('[data-testid="portal-b"]');
    expect(portalB?.getAttribute("data-skin")).toBe("xp");
    expect(portalB?.getAttribute("data-fixed-light")).toBeNull();
    expect(portalB?.getAttribute("data-icon-pack")).toBe("phosphor");
    expect(portalB?.getAttribute("data-inkade-ui-overlay")).toBe("true");
    expect(portalB?.className).toContain("inkade-paper-sepia");

    expect(resolveEditorDomAnchor(null)).toBeNull();
  });

  test("shouldAllowFloatingMenuFocus permits INPUT, TEXTAREA, SELECT, and [contenteditable] while blocking plain chrome", () => {
    activeEnv = installEditorDomEnv({
      html: `<!doctype html><html><body>
        <div id="menu">
          <input id="inp" />
          <textarea id="ta"></textarea>
          <select id="sel"><option>A</option></select>
          <div id="ce-true" contenteditable="true"><span id="ce-child">text</span></div>
          <div id="ce-false" contenteditable="false"><span id="ce-false-child">locked</span></div>
          <button id="btn" type="button">Bold</button>
        </div>
      </body></html>`,
    });

    expect(shouldAllowFloatingMenuFocus(activeEnv.document.getElementById("inp"))).toBe(true);
    expect(shouldAllowFloatingMenuFocus(activeEnv.document.getElementById("ta"))).toBe(true);
    expect(shouldAllowFloatingMenuFocus(activeEnv.document.getElementById("sel"))).toBe(true);
    expect(shouldAllowFloatingMenuFocus(activeEnv.document.getElementById("ce-child"))).toBe(true);
    expect(shouldAllowFloatingMenuFocus(activeEnv.document.getElementById("ce-false-child"))).toBe(false);
    expect(shouldAllowFloatingMenuFocus(activeEnv.document.getElementById("btn"))).toBe(false);
    expect(shouldAllowFloatingMenuFocus(null)).toBe(false);
  });

  test("stopAtomNodeViewEvent stops events inside interactive controls and nested contenteditable while allowing outer wrapper clicks and drags", () => {
    activeEnv = installEditorDomEnv({
      html: `<!doctype html><html><body>
        <div class="ProseMirror" contenteditable="true">
          <div id="atom" contenteditable="false">
            <button id="btn" type="button"><svg id="icon"></svg></button>
            <span id="role-btn" role="button"><span id="role-label">Edit</span></span>
            <div id="nested-ce" contenteditable="true"><p id="nested-p">Note</p></div>
            <div id="plain-surface">Click to select node</div>
          </div>
        </div>
      </body></html>`,
    });

    const icon = activeEnv.document.getElementById("icon")!;
    const roleLabel = activeEnv.document.getElementById("role-label")!;
    const nestedP = activeEnv.document.getElementById("nested-p")!;
    const plain = activeEnv.document.getElementById("plain-surface")!;

    expect(stopAtomNodeViewEvent({ event: new activeEnv.window.MouseEvent("mousedown", { bubbles: true }) })).toBe(false);
    const iconClick = new activeEnv.window.MouseEvent("mousedown", { bubbles: true });
    Object.defineProperty(iconClick, "target", { value: icon });
    expect(stopAtomNodeViewEvent({ event: iconClick })).toBe(true);

    const roleClick = new activeEnv.window.MouseEvent("click", { bubbles: true });
    Object.defineProperty(roleClick, "target", { value: roleLabel });
    expect(stopAtomNodeViewEvent({ event: roleClick })).toBe(true);

    const nestedKey = new activeEnv.window.KeyboardEvent("keydown", { key: "Enter", bubbles: true });
    Object.defineProperty(nestedKey, "target", { value: nestedP });
    expect(stopAtomNodeViewEvent({ event: nestedKey })).toBe(true);

    const plainClick = new activeEnv.window.MouseEvent("mousedown", { bubbles: true });
    Object.defineProperty(plainClick, "target", { value: plain });
    expect(stopAtomNodeViewEvent({ event: plainClick })).toBe(false);

    const plainDrag = new activeEnv.window.Event("dragstart", { bubbles: true });
    Object.defineProperty(plainDrag, "target", { value: plain });
    expect(stopAtomNodeViewEvent({ event: plainDrag })).toBe(false);
  });
});
