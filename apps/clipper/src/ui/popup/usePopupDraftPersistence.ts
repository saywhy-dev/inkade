import type { SpaceId } from "@inkade/core";
import { useCallback, useEffect, useRef } from "react";
import { useDebounceCallback } from "usehooks-ts";
import { clearPopupDraft, savePopupDraft } from "../../shared/storage/popup-draft.ts";
import { formatTagsCsv } from "../../shared/storage/settings.ts";
import type { PopupDraft } from "../../shared/storage/types.ts";

/**
 * Debounced popup draft persistence with race-safe cancellation on explicit
 * discard (clip/highlight completion) and zero-loss synchronous flush on
 * unmount, pagehide, and visibilitychange.
 */
export function usePopupDraftPersistence({
  enabled,
  url,
  title,
  tagsList,
  spaceId,
  highlightNote,
  aiSummaryText,
  personalNote,
  bodyOverride,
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
  readonly personalNote: string;
  readonly bodyOverride: string;
  readonly saveDraft?: (draft: Omit<PopupDraft, "savedAt">) => Promise<void>;
  readonly clearDraft?: (url?: string) => Promise<void>;
}) {
  // Prevents stale pending effect / debounce flushes after a clip clears the draft.
  const draftClearedRef = useRef(false);
  const latestPayloadRef = useRef<Omit<PopupDraft, "savedAt"> | null>(null);
  const urlRef = useRef<string | undefined>(url);
  const saveDraftRef = useRef(saveDraft);

  const runSaveDraft = useCallback((payload: Omit<PopupDraft, "savedAt">) => {
    if (draftClearedRef.current) return;
    void saveDraftRef.current(payload);
  }, []);
  const debouncedSaveDraft = useDebounceCallback(runSaveDraft, 350);

  useEffect(() => {
    urlRef.current = url;
    saveDraftRef.current = saveDraft;
  }, [saveDraft, url]);

  useEffect(() => {
    if (!enabled || !url || draftClearedRef.current) {
      latestPayloadRef.current = null;
      return;
    }
    const payload: Omit<PopupDraft, "savedAt"> = {
      url,
      title,
      tagsCsv: formatTagsCsv(tagsList),
      spaceId,
      highlightNote,
      aiSummary: aiSummaryText,
      personalNote,
      bodyOverride,
    };
    latestPayloadRef.current = payload;
    debouncedSaveDraft(payload);
  }, [
    aiSummaryText,
    bodyOverride,
    debouncedSaveDraft,
    enabled,
    highlightNote,
    personalNote,
    spaceId,
    tagsList,
    title,
    url,
  ]);

  const flushNow = useCallback(() => {
    debouncedSaveDraft.cancel();
    if (draftClearedRef.current || !latestPayloadRef.current) return;
    void saveDraftRef.current(latestPayloadRef.current);
  }, [debouncedSaveDraft]);

  useEffect(() => {
    const onVisibilityChange = () => {
      if (typeof document !== "undefined" && document.visibilityState === "hidden") {
        flushNow();
      }
    };
    const onPageHide = () => {
      flushNow();
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    if (typeof window !== "undefined") {
      window.addEventListener("pagehide", onPageHide);
    }
    return () => {
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
      if (typeof window !== "undefined") {
        window.removeEventListener("pagehide", onPageHide);
      }
      flushNow();
    };
  }, [flushNow]);

  const discardDraft = useCallback(() => {
    draftClearedRef.current = true;
    latestPayloadRef.current = null;
    debouncedSaveDraft.cancel();
    void clearDraft(urlRef.current);
  }, [clearDraft, debouncedSaveDraft]);

  const resumeDraftSaving = useCallback(() => {
    draftClearedRef.current = false;
  }, []);

  return { discardDraft, resumeDraftSaving, flushNow };
}
