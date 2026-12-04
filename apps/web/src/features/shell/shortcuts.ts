const TEXT_EDITABLE_SELECTOR = '[contenteditable="true"], .ProseMirror, [role="textbox"]';
const INTERACTIVE_CONTROL_SELECTOR =
  'button, [role="checkbox"], [role="switch"], [role="menuitem"], [role="option"], [role="tab"], a[href], summary';

export function isImeEvent(event: Pick<KeyboardEvent, "isComposing" | "keyCode">): boolean {
  return Boolean(event.isComposing || event.keyCode === 229);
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
