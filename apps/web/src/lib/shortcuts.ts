import {
  getHotkeyManager,
  isAppHotkey,
  normalizeKeyName,
  resolvePlatformHotkey,
  useHotkey,
  type AppHotkey,
  type Hotkey,
} from "@tanstack/react-hotkeys";
import {
  hasActiveOverlayInDom,
  isEditableEventTarget,
  isImeEvent,
  isInsideOutlineEditor,
  isTextEditableEventTarget,
  useAppShortcut as useBaseAppShortcut,
  type AppShortcutGuardConfig,
  type ShortcutListenerTarget,
} from "@inkade/ui";
import { useCallback, useLayoutEffect, useRef } from "react";

export {
  flushActiveSaveHandlers,
  hasActiveModalDialogInDom,
  hasActiveOverlayInDom,
  hasActivePopupMenuInDom,
  isEditableEventTarget,
  isImeEvent,
  isImeReactKeyEvent,
  isTextEditableEventTarget,
  passesAppShortcutGuards,
  useSaveFlushHandler,
  type AppShortcutGuardConfig,
  type AppShortcutIgnoreTarget,
  type ShortcutListenerTarget,
} from "@inkade/ui";

export type InkadeHotkeyGuardMode =
  | "none"
  | "outline-safe"
  | "text-editable"
  | "editable"
  | "agenda-exempt";

const ALPHANUMERIC_SINGLE_KEY_RE = /^[a-z0-9]$/;

const AGENDA_EXEMPT_SELECTOR = [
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

function isAgendaExemptTarget(target: EventTarget | null): boolean {
  if (isTextEditableEventTarget(target)) return true;
  if (!target || typeof Element === "undefined" || !(target instanceof Element)) {
    return false;
  }
  return target.closest(AGENDA_EXEMPT_SELECTOR) !== null;
}

function passesGuardMode(target: EventTarget | null, mode: InkadeHotkeyGuardMode): boolean {
  if (mode === "none") return true;
  if (mode === "outline-safe") return !isInsideOutlineEditor(target);
  if (mode === "text-editable") return !isTextEditableEventTarget(target);
  if (mode === "editable") return !isEditableEventTarget(target);
  return !isAgendaExemptTarget(target);
}

function isModifierOnlyKey(key: string): boolean {
  return key === "Shift" || key === "Control" || key === "Meta" || key === "Alt";
}

function isUnmodifiedKey(event: KeyboardEvent): boolean {
  return !event.metaKey && !event.ctrlKey && !event.altKey;
}

function normalizeEventKey(rawKey: string): string {
  const normalized = normalizeKeyName(rawKey);
  return normalized.toLowerCase();
}

function extractStepKey(step: string): string {
  const parts = step.split("+");
  const last = parts[parts.length - 1] ?? step;
  return normalizeKeyName(last).toLowerCase();
}

let recorderActiveCount = 0;

export function isHotkeyRecorderActive(): boolean {
  return recorderActiveCount > 0;
}

export function setHotkeyRecorderActive(active: boolean): () => void {
  if (!active) {
    recorderActiveCount = Math.max(0, recorderActiveCount - 1);
    return () => undefined;
  }
  recorderActiveCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    recorderActiveCount = Math.max(0, recorderActiveCount - 1);
  };
}

interface SequencePrefixEntry {
  readonly firstKey: string;
  readonly secondKey: string;
  readonly timeoutMs: number;
}

const activeSequencePrefixes = new Map<symbol, SequencePrefixEntry>();
let prefixDeadline = 0;
let prefixStartEvent: KeyboardEvent | null = null;
let prefixSuppressedEvent: KeyboardEvent | null = null;
let sequenceBlockedUntilReset = false;
let prefixListenerWindow: Window | null = null;

function clearPendingPrefixWindow(): void {
  prefixDeadline = 0;
  prefixStartEvent = null;
}

function getPrefixMaxTimeout(firstKey: string): number {
  let maxTimeout = 0;
  for (const entry of activeSequencePrefixes.values()) {
    if (entry.firstKey === firstKey && entry.timeoutMs > maxTimeout) {
      maxTimeout = entry.timeoutMs;
    }
  }
  return maxTimeout;
}

function shouldSuppressFollowupKey(normalizedKey: string, firstKey: string): boolean {
  // Any bare alphanumeric key pressed inside an active sequence prefix window is suppressed so
  // single-key shortcuts never double-fire while non-alphanumeric keys (Enter, Space, Backspace,
  // arrows, brackets) pass through untouched.
  if (ALPHANUMERIC_SINGLE_KEY_RE.test(normalizedKey)) {
    return true;
  }
  for (const entry of activeSequencePrefixes.values()) {
    if (entry.firstKey === firstKey && entry.secondKey === normalizedKey) {
      return true;
    }
  }
  return false;
}

let activePrefixFirstKey = "";

function handleWindowCapturePrefix(event: KeyboardEvent): void {
  if (event.repeat || isImeEvent(event)) return;

  if (sequenceBlockedUntilReset) {
    getHotkeyManager().resetSequenceProgress();
    sequenceBlockedUntilReset = false;
  }

  if (prefixStartEvent === event || prefixSuppressedEvent === event) return;

  const isBlockedContext =
    isHotkeyRecorderActive() ||
    hasActiveOverlayInDom() ||
    isEditableEventTarget(event.target);

  if (prefixDeadline > 0 && Date.now() <= prefixDeadline) {
    if (isModifierOnlyKey(event.key)) return;
    if (!isUnmodifiedKey(event) || isBlockedContext) {
      clearPendingPrefixWindow();
      prefixSuppressedEvent = null;
      return;
    }
    const lowerKey = normalizeEventKey(event.key);
    if (shouldSuppressFollowupKey(lowerKey, activePrefixFirstKey)) {
      prefixSuppressedEvent = event;
    }
    clearPendingPrefixWindow();
    activePrefixFirstKey = "";
    return;
  }

  if (prefixDeadline > 0) {
    clearPendingPrefixWindow();
    activePrefixFirstKey = "";
  }

  if (!isUnmodifiedKey(event) || event.shiftKey || isModifierOnlyKey(event.key)) {
    return;
  }
  const lowerKey = normalizeEventKey(event.key);
  const timeoutMs = getPrefixMaxTimeout(lowerKey);
  if (timeoutMs <= 0) return;

  if (isBlockedContext) {
    sequenceBlockedUntilReset = true;
    getHotkeyManager().resetSequenceProgress();
    return;
  }
  prefixStartEvent = event;
  prefixSuppressedEvent = null;
  activePrefixFirstKey = lowerKey;
  prefixDeadline = Date.now() + timeoutMs;
}

function syncPrefixWindowListener(): void {
  if (typeof window === "undefined") {
    if (prefixListenerWindow) {
      prefixListenerWindow.removeEventListener("keydown", handleWindowCapturePrefix, true);
      prefixListenerWindow = null;
    }
    return;
  }
  if (prefixListenerWindow && prefixListenerWindow !== window) {
    prefixListenerWindow.removeEventListener("keydown", handleWindowCapturePrefix, true);
    prefixListenerWindow = null;
  }
  if (activeSequencePrefixes.size > 0 && !prefixListenerWindow) {
    window.addEventListener("keydown", handleWindowCapturePrefix, true);
    prefixListenerWindow = window;
  } else if (activeSequencePrefixes.size === 0 && prefixListenerWindow) {
    prefixListenerWindow.removeEventListener("keydown", handleWindowCapturePrefix, true);
    prefixListenerWindow = null;
    clearPendingPrefixWindow();
    prefixSuppressedEvent = null;
    activePrefixFirstKey = "";
    sequenceBlockedUntilReset = false;
  }
}

function registerSequencePrefix(entry: SequencePrefixEntry): () => void {
  const token = Symbol("sequence-prefix");
  activeSequencePrefixes.set(token, entry);
  syncPrefixWindowListener();
  return () => {
    activeSequencePrefixes.delete(token);
    syncPrefixWindowListener();
  };
}

export function isSuppressedBySequencePrefix(event: KeyboardEvent): boolean {
  if (prefixSuppressedEvent === event) return true;
  if (!isUnmodifiedKey(event) || isModifierOnlyKey(event.key)) return false;
  if (prefixStartEvent === event || prefixDeadline === 0) return false;
  if (Date.now() > prefixDeadline) {
    clearPendingPrefixWindow();
    activePrefixFirstKey = "";
    return false;
  }
  if (isEditableEventTarget(event.target) || hasActiveOverlayInDom() || isHotkeyRecorderActive()) {
    return false;
  }
  const lowerKey = normalizeEventKey(event.key);
  if (shouldSuppressFollowupKey(lowerKey, activePrefixFirstKey)) {
    prefixSuppressedEvent = event;
    clearPendingPrefixWindow();
    activePrefixFirstKey = "";
    return true;
  }
  return false;
}

export function resetInkadeShortcutRuntimeState(): void {
  activeSequencePrefixes.clear();
  recorderActiveCount = 0;
  clearPendingPrefixWindow();
  prefixSuppressedEvent = null;
  activePrefixFirstKey = "";
  sequenceBlockedUntilReset = false;
  syncPrefixWindowListener();
  getHotkeyManager().resetSequenceProgress();
}

export interface UseInkadeHotkeyOptions {
  readonly enabled?: boolean | undefined;
  readonly guardMode?: InkadeHotkeyGuardMode | undefined;
  readonly ignoreWhenOverlayOpen?: boolean | undefined;
  readonly overlayOwnerId?: string | undefined;
  readonly ignoreDefaultPrevented?: boolean | undefined;
  readonly shouldHandle?: ((event: KeyboardEvent) => boolean) | undefined;
  readonly target?: ShortcutListenerTarget;
  readonly eventType?: "keydown" | "keyup" | undefined;
  readonly timeout?: number | undefined;
  readonly conflictBehavior?: "warn" | "error" | "allow" | undefined;
}

function resolveEffectiveHotkey(input: AppHotkey | Hotkey | null | undefined): Hotkey | null {
  if (!input) return null;
  if (isAppHotkey(input)) return resolvePlatformHotkey(input.hotkey);
  return input;
}

/** Derives a `Shift+<hotkey>` variant for single-chord bindings so shifted companions follow rebinds. */
export function withShiftModifier(
  input: AppHotkey | Hotkey | null | undefined,
): Hotkey | null {
  const effective = resolveEffectiveHotkey(input);
  if (typeof effective !== "string") return null;
  const parts = effective.split("+").filter(Boolean);
  if (parts.some((part) => part.toLowerCase() === "shift")) return null;
  return `Shift+${effective}` as Hotkey;
}

/**
 * Unified Inkade wrapper around TanStack `useHotkey`:
 * - Passes `ignoreInputs: false`, `preventDefault: false`, `stopPropagation: false`,
 *   `ignoreDefaultPrevented: false` so rejected events never swallow propagation or
 *   trigger premature `preventDefault()`.
 * - Registers live sequence prefixes in `useLayoutEffect` so `window` capture guards run
 *   strictly before passive `useEffect` capture listeners and TanStack's `document` listener.
 */
export function useInkadeHotkey(
  hotkey: AppHotkey | Hotkey | null | undefined,
  handler: (event: KeyboardEvent) => void,
  options: UseInkadeHotkeyOptions = {},
): void {
  const enabled = options.enabled ?? true;
  const effectiveHotkey = resolveEffectiveHotkey(hotkey);
  const isSequence = Array.isArray(effectiveHotkey) && effectiveHotkey.length >= 2;
  const firstStep =
    isSequence && typeof effectiveHotkey[0] === "string" ? effectiveHotkey[0] : undefined;
  const secondStep =
    isSequence && typeof effectiveHotkey[1] === "string" ? effectiveHotkey[1] : undefined;
  const declaredTimeout =
    isAppHotkey(hotkey) &&
    hotkey.options &&
    "timeout" in hotkey.options &&
    typeof hotkey.options.timeout === "number"
      ? hotkey.options.timeout
      : 1000;
  const timeoutMs = options.timeout ?? declaredTimeout;

  const stateRef = useRef({
    handler,
    guardMode: options.guardMode ?? "editable",
    ignoreWhenOverlayOpen: options.ignoreWhenOverlayOpen ?? true,
    overlayOwnerId: options.overlayOwnerId,
    ignoreDefaultPrevented: options.ignoreDefaultPrevented ?? true,
    shouldHandle: options.shouldHandle,
    isSequence,
  });

  useLayoutEffect(() => {
    stateRef.current = {
      handler,
      guardMode: options.guardMode ?? "editable",
      ignoreWhenOverlayOpen: options.ignoreWhenOverlayOpen ?? true,
      overlayOwnerId: options.overlayOwnerId,
      ignoreDefaultPrevented: options.ignoreDefaultPrevented ?? true,
      shouldHandle: options.shouldHandle,
      isSequence,
    };
  });

  useLayoutEffect(() => {
    if (!enabled || !isSequence || !firstStep || !secondStep) return;
    return registerSequencePrefix({
      firstKey: extractStepKey(firstStep),
      secondKey: extractStepKey(secondStep),
      timeoutMs,
    });
  }, [enabled, firstStep, isSequence, secondStep, timeoutMs]);

  const guardedTarget =
    options.target === null || options.target === undefined ? undefined : options.target;

  useHotkey(
    hotkey as AppHotkey,
    (event) => {
      const current = stateRef.current;
      if (current.ignoreDefaultPrevented && event.defaultPrevented) return;
      if (isImeEvent(event)) return;
      if (isHotkeyRecorderActive()) return;
      if (current.ignoreWhenOverlayOpen && hasActiveOverlayInDom(current.overlayOwnerId)) return;
      if (!passesGuardMode(event.target, current.guardMode)) return;
      if (!current.isSequence && isSuppressedBySequencePrefix(event)) return;
      if (current.shouldHandle && !current.shouldHandle(event)) return;
      current.handler(event);
    },
    {
      enabled: enabled && effectiveHotkey !== null,
      ...(guardedTarget !== undefined ? { target: guardedTarget } : {}),
      ...(options.eventType !== undefined ? { eventType: options.eventType } : {}),
      ignoreInputs: false,
      preventDefault: false,
      stopPropagation: false,
      ignoreDefaultPrevented: false,
      ...(options.conflictBehavior ? { conflictBehavior: options.conflictBehavior } : {}),
      ...(isSequence ? { timeout: timeoutMs } : {}),
    },
  );
}

export interface UseAppShortcutOptions extends AppShortcutGuardConfig {
  readonly enabled?: boolean | undefined;
  readonly target?: ShortcutListenerTarget;
  readonly capture?: boolean | undefined;
  readonly bypassPrefixSuppression?: boolean | undefined;
  readonly onKeyDown: (event: KeyboardEvent) => void;
}

/**
 * Guarded raw `keydown` listener for dynamic / capture-phase contextual routes
 * (Inbox `M -> 1..6`, Tasks capture extras, ScopedFind, Settings page Escape, Presentation).
 * Automatically silenced while `useHotkeyRecorder` is active or inside a sequence prefix window.
 */
export function useAppShortcut(options: UseAppShortcutOptions): void {
  const bypassPrefixSuppression = options.bypassPrefixSuppression ?? false;
  const shouldHandleRef = useRef(options.shouldHandle);
  useLayoutEffect(() => {
    shouldHandleRef.current = options.shouldHandle;
  }, [options.shouldHandle]);

  const handleShouldHandle = useCallback(
    (event: KeyboardEvent): boolean => {
      if (isHotkeyRecorderActive()) return false;
      if (!bypassPrefixSuppression && isSuppressedBySequencePrefix(event)) return false;
      return shouldHandleRef.current ? shouldHandleRef.current(event) : true;
    },
    [bypassPrefixSuppression],
  );

  useBaseAppShortcut({
    enabled: options.enabled,
    target: options.target,
    capture: options.capture,
    skipDefaultPrevented: options.skipDefaultPrevented,
    ignoreTargets: options.ignoreTargets,
    ignoreWhenOverlayOpen: options.ignoreWhenOverlayOpen,
    overlayOwnerId: options.overlayOwnerId,
    shouldHandle: handleShouldHandle,
    onKeyDown: options.onKeyDown,
  });
}
