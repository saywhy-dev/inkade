import type { DocumentRecord } from "@inkade/core";
import type React from "react";
import { useCallback, useEffect, useRef } from "react";
import { AppState } from "react-native";
import { saveCrashDraft } from "./crash-drafts.ts";
import type { EditorCanvasWebViewHandle } from "./EditorCanvasWebView.tsx";

const CRASH_DRAFT_THROTTLE_MS = 1200;

export interface PendingCrashDraftSnapshot {
  readonly docId: string;
  readonly baseVersion: number;
  readonly markdown: string;
}

/**
 * Throttles dirty markdown snapshot writes to SQLite KV and flushes synchronously whenever
 * React Native enters `background`/`inactive` or the document screen unmounts.
 */
export function useCrashDraftPersistence(
  document: DocumentRecord | undefined,
  isDirtyRef: React.RefObject<boolean>,
  latestDraftMarkdownRef: React.RefObject<string | null>,
  latestBaseVersionRef: React.RefObject<number>,
  canvasRef: React.RefObject<EditorCanvasWebViewHandle | null>,
) {
  const throttleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const lastSavedAtRef = useRef(0);
  const pendingRef = useRef<PendingCrashDraftSnapshot | null>(null);

  const flushCrashDraftNow = useCallback((): void => {
    if (throttleTimerRef.current !== null) {
      clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
    const pending = pendingRef.current;
    if (pending) {
      pendingRef.current = null;
      lastSavedAtRef.current = Date.now();
      saveCrashDraft({ ...pending, updatedAt: lastSavedAtRef.current });
      return;
    }
    if (!document) return;
    const latestMd = latestDraftMarkdownRef.current;
    if (isDirtyRef.current && latestMd !== null && latestMd !== document.contentMarkdown) {
      lastSavedAtRef.current = Date.now();
      saveCrashDraft({
        docId: document.id,
        baseVersion: latestBaseVersionRef.current || document.version,
        markdown: latestMd,
        updatedAt: lastSavedAtRef.current,
      });
    }
  }, [document, isDirtyRef, latestBaseVersionRef, latestDraftMarkdownRef]);

  const scheduleCrashDraftSave = useCallback(
    (snapshot: PendingCrashDraftSnapshot): void => {
      pendingRef.current = snapshot;
      const elapsed = Date.now() - lastSavedAtRef.current;
      if (elapsed >= CRASH_DRAFT_THROTTLE_MS) {
        flushCrashDraftNow();
        return;
      }
      if (throttleTimerRef.current === null) {
        throttleTimerRef.current = setTimeout(
          () => flushCrashDraftNow(),
          Math.max(50, CRASH_DRAFT_THROTTLE_MS - elapsed),
        );
      }
    },
    [flushCrashDraftNow],
  );

  useEffect(() => {
    const sub = AppState.addEventListener("change", (nextState) => {
      if (nextState === "background" || nextState === "inactive") {
        flushCrashDraftNow();
        if (isDirtyRef.current) canvasRef.current?.flushNow("crash_draft_background");
      }
    });
    return () => {
      sub.remove();
      flushCrashDraftNow();
    };
  }, [canvasRef, flushCrashDraftNow, isDirtyRef]);

  const cancelPendingCrashDraft = useCallback((): void => {
    if (throttleTimerRef.current !== null) {
      clearTimeout(throttleTimerRef.current);
      throttleTimerRef.current = null;
    }
    pendingRef.current = null;
  }, []);

  return { scheduleCrashDraftSave, cancelPendingCrashDraft };
}
