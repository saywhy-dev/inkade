import type { DocumentId, DocumentAutosaveStatus } from "@inkade/core";
import { useCallback, useRef, useState } from "react";
import type { WebDocViewMode } from "../shell/navigation.ts";
import { readStoredNewDocDraft } from "../shell/new-doc-draft.ts";
import { readRestorableConflictEmergencyDraft } from "./useDocumentEmergencyDraftLifecycle.ts";
import { usePreferencesStore, useUserPreferences } from "../shell/preferences-store.ts";

export function useDocumentEditorViewState({
  mode,
  isDraftRoute,
  activeDraftKey,
  workspaceScope,
}: {
  readonly mode?: WebDocViewMode | undefined;
  readonly isDraftRoute: boolean;
  readonly activeDraftKey: string;
  readonly workspaceScope: string;
}) {
  const { preferences: userPrefs, updatePreferences } = useUserPreferences();
  const [viewModeOverride, setViewModeOverride] = useState<WebDocViewMode | null>(mode ?? null);
  const [editorMode, setEditorMode] = useState<"rich" | "source">("rich");
  const showFormatBar = userPrefs.layout.showFormatBar;
  const setShowFormatBar = useCallback(
    (next: boolean | ((prev: boolean) => boolean)) => {
      const current = usePreferencesStore.getState().preferences.layout.showFormatBar;
      updatePreferences({ layout: { showFormatBar: typeof next === "function" ? next(current) : next } });
    },
    [updatePreferences],
  );

  const [restorableConflict] = useState(() =>
    isDraftRoute ? null : readRestorableConflictEmergencyDraft(workspaceScope, activeDraftKey as DocumentId),
  );
  const [initialMarkdown] = useState(() =>
    restorableConflict?.contentMarkdown ??
      (isDraftRoute ? (readStoredNewDocDraft(workspaceScope, activeDraftKey)?.contentMarkdown ?? "") : ""),
  );
  const [draftMarkdown, setDraftMarkdown] = useState(initialMarkdown);
  const latestDraftRef = useRef(initialMarkdown);
  const [isDirty, setIsDirty] = useState(Boolean(restorableConflict));
  const [autosaveStatus, setAutosaveStatus] = useState<DocumentAutosaveStatus>("idle");
  const [syncBacklinks, setSyncBacklinks] = useState(true);

  return {
    viewModeOverride,
    setViewModeOverride,
    editorMode,
    setEditorMode,
    showFormatBar,
    setShowFormatBar,
    draftMarkdown,
    setDraftMarkdown,
    latestDraftRef,
    isDirty,
    setIsDirty,
    autosaveStatus,
    setAutosaveStatus,
    syncBacklinks,
    setSyncBacklinks,
  };
}
