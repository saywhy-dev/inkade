import type { DocumentId } from "@inkade/core";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  getDocumentReadingProgress,
  registerReadingProgressCancelListener,
  saveDocumentReadingProgress,
} from "../storage/reading-progress.ts";

const READING_PROGRESS_THROTTLE_MS = 1000;

/**
 * Throttled reading-progress persistence: at most one write per second per document, with a
 * trailing flush so the last scroll position is never dropped. Also tracks live `0..1` reading progress.
 */
export function useReadingProgressTracker(documentId: DocumentId | undefined) {
  const progressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const pendingProgressRef = useRef<{ readonly docId: string; readonly progress: number } | null>(
    null,
  );
  const lastProgressSavedAtRef = useRef<number>(0);
  const [readingProgress, setReadingProgress] = useState<number>(() =>
    documentId ? (getDocumentReadingProgress(documentId) ?? 0) : 0,
  );

  useEffect(() => {
    setReadingProgress(documentId ? (getDocumentReadingProgress(documentId) ?? 0) : 0);
  }, [documentId]);

  const flushPendingReadingProgress = useCallback((): void => {
    if (progressTimerRef.current !== null) {
      clearTimeout(progressTimerRef.current);
      progressTimerRef.current = null;
    }
    const pending = pendingProgressRef.current;
    if (!pending) return;
    pendingProgressRef.current = null;
    lastProgressSavedAtRef.current = Date.now();
    saveDocumentReadingProgress(pending.docId, pending.progress);
  }, []);

  useEffect(() => {
    const unregisterCancel = registerReadingProgressCancelListener(() => {
      if (progressTimerRef.current !== null) {
        clearTimeout(progressTimerRef.current);
        progressTimerRef.current = null;
      }
      pendingProgressRef.current = null;
    });
    return () => {
      unregisterCancel();
      flushPendingReadingProgress();
    };
  }, [flushPendingReadingProgress]);

  const handleScrollProgress = useCallback(
    (progress: number): void => {
      if (!documentId || !Number.isFinite(progress)) return;
      const clamped = Math.min(1, Math.max(0, progress));
      setReadingProgress(clamped);
      pendingProgressRef.current = { docId: documentId, progress: clamped };
      const elapsed = Date.now() - lastProgressSavedAtRef.current;
      if (elapsed >= READING_PROGRESS_THROTTLE_MS) {
        flushPendingReadingProgress();
        return;
      }
      if (progressTimerRef.current === null) {
        const waitMs = Math.max(50, READING_PROGRESS_THROTTLE_MS - elapsed);
        progressTimerRef.current = setTimeout(() => flushPendingReadingProgress(), waitMs);
      }
    },
    [documentId, flushPendingReadingProgress],
  );

  return { flushPendingReadingProgress, handleScrollProgress, readingProgress };
}
