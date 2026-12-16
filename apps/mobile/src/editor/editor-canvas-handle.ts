import type {
  AdeThreadBinding,
  DocumentRecord,
  EntityCommentRecord,
  MobileCanvasMode,
  MobileCanvasThemePayload,
  MobileEditorCommand,
  MobileHostToCanvasMessage,
  OutlineNode,
} from "@inkade/core";

/** Imperative surface the native document shell drives on the canvas WebView. */
export interface EditorCanvasWebViewHandle {
  readonly sendMessage: (message: MobileHostToCanvasMessage) => void;
  /**
   * Asks the canvas to flush its dirty buffer; resolves `true` on `flush_ack` and `false` when
   * the canvas is not ready, the ack times out (250 ms), or the WebView tears down first.
   */
  readonly flushNow: (reason?: string) => Promise<boolean>;
  readonly execCommand: (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ) => void;
  readonly insertAtTrigger: (
    text: string,
    replaceFrom?: number,
    replaceTo?: number,
  ) => void;
  readonly scrollToHeading: (headingId: string) => void;
  readonly setMode: (mode: MobileCanvasMode) => void;
  readonly setImeSuppressed: (suppressed: boolean) => void;
  readonly setKeyboardInset: (insetPx: number) => void;
  readonly clearSelection: () => void;
  readonly syncTheme: (theme: MobileCanvasThemePayload) => void;
  readonly findSetQuery: (query: string) => void;
  readonly findStep: (direction: "next" | "prev") => void;
  readonly findClose: () => void;
}

export interface CanvasDocSnapshot {
  readonly document: DocumentRecord;
  readonly outlineNodes?: readonly OutlineNode[] | undefined;
  readonly comments?: readonly EntityCommentRecord[] | undefined;
  readonly bindings?: readonly AdeThreadBinding[] | undefined;
}

/**
 * Cheap structural signature for the canvas payload: a document re-render only pushes a
 * `document_update` when the signature actually changes.
 */
export function buildUpdateSignature(input: CanvasDocSnapshot): string {
  const outlineCount = input.outlineNodes?.length ?? 0;
  const outlineLatest = input.outlineNodes?.[outlineCount - 1]?.updatedAt ?? "";
  const commentKey = (input.comments ?? []).map((c) => `${c.id}:${c.updatedAt}`).join(",");
  const bindingKey = (input.bindings ?? [])
    .map((b) => `${b.id}:${b.status}:${b.lastSyncedAt}`)
    .join(",");
  return `${input.document.id}|${input.document.version}|${input.document.title}|${input.document.contentMarkdown.length}|${outlineCount}:${outlineLatest}|${commentKey}|${bindingKey}`;
}

/** Builds the imperative canvas handle by narrowing the two transport primitives. */
export function createCanvasHandle(
  sendMessage: (message: MobileHostToCanvasMessage) => void,
  flushNow: (reason?: string) => Promise<boolean>,
): EditorCanvasWebViewHandle {
  return {
    sendMessage,
    flushNow,
    execCommand: (command, payload) => {
      sendMessage({ kind: "exec_command", command, ...(payload ? { payload } : {}) });
    },
    insertAtTrigger: (text, replaceFrom, replaceTo) => {
      sendMessage({
        kind: "insert_at_trigger",
        text,
        ...(replaceFrom !== undefined ? { replaceFrom } : {}),
        ...(replaceTo !== undefined ? { replaceTo } : {}),
      });
    },
    scrollToHeading: (headingId) => sendMessage({ kind: "scroll_to_heading", headingId }),
    setMode: (nextMode) => sendMessage({ kind: "set_mode", mode: nextMode }),
    setImeSuppressed: (suppressed) => sendMessage({ kind: "set_ime_suppressed", suppressed }),
    setKeyboardInset: (insetPx) => sendMessage({ kind: "set_keyboard_inset", insetPx }),
    clearSelection: () => sendMessage({ kind: "clear_selection" }),
    syncTheme: (nextTheme) => sendMessage({ kind: "theme_change", theme: nextTheme }),
    findSetQuery: (query) => sendMessage({ kind: "find_set_query", query }),
    findStep: (direction) => sendMessage({ kind: "find_step", direction }),
    findClose: () => sendMessage({ kind: "find_close" }),
  };
}
