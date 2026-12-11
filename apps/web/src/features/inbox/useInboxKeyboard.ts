import type { DocumentRecord, DocumentSummary, Space, SpaceId } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect } from "react";
import { useEventListener } from "usehooks-ts";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import {
  hasActiveModalDialogInDom,
  hasActiveOverlayInDom,
  isEditableEventTarget,
  isImeEvent,
  isTextEditableEventTarget,
} from "../../lib/shortcuts.ts";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import { isArchivableBindingInboxItem } from "./inbox-kind-registry.ts";

interface InboxKeyboardDeps {
  readonly isReadOnly: boolean;
  readonly dispatchTarget: DispatchAdeTarget | null;
  readonly moveMenuOpen: boolean;
  readonly targetSpaces?: readonly Space[] | undefined;
  readonly onMoveToSpace?: ((doc: DocumentSummary, spaceId: SpaceId) => void) | undefined;
  readonly snoozePopoverOpen: boolean;
  readonly filteredItems: readonly UnifiedInboxEntry[];
  readonly selectedItem: UnifiedInboxEntry | null;
  readonly selectedDoc: DocumentSummary | null;
  readonly selectedFullDoc: DocumentRecord | null;
  readonly hasReviewDiff: boolean;
  readonly todayStr: string;
  readonly scrollToIndexRef: React.RefObject<((index: number) => void) | null>;
  readonly setSelectedItemId: (itemId: string | null) => void;
  readonly setCustomSnoozeDate: (date: string) => void;
  readonly setSnoozePopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setMoveMenuOpen: (open: boolean) => void;
  readonly setDispatchTarget: (target: DispatchAdeTarget | null) => void;
  readonly clearReadMutation: { readonly isPending: boolean; readonly mutate: () => void };
  readonly approveBindingMutation: {
    readonly isPending: boolean;
    readonly mutateAsync: (vars: {
      readonly bindingId: Extract<UnifiedInboxEntry, { kind: "blocking_question" }>["binding"]["id"];
      readonly approvalId: string;
      readonly decision: "approved" | "denied";
      readonly note?: string;
    }) => Promise<unknown>;
  };
  readonly toggleUnreadMutation: {
    readonly isPending: boolean;
    readonly mutate: (item: UnifiedInboxEntry) => void;
  };
  readonly archiveBindingMutation: {
    readonly isPending: boolean;
    readonly mutate: (id: Extract<UnifiedInboxEntry, { kind: "failed" }>["binding"]["id"]) => void;
  };
  readonly dismissBriefingMutation: {
    readonly isPending: boolean;
    readonly mutate: (
      id: Extract<UnifiedInboxEntry, { kind: "briefing_failed" }>["briefingRun"]["id"],
    ) => void;
  };
  readonly convertToArticleMutation: {
    readonly isPending: boolean;
    readonly mutate: (doc: DocumentSummary) => void;
  };
  readonly markReadMutation: {
    readonly isPending: boolean;
    readonly mutate: (docId: DocumentSummary["id"]) => void;
  };
  readonly archiveOutMutation: {
    readonly isPending: boolean;
    readonly mutate: (doc: DocumentSummary) => void;
  };
  readonly trashMutation: {
    readonly isPending: boolean;
    readonly mutate: (docId: DocumentSummary["id"]) => void;
  };
}

function handleBlockingQuestionShortcut(
  event: KeyboardEvent,
  selectedItem: UnifiedInboxEntry,
  approveBindingMutation: InboxKeyboardDeps["approveBindingMutation"],
): boolean {
  if (selectedItem.kind !== "blocking_question") return false;
  const pending = selectedItem.binding.pendingApproval;
  if (!pending || pending.decision != null || approveBindingMutation.isPending) return false;
  const optionCount = pending.options?.length ?? 0;
  const digit = Number.parseInt(event.key, 10);
  const option =
    Number.isFinite(digit) && digit >= 1 && digit <= optionCount
      ? pending.options?.[digit - 1]
      : undefined;
  // Only the numbered option shortcuts (`1`..`n`) belong to a blocking question. Bare letter keys
  // stay owned by the document shortcuts, so the documented `D` (dispatch ADE) can never silently
  // deny a pending agent action; denying stays on the explicit button / card-level Escape.
  if (!option) return false;
  event.preventDefault();
  void approveBindingMutation
    .mutateAsync({
      bindingId: selectedItem.binding.id,
      approvalId: pending.id,
      decision: "approved",
      note: option,
    })
    .catch(() => undefined);
  return true;
}

function handleSelectedDocShortcut(
  event: KeyboardEvent,
  lowerKey: string,
  selectedItem: UnifiedInboxEntry,
  selectedDoc: DocumentSummary,
  deps: InboxKeyboardDeps,
): void {
  if (lowerKey === "m") {
    event.preventDefault();
    deps.setMoveMenuOpen(true);
  } else if (lowerKey === "a" && selectedItem.kind === "clip") {
    event.preventDefault();
    if (!deps.convertToArticleMutation.isPending) deps.convertToArticleMutation.mutate(selectedDoc);
  } else if (lowerKey === "d") {
    event.preventDefault();
    deps.setDispatchTarget({
      target: { entityType: "document", entityId: selectedDoc.id },
      spaceId: selectedDoc.spaceId,
      title: selectedDoc.title,
      excerpt: selectedDoc.excerpt || deps.selectedFullDoc?.contentText.slice(0, 260) || "",
    });
  } else if (lowerKey === "e") {
    event.preventDefault();
    if (selectedItem.kind === "digest") {
      if (!deps.markReadMutation.isPending) deps.markReadMutation.mutate(selectedDoc.id);
    } else if (!deps.archiveOutMutation.isPending) {
      deps.archiveOutMutation.mutate(selectedDoc);
    }
  } else if (event.key === "Backspace" && !event.shiftKey && selectedItem.kind === "clip") {
    event.preventDefault();
    if (!deps.trashMutation.isPending) deps.trashMutation.mutate(selectedDoc.id);
  }
}

/** Handles Inbox M -> 1..6 Space move-menu shortcuts in capture phase before menu typeahead. */
export function processInboxMoveMenuCaptureKeyDown(
  event: KeyboardEvent,
  deps: InboxKeyboardDeps,
): boolean {
  if (
    !deps.moveMenuOpen ||
    event.defaultPrevented ||
    isImeEvent(event) ||
    isTextEditableEventTarget(event.target) ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  ) {
    return false;
  }
  const target = event.target as HTMLElement | null;
  if (
    hasActiveModalDialogInDom() ||
    target?.closest('[role="dialog"]:not([data-popup-kind="toast"])')
  ) {
    return false;
  }
  if (event.key === "Escape") {
    event.preventDefault();
    event.stopPropagation();
    deps.setMoveMenuOpen(false);
    return true;
  }
  if (deps.selectedDoc && !deps.isReadOnly && deps.targetSpaces && deps.onMoveToSpace) {
    const digit = Number.parseInt(event.key, 10);
    if (Number.isFinite(digit) && digit >= 1 && digit <= 6) {
      const pickedSpace = deps.targetSpaces[digit - 1];
      if (pickedSpace) {
        event.preventDefault();
        event.stopPropagation();
        deps.setMoveMenuOpen(false);
        deps.onMoveToSpace(deps.selectedDoc, pickedSpace.id);
        return true;
      }
    }
  }
  return false;
}

function shouldIgnoreInboxKeyEvent(event: KeyboardEvent): boolean {
  if (
    event.defaultPrevented ||
    isImeEvent(event) ||
    isTextEditableEventTarget(event.target) ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  ) {
    return true;
  }
  const target = event.target as HTMLElement | null;
  if (
    hasActiveModalDialogInDom() ||
    target?.closest('[role="dialog"]:not([data-popup-kind="toast"])')
  ) {
    return true;
  }
  return false;
}

function handleInboxNavigationShortcut(
  event: KeyboardEvent,
  lowerKey: string,
  deps: InboxKeyboardDeps,
): boolean {
  if (event.key !== "ArrowDown" && lowerKey !== "j" && event.key !== "ArrowUp" && lowerKey !== "k") {
    return false;
  }
  event.preventDefault();
  const currentIdx = deps.selectedItem
    ? deps.filteredItems.findIndex((item) => item.id === deps.selectedItem?.id)
    : -1;
  const isDown = event.key === "ArrowDown" || lowerKey === "j";
  const nextIdx = isDown
    ? Math.min(deps.filteredItems.length - 1, currentIdx < 0 ? 0 : currentIdx + 1)
    : Math.max(0, currentIdx < 0 ? 0 : currentIdx - 1);
  const nextItem = deps.filteredItems[nextIdx];
  if (nextItem) {
    deps.setSelectedItemId(nextItem.id);
    deps.scrollToIndexRef.current?.(nextIdx);
  }
  return true;
}

function handleInboxItemShortcut(
  event: KeyboardEvent,
  lowerKey: string,
  item: UnifiedInboxEntry,
  deps: InboxKeyboardDeps,
): void {
  if (!deps.isReadOnly && handleBlockingQuestionShortcut(event, item, deps.approveBindingMutation)) return;
  if (lowerKey === "h") {
    event.preventDefault();
    deps.setCustomSnoozeDate(deps.todayStr);
    deps.setSnoozePopoverOpen((prev) => !prev);
    return;
  }
  if (lowerKey === "u") {
    event.preventDefault();
    if (!deps.toggleUnreadMutation.isPending && !deps.isReadOnly) deps.toggleUnreadMutation.mutate(item);
    return;
  }
  if (lowerKey === "e" && isArchivableBindingInboxItem(item)) {
    event.preventDefault();
    if (!deps.archiveBindingMutation.isPending && !deps.isReadOnly) deps.archiveBindingMutation.mutate(item.binding.id);
    return;
  }
  if (item.kind === "briefing_failed" && lowerKey === "e") {
    event.preventDefault();
    if (!deps.dismissBriefingMutation.isPending && !deps.isReadOnly) deps.dismissBriefingMutation.mutate(item.briefingRun.id);
    return;
  }
  if (deps.selectedDoc && !deps.isReadOnly) {
    handleSelectedDocShortcut(event, lowerKey, item, deps.selectedDoc, deps);
  }
}

export function processInboxKeyDown(event: KeyboardEvent, deps: InboxKeyboardDeps): void {
  if (shouldIgnoreInboxKeyEvent(event)) return;
  if (deps.moveMenuOpen) {
    processInboxMoveMenuCaptureKeyDown(event, deps);
    return;
  }
  const target = event.target as HTMLElement | null;
  if (hasActiveOverlayInDom() || target?.closest('[role="menu"]') || deps.dispatchTarget) return;

  if (event.shiftKey && event.key === "Backspace") {
    event.preventDefault();
    if (!deps.clearReadMutation.isPending && !deps.isReadOnly) deps.clearReadMutation.mutate();
    return;
  }
  if (isEditableEventTarget(event.target)) {
    const queueRow = event.target instanceof Element ? event.target.closest("button[data-inbox-kind]") : null;
    if (!queueRow || event.key === " " || event.key === "Enter") return;
  }
  if (deps.snoozePopoverOpen || deps.filteredItems.length === 0) return;

  const lowerKey = event.key.toLowerCase();
  if (deps.hasReviewDiff && ["y", "n", "z"].includes(lowerKey)) return;
  if (handleInboxNavigationShortcut(event, lowerKey, deps)) return;
  if (deps.selectedItem) handleInboxItemShortcut(event, lowerKey, deps.selectedItem, deps);
}

/** Registers global inbox keyboard triage shortcuts with queue-row focus and modal guards. */
export function useInboxKeyboard(deps: InboxKeyboardDeps): void {
  useEffect(() => {
    if (!deps.moveMenuOpen || typeof window === "undefined") return;
    const handleMoveMenuCapture = (event: KeyboardEvent): void => {
      processInboxMoveMenuCaptureKeyDown(event, deps);
    };
    window.addEventListener("keydown", handleMoveMenuCapture, { capture: true });
    return () => {
      window.removeEventListener("keydown", handleMoveMenuCapture, { capture: true });
    };
  }, [deps]);

  const handleKeyDown = useCallback((event: KeyboardEvent) => processInboxKeyDown(event, deps), [deps]);
  useEventListener("keydown", handleKeyDown);
}
