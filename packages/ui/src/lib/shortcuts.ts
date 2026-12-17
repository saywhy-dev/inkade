import { useEffect, useLayoutEffect, useRef } from "react";
import { INKADE_UI_OVERLAY_ATTR, OVERLAY_OWNER_ATTR } from "./overlay.ts";

const TEXT_EDITABLE_SELECTOR = '[contenteditable="true"], [contenteditable=""], [contenteditable="plaintext-only"], .ProseMirror, [role="textbox"]';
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

const CONTROL_UI_NON_SURFACE_EXCLUSION =
  ':not([data-popup-part="backdrop"]):not([data-slot="backdrop"]):not([data-slot="viewport"]):not([data-slot="trigger"]):not([data-slot="body"]):not([data-slot="header"]):not([data-slot="footer"]):not([data-slot="title"]):not([data-slot="description"]):not([data-slot="close"]):not([data-slot="handle"])';

const NON_POPUP_MENU_KIND_EXCLUSION =
  ':not([data-popup-kind="toast"]):not([data-popup-kind="tooltip"]):not([data-popup-kind="hover-card"]):not([data-popup-kind="preview-card"]):not([data-popup-kind="dialog"]):not([data-popup-kind="alert-dialog"]):not([data-popup-kind="drawer"]):not([data-popup-kind="sheet"]):not([role="tooltip"])';

const ACTIVE_POPUP_MENU_SELECTOR = [
  '[role="menu"][data-open]:not([data-ending-style])',
  '[role="listbox"][data-open]:not([data-ending-style])',
  `[data-control-family="popup"][data-open]:not([data-ending-style]):is([data-popup-kind="popover"], [data-popup-kind="select"], [data-popup-kind="combobox"], [data-popup-kind="menu"], [data-popup-kind="dropdown-menu"], [data-popup-kind="context-menu"], [data-popup-kind="trigger-menu"], [data-popup-kind="autocomplete"], [data-popup-kind="color-picker"], [data-popup-kind="command"])${CONTROL_UI_NON_SURFACE_EXCLUSION}`,
  `[${INKADE_UI_OVERLAY_ATTR}="true"]:not([data-ending-style]):not([hidden]):not([data-closed])${NON_POPUP_MENU_KIND_EXCLUSION}${CONTROL_UI_NON_SURFACE_EXCLUSION}`,
  '[data-slot="floating-trigger-menu"]',
].join(", ");

const ACTIVE_MODAL_DIALOG_SELECTOR = [
  '[role="dialog"]:not([data-ending-style]):not([data-popup-kind="toast"])',
  '[role="alertdialog"]:not([data-ending-style]):not([data-popup-kind="toast"])',
  `[data-control-family="popup"][data-open]:not([data-ending-style]):is([data-popup-kind="dialog"], [data-popup-kind="alert-dialog"], [data-popup-kind="drawer"], [data-popup-kind="sheet"])${CONTROL_UI_NON_SURFACE_EXCLUSION}`,
  "[cmdk-root]",
].join(", ");

const ACTIVE_OVERLAY_SELECTOR = [
  ACTIVE_MODAL_DIALOG_SELECTOR,
  ACTIVE_POPUP_MENU_SELECTOR,
].join(", ");

function hasMatchingOverlayInDom(selector: string, excludeOwnerId?: string): boolean {
  if (typeof document === "undefined") return false;
  const matches = document.querySelectorAll(selector);
  if (!excludeOwnerId) return matches.length > 0;
  for (const el of matches) {
    const directOwner = el.getAttribute(OVERLAY_OWNER_ATTR);
    const inheritedHost =
      directOwner === null ? el.closest(`[${OVERLAY_OWNER_ATTR}]`) : null;
    const owner =
      directOwner ??
      (inheritedHost && !inheritedHost.matches(ACTIVE_OVERLAY_SELECTOR)
        ? inheritedHost.getAttribute(OVERLAY_OWNER_ATTR)
        : null);
    if (owner !== excludeOwnerId) {
      return true;
    }
  }
  return false;
}

/** Returns true when a floating menu, popover, context menu, or trigger list is open. */
export function hasActivePopupMenuInDom(excludeOwnerId?: string): boolean {
  return hasMatchingOverlayInDom(ACTIVE_POPUP_MENU_SELECTOR, excludeOwnerId);
}

/** Returns true when a blocking modal dialog, alert dialog, drawer, sheet, or command palette is open. */
export function hasActiveModalDialogInDom(excludeOwnerId?: string): boolean {
  return hasMatchingOverlayInDom(ACTIVE_MODAL_DIALOG_SELECTOR, excludeOwnerId);
}

/**
 * Returns true when any modal dialog, command palette, menu, listbox, or floating overlay is open,
 * optionally excluding elements owned by `excludeOwnerId` (e.g. a SidePeekDrawer hosting its own editor).
 */
export function hasActiveOverlayInDom(excludeOwnerId?: string): boolean {
  return hasMatchingOverlayInDom(ACTIVE_OVERLAY_SELECTOR, excludeOwnerId);
}

export interface ShortcutScopeClaim {
  readonly keys: ReadonlySet<string>;
  readonly priority: number;
  readonly isActive: (event: KeyboardEvent) => boolean;
}

const activeScopeClaims = new Map<symbol, ShortcutScopeClaim>();

export function registerShortcutScopeClaim(claim: ShortcutScopeClaim): () => void {
  const token = Symbol("shortcut-scope-claim");
  activeScopeClaims.set(token, claim);
  return () => {
    activeScopeClaims.delete(token);
  };
}

export function isShortcutClaimedByHigherPriority(
  key: string,
  priority: number,
  event: KeyboardEvent,
): boolean {
  const normalized = key.toLowerCase();
  for (const claim of activeScopeClaims.values()) {
    if (claim.priority > priority && claim.keys.has(normalized) && claim.isActive(event)) {
      return true;
    }
  }
  return false;
}

export function useShortcutScopeClaim(options: {
  readonly enabled: boolean;
  readonly keys: readonly string[];
  readonly priority: number;
  readonly isActive: (event: KeyboardEvent) => boolean;
}): void {
  const isActiveRef = useRef(options.isActive);
  useLayoutEffect(() => {
    isActiveRef.current = options.isActive;
  }, [options.isActive]);

  const keysSignature = options.keys.map((k) => k.toLowerCase()).join("|");

  useEffect(() => {
    if (!options.enabled || !keysSignature) return;
    const keySet = new Set(keysSignature.split("|"));
    return registerShortcutScopeClaim({
      keys: keySet,
      priority: options.priority,
      isActive: (event) => isActiveRef.current(event),
    });
  }, [keysSignature, options.enabled, options.priority]);
}

const activeSaveFlushHandlers = new Map<symbol, () => void>();

export function registerSaveFlushHandler(handler: () => void): () => void {
  const token = Symbol("save-flush-handler");
  activeSaveFlushHandlers.set(token, handler);
  return () => {
    activeSaveFlushHandlers.delete(token);
  };
}

export function flushActiveSaveHandlers(): void {
  for (const handler of [...activeSaveFlushHandlers.values()]) {
    handler();
  }
}

export function useSaveFlushHandler(handler: () => void, enabled = true): void {
  const handlerRef = useRef(handler);
  useLayoutEffect(() => {
    handlerRef.current = handler;
  }, [handler]);

  useEffect(() => {
    if (!enabled) return;
    return registerSaveFlushHandler(() => handlerRef.current());
  }, [enabled]);
}

export type AppShortcutIgnoreTarget = "editable" | "text-editable" | "none";

export interface AppShortcutGuardConfig {
  readonly skipDefaultPrevented?: boolean | undefined;
  readonly ignoreTargets?: AppShortcutIgnoreTarget | undefined;
  readonly ignoreWhenOverlayOpen?: boolean | undefined;
  readonly overlayOwnerId?: string | undefined;
  readonly shouldHandle?: ((event: KeyboardEvent) => boolean) | undefined;
}

export function passesAppShortcutGuards(
  event: KeyboardEvent,
  config: AppShortcutGuardConfig,
): boolean {
  const {
    skipDefaultPrevented = true,
    ignoreTargets = "editable",
    ignoreWhenOverlayOpen = true,
    overlayOwnerId,
    shouldHandle,
  } = config;
  if (skipDefaultPrevented && event.defaultPrevented) return false;
  if (isImeEvent(event)) return false;
  if (ignoreWhenOverlayOpen && hasActiveOverlayInDom(overlayOwnerId)) return false;
  if (ignoreTargets === "editable" && isEditableEventTarget(event.target)) return false;
  if (ignoreTargets === "text-editable" && isTextEditableEventTarget(event.target)) return false;
  if (shouldHandle && !shouldHandle(event)) return false;
  return true;
}

export type ShortcutListenerTarget = Window | Document | HTMLElement | null | undefined;

export interface UseBaseAppShortcutOptions extends AppShortcutGuardConfig {
  readonly enabled?: boolean | undefined;
  readonly target?: ShortcutListenerTarget;
  readonly capture?: boolean | undefined;
  readonly onKeyDown: (event: KeyboardEvent) => void;
}

/**
 * Unified keyboard shortcut listener with built-in IME, editable-target, and
 * self-excluding (`overlayOwnerId`) overlay guards.
 */
export function useAppShortcut({
  enabled = true,
  target,
  capture = false,
  skipDefaultPrevented = true,
  ignoreTargets = "editable",
  ignoreWhenOverlayOpen = true,
  overlayOwnerId,
  shouldHandle,
  onKeyDown,
}: UseBaseAppShortcutOptions): void {
  const stateRef = useRef({
    skipDefaultPrevented,
    ignoreTargets,
    ignoreWhenOverlayOpen,
    overlayOwnerId,
    shouldHandle,
    onKeyDown,
  });

  useLayoutEffect(() => {
    stateRef.current = {
      skipDefaultPrevented,
      ignoreTargets,
      ignoreWhenOverlayOpen,
      overlayOwnerId,
      shouldHandle,
      onKeyDown,
    };
  }, [
    ignoreTargets,
    ignoreWhenOverlayOpen,
    onKeyDown,
    overlayOwnerId,
    shouldHandle,
    skipDefaultPrevented,
  ]);

  useEffect(() => {
    if (!enabled) return;
    const listener =
      target === undefined ? (typeof window === "undefined" ? null : window) : target;
    if (!listener) return;

    const handleKeyDown = (rawEvent: Event): void => {
      const event = rawEvent as KeyboardEvent;
      const current = stateRef.current;
      if (!passesAppShortcutGuards(event, current)) return;
      current.onKeyDown(event);
    };

    listener.addEventListener("keydown", handleKeyDown, capture);
    return () => listener.removeEventListener("keydown", handleKeyDown, capture);
  }, [capture, enabled, target]);
}
