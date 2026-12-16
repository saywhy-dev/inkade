/** Reason tag attached to the flush the exit path posts before leaving the document screen. */
export const DOCUMENT_EXIT_FLUSH_REASON = "navigate_back";

export interface FlushableCanvas {
  readonly flushNow: (reason?: string) => Promise<boolean>;
}

export interface DocumentExitNavigation {
  readonly canGoBack: () => boolean;
  readonly back: () => void;
  readonly replace: (path: "/") => void;
}

export interface ExitDocumentWithFlushInput {
  readonly canvas: FlushableCanvas | null | undefined;
  readonly isDirty: boolean;
  readonly navigation: DocumentExitNavigation;
  readonly onFlushed?: ((acked: boolean) => void) | undefined;
}

/**
 * Leaves the document screen only after the editor canvas acknowledged its `flush_now`.
 *
 * `router.back()` unmounts the screen immediately, which detaches the WebView before an
 * unawaited flush can run; awaiting the ack (or its 250 ms timeout) guarantees the canvas's last
 * autosave window reaches `latestDraftMarkdownRef` and the crash-draft store before teardown.
 * Navigation always proceeds — a frozen canvas must not trap the user on the screen.
 */
export async function exitDocumentWithFlush(
  input: ExitDocumentWithFlushInput,
): Promise<boolean> {
  let acked = true;
  if (input.isDirty && input.canvas) {
    acked = await input.canvas.flushNow(DOCUMENT_EXIT_FLUSH_REASON);
  }
  input.onFlushed?.(acked);
  if (input.navigation.canGoBack()) {
    input.navigation.back();
  } else {
    input.navigation.replace("/");
  }
  return acked;
}
