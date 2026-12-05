import { describe, expect, it } from "bun:test";
import { JSDOM } from "jsdom";
import {
  hasActiveModalDialogInDom,
  hasActiveOverlayInDom,
  hasActivePopupMenuInDom,
  isEditableEventTarget,
} from "./shortcuts.ts";

function withDom(run: (doc: Document) => void): void {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const prevDocument = Object.getOwnPropertyDescriptor(globalThis, "document");
  const prevElement = globalThis.Element;
  const prevHTMLElement = globalThis.HTMLElement;
  const prevHTMLInputElement = globalThis.HTMLInputElement;
  const prevHTMLTextAreaElement = globalThis.HTMLTextAreaElement;
  const prevHTMLSelectElement = globalThis.HTMLSelectElement;

  Object.assign(globalThis, {
    document: dom.window.document,
    Element: dom.window.Element,
    HTMLElement: dom.window.HTMLElement,
    HTMLInputElement: dom.window.HTMLInputElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
    HTMLSelectElement: dom.window.HTMLSelectElement,
  });

  try {
    run(dom.window.document);
  } finally {
    if (prevDocument) {
      Object.defineProperty(globalThis, "document", prevDocument);
    } else {
      Reflect.deleteProperty(globalThis, "document");
    }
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

describe("shortcuts overlay detection", () => {
  it("ignores passive toast, tooltip, hover-card, and preview-card popups while detecting blocking popovers and dialogs", () => {
    withDom((doc) => {
      for (const passiveKind of ["toast", "tooltip", "hover-card", "preview-card"]) {
        doc.body.innerHTML = "";
        const passiveEl = doc.createElement("div");
        passiveEl.setAttribute("data-control-family", "popup");
        passiveEl.setAttribute("data-open", "");
        passiveEl.setAttribute("data-popup-kind", passiveKind);
        doc.body.appendChild(passiveEl);

        expect(hasActivePopupMenuInDom()).toBe(false);
        expect(hasActiveModalDialogInDom()).toBe(false);
        expect(hasActiveOverlayInDom()).toBe(false);
      }

      for (const role of ["dialog", "alertdialog"] as const) {
        doc.body.innerHTML = "";
        const toastEl = doc.createElement("div");
        toastEl.setAttribute("role", role);
        toastEl.setAttribute("data-control-family", "popup");
        toastEl.setAttribute("data-open", "");
        toastEl.setAttribute("data-popup-kind", "toast");
        doc.body.appendChild(toastEl);

        expect(hasActivePopupMenuInDom()).toBe(false);
        expect(hasActiveModalDialogInDom()).toBe(false);
        expect(hasActiveOverlayInDom()).toBe(false);
      }

      doc.body.innerHTML = "";
      const popoverEl = doc.createElement("div");
      popoverEl.setAttribute("data-control-family", "popup");
      popoverEl.setAttribute("data-open", "");
      popoverEl.setAttribute("data-popup-kind", "popover");
      doc.body.appendChild(popoverEl);

      expect(hasActivePopupMenuInDom()).toBe(true);
      expect(hasActiveModalDialogInDom()).toBe(false);
      expect(hasActiveOverlayInDom()).toBe(true);

      doc.body.innerHTML = "";
      const dialogEl = doc.createElement("div");
      dialogEl.setAttribute("data-control-family", "popup");
      dialogEl.setAttribute("data-open", "");
      dialogEl.setAttribute("data-popup-kind", "dialog");
      doc.body.appendChild(dialogEl);

      expect(hasActivePopupMenuInDom()).toBe(false);
      expect(hasActiveModalDialogInDom()).toBe(true);
      expect(hasActiveOverlayInDom()).toBe(true);

      for (const role of ["dialog", "alertdialog"] as const) {
        doc.body.innerHTML = "";
        const roleDialogEl = doc.createElement("div");
        roleDialogEl.setAttribute("role", role);
        doc.body.appendChild(roleDialogEl);

        expect(hasActivePopupMenuInDom()).toBe(false);
        expect(hasActiveModalDialogInDom()).toBe(true);
        expect(hasActiveOverlayInDom()).toBe(true);
      }
    });
  });
});
