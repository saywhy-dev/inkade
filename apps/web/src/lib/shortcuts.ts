import {
  isShortcutClaimedByHigherPriority,
  passesAppShortcutGuards,
  useAppShortcut as useBaseAppShortcut,
  type AppShortcutGuardConfig,
  type ShortcutListenerTarget,
} from "@inkade/ui";
import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { createKeybindingsHandler } from "tinykeys";

export {
  flushActiveSaveHandlers,
  hasActiveModalDialogInDom,
  hasActiveOverlayInDom,
  hasActivePopupMenuInDom,
  isEditableEventTarget,
  isImeEvent,
  isImeReactKeyEvent,
  isInsideOutlineEditor,
  isTextEditableEventTarget,
  passesAppShortcutGuards,
  useSaveFlushHandler,
  useShortcutScopeClaim,
  type AppShortcutGuardConfig,
  type AppShortcutIgnoreTarget,
  type ShortcutListenerTarget,
  type ShortcutScopeClaim,
} from "@inkade/ui";

export type ShortcutBindingMap = Record<string, (event: KeyboardEvent) => void>;

export interface UseAppShortcutCommonOptions extends Omit<AppShortcutGuardConfig, "shouldHandle"> {
  readonly enabled?: boolean | undefined;
  readonly target?: ShortcutListenerTarget;
  readonly priority?: number | undefined;
  readonly shouldHandle?: ((event: KeyboardEvent, binding?: string) => boolean) | undefined;
}

export interface UseAppShortcutListenerOptions extends UseAppShortcutCommonOptions {
  readonly capture?: boolean | undefined;
  readonly onKeyDown: (event: KeyboardEvent) => void;
  readonly bindings?: undefined;
}

export interface UseAppShortcutBindingsOptions extends UseAppShortcutCommonOptions {
  readonly bindings: ShortcutBindingMap;
  readonly onKeyDown?: undefined;
  readonly capture?: undefined;
}

export type UseAppShortcutOptions =
  | UseAppShortcutListenerOptions
  | UseAppShortcutBindingsOptions;

const NOOP_KEY_HANDLER = (): void => undefined;

function isSupportedShortcutTarget(
  target: ShortcutListenerTarget,
): target is Window | Document | HTMLElement {
  if (!target) return false;
  if (typeof window !== "undefined" && target === window) return true;
  if (typeof document !== "undefined" && target === document) return true;
  if (typeof Document !== "undefined" && target instanceof Document) return true;
  return typeof HTMLElement !== "undefined" && target instanceof HTMLElement;
}

/**
 * Web-layer unified shortcut hook combining `@inkade/ui` guards (IME, editable targets,
 * self-excluding `overlayOwnerId`, scope priority claims) with either raw `keydown` listeners
 * or declarative `tinykeys` keymaps.
 */
export function useAppShortcut(options: UseAppShortcutOptions): void {
  const enabled = options.enabled ?? true;
  const isBindingMode = Boolean(options.bindings);
  const bindingsMap = options.bindings;
  const bindingsSignature = bindingsMap ? Object.keys(bindingsMap).sort().join("|") : "";
  const listenerShouldHandle = options.shouldHandle;

  const bindingStateRef = useRef<{
    readonly bindings: ShortcutBindingMap;
    readonly priority: number;
    readonly skipDefaultPrevented: boolean | undefined;
    readonly ignoreTargets: AppShortcutGuardConfig["ignoreTargets"];
    readonly ignoreWhenOverlayOpen: boolean | undefined;
    readonly overlayOwnerId: string | undefined;
    readonly shouldHandle: ((event: KeyboardEvent, binding?: string) => boolean) | undefined;
  }>({
    bindings: bindingsMap ?? {},
    priority: options.priority ?? 0,
    skipDefaultPrevented: options.skipDefaultPrevented,
    ignoreTargets: options.ignoreTargets,
    ignoreWhenOverlayOpen: options.ignoreWhenOverlayOpen,
    overlayOwnerId: options.overlayOwnerId,
    shouldHandle: listenerShouldHandle,
  });

  useLayoutEffect(() => {
    bindingStateRef.current = {
      bindings: bindingsMap ?? {},
      priority: options.priority ?? 0,
      skipDefaultPrevented: options.skipDefaultPrevented,
      ignoreTargets: options.ignoreTargets,
      ignoreWhenOverlayOpen: options.ignoreWhenOverlayOpen,
      overlayOwnerId: options.overlayOwnerId,
      shouldHandle: listenerShouldHandle,
    };
  });

  const handleListenerShouldHandle = useCallback((event: KeyboardEvent): boolean => {
    const current = bindingStateRef.current;
    if (isShortcutClaimedByHigherPriority(event.key, current.priority, event)) {
      return false;
    }
    return current.shouldHandle ? current.shouldHandle(event) : true;
  }, []);

  useBaseAppShortcut({
    enabled: enabled && !isBindingMode && Boolean(options.onKeyDown),
    target: options.target,
    capture: options.capture,
    skipDefaultPrevented: options.skipDefaultPrevented,
    ignoreTargets: options.ignoreTargets,
    ignoreWhenOverlayOpen: options.ignoreWhenOverlayOpen,
    overlayOwnerId: options.overlayOwnerId,
    shouldHandle: handleListenerShouldHandle,
    onKeyDown: options.onKeyDown ?? NOOP_KEY_HANDLER,
  });

  useEffect(() => {
    if (!enabled || !isBindingMode || !bindingsSignature) return;
    const listener =
      options.target === undefined ? (typeof window === "undefined" ? null : window) : options.target;
    if (!isSupportedShortcutTarget(listener)) return;

    const bindingKeys = bindingsSignature.split("|");
    const wrappedKeymap: ShortcutBindingMap = {};
    for (const binding of bindingKeys) {
      wrappedKeymap[binding] = (event: KeyboardEvent) => {
        const current = bindingStateRef.current;
        if (
          !passesAppShortcutGuards(event, {
            skipDefaultPrevented: current.skipDefaultPrevented,
            ignoreTargets: current.ignoreTargets,
            ignoreWhenOverlayOpen: current.ignoreWhenOverlayOpen,
            overlayOwnerId: current.overlayOwnerId,
            shouldHandle: current.shouldHandle
              ? (candidate) => current.shouldHandle?.(candidate, binding) ?? true
              : undefined,
          })
        ) {
          return;
        }
        if (isShortcutClaimedByHigherPriority(binding, current.priority, event)) {
          return;
        }
        current.bindings[binding]?.(event);
      };
    }

    const handler = createKeybindingsHandler(wrappedKeymap);
    listener.addEventListener("keydown", handler);
    return () => {
      listener.removeEventListener("keydown", handler);
    };
  }, [bindingsSignature, enabled, isBindingMode, options.target]);
}
