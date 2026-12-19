import type { DocumentId, DocumentSummary, LibraryViewMode } from "@inkade/core";
import type React from "react";
import {
  hasActiveOverlayInDom,
  isEditableEventTarget,
  isHotkeyRecorderActive,
  isImeEvent,
  isSuppressedBySequencePrefix,
} from "../../lib/shortcuts.ts";

/** Processes Library list/grid/table/board keyboard shortcuts (j/k, x, Enter, Shift+V, Escape). */
export function processLibraryKeyDown({
  event,
  bulkTagPopoverOpen,
  displayPopoverOpen,
  selectedDocIds,
  filteredDocs,
  orderedDocs,
  viewMode,
  showSplitPreview = false,
  selectedDocId,
  activeCursorDocId,
  scrollToDocIdRef,
  itemRefs,
  setBulkTagPopoverOpen,
  setDisplayPopoverOpen,
  setSelectedDocIds,
  setSelectedDocId,
  setActiveCursorDocId,
  toggleDocSelection,
  handleOpenStudioDoc,
}: {
  readonly event: KeyboardEvent;
  readonly bulkTagPopoverOpen: boolean;
  readonly displayPopoverOpen: boolean;
  readonly selectedDocIds: ReadonlySet<DocumentId>;
  readonly filteredDocs: readonly DocumentSummary[];
  readonly orderedDocs?: readonly DocumentSummary[] | undefined;
  readonly viewMode: LibraryViewMode;
  readonly showSplitPreview?: boolean | undefined;
  readonly selectedDocId: DocumentId | null;
  readonly activeCursorDocId: DocumentId | null;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly itemRefs: React.MutableRefObject<Map<DocumentId, HTMLElement>>;
  readonly setBulkTagPopoverOpen: (next: boolean) => void;
  readonly setDisplayPopoverOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly setSelectedDocIds: (next: ReadonlySet<DocumentId>) => void;
  readonly setSelectedDocId: (next: DocumentId | null) => void;
  readonly setActiveCursorDocId: (next: DocumentId | null) => void;
  readonly toggleDocSelection: (docId: DocumentId) => void;
  readonly handleOpenStudioDoc: (doc: DocumentSummary, event?: React.MouseEvent<HTMLElement>) => void;
}): void {
  if (
    event.defaultPrevented ||
    hasActiveOverlayInDom() ||
    isImeEvent(event) ||
    isHotkeyRecorderActive() ||
    isSuppressedBySequencePrefix(event) ||
    isEditableEventTarget(event.target) ||
    event.metaKey ||
    event.ctrlKey ||
    event.altKey
  ) {
    return;
  }
  const targetEl = event.target instanceof Element ? event.target : null;
  if (targetEl?.closest('[role="dialog"], [role="menu"]')) return;

  if (event.key === "Escape") {
    if (bulkTagPopoverOpen) setBulkTagPopoverOpen(false);
    else if (displayPopoverOpen) setDisplayPopoverOpen(false);
    else if (selectedDocIds.size > 0) setSelectedDocIds(new Set());
    else if (activeCursorDocId !== null) setActiveCursorDocId(null);
    return;
  }
  const lower = event.key.toLowerCase();
  if (event.shiftKey && lower === "v") {
    event.preventDefault();
    setDisplayPopoverOpen((prev) => !prev);
    return;
  }
  const visibleDocs = orderedDocs && orderedDocs.length > 0 ? orderedDocs : filteredDocs;
  if (event.shiftKey || displayPopoverOpen || bulkTagPopoverOpen || visibleDocs.length === 0) return;

  const usesSplitPreview = viewMode === "list" && Boolean(showSplitPreview);
  const currentCursorId = usesSplitPreview ? selectedDocId : activeCursorDocId;
  const currentIdx = currentCursorId ? visibleDocs.findIndex((d) => d.id === currentCursorId) : -1;

  if (lower === "j" || event.key === "ArrowDown" || lower === "k" || event.key === "ArrowUp") {
    event.preventDefault();
    const isDown = lower === "j" || event.key === "ArrowDown";
    const nextIdx = isDown
      ? Math.min(visibleDocs.length - 1, currentIdx < 0 ? 0 : currentIdx + 1)
      : Math.max(0, currentIdx < 0 ? 0 : currentIdx - 1);
    const nextDoc = visibleDocs[nextIdx];
    if (!nextDoc) return;
    if (usesSplitPreview) setSelectedDocId(nextDoc.id);
    else setActiveCursorDocId(nextDoc.id);
    if (scrollToDocIdRef.current) scrollToDocIdRef.current(nextDoc.id);
    else itemRefs.current.get(nextDoc.id)?.scrollIntoView({ block: "nearest" });
    if (!usesSplitPreview) {
      const rowEl = itemRefs.current.get(nextDoc.id);
      const focusTarget =
        rowEl?.tagName === "BUTTON"
          ? rowEl
          : rowEl?.querySelector<HTMLElement>("button[data-library-row-doc], [tabindex]");
      (focusTarget ?? rowEl)?.focus({ preventScroll: true });
    }
    return;
  }

  const activeDoc = visibleDocs[Math.max(0, currentIdx)];
  if (!activeDoc) return;
  if (lower === "x") {
    event.preventDefault();
    toggleDocSelection(activeDoc.id);
  } else if (event.key === "Enter" && !usesSplitPreview) {
    event.preventDefault();
    handleOpenStudioDoc(activeDoc);
  }
}
