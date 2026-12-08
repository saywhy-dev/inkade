import { isPreloadDocId } from "./mobile-editor-protocol.ts";

export const SCROLL_DIRECTION_THRESHOLD_PX = 12;

export interface ScrollDirectionSample {
  readonly direction: "up" | "down" | null;
  readonly scrollY: number;
  readonly progress: number;
}

export interface ScrollDirectionTracker {
  readonly update: (scrollY: number, maxScroll: number) => ScrollDirectionSample;
  readonly reset: (initialY?: number) => void;
}

/**
 * Hysteresis scroll tracker suppressing jitter below `thresholdPx` (default 12px)
 * so RN read-mode chrome only auto-hides/shows on deliberate scrolling.
 */
export function createScrollDirectionTracker(
  thresholdPx = SCROLL_DIRECTION_THRESHOLD_PX,
): ScrollDirectionTracker {
  const minDelta = Math.max(1, thresholdPx);
  let anchorY = 0;
  let lastEmittedDirection: "up" | "down" | null = null;

  return {
    update(rawScrollY: number, rawMaxScroll: number): ScrollDirectionSample {
      const scrollY = Math.max(0, Number.isFinite(rawScrollY) ? rawScrollY : 0);
      const maxScroll = Math.max(0, Number.isFinite(rawMaxScroll) ? rawMaxScroll : 0);
      const progress = maxScroll <= 0 ? 0 : Math.min(1, Math.max(0, scrollY / maxScroll));

      if (scrollY <= 4) {
        anchorY = scrollY;
        if (lastEmittedDirection === "down") {
          lastEmittedDirection = "up";
          return { direction: "up", scrollY, progress };
        }
        return { direction: null, scrollY, progress };
      }

      const delta = scrollY - anchorY;
      if (Math.abs(delta) < minDelta) {
        return { direction: null, scrollY, progress };
      }

      const nextDirection: "up" | "down" = delta > 0 ? "down" : "up";
      anchorY = scrollY;
      if (nextDirection === lastEmittedDirection) {
        return { direction: null, scrollY, progress };
      }
      lastEmittedDirection = nextDirection;
      return { direction: nextDirection, scrollY, progress };
    },

    reset(initialY = 0): void {
      anchorY = Math.max(0, Number.isFinite(initialY) ? initialY : 0);
      lastEmittedDirection = null;
    },
  };
}

export interface DirtySaveGuard {
  readonly isDirty: () => boolean;
  readonly syncClean: (documentId: string, version: number, markdown: string) => void;
  readonly markDirty: () => void;
  readonly recordDraft: (markdown: string) => void;
  readonly flushIfDirty: (
    readLatestMarkdown: () => string,
    hasEditorPendingChanges?: boolean,
  ) => { readonly documentId: string; readonly markdown: string; readonly expectedVersion: number } | null;
}

/**
 * Guards article saves against spurious ProseMirror trailing-newline diffs on unedited documents
 * while ensuring dirty edits always flush synchronously on `flush_now` / `pagehide`.
 */
export function createDirtySaveGuard(): DirtySaveGuard {
  let dirty = false;
  let documentId = "";
  let version = 1;
  let latestMarkdown = "";

  return {
    isDirty: () => dirty,
    syncClean(nextDocId: string, nextVersion: number, nextMarkdown: string): void {
      documentId = nextDocId;
      version = Math.max(1, nextVersion);
      latestMarkdown = nextMarkdown;
      dirty = false;
    },
    markDirty(): void {
      dirty = true;
    },
    recordDraft(nextMarkdown: string): void {
      latestMarkdown = nextMarkdown;
      dirty = true;
    },
    flushIfDirty(readLatestMarkdown, hasEditorPendingChanges = false) {
      if (!documentId || isPreloadDocId(documentId)) return null;
      if (!dirty && !hasEditorPendingChanges) return null;
      const flushed = readLatestMarkdown();
      latestMarkdown = flushed;
      dirty = false;
      return {
        documentId,
        markdown: latestMarkdown,
        expectedVersion: version,
      };
    },
  };
}
