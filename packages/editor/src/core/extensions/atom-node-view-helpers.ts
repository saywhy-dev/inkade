import {
  ReactNodeViewRenderer,
  type ReactNodeViewProps,
  type ReactNodeViewRendererOptions,
} from "@tiptap/react";
import type { ComponentType } from "react";

const INTERACTIVE_NODE_CONTROL_SELECTOR = [
  "input",
  "textarea",
  "select",
  "button",
  "a[href]",
  "label",
  '[role="button"]',
  '[role="checkbox"]',
  '[role="switch"]',
  '[role="menuitem"]',
  '[role="option"]',
  '[role="tab"]',
  '[data-inkade-ui-overlay="true"]',
  '[data-stop-event="true"]',
].join(", ");

/**
 * Shared ProseMirror `stopEvent` predicate for atomic and interactive NodeViews.
 * Keeps pointer, keyboard, and composition events inside interactive controls
 * (buttons, form fields, nested `[contenteditable]` editors, and overlay popups)
 * while letting outer node selection and drag/drop reach ProseMirror.
 */
export function stopAtomNodeViewEvent({ event }: { readonly event: Event }): boolean {
  const isDragOrDrop = event.type.startsWith("drag") || event.type === "drop";
  const target = event.target;
  const el =
    typeof Element !== "undefined" && target instanceof Element
      ? target
      : typeof Node !== "undefined" && target instanceof Node
        ? target.parentElement
        : null;
  if (!el) return false;

  const editableAncestor = el.closest("[contenteditable]");
  if (editableAncestor) {
    const editableValue = editableAncestor.getAttribute("contenteditable");
    if (
      editableValue === "" ||
      editableValue === "true" ||
      editableValue === "plaintext-only"
    ) {
      return !isDragOrDrop || el.closest("input, textarea") !== null;
    }
  }

  if (isDragOrDrop) {
    return el.closest("input, textarea, select") !== null;
  }

  return Boolean(el.closest(INTERACTIVE_NODE_CONTROL_SELECTOR));
}

/**
 * Wraps `ReactNodeViewRenderer` with unified `stopAtomNodeViewEvent` protection.
 */
export function createAtomNodeViewRenderer<T = HTMLElement>(
  component: ComponentType<ReactNodeViewProps<T>>,
  options?: Partial<ReactNodeViewRendererOptions>,
): ReturnType<typeof ReactNodeViewRenderer> {
  return ReactNodeViewRenderer<T>(component, {
    ...options,
    stopEvent: (props) => {
      if (options?.stopEvent?.(props)) return true;
      return stopAtomNodeViewEvent(props);
    },
  });
}
