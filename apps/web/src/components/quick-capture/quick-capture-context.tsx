import { GridDisclosure } from "@inkade/ui/primitives";
import type React from "react";
import { createContext, useCallback, useContext, useEffect, useState, useSyncExternalStore } from "react";
import type {
  QuickCaptureActionsSlice,
  QuickCaptureAttachmentsSlice,
  QuickCaptureContextValue,
  QuickCaptureDraftSlice,
} from "./quick-capture-types.ts";

const RESETTING_LISTENERS = new WeakMap<object, Set<() => void>>();
const RESETTING_STATES = new WeakMap<object, boolean>();

export function publishQuickCaptureResetting(key: object, resetting: boolean): void {
  if (resetting) RESETTING_STATES.set(key, true);
  else RESETTING_STATES.delete(key);
  const listeners = RESETTING_LISTENERS.get(key);
  if (!listeners) return;
  for (const listener of listeners) {
    listener();
  }
}

const QuickCaptureContext = createContext<QuickCaptureContextValue | null>(null);

export function QuickCaptureProvider({
  value,
  children,
}: {
  readonly value: QuickCaptureContextValue;
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <QuickCaptureContext.Provider value={value}>
      {children}
    </QuickCaptureContext.Provider>
  );
}

function useQuickCaptureContextValue(): QuickCaptureContextValue {
  const ctx = useContext(QuickCaptureContext);
  if (!ctx) {
    throw new Error("QuickCapture hooks must be used inside <QuickCaptureProvider>.");
  }
  return ctx;
}

export function useQuickCaptureDraft(): QuickCaptureDraftSlice {
  return useQuickCaptureContextValue().draft;
}

export function useQuickCaptureAttachments(): QuickCaptureAttachmentsSlice {
  return useQuickCaptureContextValue().attachments;
}

export function useQuickCaptureActions(): QuickCaptureActionsSlice {
  return useQuickCaptureContextValue().actions;
}

export function useQuickCaptureResetting(): boolean {
  const { composerRef } = useQuickCaptureActions();
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      let listeners = RESETTING_LISTENERS.get(composerRef);
      if (!listeners) {
        listeners = new Set();
        RESETTING_LISTENERS.set(composerRef, listeners);
      }
      listeners.add(onStoreChange);
      return () => {
        listeners.delete(onStoreChange);
        if (listeners.size === 0) RESETTING_LISTENERS.delete(composerRef);
      };
    },
    [composerRef],
  );
  return useSyncExternalStore(
    subscribe,
    () => RESETTING_STATES.get(composerRef) ?? false,
    () => false,
  );
}

const QUICK_DISCLOSURE_EXIT_MS = 160;

function isReducedMotionPreferred(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof document !== "undefined" && document.documentElement.dataset.motion === "reduced-pulse") {
    return true;
  }
  return window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

/**
 * Wraps `@inkade/ui/primitives` `GridDisclosure` (`duration="quick"`) with deferred unmount on exit,
 * so closed conditional rows leave zero phantom flex gaps or stale inputs in the DOM while still
 * animating `0fr <-> 1fr` smoothly on enter and exit.
 */
export function QuickCaptureDisclosure({
  open,
  children,
  className,
  testId,
}: {
  readonly open: boolean;
  readonly children: React.ReactNode;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}): React.ReactElement | null {
  const [phase, setPhase] = useState<{ readonly mounted: boolean; readonly visualOpen: boolean }>(() => ({
    mounted: open,
    visualOpen: open,
  }));

  useEffect(() => {
    if (open) {
      if (isReducedMotionPreferred() || typeof requestAnimationFrame !== "function") {
        setPhase({ mounted: true, visualOpen: true });
        return;
      }
      setPhase((prev) => (prev.visualOpen ? prev : { mounted: true, visualOpen: false }));
      let innerFrame = 0;
      const outerFrame = requestAnimationFrame(() => {
        innerFrame = requestAnimationFrame(() => {
          setPhase({ mounted: true, visualOpen: true });
        });
      });
      return () => {
        cancelAnimationFrame(outerFrame);
        if (innerFrame) cancelAnimationFrame(innerFrame);
      };
    }
    if (isReducedMotionPreferred()) {
      setPhase({ mounted: false, visualOpen: false });
      return;
    }
    setPhase((prev) => (prev.mounted ? { mounted: true, visualOpen: false } : prev));
    const timer = window.setTimeout(() => {
      setPhase({ mounted: false, visualOpen: false });
    }, QUICK_DISCLOSURE_EXIT_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [open]);

  if (!phase.mounted && !open) return null;

  return (
    <GridDisclosure
      className={className}
      data-testid={testId}
      duration="quick"
      open={open ? phase.visualOpen : false}
    >
      {children}
    </GridDisclosure>
  );
}
