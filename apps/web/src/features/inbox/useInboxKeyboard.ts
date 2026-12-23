import type { AgentApprovalDecision, DocumentRecord, DocumentSummary, Space, SpaceId } from "@inkade/core";
import { useAppHotkeys } from "@tanstack/react-hotkeys";
import type React from "react";
import { useCallback } from "react";
import {
  hasActiveModalDialogInDom,
  hasActiveOverlayInDom,
  isEditableEventTarget,
  isHotkeyRecorderActive,
  isSuppressedBySequencePrefix,
  passesAppShortcutGuards,
  useAppShortcut,
  useInkadeHotkey,
} from "../../lib/shortcuts.ts";
import type { DispatchAdeTarget } from "../shell/DispatchAdeDialog.tsx";
import type { UnifiedInboxEntry } from "./inbox-engine.ts";
import { isArchivableBindingInboxItem } from "./inbox-kind-registry.ts";
import { AGENT_APPROVAL_DECISIONS, CORE_ENTITY_TYPES } from "@inkade/core";

export interface InboxKeyboardDeps {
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
  readonly onRequestClearReadPreview?: (() => void) | undefined;
  readonly clearReadMutation: { readonly isPending: boolean; readonly mutate: () => void };
  readonly approveBindingMutation: {
    readonly isPending: boolean;
    readonly mutateAsync: (vars: {
      readonly bindingId: Extract<UnifiedInboxEntry, { kind: "blocking_question" }>["binding"]["id"];
      readonly approvalId: string;
      readonly decision: Exclude<AgentApprovalDecision, "adjusted">;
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

function canRunInboxBaseGuard(event: KeyboardEvent): boolean {
  if (isHotkeyRecorderActive() || isSuppressedBySequencePrefix(event)) return false;
  const target = event.target instanceof Element ? event.target : null;
  return passesAppShortcutGuards(event, {
    ignoreTargets: "text-editable",
    ignoreWhenOverlayOpen: false,
    shouldHandle: (candidate) =>
      !candidate.metaKey &&
      !candidate.ctrlKey &&
      !candidate.altKey &&
      !hasActiveModalDialogInDom() &&
      !target?.closest('[role="dialog"]:not([data-popup-kind="toast"])'),
  });
}

function isInboxItemTargetBlocked(event: KeyboardEvent, deps: InboxKeyboardDeps): boolean {
  const target = event.target instanceof Element ? event.target : null;
  if (
    deps.moveMenuOpen ||
    deps.snoozePopoverOpen ||
    deps.dispatchTarget !== null ||
    deps.filteredItems.length === 0 ||
    hasActiveOverlayInDom() ||
    target?.closest('[role="menu"]')
  ) {
    return true;
  }
  if (isEditableEventTarget(event.target)) {
    const queueRow = target?.closest("button[data-inbox-kind]");
    if (!queueRow || event.key === " " || event.key === "Enter") return true;
  }
  return deps.hasReviewDiff && ["y", "n", "z"].includes(event.key.toLowerCase());
}

function handleBlockingQuestionDigit(
  event: KeyboardEvent,
  deps: InboxKeyboardDeps,
): void {
  const selectedItem = deps.selectedItem;
  if (
    deps.isReadOnly ||
    !selectedItem ||
    selectedItem.kind !== "blocking_question" ||
    !canRunInboxBaseGuard(event) ||
    isInboxItemTargetBlocked(event, deps)
  ) {
    return;
  }
  const pending = selectedItem.binding.pendingApproval;
  if (!pending || pending.decision != null || deps.approveBindingMutation.isPending) return;
  const optionCount = pending.options?.length ?? 0;
  const digit = Number.parseInt(event.key, 10);
  const option =
    Number.isFinite(digit) && digit >= 1 && digit <= optionCount
      ? pending.options?.[digit - 1]
      : undefined;
  if (!option) return;
  event.preventDefault();
  void deps.approveBindingMutation
    .mutateAsync({
      bindingId: selectedItem.binding.id,
      approvalId: pending.id,
      decision: AGENT_APPROVAL_DECISIONS.byKey.Approved,
      note: option,
    })
    .catch(() => undefined);
}

/** Handles Inbox M -> 1..6 Space move-menu shortcuts in capture phase before menu typeahead. */
export function processInboxMoveMenuCaptureKeyDown(
  event: KeyboardEvent,
  deps: InboxKeyboardDeps,
): boolean {
  if (!deps.moveMenuOpen || !canRunInboxBaseGuard(event)) {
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

/**
 * Registers Inbox keyboard triage shortcuts directly on `APP_HOTKEYS` under `view:inbox` so
 * custom rebinds take effect immediately. Only dynamic `M -> 1..6` Space selection and `1..n`
 * blocking-question approval remain on guarded contextual listeners.
 */
export function useInboxKeyboard(deps: InboxKeyboardDeps): void {
  const appHotkeys = useAppHotkeys();
  const baseItemOpts = {
    guardMode: "none" as const,
    ignoreWhenOverlayOpen: false,
    shouldHandle: (event: KeyboardEvent) =>
      canRunInboxBaseGuard(event) && !isInboxItemTargetBlocked(event, deps),
  };

  const moveSelection = (event: KeyboardEvent, delta: 1 | -1): void => {
    event.preventDefault();
    const currentIdx = deps.selectedItem
      ? deps.filteredItems.findIndex((item) => item.id === deps.selectedItem?.id)
      : -1;
    const nextIdx =
      delta > 0
        ? Math.min(deps.filteredItems.length - 1, currentIdx < 0 ? 0 : currentIdx + 1)
        : Math.max(0, currentIdx < 0 ? 0 : currentIdx - 1);
    const nextItem = deps.filteredItems[nextIdx];
    if (nextItem) {
      deps.setSelectedItemId(nextItem.id);
      deps.scrollToIndexRef.current?.(nextIdx);
    }
  };

  useInkadeHotkey(
    appHotkeys["inbox-clear-read"],
    (event) => {
      event.preventDefault();
      if (!deps.clearReadMutation.isPending && !deps.isReadOnly) {
        if (deps.onRequestClearReadPreview) deps.onRequestClearReadPreview();
        else deps.clearReadMutation.mutate();
      }
    },
    {
      guardMode: "none",
      ignoreWhenOverlayOpen: false,
      shouldHandle: (event) => {
        const target = event.target instanceof Element ? event.target : null;
        return (
          canRunInboxBaseGuard(event) &&
          !deps.moveMenuOpen &&
          deps.dispatchTarget === null &&
          !hasActiveOverlayInDom() &&
          !target?.closest('[role="menu"]')
        );
      },
    },
  );

  useInkadeHotkey(appHotkeys["inbox-next"], (e) => moveSelection(e, 1), baseItemOpts);
  useInkadeHotkey("ArrowDown", (e) => moveSelection(e, 1), baseItemOpts);
  useInkadeHotkey(appHotkeys["inbox-prev"], (e) => moveSelection(e, -1), baseItemOpts);
  useInkadeHotkey("ArrowUp", (e) => moveSelection(e, -1), baseItemOpts);

  useInkadeHotkey(
    appHotkeys["inbox-snooze"],
    (event) => {
      if (!deps.selectedItem) return;
      event.preventDefault();
      deps.setCustomSnoozeDate(deps.todayStr);
      deps.setSnoozePopoverOpen((prev) => !prev);
    },
    baseItemOpts,
  );

  useInkadeHotkey(
    appHotkeys["inbox-unread"],
    (event) => {
      if (!deps.selectedItem) return;
      event.preventDefault();
      if (!deps.toggleUnreadMutation.isPending && !deps.isReadOnly) {
        deps.toggleUnreadMutation.mutate(deps.selectedItem);
      }
    },
    baseItemOpts,
  );

  useInkadeHotkey(
    appHotkeys["inbox-move"],
    (event) => {
      if (deps.isReadOnly || !deps.selectedDoc) return;
      event.preventDefault();
      deps.setMoveMenuOpen(true);
    },
    baseItemOpts,
  );

  useInkadeHotkey(
    appHotkeys["inbox-convert-article"],
    (event) => {
      if (deps.isReadOnly || !deps.selectedDoc || deps.selectedItem?.kind !== "clip") return;
      event.preventDefault();
      if (!deps.convertToArticleMutation.isPending) {
        deps.convertToArticleMutation.mutate(deps.selectedDoc);
      }
    },
    baseItemOpts,
  );

  useInkadeHotkey(
    appHotkeys["inbox-dispatch"],
    (event) => {
      if (deps.isReadOnly || !deps.selectedDoc) return;
      event.preventDefault();
      deps.setDispatchTarget({
        target: { entityType: CORE_ENTITY_TYPES.byKey.Document, entityId: deps.selectedDoc.id },
        spaceId: deps.selectedDoc.spaceId,
        title: deps.selectedDoc.title,
        excerpt: deps.selectedDoc.excerpt || deps.selectedFullDoc?.contentText.slice(0, 260) || "",
      });
    },
    baseItemOpts,
  );

  useInkadeHotkey(
    appHotkeys["inbox-dismiss"],
    (event) => {
      const item = deps.selectedItem;
      if (!item) return;
      if (isArchivableBindingInboxItem(item)) {
        event.preventDefault();
        if (!deps.archiveBindingMutation.isPending && !deps.isReadOnly) {
          deps.archiveBindingMutation.mutate(item.binding.id);
        }
        return;
      }
      if (item.kind === "briefing_failed") {
        event.preventDefault();
        if (!deps.dismissBriefingMutation.isPending && !deps.isReadOnly) {
          deps.dismissBriefingMutation.mutate(item.briefingRun.id);
        }
        return;
      }
      if (deps.isReadOnly || !deps.selectedDoc) return;
      event.preventDefault();
      if (item.kind === "digest") {
        if (!deps.markReadMutation.isPending) deps.markReadMutation.mutate(deps.selectedDoc.id);
      } else if (!deps.archiveOutMutation.isPending) {
        deps.archiveOutMutation.mutate(deps.selectedDoc);
      }
    },
    baseItemOpts,
  );

  useInkadeHotkey(
    appHotkeys["inbox-trash"],
    (event) => {
      if (deps.isReadOnly || !deps.selectedDoc || deps.selectedItem?.kind !== "clip") return;
      event.preventDefault();
      if (!deps.trashMutation.isPending) deps.trashMutation.mutate(deps.selectedDoc.id);
    },
    baseItemOpts,
  );

  const handleMoveMenuCapture = useCallback(
    (event: KeyboardEvent) => {
      processInboxMoveMenuCaptureKeyDown(event, deps);
    },
    [deps],
  );
  const handleBlockingDigit = useCallback(
    (event: KeyboardEvent) => {
      handleBlockingQuestionDigit(event, deps);
    },
    [deps],
  );

  useAppShortcut({
    enabled: deps.moveMenuOpen,
    capture: true,
    ignoreTargets: "none",
    ignoreWhenOverlayOpen: false,
    skipDefaultPrevented: false,
    onKeyDown: handleMoveMenuCapture,
  });

  useAppShortcut({
    enabled: !deps.isReadOnly && deps.selectedItem?.kind === "blocking_question",
    ignoreTargets: "none",
    ignoreWhenOverlayOpen: false,
    skipDefaultPrevented: false,
    onKeyDown: handleBlockingDigit,
  });
}
