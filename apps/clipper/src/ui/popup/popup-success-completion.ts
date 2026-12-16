import type { ClipLookupResult } from "@inkade/core";
import type { ClipperUiStatus } from "../shared/clipper-ui-helpers.ts";

export interface PopupSuccessPatch {
  readonly status: ClipperUiStatus;
  readonly highlightNote?: string;
  readonly existingLookup?: ClipLookupResult | null;
}

export interface PopupSuccessCompletionOptions {
  readonly patch: (partial: PopupSuccessPatch) => void;
  readonly discardDraft: () => void;
  readonly scheduleAutoCloseIfEnabled: () => void;
}

/**
 * Unified success tail for Popup clip/highlight actions:
 * - every success path (background online, direct fallback, offline queued) clears the persisted
 *   draft so reopening the popup never resurrects an already-submitted/queued draft;
 * - only online completions auto-close; queued-offline stays open to show its queue status hint.
 */
export function completePopupSuccess(
  options: PopupSuccessCompletionOptions,
  result: {
    readonly status: ClipperUiStatus;
    readonly queuedOffline: boolean;
    readonly highlightNote?: string | undefined;
    readonly existingLookup?: ClipLookupResult | null | undefined;
  },
): void {
  options.patch({
    status: result.status,
    ...(result.highlightNote !== undefined ? { highlightNote: result.highlightNote } : {}),
    ...(result.existingLookup !== undefined ? { existingLookup: result.existingLookup } : {}),
  });
  options.discardDraft();
  if (!result.queuedOffline) {
    options.scheduleAutoCloseIfEnabled();
  }
}
