import { describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import { isEditableEventTarget } from "./shortcuts.ts";

function withDom(run: (doc: Document) => void): void {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const prevElement = globalThis.Element;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevHTMLInputElement = globalThis.HTMLInputElement;
  const prevHTMLTextAreaElement = globalThis.HTMLTextAreaElement;
  const prevHTMLSelectElement = globalThis.HTMLSelectElement;

  Object.assign(globalThis, {
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    HTMLSelectElement: dom.window.HTMLSelectElement,
  });

  try {
    run(dom.window.document);
  } finally {
    Object.assign(globalThis, {
      Element: prevElement,
      HTMLElement: prevHTMLElement,
      HTMLInputElement: prevHTMLInputElement,
      HTMLTextAreaElement: prevHTMLTextAreaElement,
      HTMLSelectElement: prevHTMLSelectElement,
    });
  }
}

describe("shortcuts isEditableEventTarget", () => {
  it("returns true for interactive controls like <button role='checkbox'> and other native/ARIA widgets", () => {
    withDom((doc) => {
      const btnCheckbox = doc.createElement("button");
      btnCheckbox.setAttribute("role", "checkbox");
      const innerSpan = doc.createElement("span");
      btnCheckbox.appendChild(innerSpan);
      doc.body.appendChild(btnCheckbox);

      const plainBtn = doc.createElement("button");
      const switchEl = doc.createElement("div");
      switchEl.setAttribute("role", "switch");
      const menuItem = doc.createElement("div");
      menuItem.setAttribute("role", "menuitem");
      const optionEl = doc.createElement("div");
      optionEl.setAttribute("role", "option");
      const tabEl = doc.createElement("div");
      tabEl.setAttribute("role", "tab");
      const anchor = doc.createElement("a");
      anchor.setAttribute("href", "/docs/doc_1");
      const details = doc.createElement("details");
      const summary = doc.createElement("summary");
      details.appendChild(summary);
      const plainDiv = doc.createElement("div");

      doc.body.append(plainBtn, switchEl, menuItem, optionEl, tabEl, anchor, details, plainDiv);

      expect(isEditableEventTarget(btnCheckbox)).toBe(true);
      expect(isEditableEventTarget(innerSpan)).toBe(true);
      expect(isEditableEventTarget(plainBtn)).toBe(true);
      expect(isEditableEventTarget(switchEl)).toBe(true);
      expect(isEditableEventTarget(menuItem)).toBe(true);
      expect(isEditableEventTarget(optionEl)).toBe(true);
      expect(isEditableEventTarget(tabEl)).toBe(true);
      expect(isEditableEventTarget(anchor)).toBe(true);
      expect(isEditableEventTarget(summary)).toBe(true);
      expect(isEditableEventTarget(plainDiv)).toBe(false);
    });
  });
});
