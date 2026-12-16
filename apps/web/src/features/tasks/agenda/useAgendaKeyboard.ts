import { useCallback } from "react";
import {
  isTextEditableEventTarget,
  passesAppShortcutGuards,
  useAppShortcut,
  useShortcutScopeClaim,
} from "../../../lib/shortcuts.ts";
import type { AgendaCalendarViewType } from "./agenda-view-config.ts";

export type AgendaKeyboardCommand =
  | { readonly kind: "view"; readonly view: AgendaCalendarViewType }
  | { readonly kind: "today" }
  | { readonly kind: "step"; readonly direction: -1 | 1 }
  | { readonly kind: "create" }
  | { readonly kind: "undo" };

/** Single-letter view shortcuts; `3`/`5` are the numeric aliases. */
export const AGENDA_VIEW_SHORTCUTS: Readonly<Record<string, AgendaCalendarViewType>> = {
  d: "timeGridDay",
  "3": "timeGridThreeDay",
  "5": "timeGridWorkWeek",
  w: "timeGridWeek",
  m: "dayGridMonth",
  a: "listWeek",
};

/**
 * Focus contexts where Agenda shortcuts must stay silent: text entry, open
 * popovers/dialogs, and any subtree that opts out explicitly.
 */
export const AGENDA_KEYBOARD_EXEMPT_SELECTOR = [
  "input",
  "textarea",
  "select",
  "[contenteditable='']",
  "[contenteditable='true']",
  "[contenteditable='plaintext-only']",
  "[role='textbox']",
  "[role='combobox']",
  "[role='listbox']",
  "[role='menu']",
  "[role='dialog']",
  "[data-agenda-keyboard='off']",
].join(", ");

export interface AgendaKeyboardEventLike {
  readonly key: string;
  readonly altKey?: boolean | undefined;
  readonly ctrlKey?: boolean | undefined;
  readonly metaKey?: boolean | undefined;
  readonly shiftKey?: boolean | undefined;
  readonly defaultPrevented?: boolean | undefined;
}

interface ClosestCapableTarget {
  closest?: ((selector: string) => unknown) | undefined;
  isContentEditable?: boolean | undefined;
}

/** `true` when the event target sits inside a text field, dialog or opt-out subtree. */
export function isAgendaKeyboardExemptTarget(target: unknown): boolean {
  if (isTextEditableEventTarget(target as EventTarget | null)) return true;
  if (!target || typeof target !== "object") return false;
  const candidate = target as ClosestCapableTarget;
  if (candidate.isContentEditable === true) return true;
  if (typeof candidate.closest !== "function") return false;
  return candidate.closest(AGENDA_KEYBOARD_EXEMPT_SELECTOR) !== null;
}

/**
 * Pure key → command mapping. Returns `null` for anything Agenda does not own,
 * so the caller never swallows unrelated keystrokes.
 */
export function resolveAgendaKeyboardCommand(
  event: AgendaKeyboardEventLike,
): AgendaKeyboardCommand | null {
  if (event.defaultPrevented) return null;
  if (event.altKey) return null;
  const key = event.key;
  if (!key) return null;
  const lower = key.toLowerCase();
  const primaryModifier = event.metaKey === true || event.ctrlKey === true;

  if (primaryModifier) {
    if (event.shiftKey) return null;
    return lower === "z" ? { kind: "undo" } : null;
  }

  if (key === "ArrowLeft") return { kind: "step", direction: -1 };
  if (key === "ArrowRight") return { kind: "step", direction: 1 };
  if (lower === "t") return { kind: "today" };
  if (lower === "c") return { kind: "create" };
  const view = AGENDA_VIEW_SHORTCUTS[lower];
  return view ? { kind: "view", view } : null;
}

type AgendaKeyboardTarget = Window | Document | HTMLElement | null | undefined;

export interface UseAgendaKeyboardOptions {
  readonly onSelectView: (view: AgendaCalendarViewType) => void;
  readonly onToday: () => void;
  readonly onStep: (direction: -1 | 1) => void;
  readonly onCreate: () => void;
  readonly onUndo: () => void;
  readonly enabled?: boolean | undefined;
  readonly overlayOwnerId?: string | undefined;
  /** Overrides the listener target; defaults to `window`. */
  readonly target?: AgendaKeyboardTarget;
}

const AGENDA_PRIORITY = 10;
const AGENDA_CLAIMED_KEYS = ["c"] as const;

/**
 * Keyboard-first Agenda navigation (`D 3 5 W M A`, `T`, `←`/`→`, `C`, `Cmd/Ctrl+Z`)
 * that stays inert while the user types or has a popover/overlay open, and wins `c`
 * over global Quick Capture via unified scope claims.
 */
export function useAgendaKeyboard(options: UseAgendaKeyboardOptions): void {
  const { enabled = true, overlayOwnerId, target, onSelectView, onToday, onStep, onCreate, onUndo } =
    options;

  const isAgendaShortcutContextActive = useCallback(
    (event: KeyboardEvent) =>
      !event.metaKey &&
      !event.ctrlKey &&
      !event.altKey &&
      passesAppShortcutGuards(event, {
        ignoreTargets: "none",
        ignoreWhenOverlayOpen: true,
        overlayOwnerId,
        shouldHandle: (candidate) => !isAgendaKeyboardExemptTarget(candidate.target),
      }),
    [overlayOwnerId],
  );

  useShortcutScopeClaim({
    enabled,
    keys: AGENDA_CLAIMED_KEYS,
    priority: AGENDA_PRIORITY,
    isActive: isAgendaShortcutContextActive,
  });

  const handleKeyDown = useCallback(
    (event: KeyboardEvent): void => {
      if (isAgendaKeyboardExemptTarget(event.target)) return;
      const command = resolveAgendaKeyboardCommand(event);
      if (!command) return;
      event.preventDefault();
      switch (command.kind) {
        case "view":
          onSelectView(command.view);
          return;
        case "today":
          onToday();
          return;
        case "step":
          onStep(command.direction);
          return;
        case "create":
          onCreate();
          return;
        case "undo":
          onUndo();
          return;
      }
    },
    [onCreate, onSelectView, onStep, onToday, onUndo],
  );

  useAppShortcut({
    enabled,
    target,
    priority: AGENDA_PRIORITY,
    ignoreTargets: "none",
    ignoreWhenOverlayOpen: true,
    overlayOwnerId,
    onKeyDown: handleKeyDown,
  });
}
