"use client";

import { detectEditorTrigger, triggersEqual } from "@inkade/core/pure";
import type { TriggerMatch } from "@inkade/core";
import { isImeEvent } from "@inkade/ui";
import type { Editor } from "@tiptap/react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useEventListener } from "usehooks-ts";

export interface UseTriggerNavigationOptions {
  readonly menuSlotSelector?: string | undefined;
  readonly isSuppressed?: (() => boolean) | undefined;
  readonly filterMatch?: ((match: TriggerMatch) => TriggerMatch | null) | undefined;
  readonly captureTab?: boolean | undefined;
}

export interface TriggerKeyboardState {
  readonly match: TriggerMatch | null;
  readonly itemsCount: number;
  readonly selectedIdx: number;
  readonly onSelect: (idx: number) => void;
}

/**
 * Shared trigger synchronization & keyboard/outside-click navigation controller
 * reused across both `ArticleEditor` and `RichMarkdownComposer`.
 */
export function useTriggerNavigation({
  menuSlotSelector = '[data-slot="trigger-command-menu"]',
  isSuppressed,
  filterMatch,
  captureTab = true,
}: UseTriggerNavigationOptions = {}) {
  const [triggerMatch, setTriggerMatch] = useState<TriggerMatch | null>(null);
  const [triggerSelectedIdx, setTriggerSelectedIdx] = useState(0);
  const triggerMatchRef = useRef<TriggerMatch | null>(null);
  const triggerStateRef = useRef<TriggerKeyboardState>({
    match: null,
    itemsCount: 0,
    selectedIdx: 0,
    onSelect: () => {},
  });

  const isSuppressedRef = useRef(isSuppressed);
  const filterMatchRef = useRef(filterMatch);
  useEffect(() => {
    isSuppressedRef.current = isSuppressed;
    filterMatchRef.current = filterMatch;
  });

  const clearTrigger = useCallback((): void => {
    triggerMatchRef.current = null;
    setTriggerMatch(null);
    setTriggerSelectedIdx(0);
  }, []);

  const syncTriggerFromEditor = useCallback((ed: Editor | null): void => {
    if (!ed || ed.isDestroyed || isSuppressedRef.current?.()) {
      if (triggerMatchRef.current) {
        triggerMatchRef.current = null;
        setTriggerMatch(null);
      }
      return;
    }

    const { from, empty } = ed.state.selection;
    let next: TriggerMatch | null = null;
    if (empty) {
      const $pos = ed.state.doc.resolve(from);
      if (!$pos.parent.type.spec.code) {
        const textBefore = $pos.parent.textBetween(
          0,
          $pos.parentOffset,
          undefined,
          "\ufffc",
        );
        next = detectEditorTrigger(textBefore, from);
        if (next && filterMatchRef.current) {
          next = filterMatchRef.current(next);
        }
      }
    }

    if (!triggersEqual(triggerMatchRef.current, next)) {
      triggerMatchRef.current = next;
      setTriggerMatch(next);
      setTriggerSelectedIdx(0);
    }
  }, []);

  useEventListener(
    "pointerdown",
    (event: PointerEvent) => {
      if (!triggerMatchRef.current) return;
      const target = event.target instanceof Element ? event.target : null;
      if (menuSlotSelector && target?.closest(menuSlotSelector)) return;
      triggerMatchRef.current = null;
      setTriggerMatch(null);
    },
    undefined,
    { capture: true },
  );

  const handleTriggerKeyDown = useCallback((event: KeyboardEvent): boolean => {
    if (isImeEvent(event)) return false;
    const trig = triggerStateRef.current;
    if (!trig.match) return false;

    if (event.key === "ArrowDown") {
      event.preventDefault();
      setTriggerSelectedIdx((prev) =>
        trig.itemsCount > 0 ? (prev + 1) % trig.itemsCount : 0,
      );
      return true;
    }
    if (event.key === "ArrowUp") {
      event.preventDefault();
      setTriggerSelectedIdx((prev) =>
        trig.itemsCount > 0 ? (prev - 1 + trig.itemsCount) % trig.itemsCount : 0,
      );
      return true;
    }
    if (
      (event.key === "Enter" && !event.shiftKey) ||
      (captureTab && event.key === "Tab")
    ) {
      if (trig.itemsCount > 0) {
        event.preventDefault();
        trig.onSelect(trig.selectedIdx);
        return true;
      }
    }
    if (event.key === "Escape") {
      event.preventDefault();
      triggerMatchRef.current = null;
      setTriggerMatch(null);
      return true;
    }
    return false;
  }, [captureTab]);

  return {
    triggerMatch,
    setTriggerMatch,
    triggerSelectedIdx,
    setTriggerSelectedIdx,
    triggerMatchRef,
    triggerStateRef,
    clearTrigger,
    syncTriggerFromEditor,
    handleTriggerKeyDown,
  };
}
