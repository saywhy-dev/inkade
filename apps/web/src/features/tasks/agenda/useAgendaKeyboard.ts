import { AGENDA_VIEW_MODES } from "@inkade/core";
import { useAppHotkeys } from "@tanstack/react-hotkeys";
import {
  isTextEditableEventTarget,
  useInkadeHotkey,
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
  d: AGENDA_VIEW_MODES.byKey.TimeGridDay,
  "3": AGENDA_VIEW_MODES.byKey.TimeGridThreeDay,
  "5": AGENDA_VIEW_MODES.byKey.TimeGridWorkWeek,
  w: AGENDA_VIEW_MODES.byKey.TimeGridWeek,
  m: AGENDA_VIEW_MODES.byKey.DayGridMonth,
  a: AGENDA_VIEW_MODES.byKey.ListWeek,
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

/**
 * Keyboard-first Agenda navigation (`D 3 5 W M A`, `T`, `←`/`→`, `C`, `Cmd/Ctrl+Z`)
 * registered under `view:agenda` scope so it stays inert while typing or under overlays
 * and shadows `workspace` Quick Capture (`C`) cleanly while active.
 */
export function useAgendaKeyboard(options: UseAgendaKeyboardOptions): void {
  const { enabled = true, overlayOwnerId, target, onSelectView, onToday, onStep, onCreate, onUndo } =
    options;
  const appHotkeys = useAppHotkeys();
  const common = {
    enabled,
    target,
    guardMode: "agenda-exempt" as const,
    ignoreWhenOverlayOpen: true,
    overlayOwnerId,
    ignoreDefaultPrevented: true,
  };

  useInkadeHotkey(appHotkeys["agenda-view-day"], (e) => { e.preventDefault(); onSelectView("timeGridDay"); }, common);
  useInkadeHotkey(appHotkeys["agenda-view-3day"], (e) => { e.preventDefault(); onSelectView("timeGridThreeDay"); }, common);
  useInkadeHotkey(appHotkeys["agenda-view-workweek"], (e) => { e.preventDefault(); onSelectView("timeGridWorkWeek"); }, common);
  useInkadeHotkey(appHotkeys["agenda-view-week"], (e) => { e.preventDefault(); onSelectView("timeGridWeek"); }, common);
  useInkadeHotkey(appHotkeys["agenda-view-month"], (e) => { e.preventDefault(); onSelectView("dayGridMonth"); }, common);
  useInkadeHotkey(appHotkeys["agenda-view-list"], (e) => { e.preventDefault(); onSelectView("listWeek"); }, common);
  useInkadeHotkey(appHotkeys["agenda-today"], (e) => { e.preventDefault(); onToday(); }, common);
  useInkadeHotkey(appHotkeys["agenda-prev"], (e) => { e.preventDefault(); onStep(-1); }, common);
  useInkadeHotkey(appHotkeys["agenda-next"], (e) => { e.preventDefault(); onStep(1); }, common);
  useInkadeHotkey(appHotkeys["agenda-create"], (e) => { e.preventDefault(); onCreate(); }, common);
  useInkadeHotkey(appHotkeys["agenda-undo"], (e) => { e.preventDefault(); onUndo(); }, common);
}
