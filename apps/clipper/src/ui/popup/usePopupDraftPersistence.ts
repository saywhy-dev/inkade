import type { SpaceId } from "@inkade/core";
import { useCallback, useEffect, useRef } from "react";
import { useDebounceCallback } from "usehooks-ts";
import { clearPopupDraft, savePopupDraft } from "../../shared/storage/popup-draft.ts";
import { formatTagsCsv } from "../../shared/storage/settings.ts";
import type { PopupDraft } from "../../shared/storage/types.ts";

/**
 * Debounced popup draft persistence with race-safe cancellation on explicit
 * discard (clip/highlight completion) and component unmount.
 */
export function usePopupDraftPersistence({
  enabled,
  url,
  title,
  tagsList,
  spaceId,
  highlightNote,
  aiSummaryText,
  saveDraft = savePopupDraft,
  clearDraft = clearPopupDraft,
}: {
  readonly enabled: boolean;
  readonly url: string | undefined;
  readonly title: string;
  readonly tagsList: readonly string[];
  readonly spaceId: SpaceId | "";
  readonly highlightNote: string;
  readonly aiSummaryText: string;
  readonly saveDraft?: (draft: Omit<PopupDraft, "savedAt">) => Promise<void>;
  readonly clearDraft?: () => Promise<void>;
}) {
  // Prevents stale pending effect / debounce flushes after a clip clears the draft.
  const draftClearedRef = useRef(false);

  const debouncedSaveDraft = useDebounceCallback((payload: Omit<PopupDraft, "savedAt">) => {
    if (draftClearedRef.current) return;
    void saveDraft(payload);
  }, 350);

  useEffect(() => {
    if (!enabled || !url || draftClearedRef.current) return;
    debouncedSaveDraft({
      url,
      title,
      tagsCsv: formatTagsCsv(tagsList),
      spaceId,
      highlightNote,
      aiSummary: aiSummaryText,
    });
  }, [
    aiSummaryText,
    debouncedSaveDraft,
    enabled,
    highlightNote,
    spaceId,
    tagsList,
    title,
    url,
  ]);

  useEffect(() => {
    return () => {
      debouncedSaveDraft.cancel();
    };
  }, [debouncedSaveDraft]);

  const discardDraft = useCallback(() => {
    draftClearedRef.current = true;
    debouncedSaveDraft.cancel();
    void clearDraft();
  }, [clearDraft, debouncedSaveDraft]);

  const resumeDraftSaving = useCallback(() => {
    draftClearedRef.current = false;
  }, []);

  return { discardDraft, resumeDraftSaving };
}
