import type { DocumentKind, EditableDocumentKind } from "@inkade/core";
import type {
  MobileCanvasMode,
  MobileCanvasSelectionState,
  MobileCanvasTriggerKind,
  MobileEditorCommand,
} from "@inkade/core/pure";
import { MOBILE_NATIVE_I18N_KEYS } from "../components/native/i18n-keys.ts";
import { DOCUMENT_KINDS } from "@inkade/core";
import { MOBILE_CANVAS_MODES } from "@inkade/core/pure";

export {
  buildInjectHostMessageScript,
  buildMobileEditorUrl,
  buildThemePayloadFromMobileTheme,
  dispatchMobileCanvasToHostMessage,
  MOBILE_EDITOR_PRELOAD_DOC_ID,
  type MobileCanvasHostEventHandlers,
} from "./editor-canvas-url.ts";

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
  readonly triggerKind?:
    | Extract<MobileCanvasTriggerKind, "wikilink">
    | Extract<MobileCanvasTriggerKind, "tag">
    | Extract<MobileCanvasTriggerKind, "slash">
    | undefined;
  readonly active: boolean;
  readonly disabled: boolean;
  readonly pinnedRight?: boolean | undefined;
}

export interface EditorToolbarSpec {
  readonly mode: EditableDocumentKind;
  readonly scrollableItems: readonly EditorToolbarItemSpec[];
  readonly dismissItem: EditorToolbarItemSpec;
  readonly items: readonly EditorToolbarItemSpec[];
}

export interface ResolveEditorToolbarOptions {
  readonly formatMatrixOpen?: boolean | undefined;
}

export interface FormatMatrixCanvasBridge {
  readonly setImeSuppressed: (suppressed: boolean) => void;
  readonly execCommand: (
    command: MobileEditorCommand,
    payload?: Readonly<Record<string, unknown>>,
  ) => void;
}

export interface EditBottomDockState {
  readonly canvasMarginBottom: number;
  readonly showFormatMatrix: boolean;
  readonly toolbarUseSticky: boolean;
  readonly toolbarFallbackMarginBottom: number;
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
  triggerKind:
    | Extract<MobileCanvasTriggerKind, "wikilink">
    | Extract<MobileCanvasTriggerKind, "tag">
    | Extract<MobileCanvasTriggerKind, "slash">,
  kind: "trigger" | "blockMenu" = "trigger",
): EditorToolbarItemSpec {
  return { id, kind, group: "insert", labelKey, triggerKind, active: false, disabled: false };
}

function resolveHeadingCycleCommand(activeBlock: string | null | undefined): MobileEditorCommand {
  if (activeBlock === "heading1") return "heading2";
  if (activeBlock === "heading2" || activeBlock === "heading3") return "heading3";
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

function buildOutlineToolbarItems(
  selection: MobileCanvasSelectionState | null,
  isTaskActive: boolean,
  formatMatrixOpen: boolean,
): readonly EditorToolbarItemSpec[] {
  const K = MOBILE_NATIVE_I18N_KEYS.doc;
  return [
    makeCommandItem("outdent", "outline-structure", K.toolbarOutdent, "outdent", false, selection ? !selection.canOutdent : false),
    makeCommandItem("indent", "outline-structure", K.toolbarIndent, "indent", false, selection ? !selection.canIndent : false),
    makeCommandItem("moveUp", "outline-structure", K.toolbarMoveUp, "moveUp", false, selection ? !selection.canMoveUp : false),
    makeCommandItem("moveDown", "outline-structure", K.toolbarMoveDown, "moveDown", false, selection ? !selection.canMoveDown : false),
    makeCommandItem("taskList", "insert", K.toolbarChecklist, "taskList", isTaskActive),
    makeCommandItem("zoomIn", "outline-structure", K.toolbarZoom, "zoomIn", (selection?.zoomBreadcrumb.length ?? 0) > 1),
    makeTriggerItem("wikilink", K.toolbarLink, "wikilink"),
    makeTriggerItem("blockMenu", K.toolbarBlockMenu, "slash", "blockMenu"),
    makeFormatMatrixItem(formatMatrixOpen),
  ];
}

function buildArticleToolbarItems(
  selection: MobileCanvasSelectionState | null,
  isTaskActive: boolean,
  formatMatrixOpen: boolean,
): readonly EditorToolbarItemSpec[] {
  const K = MOBILE_NATIVE_I18N_KEYS.doc;
  const activeMarks = new Set(selection?.activeMarks ?? []);
  const activeBlock = selection?.activeBlock ?? null;
  const isHeadingActive =
    activeBlock === "heading1" || activeBlock === "heading2" || activeBlock === "heading3";
  return [
    makeFormatMatrixItem(formatMatrixOpen),
    makeTriggerItem("blockMenu", K.toolbarBlockMenu, "slash", "blockMenu"),
    makeTriggerItem("wikilink", K.toolbarLink, "wikilink"),
    makeCommandItem("heading", "format", K.toolbarHeading, resolveHeadingCycleCommand(activeBlock), isHeadingActive),
    makeCommandItem("taskList", "format", K.toolbarChecklist, "taskList", isTaskActive),
    makeCommandItem("blockquote", "format", "editor.blockquote", "blockquote", activeBlock === "blockquote"),
    makeCommandItem("code", "format", K.toolbarCode, "code", activeMarks.has("code")),
    makeCommandItem("bold", "format", K.toolbarBold, "bold", activeMarks.has("bold")),
    makeCommandItem("italic", "format", K.toolbarItalic, "italic", activeMarks.has("italic")),
  ];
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
  const isTaskActive = (selection?.activeBlock ?? null) === "taskList";
  const formatMatrixOpen = Boolean(options?.formatMatrixOpen);
  const dismissItem: EditorToolbarItemSpec = {
    id: "dismissKeyboard",
    kind: "dismiss",
    group: "dismiss",
    labelKey: MOBILE_NATIVE_I18N_KEYS.doc.toolbarDismissKeyboard,
    command: "blur",
    active: false,
    disabled: false,
    pinnedRight: true,
  };

  if (docKind === DOCUMENT_KINDS.byKey.Outline) {
    const scrollableItems = buildOutlineToolbarItems(selection, isTaskActive, formatMatrixOpen);
    return { mode: "outline", scrollableItems, dismissItem, items: [...scrollableItems, dismissItem] };
  }

  const scrollableItems = buildArticleToolbarItems(selection, isTaskActive, formatMatrixOpen);
  return { mode: "article", scrollableItems, dismissItem, items: [...scrollableItems, dismissItem] };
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

/**
 * Coordinates Edit Mode bottom dock geometry across Gboard dismissal transitions so the toolbar
 * never drops behind a dismissing software keyboard for even 1 frame, and the Bear Format Matrix
 * docks cleanly beneath the toolbar once `keyboardHeight === 0`.
 *
 * Bottom occlusion has exactly one owner per mode. In edit mode the canvas owns it: the host sends
 * `set_keyboard_inset(keyboardHeight + toolbar | matrix deck)`, the canvas extends
 * `.inkade-mobile-canvas` bottom padding with that inset, and `computeCaretKeyboardScrollDelta`
 * calibrates against `window.innerHeight - insetPx - 28`. The dock therefore overlays a
 * full-height WebView and native flow must never reserve the same dock again (`canvasMarginBottom`
 * stays `0`), otherwise the shrunken `window.innerHeight` makes the inset boundary negative and the
 * caret calibration scrolls the caret off the top of the WebView. Only the read-mode find bar, which
 * sends no canvas inset, keeps the native lift.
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
  const nativeOwnsBottomOcclusion = input.mode === MOBILE_CANVAS_MODES.byKey.Read && input.findOpen;
  const showFormatMatrix = input.mode === MOBILE_CANVAS_MODES.byKey.Edit && input.formatMatrixOpen && !keyboardOpen;
  const toolbarUseSticky = input.usesNativeSticky && (!input.formatMatrixOpen || keyboardOpen);
  const toolbarFallbackMarginBottom = !toolbarUseSticky && keyboardOpen ? liftedOffset : 0;

  return {
    canvasMarginBottom:
      nativeOwnsBottomOcclusion && input.usesNativeSticky ? liftedOffset : 0,
    showFormatMatrix,
    toolbarUseSticky,
    toolbarFallbackMarginBottom,
  };
}
