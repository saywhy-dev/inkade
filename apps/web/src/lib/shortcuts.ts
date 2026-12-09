const TEXT_EDITABLE_SELECTOR = '[contenteditable="true"], .ProseMirror, [role="textbox"]';
const INTERACTIVE_CONTROL_SELECTOR =
  'button, [role="checkbox"], [role="switch"], [role="menuitem"], [role="option"], [role="tab"], a[href], summary';

export function isImeEvent(event: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean {
  return Boolean(event.isComposing || event.keyCode === 229);
}

/** React `onKeyDown` counterpart of {@link isImeEvent}. */
export function isImeReactKeyEvent(event: {
  readonly nativeEvent: Pick<KeyboardEvent, "isComposing" | "keyCode">;
}): boolean {
  return isImeEvent(event.nativeEvent);
}

export function isTextEditableEventTarget(target: EventTarget | null): boolean {
  if (!target || typeof Element === "undefined" || !(target instanceof Element)) {
    return false;
  }
  if (
    target instanceof HTMLInputElement ||
    target instanceof HTMLTextAreaElement ||
    target instanceof HTMLSelectElement
  ) {
    return true;
  }
  if (target instanceof HTMLElement && target.isContentEditable) {
    return true;
  }
  return Boolean(target.closest(TEXT_EDITABLE_SELECTOR));
}

export function isEditableEventTarget(target: EventTarget | null): boolean {
  if (isTextEditableEventTarget(target)) {
    return true;
  }
  if (!target || typeof Element === "undefined" || !(target instanceof Element)) {
    return false;
  }
  return Boolean(target.closest(INTERACTIVE_CONTROL_SELECTOR));
}

export function isInsideOutlineEditor(target: EventTarget | null): boolean {
  if (!target || typeof Element === "undefined" || !(target instanceof Element)) {
    return false;
  }
  return Boolean(target.closest('[role="tree"]'));
}

const ACTIVE_POPUP_MENU_SELECTOR = [
  '[role="menu"][data-open]:not([data-ending-style])',
  '[role="listbox"][data-open]:not([data-ending-style])',
  '[data-control-family="popup"][data-open]:not([data-ending-style]):is([data-popup-kind="popover"], [data-popup-kind="select"], [data-popup-kind="combobox"], [data-popup-kind="menu"], [data-popup-kind="dropdown-menu"], [data-popup-kind="context-menu"], [data-popup-kind="trigger-menu"], [data-popup-kind="autocomplete"], [data-popup-kind="color-picker"], [data-popup-kind="command"])',
  '[data-inkade-ui-overlay="true"]',
  '[data-slot="floating-trigger-menu"]',
].join(", ");

const ACTIVE_MODAL_DIALOG_SELECTOR = [
  '[role="dialog"]:not([data-ending-style]):not([data-popup-kind="toast"])',
  '[role="alertdialog"]:not([data-ending-style]):not([data-popup-kind="toast"])',
  '[data-control-family="popup"][data-open]:not([data-ending-style]):is([data-popup-kind="dialog"], [data-popup-kind="alert-dialog"], [data-popup-kind="drawer"], [data-popup-kind="sheet"])',
  '[cmdk-root]',
].join(", ");

const ACTIVE_OVERLAY_SELECTOR = [
  ACTIVE_MODAL_DIALOG_SELECTOR,
  ACTIVE_POPUP_MENU_SELECTOR,
].join(", ");

/** Returns true when a floating menu, popover, context menu, or trigger list is open. */
export function hasActivePopupMenuInDom(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector(ACTIVE_POPUP_MENU_SELECTOR));
}

/** Returns true when a blocking modal dialog, alert dialog, drawer, sheet, or command palette is open. */
export function hasActiveModalDialogInDom(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector(ACTIVE_MODAL_DIALOG_SELECTOR));
}

/** Returns true when any modal dialog, command palette, menu, listbox, or floating overlay is open. */
export function hasActiveOverlayInDom(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector(ACTIVE_OVERLAY_SELECTOR));
}
