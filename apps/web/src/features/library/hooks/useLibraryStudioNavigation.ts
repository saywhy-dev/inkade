import type { DocumentId, DocumentSummary, LibraryViewMode } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useCallback } from "react";
import type { AppNavigationAdapter } from "../../shell/navigation.ts";
import { inkadeNotifier } from "../../shell/notifier.ts";
import { usePreferencesStore } from "../../shell/preferences-store.ts";
import {
  buildCurrentRouteRestoreKey,
  recordWorkspaceListSnapshot,
} from "../../shell/useWorkspaceListReturnRestore.ts";
import {
  getUnsavedNavigationBlocker,
  useWorkspaceShellStore,
} from "../../shell/workspace-shell-store.ts";
import type { LibraryViewUrlState } from "../types.ts";
import { LIBRARY_VIEW_MODES } from "@inkade/core";

export interface UseLibraryStudioNavigationOptions {
  readonly navigation: AppNavigationAdapter;
  readonly isUrlSearchControlled: boolean;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly onSelectDocument?: ((doc: DocumentSummary) => void) | undefined;
  readonly setViewMode: (next: LibraryViewMode) => void;
  readonly isLgUp: boolean;
  readonly selectedDocId: DocumentId | null;
  readonly setLocalSelectedDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setActiveCursorDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setSplitDocId: (next: DocumentId | null) => void;
  readonly itemRefs: React.MutableRefObject<Map<DocumentId, HTMLElement>>;
  readonly scrollToDocIdRef: React.MutableRefObject<((docId: DocumentId) => void) | null>;
  readonly getScrollTop?: (() => number) | undefined;
}

function transitionLibraryViewMode({
  next,
  selectedDocId,
  isUrlSearchControlled,
  urlState,
  onUrlStateChange,
  setViewMode,
  setLocalSelectedDocId,
  onError,
}: {
  readonly next: LibraryViewMode;
  readonly selectedDocId: DocumentId | null;
  readonly isUrlSearchControlled: boolean;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly setViewMode: (next: LibraryViewMode) => void;
  readonly setLocalSelectedDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly onError: (err: unknown) => void;
}): void {
  const blocker = getUnsavedNavigationBlocker();
  if (selectedDocId !== null && blocker.shouldBlock) {
    if (isUrlSearchControlled) {
      onUrlStateChange?.({ view: next, doc: undefined });
      return;
    }
    if (blocker.options?.onSaveAndLeave) {
      void Promise.resolve(blocker.options.onSaveAndLeave())
        .then((ok) => {
          if (!ok) return;
          setViewMode(next);
          setLocalSelectedDocId(null);
        })
        .catch(onError);
      return;
    }
  }
  setViewMode(next);
  if (next !== LIBRARY_VIEW_MODES.byKey.List) {
    setLocalSelectedDocId(null);
    if (isUrlSearchControlled && urlState?.doc) {
      onUrlStateChange?.({ view: next, doc: undefined });
    }
  }
}

async function runSelectedDocTransition({
  selectedDocId,
  nextDocId,
  isUrlSearchControlled,
  urlDocId,
  onUrlStateChange,
  setLocalSelectedDocId,
}: {
  readonly selectedDocId: DocumentId | null;
  readonly nextDocId: DocumentId | null;
  readonly isUrlSearchControlled: boolean;
  readonly urlDocId: DocumentId | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly setLocalSelectedDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
}): Promise<boolean> {
  if (selectedDocId === nextDocId) return true;
  const blocker = getUnsavedNavigationBlocker();
  if (selectedDocId !== null && blocker.shouldBlock) {
    if (isUrlSearchControlled && urlDocId !== (nextDocId ?? undefined)) {
      onUrlStateChange?.({ doc: nextDocId ?? undefined });
      return false;
    }
    if (blocker.options?.onSaveAndLeave) {
      const saved = await blocker.options.onSaveAndLeave();
      if (!saved) return false;
    }
  }
  setLocalSelectedDocId(nextDocId);
  if (isUrlSearchControlled) onUrlStateChange?.({ doc: nextDocId ?? undefined });
  return true;
}

function focusLibraryRowElement(el: HTMLElement | undefined): void {
  if (!el) return;
  const buttonTarget =
    el.tagName === "BUTTON"
      ? el
      : el.querySelector<HTMLElement>("button[data-library-row-doc], [tabindex]");
  (buttonTarget ?? el).focus({ preventScroll: true });
}

/**
 * Manages Library document opening across full-page routes (`/docs/$docId`), Split master-detail,
 * dual-pane Split (`Cmd/Ctrl+click`), unsaved blocker guards, and return scroll/focus restoration.
 */
export function useLibraryStudioNavigation({
  navigation,
  isUrlSearchControlled,
  urlState,
  onUrlStateChange,
  onSelectDocument,
  setViewMode,
  selectedDocId,
  setLocalSelectedDocId,
  setActiveCursorDocId,
  setSplitDocId,
  itemRefs,
  scrollToDocIdRef,
  getScrollTop,
}: UseLibraryStudioNavigationOptions) {
  const { t } = useInkadeTranslation();

  const requestSelectedDocChange = useCallback(
    (nextDocId: DocumentId | null): Promise<boolean> =>
      runSelectedDocTransition({
        selectedDocId,
        nextDocId,
        isUrlSearchControlled,
        urlDocId: urlState?.doc,
        onUrlStateChange,
        setLocalSelectedDocId,
      }),
    [isUrlSearchControlled, onUrlStateChange, selectedDocId, setLocalSelectedDocId, urlState?.doc],
  );

  const handleCloseSelectedDoc = useCallback(() => {
    const closingId = selectedDocId;
    void requestSelectedDocChange(null)
      .then((closed) => {
        if (!closed || !closingId) return;
        scrollToDocIdRef.current?.(closingId);
        window.requestAnimationFrame(() => focusLibraryRowElement(itemRefs.current.get(closingId)));
      })
      .catch((err) => inkadeNotifier.error(t("common.pleaseRetry"), err));
  }, [itemRefs, requestSelectedDocChange, scrollToDocIdRef, selectedDocId, t]);

  const handleViewModeChange = (next: LibraryViewMode): void =>
    transitionLibraryViewMode({
      next,
      selectedDocId,
      isUrlSearchControlled,
      urlState,
      onUrlStateChange,
      setViewMode,
      setLocalSelectedDocId,
      onError: (err) => inkadeNotifier.error(t("common.pleaseRetry"), err),
    });

  const cardOpenMode = usePreferencesStore((s) => s.cardOpenMode);
  const handleSplitFromStudio = useCallback(
    (doc: DocumentSummary): void => {
      if (selectedDocId && selectedDocId !== doc.id) {
        setSplitDocId(doc.id);
        return;
      }
      useWorkspaceShellStore.getState().openSplitDocument(doc.id);
    },
    [selectedDocId, setSplitDocId],
  );

  const handleOpenStudioDoc = useCallback(
    (doc: DocumentSummary, event?: React.MouseEvent<HTMLElement>): void => {
      if (event?.altKey) {
        event.preventDefault();
        navigation.openSidePeek(doc.id);
        return;
      }
      if (event && (event.metaKey || event.ctrlKey)) {
        event.preventDefault();
        navigation.openSidePeek(doc.id);
        return;
      }
      if (!event) setActiveCursorDocId(doc.id);
      if (onSelectDocument) {
        void requestSelectedDocChange(doc.id)
          .then((ok) => {
            if (ok) onSelectDocument(doc);
          })
          .catch((err) => inkadeNotifier.error(t("common.pleaseRetry"), err));
        return;
      }
      if (cardOpenMode === "peek") {
        navigation.openSidePeek(doc.id);
        return;
      }
      recordWorkspaceListSnapshot(buildCurrentRouteRestoreKey(), {
        scrollTop: getScrollTop?.() ?? 0,
        anchorId: doc.id,
      });
      navigation.openDocument(doc.id);
    },
    [
      cardOpenMode,
      getScrollTop,
      navigation,
      onSelectDocument,
      requestSelectedDocChange,
      setActiveCursorDocId,
      t,
    ],
  );

  return {
    requestSelectedDocChange,
    handleCloseSelectedDoc,
    handleViewModeChange,
    handleSplitFromStudio,
    handleOpenStudioDoc,
  };
}
