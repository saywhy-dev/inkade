import {
  parseMobileCanvasMessage,
  type DocumentKind,
  type MobileCanvasMode,
  type MobileCanvasSelectionState,
  type MobileCanvasThemePayload,
  type MobileCanvasToHostMessage,
  type MobileCanvasTocHeading,
  type MobileCanvasTrigger,
  type MobileEditorCommand,
  type MobileHostToCanvasMessage,
  type MobileSelectionIntent,
  type ParsedOutlineBatchOperation,
} from "@inkade/core";
import { MOBILE_NATIVE_I18N_KEYS } from "../components/native/i18n-keys.ts";
import type { MobileTheme } from "../theme/tokens.ts";

export const MOBILE_EDITOR_PRELOAD_DOC_ID = "preload" as const;

export type EditorToolbarItemId =
  | "formatMatrix"
  | "blockMenu"
  | "wikilink"
  | "tag"
  | "heading"
  | "taskList"
  | "blockquote"
  | "code"
  | "bold"
  | "italic"
  | "undo"
  | "redo"
  | "outdent"
  | "indent"
  | "moveUp"
  | "moveDown"
  | "zoomIn"
  | "dismissKeyboard";

export type EditorToolbarItemKind =
  | "command"
  | "trigger"
  | "blockMenu"
  | "formatMatrix"
  | "dismiss";
export type EditorToolbarItemGroup = "outline-structure" | "format" | "insert" | "dismiss";

export type EditorToolbarLabelKey =
  | "mobile.editor.formatMatrixTitle"
  | "editor.blockquote"
  | "outline.undo"
  | "outline.redo"
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarBlockMenu
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarHeading
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarBold
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarItalic
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarCode
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarChecklist
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarLink
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarTag
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarOutdent
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarIndent
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarMoveUp
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarMoveDown
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarZoom
  | typeof MOBILE_NATIVE_I18N_KEYS.doc.toolbarDismissKeyboard;

export interface EditorToolbarItemSpec {
  readonly id: EditorToolbarItemId;
  readonly kind: EditorToolbarItemKind;
  readonly group: EditorToolbarItemGroup;
  readonly labelKey: EditorToolbarLabelKey;
  readonly command?: MobileEditorCommand | undefined;
  readonly triggerKind?: "wikilink" | "tag" | "slash" | undefined;
  readonly active: boolean;
  readonly disabled: boolean;
  readonly pinnedRight?: boolean | undefined;
}

export interface EditorToolbarSpec {
  readonly mode: "outline" | "article";
  readonly scrollableItems: readonly EditorToolbarItemSpec[];
  readonly dismissItem: EditorToolbarItemSpec;
  readonly items: readonly EditorToolbarItemSpec[];
}

export interface MobileCanvasHostEventHandlers {
  readonly onReady?: ((documentId: string) => void) | undefined;
  readonly onSaveMarkdown?:
    | ((payload: {
        readonly documentId: string;
        readonly markdown: string;
        readonly expectedVersion: number;
      }) => void)
    | undefined;
  readonly onSelectionState?: ((state: MobileCanvasSelectionState) => void) | undefined;
  readonly onTriggerOpen?: ((trigger: MobileCanvasTrigger) => void) | undefined;
  readonly onTriggerClose?: (() => void) | undefined;
  readonly onTocUpdated?:
    | ((payload: {
        readonly documentId: string;
        readonly headings: readonly MobileCanvasTocHeading[];
      }) => void)
    | undefined;
  readonly onScrollDirection?:
    | ((payload: { readonly direction: "up" | "down"; readonly scrollY: number }) => void)
    | undefined;
  readonly onScrollProgress?: ((progress: number) => void) | undefined;
  readonly onDirtyState?:
    | ((payload: { readonly documentId: string; readonly dirty: boolean }) => void)
    | undefined;
  readonly onNavigateWikilink?: ((target: string) => void) | undefined;
  readonly onOpenAdeBinding?:
    | ((payload: {
        readonly bindingId: string;
        readonly deepLink?: string | null | undefined;
      }) => void)
    | undefined;
  readonly onOpenMarginaliaSheet?:
    | ((payload: {
        readonly documentId: string;
        readonly highlightId?: string | undefined;
      }) => void)
    | undefined;
  readonly onDispatchSelection?:
    | ((payload: {
        readonly documentId: string;
        readonly quote: string;
        readonly intent?: MobileSelectionIntent | undefined;
      }) => void)
    | undefined;
  readonly onCopyText?: ((text: string) => void) | undefined;
  readonly onOpenExternalUrl?: ((url: string) => void) | undefined;
  readonly onOutlineBatch?:
    | ((payload: {
        readonly documentId: string;
        readonly operations: readonly ParsedOutlineBatchOperation[];
      }) => void)
    | undefined;
  readonly onOutlineMutated?: ((documentId: string) => void) | undefined;
  readonly onRequestAiQuickView?: ((documentId: string) => void) | undefined;
  readonly onFindMatches?:
    | ((payload: { readonly current: number; readonly total: number }) => void)
    | undefined;
  readonly onOpenLibraryView?:
    | ((payload: {
        readonly viewId?: string | undefined;
        readonly spaceId?: string | undefined;
        readonly query?: string | undefined;
      }) => void)
    | undefined;
}

export function escapeBridgeInlineJson(value: unknown): string {
  return JSON.stringify(value)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function isPreloadTargetDocId(docId: string): boolean {
  const trimmed = docId.trim();
  return !trimmed || trimmed === MOBILE_EDITOR_PRELOAD_DOC_ID || trimmed === "__preload__";
}

/**
 * Builds the zero-flash `/mobile-editor/$docId` (or `/mobile-editor/preload`) URL with
 * query parameters matching `parseInitialThemeFromSearch` in `@inkade/web`.
 */
export function buildMobileEditorUrl(
  origin: string,
  docId: string,
  theme: MobileCanvasThemePayload,
): string {
  const cleanOrigin = origin.trim().replace(/\/+$/, "");
  const routeSegment = isPreloadTargetDocId(docId)
    ? MOBILE_EDITOR_PRELOAD_DOC_ID
    : encodeURIComponent(docId.trim());

  const params = new URLSearchParams();
  params.set("surface", theme.surface);
  params.set("accent", theme.accent);
  params.set("paper", theme.paperMode);
  params.set("font", theme.readerFont);
  params.set("size", theme.fontSize);
  if (theme.typeset) params.set("typeset", theme.typeset);
  if (theme.motionProfile) params.set("motion", theme.motionProfile);
  if (theme.uiSkinId) params.set("skin", theme.uiSkinId);
  if (typeof theme.fontScale === "number" && Number.isFinite(theme.fontScale)) {
    params.set("scale", String(Math.min(1.6, Math.max(0.8, theme.fontScale))));
  }

  return `${cleanOrigin}/mobile-editor/${routeSegment}?${params.toString()}`;
}

/**
 * Serializes a Bridge v2 `MobileHostToCanvasMessage` into a safe `injectJavaScript` snippet
 * calling `window.__INKADE_MOBILE_CANVAS_RECEIVE__` with a `window.postMessage` fallback.
 */
export function buildInjectHostMessageScript(message: MobileHostToCanvasMessage): string {
  const safePayload = escapeBridgeInlineJson(message);
  return `(function(){try{var msg=${safePayload};if(typeof window.__INKADE_MOBILE_CANVAS_RECEIVE__==="function"){window.__INKADE_MOBILE_CANVAS_RECEIVE__(msg);}else if(typeof window.postMessage==="function"){window.postMessage(JSON.stringify(msg),"*");}}catch(_err){}})(); true;`;
}

/**
 * Maps a resolved React Native `MobileTheme` into the canonical Bridge v2 canvas theme payload.
 */
export function buildThemePayloadFromMobileTheme(theme: MobileTheme): MobileCanvasThemePayload {
  return {
    surface: theme.surface,
    accent: theme.accentPreset,
    uiSkinId: theme.uiSkinId,
    paperMode: theme.paperMode,
    readerFont: theme.readerFont,
    fontSize: theme.fontSize,
    typeset: theme.typesetPreset,
    motionProfile: theme.motionProfile,
  };
}

function makeCommandItem(
  id: EditorToolbarItemId,
  group: EditorToolbarItemGroup,
  labelKey: EditorToolbarLabelKey,
  command: MobileEditorCommand,
  active: boolean,
  disabled = false,
): EditorToolbarItemSpec {
  return { id, kind: "command", group, labelKey, command, active, disabled };
}

function makeTriggerItem(
  id: EditorToolbarItemId,
  labelKey: EditorToolbarLabelKey,
  triggerKind: "wikilink" | "tag" | "slash",
  kind: "trigger" | "blockMenu" = "trigger",
): EditorToolbarItemSpec {
  return { id, kind, group: "insert", labelKey, triggerKind, active: false, disabled: false };
}

function resolveHeadingCycleCommand(activeBlock: string | null | undefined): MobileEditorCommand {
  if (activeBlock === "heading1") return "heading2";
  if (activeBlock === "heading2") return "heading3";
  if (activeBlock === "heading3") return "heading3";
  return "heading2";
}

function makeFormatMatrixItem(formatMatrixOpen: boolean): EditorToolbarItemSpec {
  return {
    id: "formatMatrix",
    kind: "formatMatrix",
    group: "format",
    labelKey: "mobile.editor.formatMatrixTitle",
    active: formatMatrixOpen,
    disabled: false,
  };
}

export interface ResolveEditorToolbarOptions {
  readonly formatMatrixOpen?: boolean | undefined;
}

/**
 * Resolves the dual-mode structure-first mobile keyboard accessory toolbar specification:
 * - Outline mode (Notion Mobile + Bear priority): outdent, indent, moveUp, moveDown,
 *   checkbox, fold/zoom, wikilink, block insert, Aa format matrix toggle + right-pinned dismiss.
 * - Article / Clip mode: Aa format matrix toggle, block insert, wikilink, heading, checklist,
 *   blockquote, code, bold, italic + right-pinned dismiss (undo/redo live in DocumentEditHeader).
 */
export function resolveEditorToolbarSpec(
  docKind: DocumentKind,
  selection: MobileCanvasSelectionState | null,
  options?: ResolveEditorToolbarOptions,
): EditorToolbarSpec {
  const K = MOBILE_NATIVE_I18N_KEYS.doc;
  const activeMarks = new Set(selection?.activeMarks ?? []);
  const activeBlock = selection?.activeBlock ?? null;
  const isTaskActive = activeBlock === "taskList";
  const isHeadingActive =
    activeBlock === "heading1" || activeBlock === "heading2" || activeBlock === "heading3";
  const formatMatrixOpen = Boolean(options?.formatMatrixOpen);

  const dismissItem: EditorToolbarItemSpec = {
    id: "dismissKeyboard",
    kind: "dismiss",
    group: "dismiss",
    labelKey: K.toolbarDismissKeyboard,
    command: "blur",
    active: false,
    disabled: false,
    pinnedRight: true,
  };

  if (docKind === "outline") {
    const scrollableItems: readonly EditorToolbarItemSpec[] = [
      makeCommandItem(
        "outdent",
        "outline-structure",
        K.toolbarOutdent,
        "outdent",
        false,
        selection ? !selection.canOutdent : false,
      ),
      makeCommandItem(
        "indent",
        "outline-structure",
        K.toolbarIndent,
        "indent",
        false,
        selection ? !selection.canIndent : false,
      ),
      makeCommandItem(
        "moveUp",
        "outline-structure",
        K.toolbarMoveUp,
        "moveUp",
        false,
        selection ? !selection.canMoveUp : false,
      ),
      makeCommandItem(
        "moveDown",
        "outline-structure",
        K.toolbarMoveDown,
        "moveDown",
        false,
        selection ? !selection.canMoveDown : false,
      ),
      makeCommandItem("taskList", "insert", K.toolbarChecklist, "taskList", isTaskActive),
      makeCommandItem(
        "zoomIn",
        "outline-structure",
        K.toolbarZoom,
        "zoomIn",
        (selection?.zoomBreadcrumb.length ?? 0) > 1,
      ),
      makeTriggerItem("wikilink", K.toolbarLink, "wikilink"),
      makeTriggerItem("blockMenu", K.toolbarBlockMenu, "slash", "blockMenu"),
      makeFormatMatrixItem(formatMatrixOpen),
    ];
    return {
      mode: "outline",
      scrollableItems,
      dismissItem,
      items: [...scrollableItems, dismissItem],
    };
  }

  const scrollableItems: readonly EditorToolbarItemSpec[] = [
    makeFormatMatrixItem(formatMatrixOpen),
    makeTriggerItem("blockMenu", K.toolbarBlockMenu, "slash", "blockMenu"),
    makeTriggerItem("wikilink", K.toolbarLink, "wikilink"),
    makeCommandItem(
      "heading",
      "format",
      K.toolbarHeading,
      resolveHeadingCycleCommand(activeBlock),
      isHeadingActive,
    ),
    makeCommandItem("taskList", "format", K.toolbarChecklist, "taskList", isTaskActive),
    makeCommandItem(
      "blockquote",
      "format",
      "editor.blockquote",
      "blockquote",
      activeBlock === "blockquote",
    ),
    makeCommandItem("code", "format", K.toolbarCode, "code", activeMarks.has("code")),
    makeCommandItem("bold", "format", K.toolbarBold, "bold", activeMarks.has("bold")),
    makeCommandItem("italic", "format", K.toolbarItalic, "italic", activeMarks.has("italic")),
  ];
  return {
    mode: "article",
    scrollableItems,
    dismissItem,
    items: [...scrollableItems, dismissItem],
  };
}

export interface FormatMatrixCanvasBridge {
  readonly setImeSuppressed: (suppressed: boolean) => void;
  readonly execCommand: (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ) => void;
}

/**
 * Suppresses Android/iOS WebView IME (`inputmode="none"`), blurs active editor nodes,
 * and dismisses the native software keyboard before revealing the Bear Format Matrix.
 */
export function openFormatMatrixWithImeDismiss(
  canvas: FormatMatrixCanvasBridge | null | undefined,
  dismissKeyboard: () => void,
): void {
  canvas?.setImeSuppressed(true);
  canvas?.execCommand("blur");
  dismissKeyboard();
}

/**
 * Restores WebView IME inputability when closing the Bear Format Matrix.
 */
export function closeFormatMatrixWithImeRestore(
  canvas: FormatMatrixCanvasBridge | null | undefined,
): void {
  canvas?.setImeSuppressed(false);
}

/**
 * Cleanly restores IME suppression state, blurs the WebView editor, and dismisses the soft keyboard.
 */
export function dismissEditorKeyboardAndMatrix(
  canvas: FormatMatrixCanvasBridge | null | undefined,
  dismissKeyboard: () => void,
): void {
  canvas?.setImeSuppressed(false);
  canvas?.execCommand("blur");
  dismissKeyboard();
}

/**
 * Executes a Bear Format Matrix command while preserving WebView blur so Android Gboard never re-opens.
 */
export function execFormatMatrixCommand(
  canvas: FormatMatrixCanvasBridge | null | undefined,
  command: MobileEditorCommand,
  payload?: Readonly<Record<string, unknown>>,
): void {
  canvas?.execCommand(command, { ...(payload ?? {}), preserveBlur: true });
}

export interface EditBottomDockState {
  readonly canvasMarginBottom: number;
  readonly showFormatMatrix: boolean;
  readonly toolbarUseSticky: boolean;
  readonly toolbarFallbackMarginBottom: number;
}

/**
 * Coordinates Edit Mode bottom dock geometry across Gboard dismissal transitions so the toolbar
 * never drops behind a dismissing software keyboard for even 1 frame, and the Bear Format Matrix
 * docks cleanly beneath the toolbar once `keyboardHeight === 0`.
 */
export function resolveEditBottomDockState(input: {
  readonly mode: MobileCanvasMode;
  readonly findOpen: boolean;
  readonly formatMatrixOpen: boolean;
  readonly keyboardHeight: number;
  readonly insetBottom: number;
  readonly usesNativeSticky: boolean;
}): EditBottomDockState {
  const keyboardOpen = input.keyboardHeight > 0;
  const liftedOffset = keyboardOpen ? Math.max(0, input.keyboardHeight - input.insetBottom) : 0;
  const needsKeyboardLift = (input.mode === "edit" || input.findOpen) && keyboardOpen;
  const showFormatMatrix = input.mode === "edit" && input.formatMatrixOpen && !keyboardOpen;
  const toolbarUseSticky = input.usesNativeSticky && (!input.formatMatrixOpen || keyboardOpen);
  const toolbarFallbackMarginBottom = !toolbarUseSticky && keyboardOpen ? liftedOffset : 0;

  return {
    canvasMarginBottom: needsKeyboardLift && input.usesNativeSticky ? liftedOffset : 0,
    showFormatMatrix,
    toolbarUseSticky,
    toolbarFallbackMarginBottom,
  };
}

/**
 * Parses and routes an incoming WebView canvas event through `@inkade/core`'s Bridge v2 validator.
 */
export function dispatchMobileCanvasToHostMessage(
  raw: unknown,
  handlers: MobileCanvasHostEventHandlers,
): MobileCanvasToHostMessage | null {
  const message = parseMobileCanvasMessage(raw);
  if (!message) return null;

  switch (message.kind) {
    case "ready":
      handlers.onReady?.(message.documentId);
      break;
    case "save_markdown":
      handlers.onSaveMarkdown?.({
        documentId: message.documentId,
        markdown: message.markdown,
        expectedVersion: message.expectedVersion,
      });
      break;
    case "selection_state":
      handlers.onSelectionState?.(message.state);
      break;
    case "trigger_open":
      handlers.onTriggerOpen?.(message.trigger);
      break;
    case "trigger_close":
      handlers.onTriggerClose?.();
      break;
    case "toc_updated":
      handlers.onTocUpdated?.({
        documentId: message.documentId,
        headings: message.headings,
      });
      break;
    case "scroll_direction":
      handlers.onScrollDirection?.({
        direction: message.direction,
        scrollY: message.scrollY,
      });
      break;
    case "scroll_progress":
      handlers.onScrollProgress?.(message.progress);
      break;
    case "dirty_state":
      handlers.onDirtyState?.({
        documentId: message.documentId,
        dirty: message.dirty,
      });
      break;
    case "navigate_wikilink":
      handlers.onNavigateWikilink?.(message.target);
      break;
    case "open_ade_binding":
      handlers.onOpenAdeBinding?.({
        bindingId: message.bindingId,
        deepLink: message.deepLink,
      });
      break;
    case "open_marginalia_sheet":
      handlers.onOpenMarginaliaSheet?.({
        documentId: message.documentId,
        highlightId: message.highlightId,
      });
      break;
    case "dispatch_selection":
      handlers.onDispatchSelection?.({
        documentId: message.documentId,
        quote: message.quote,
        ...(message.intent ? { intent: message.intent } : {}),
      });
      break;
    case "copy_text":
      handlers.onCopyText?.(message.text);
      break;
    case "open_external_url":
      handlers.onOpenExternalUrl?.(message.url);
      break;
    case "outline_batch":
      handlers.onOutlineBatch?.({
        documentId: message.documentId,
        operations: message.operations,
      });
      break;
    case "outline_mutated":
      handlers.onOutlineMutated?.(message.documentId);
      break;
    case "request_ai_quickview":
      handlers.onRequestAiQuickView?.(message.documentId);
      break;
    case "find_matches":
      handlers.onFindMatches?.({
        current: message.current,
        total: message.total,
      });
      break;
    case "open_library_view":
      handlers.onOpenLibraryView?.({
        ...(message.viewId ? { viewId: message.viewId } : {}),
        ...(message.spaceId ? { spaceId: message.spaceId } : {}),
        ...(message.query ? { query: message.query } : {}),
      });
      break;
  }

  return message;
}
