import type { DocumentId, DocumentSummary, LibraryViewMode } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useCallback } from "react";
import { inkadeNotifier } from "../../shell/notifier.ts";
import {
  getUnsavedNavigationBlocker,
  useWorkspaceShellStore,
} from "../../shell/workspace-shell-store.ts";
import type { LibraryViewUrlState } from "../types.ts";

export interface UseLibraryStudioNavigationOptions {
  readonly isUrlSearchControlled: boolean;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly onSelectDocument?: ((doc: DocumentSummary) => void) | undefined;
  readonly setViewMode: (next: LibraryViewMode) => void;
  readonly isLgUp: boolean;
  readonly selectedDocId: DocumentId | null;
  readonly setSelectedDocId: (next: DocumentId | null) => void;
  readonly setLocalSelectedDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setActiveCursorDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly studioDocId: DocumentId | null;
  readonly setStudioDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setSplitDocId: (next: DocumentId | null) => void;
}

function transitionLibraryViewMode({
  next,
  studioDocId,
  isUrlSearchControlled,
  urlState,
  onUrlStateChange,
  setViewMode,
  setStudioDocId,
  onError,
}: {
  readonly next: LibraryViewMode;
  readonly studioDocId: DocumentId | null;
  readonly isUrlSearchControlled: boolean;
  readonly urlState?: LibraryViewUrlState | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly setViewMode: (next: LibraryViewMode) => void;
  readonly setStudioDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly onError: (err: unknown) => void;
}): void {
  const blocker = getUnsavedNavigationBlocker();
  if (studioDocId !== null && blocker.shouldBlock) {
    if (isUrlSearchControlled) {
      onUrlStateChange?.({ view: next, doc: undefined });
      return;
    }
    if (blocker.options?.onSaveAndLeave) {
      void Promise.resolve(blocker.options.onSaveAndLeave())
        .then((ok) => {
          if (!ok) return;
          setViewMode(next);
          setStudioDocId(null);
        })
        .catch(onError);
      return;
    }
  }
  setViewMode(next);
  if (next !== "list") {
    setStudioDocId(null);
    if (isUrlSearchControlled && urlState?.doc) {
      onUrlStateChange?.({ view: next, doc: undefined });
    }
  }
}

async function runStudioDocTransition({
  studioDocId,
  nextDocId,
  isUrlSearchControlled,
  urlDocId,
  onUrlStateChange,
  setStudioDocId,
  setLocalSelectedDocId,
}: {
  readonly studioDocId: DocumentId | null;
  readonly nextDocId: DocumentId | null;
  readonly isUrlSearchControlled: boolean;
  readonly urlDocId: DocumentId | undefined;
  readonly onUrlStateChange?: ((patch: Partial<LibraryViewUrlState>) => void) | undefined;
  readonly setStudioDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
  readonly setLocalSelectedDocId: React.Dispatch<React.SetStateAction<DocumentId | null>>;
}): Promise<boolean> {
  if (studioDocId === nextDocId) return true;
  const blocker = getUnsavedNavigationBlocker();
  if (studioDocId !== null && blocker.shouldBlock) {
    if (isUrlSearchControlled && urlDocId !== (nextDocId ?? undefined)) {
      onUrlStateChange?.({ doc: nextDocId ?? undefined });
      return false;
    }
    if (blocker.options?.onSaveAndLeave) {
      const saved = await blocker.options.onSaveAndLeave();
      if (!saved) return false;
    }
  }
  setStudioDocId(nextDocId);
  setLocalSelectedDocId(nextDocId);
  if (isUrlSearchControlled) onUrlStateChange?.({ doc: nextDocId ?? undefined });
  return true;
}

/** Manages Studio document navigation, split-pane handoff, and unsaved blocker guards. */
export function useLibraryStudioNavigation({
  isUrlSearchControlled,
  urlState,
  onUrlStateChange,
  onSelectDocument,
  setViewMode,
  isLgUp,
  selectedDocId,
  setSelectedDocId,
  setLocalSelectedDocId,
  setActiveCursorDocId,
  studioDocId,
  setStudioDocId,
  setSplitDocId,
}: UseLibraryStudioNavigationOptions) {
  const { t } = useInkadeTranslation();

  const requestStudioDocChange = useCallback(
    (nextDocId: DocumentId | null): Promise<boolean> =>
      runStudioDocTransition({
        studioDocId,
        nextDocId,
        isUrlSearchControlled,
        urlDocId: urlState?.doc,
        onUrlStateChange,
        setStudioDocId,
        setLocalSelectedDocId,
      }),
    [isUrlSearchControlled, onUrlStateChange, setLocalSelectedDocId, setStudioDocId, studioDocId, urlState?.doc],
  );

  const openSplitWithPrimary = useCallback(
    (primaryDocId: DocumentId, splitTargetId: DocumentId): void => {
      if (studioDocId !== primaryDocId) {
        void requestStudioDocChange(primaryDocId)
          .then((ok) => {
            if (ok) setSplitDocId(splitTargetId);
          })
          .catch((err) => inkadeNotifier.error(t("common.pleaseRetry"), err));
        return;
      }
      setSplitDocId(splitTargetId);
    },
    [requestStudioDocChange, setSplitDocId, studioDocId, t],
  );

  const handleCloseStudioDoc = useCallback(() => {
    void requestStudioDocChange(null);
  }, [requestStudioDocChange]);

  const handleViewModeChange = (next: LibraryViewMode): void =>
    transitionLibraryViewMode({
      next,
      studioDocId,
      isUrlSearchControlled,
      urlState,
      onUrlStateChange,
      setViewMode,
      setStudioDocId,
      onError: (err) => inkadeNotifier.error(t("common.pleaseRetry"), err),
    });

  const handleSplitFromStudio = useCallback(
    (doc: DocumentSummary): void => {
      const primaryDocId = studioDocId ?? selectedDocId;
      if (primaryDocId && primaryDocId !== doc.id) {
        openSplitWithPrimary(primaryDocId, doc.id);
        return;
      }
      useWorkspaceShellStore.getState().openSplitDocument(doc.id);
      void requestStudioDocChange(doc.id);
    },
    [openSplitWithPrimary, requestStudioDocChange, selectedDocId, studioDocId],
  );

  const handleOpenStudioDoc = useCallback(
    (doc: DocumentSummary, event?: React.MouseEvent<HTMLElement>): void => {
      if (event && (event.metaKey || event.ctrlKey) && isLgUp) {
        const primaryDocId = studioDocId ?? selectedDocId;
        if (primaryDocId && primaryDocId !== doc.id) {
          openSplitWithPrimary(primaryDocId, doc.id);
          return;
        }
        useWorkspaceShellStore.getState().openSplitDocument(doc.id);
      }
      if (!event) {
        setActiveCursorDocId(doc.id);
      }
      if (onSelectDocument) {
        setSelectedDocId(doc.id);
        onSelectDocument(doc);
        return;
      }
      void requestStudioDocChange(doc.id).catch((err) =>
        inkadeNotifier.error(t("common.pleaseRetry"), err),
      );
    },
    [
      isLgUp, onSelectDocument, openSplitWithPrimary, requestStudioDocChange,
      selectedDocId, setActiveCursorDocId, setSelectedDocId, studioDocId, t,
    ],
  );

  return {
    requestStudioDocChange,
    handleCloseStudioDoc,
    handleViewModeChange,
    handleSplitFromStudio,
    handleOpenStudioDoc,
  };
}
