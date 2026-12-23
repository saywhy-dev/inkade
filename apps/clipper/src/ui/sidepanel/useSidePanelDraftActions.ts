import type { CommentColor, SpaceId } from "@inkade/core";
import { useCallback, useRef, type MutableRefObject } from "react";
import { useClipperSettingsStore } from "../stores/settings-store.ts";
import { useSidePanelStore } from "../stores/sidepanel-store.ts";
import {
  createEmptyCaptureDraft,
  createSidePanelDraftStore,
  hasEditedCaptureDraft,
  type SidePanelCaptureDraft,
} from "./sidepanel-draft-isolation.ts";

export interface SidePanelEditedFlags {
  titleEdited: boolean;
  tagsEdited: boolean;
  spaceEdited: boolean;
  appendEdited: boolean;
}

export function useSidePanelDraftActions(
  dirtyNoteIdsRef: MutableRefObject<Set<string>>,
  contextKeyRef: MutableRefObject<string>,
) {
  const patch = useSidePanelStore((s) => s.patch);
  const draftStoreRef = useRef(createSidePanelDraftStore(30));
  const editedFlagsRef = useRef<SidePanelEditedFlags>({
    titleEdited: false,
    tagsEdited: false,
    spaceEdited: false,
    appendEdited: false,
  });

  const persistCurrentDraft = useCallback(
    (key: string) => {
      if (!key) return;
      const state = useSidePanelStore.getState();
      const dirtyNotes: Record<string, string> = {};
      const dirtyIds: string[] = [];
      for (const id of dirtyNoteIdsRef.current) {
        if (id in state.noteDrafts) {
          const draftText = state.noteDrafts[id];
          dirtyNotes[id] = draftText === undefined ? "" : draftText;
          dirtyIds.push(id);
        }
      }
      const snapshot: SidePanelCaptureDraft = {
        titleDraft: state.clipTitleDraft,
        titleEdited: editedFlagsRef.current.titleEdited,
        tagsDraft: [...state.clipTagsDraft],
        tagsEdited: editedFlagsRef.current.tagsEdited,
        spaceId: state.spaceId,
        spaceEdited: editedFlagsRef.current.spaceEdited,
        appendToDaily: state.appendToDaily,
        appendEdited: editedFlagsRef.current.appendEdited,
        selectionHighlightNote: state.selectionHighlightNote,
        selectionHighlightColor: state.selectionHighlightColor,
        noteDrafts: dirtyNotes,
        dirtyNoteIds: dirtyIds,
        updatedAt: Date.now(),
      };
      if (hasEditedCaptureDraft(snapshot)) {
        draftStoreRef.current.set(key, snapshot);
      } else {
        draftStoreRef.current.delete(key);
      }
    },
    [dirtyNoteIdsRef],
  );

  const updateTitleDraft = useCallback(
    (value: string) => {
      editedFlagsRef.current.titleEdited = true;
      patch({ clipTitleDraft: value });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const updateTagsDraft = useCallback(
    (tags: string[]) => {
      editedFlagsRef.current.tagsEdited = true;
      patch({ clipTagsDraft: tags });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const updateSpaceDraft = useCallback(
    (spaceId: SpaceId | "") => {
      editedFlagsRef.current.spaceEdited = true;
      patch({ spaceId });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const updateAppendDailyDraft = useCallback(
    (appendToDaily: boolean) => {
      editedFlagsRef.current.appendEdited = true;
      patch({ appendToDaily });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const updateSelectionNoteDraft = useCallback(
    (note: string) => {
      patch({ selectionHighlightNote: note });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const updateSelectionColorDraft = useCallback(
    (color: CommentColor) => {
      patch({ selectionHighlightColor: color });
      persistCurrentDraft(contextKeyRef.current);
    },
    [contextKeyRef, patch, persistCurrentDraft],
  );

  const clearSavedCaptureDraft = useCallback(
    (targetKey: string, mode: "clip" | "meta" | "highlight") => {
      if (!targetKey) return;
      if (targetKey === contextKeyRef.current) {
        if (mode === "meta") {
          editedFlagsRef.current.titleEdited = false;
          editedFlagsRef.current.tagsEdited = false;
          editedFlagsRef.current.spaceEdited = false;
        } else if (mode === "clip") {
          editedFlagsRef.current.appendEdited = false;
        }
        persistCurrentDraft(targetKey);
        return;
      }
      const existing = draftStoreRef.current.get(targetKey);
      if (!existing) return;
      let next: SidePanelCaptureDraft;
      if (mode === "meta") {
        next = {
          ...existing,
          titleEdited: false,
          tagsEdited: false,
          spaceEdited: false,
          updatedAt: Date.now(),
        };
      } else if (mode === "highlight") {
        next = { ...existing, selectionHighlightNote: "", updatedAt: Date.now() };
      } else {
        next = { ...existing, appendEdited: false, updatedAt: Date.now() };
      }
      if (hasEditedCaptureDraft(next)) {
        draftStoreRef.current.set(targetKey, next);
      } else {
        draftStoreRef.current.delete(targetKey);
      }
    },
    [contextKeyRef, persistCurrentDraft],
  );

  const retainFailedNoteDraft = useCallback(
    (targetKey: string, highlightId: string, bodyMarkdown: string) => {
      if (!targetKey || targetKey === contextKeyRef.current) return;
      const cfg = useClipperSettingsStore.getState().settings;
      const existing =
        draftStoreRef.current.get(targetKey) ??
        createEmptyCaptureDraft({
          spaceId: cfg.defaultSpaceId,
          appendToDaily: cfg.defaultAppendToDaily,
          highlightColor: cfg.highlightColor,
        });
      const nextDirtyIds = existing.dirtyNoteIds.includes(highlightId)
        ? [...existing.dirtyNoteIds]
        : [...existing.dirtyNoteIds, highlightId];
      draftStoreRef.current.set(targetKey, {
        ...existing,
        noteDrafts: { ...existing.noteDrafts, [highlightId]: bodyMarkdown },
        dirtyNoteIds: nextDirtyIds,
        updatedAt: Date.now(),
      });
    },
    [contextKeyRef],
  );

  return {
    draftStoreRef,
    editedFlagsRef,
    persistCurrentDraft,
    updateTitleDraft,
    updateTagsDraft,
    updateSpaceDraft,
    updateAppendDailyDraft,
    updateSelectionNoteDraft,
    updateSelectionColorDraft,
    clearSavedCaptureDraft,
    retainFailedNoteDraft,
  };
}
