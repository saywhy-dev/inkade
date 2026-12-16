import "../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { act, createElement, useRef } from "react";
import { INKADE_UI_OVERLAY_ATTR, OVERLAY_OWNER_ATTR, useOverlayDismiss } from "@inkade/ui";
import {
  installWebDomHarness,
  type WebDomHarness,
} from "../test-utils/dom-harness.ts";
import { renderWithApp } from "../test-utils/render-with-app.tsx";
import {
  flushActiveSaveHandlers,
  hasActiveModalDialogInDom,
  hasActiveOverlayInDom,
  hasActivePopupMenuInDom,
  isEditableEventTarget,
  useAppShortcut,
  useSaveFlushHandler,
  useShortcutScopeClaim,
} from "./shortcuts.ts";

let activeHarness: WebDomHarness | null = null;

afterEach(() => {
  activeHarness?.cleanup();
  activeHarness = null;
});

function withDom(run: (doc: Document) => void): void {
  activeHarness = installWebDomHarness({ locale: "en-US" });
  run(activeHarness.document);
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

  it("supports overlayOwnerId self-exclusion without hiding nested sub-overlays", () => {
    withDom((doc) => {
      const drawer = doc.createElement("div");
      drawer.setAttribute("role", "dialog");
      drawer.setAttribute(OVERLAY_OWNER_ATTR, "side-peek-drawer");
      doc.body.appendChild(drawer);

      expect(hasActiveOverlayInDom()).toBe(true);
      expect(hasActiveOverlayInDom("side-peek-drawer")).toBe(false);

      const nestedPopover = doc.createElement("div");
      nestedPopover.setAttribute(INKADE_UI_OVERLAY_ATTR, "true");
      drawer.appendChild(nestedPopover);

      expect(hasActiveOverlayInDom("side-peek-drawer")).toBe(true);

      nestedPopover.remove();
      expect(hasActiveOverlayInDom("side-peek-drawer")).toBe(false);

      const otherDialog = doc.createElement("div");
      otherDialog.setAttribute("role", "dialog");
      doc.body.appendChild(otherDialog);
      expect(hasActiveOverlayInDom("side-peek-drawer")).toBe(true);
    });
  });

  it("wires useAppShortcut overlayOwnerId, useSaveFlushHandler, and useOverlayDismiss consistently", async () => {
    activeHarness = installWebDomHarness({ locale: "en-US" });
    const doc = activeHarness.document;
    const events: string[] = [];

    function HarnessComponent({
      popoverOpen,
      onClosePopover,
    }: {
      readonly popoverOpen: boolean;
      readonly onClosePopover: () => void;
    }): React.ReactElement {
      const popoverRef = useRef<HTMLDivElement | null>(null);
      useSaveFlushHandler(() => events.push("flush"), true);
      useOverlayDismiss({ open: popoverOpen, onClose: onClosePopover, surfaceRef: popoverRef });
      useAppShortcut({
        overlayOwnerId: "side-peek-drawer",
        onKeyDown: (e) => {
          if (e.key === "e") events.push("shortcut:e");
        },
      });
      return popoverOpen
        ? createElement(
            "div",
            { "data-inkade-ui-overlay": "true", "data-testid": "custom-overlay", ref: popoverRef },
            "popover",
          )
        : createElement("div");
    }

    const ownerDialog = doc.createElement("div");
    ownerDialog.setAttribute("role", "dialog");
    ownerDialog.setAttribute(OVERLAY_OWNER_ATTR, "side-peek-drawer");
    doc.body.appendChild(ownerDialog);

    let popoverOpen = false;
    const handle = await renderWithApp(
      createElement(HarnessComponent, {
        onClosePopover: () => {
          popoverOpen = false;
        },
        popoverOpen: false,
      }),
      { container: activeHarness.container },
    );

    try {
      act(() => {
        activeHarness!.window.dispatchEvent(
          new activeHarness!.window.KeyboardEvent("keydown", { key: "e", bubbles: true }),
        );
      });
      expect(events).toEqual(["shortcut:e"]);

      popoverOpen = true;
      await handle.rerender(
        createElement(HarnessComponent, {
          onClosePopover: () => {
            popoverOpen = false;
          },
          popoverOpen: true,
        }),
      );

      act(() => {
        activeHarness!.window.dispatchEvent(
          new activeHarness!.window.KeyboardEvent("keydown", { key: "e", bubbles: true }),
        );
      });
      expect(events).toEqual(["shortcut:e"]);

      const insideEl = doc.querySelector('[data-testid="custom-overlay"]');
      expect(insideEl).not.toBeNull();
      act(() => {
        insideEl!.dispatchEvent(
          new activeHarness!.window.MouseEvent("pointerdown", { bubbles: true }),
        );
      });
      expect(popoverOpen).toBe(true);

      act(() => {
        doc.body.dispatchEvent(
          new activeHarness!.window.MouseEvent("pointerdown", { bubbles: true }),
        );
      });
      expect(popoverOpen).toBe(false);

      popoverOpen = true;
      await handle.rerender(
        createElement(HarnessComponent, {
          onClosePopover: () => {
            popoverOpen = false;
          },
          popoverOpen: true,
        }),
      );
      act(() => {
        doc.dispatchEvent(
          new activeHarness!.window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
        );
      });
      expect(popoverOpen).toBe(false);

      act(() => {
        flushActiveSaveHandlers();
      });
      expect(events).toContain("flush");
    } finally {
      await handle.unmount();
    }
  });

  it("supports document target in bindings mode and enforces priority in onKeyDown mode", async () => {
    activeHarness = installWebDomHarness({ locale: "en-US" });
    const doc = activeHarness.document;
    const events: string[] = [];

    function HarnessComponent({
      claimActive,
      listenerPriority,
    }: {
      readonly claimActive: boolean;
      readonly listenerPriority: number;
    }): React.ReactElement | null {
      useShortcutScopeClaim({
        enabled: true,
        keys: ["k"],
        priority: 10,
        isActive: () => claimActive,
      });
      useAppShortcut({
        target: doc,
        bindings: {
          "g d": (event) => {
            event.preventDefault();
            events.push("doc:g d");
          },
        },
      });
      useAppShortcut({
        priority: listenerPriority,
        onKeyDown: (event) => {
          if (event.key === "k") {
            events.push(`keydown:k:${listenerPriority}`);
          }
        },
      });
      return null;
    }

    const handle = await renderWithApp(
      createElement(HarnessComponent, { claimActive: true, listenerPriority: 0 }),
      { container: activeHarness.container },
    );
    try {
      act(() => {
        doc.dispatchEvent(
          new activeHarness!.window.KeyboardEvent("keydown", { key: "g", bubbles: true }),
        );
        doc.dispatchEvent(
          new activeHarness!.window.KeyboardEvent("keydown", { key: "d", bubbles: true }),
        );
      });
      expect(events).toEqual(["doc:g d"]);

      // Priority 0 onKeyDown is blocked by active priority-10 scope claim
      act(() => {
        activeHarness!.window.dispatchEvent(
          new activeHarness!.window.KeyboardEvent("keydown", { key: "k", bubbles: true }),
        );
      });
      expect(events).toEqual(["doc:g d"]);

      // Equal or higher listener priority is allowed, and deactivating claim also unblocks
      await handle.rerender(
        createElement(HarnessComponent, { claimActive: true, listenerPriority: 15 }),
      );
      act(() => {
        activeHarness!.window.dispatchEvent(
          new activeHarness!.window.KeyboardEvent("keydown", { key: "k", bubbles: true }),
        );
      });
      expect(events).toEqual(["doc:g d", "keydown:k:15"]);

      await handle.rerender(
        createElement(HarnessComponent, { claimActive: false, listenerPriority: 0 }),
      );
      act(() => {
        activeHarness!.window.dispatchEvent(
          new activeHarness!.window.KeyboardEvent("keydown", { key: "k", bubbles: true }),
        );
      });
      expect(events).toEqual(["doc:g d", "keydown:k:15", "keydown:k:0"]);
    } finally {
      await handle.unmount();
    }
  });
});
