"use client";

import { useCallback, useEffect, useRef } from "react";
import type React from "react";
import { cn } from "../lib/utils.ts";

export interface SidebarHoverPeekProps {
  readonly enabled: boolean;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly children: React.ReactNode;
  readonly openDelayMs?: number | undefined;
  readonly closeDelayMs?: number | undefined;
  readonly className?: string | undefined;
}

const ACTIVE_PORTALED_POPUP_SELECTOR = [
  '[role="menu"]',
  '[role="listbox"]',
  '[role="dialog"]:not([data-ending-style]):not([data-popup-kind="toast"])',
  '[role="alertdialog"]:not([data-ending-style]):not([data-popup-kind="toast"])',
  '[data-control-family="popup"][data-open]:not([data-ending-style]):is([data-popup-kind="dialog"], [data-popup-kind="alert-dialog"], [data-popup-kind="drawer"], [data-popup-kind="sheet"], [data-popup-kind="popover"], [data-popup-kind="select"], [data-popup-kind="combobox"], [data-popup-kind="menu"], [data-popup-kind="dropdown-menu"], [data-popup-kind="context-menu"], [data-popup-kind="trigger-menu"], [data-popup-kind="autocomplete"], [data-popup-kind="color-picker"], [data-popup-kind="command"])',
  '[data-inkade-ui-overlay="true"]',
].join(", ");

function hasActivePortaledPopup(): boolean {
  if (typeof document === "undefined") return false;
  return Boolean(document.querySelector(ACTIVE_PORTALED_POPUP_SELECTOR));
}

/** 120ms edge-hover peek shell with inert offscreen content (0 store, 0 router). */
export function SidebarHoverPeek({
  enabled,
  open,
  onOpenChange,
  children,
  openDelayMs = 120,
  closeDelayMs = 180,
  className,
}: SidebarHoverPeekProps): React.ReactElement | null {
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const clearTimer = useCallback(() => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const schedulePeek = useCallback(
    (openNext: boolean, delayMs: number) => {
      clearTimer();
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (!openNext && hasActivePortaledPopup()) {
          return;
        }
        onOpenChange(openNext);
      }, delayMs);
    },
    [clearTimer, onOpenChange],
  );

  useEffect(() => clearTimer, [clearTimer]);

  useEffect(() => {
    if (!enabled) {
      onOpenChange(false);
    }
  }, [enabled, onOpenChange]);

  useEffect(() => {
    if (!enabled || !open || typeof window === "undefined") return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      if (hasActivePortaledPopup()) return;
      event.preventDefault();
      clearTimer();
      onOpenChange(false);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [clearTimer, enabled, onOpenChange, open]);

  if (!enabled) return null;

  return (
    <>
      <div
        aria-hidden="true"
        className="fixed top-[var(--inkade-header-h)] bottom-0 left-0 z-[var(--z-nav)] hidden w-2.5 lg:block"
        onMouseEnter={() => {
          if (!open) schedulePeek(true, openDelayMs);
          else clearTimer();
        }}
        onMouseLeave={clearTimer}
      />
      <aside
        aria-hidden={!open}
        className={cn(
          "fixed top-[calc(var(--inkade-header-h)+0.375rem)] bottom-1.5 left-1.5 z-[var(--z-float-bar)] hidden w-[244px] flex-col overflow-hidden rounded-lg border border-[var(--border-overlay)] bg-sidebar/96 shadow-[var(--inkade-shadow-overlay)] backdrop-blur-md transition-[transform,opacity] will-change-transform lg:flex",
          open
            ? "pointer-events-auto translate-x-0 opacity-100 duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)]"
            : "pointer-events-none -translate-x-4 opacity-0 duration-[var(--duration-quick)] ease-out",
          className,
        )}
        data-open={open ? "true" : "false"}
        data-slot="sidebar-hover-peek"
        inert={!open ? true : undefined}
        onBlurCapture={(event) => {
          const nextTarget = event.relatedTarget as Node | null;
          if (nextTarget && event.currentTarget.contains(nextTarget)) return;
          if (!hasActivePortaledPopup()) {
            schedulePeek(false, closeDelayMs);
          }
        }}
        onFocusCapture={() => {
          clearTimer();
          if (!open) onOpenChange(true);
        }}
        onMouseEnter={clearTimer}
        onMouseLeave={() => {
          if (!hasActivePortaledPopup()) {
            schedulePeek(false, closeDelayMs);
          }
        }}
      >
        {children}
      </aside>
    </>
  );
}
