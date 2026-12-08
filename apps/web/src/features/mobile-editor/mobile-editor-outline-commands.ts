import {
  asOutlineNodeId,
  isSafeExternalUrl,
  normalizeCalloutKind,
  normalizeHighlightColor,
  todayLocalDateString,
  type MobileEditorCommand,
  type OutlineNode,
  type OutlineNodeId,
} from "@inkade/core";
import type { ProseMirrorOutlineEditorHandle } from "@inkade/editor/outline";
import {
  findFocusedOutlineItemEl,
  findOutlineToolbarButton,
} from "./mobile-editor-outline-selection.ts";

function isApplePlatform(): boolean {
  if (typeof navigator === "undefined") return false;
  return /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent || "");
}

function dispatchOutlineKeydown(
  pmDom: HTMLElement,
  init: KeyboardEventInit,
  preserveBlur = false,
): boolean {
  if (!preserveBlur) {
    pmDom.focus();
  }
  const event = new KeyboardEvent("keydown", {
    bubbles: true,
    cancelable: true,
    ...init,
  });
  return pmDom.dispatchEvent(event);
}

const OUTLINE_INLINE_WRAP_TOKENS: Readonly<Partial<Record<MobileEditorCommand, string>>> = {
  bold: "**",
  italic: "*",
  strike: "~~",
  code: "`",
};

function insertPlainTextIntoOutline(
  pmDom: HTMLElement,
  text: string,
  preserveBlur = false,
): boolean {
  if (typeof document === "undefined") return false;
  if (!preserveBlur) {
    pmDom.focus();
  }
  if (typeof document.execCommand === "function") {
    const ok = document.execCommand("insertText", false, text);
    if (ok || !preserveBlur) return ok;
  }
  if (preserveBlur && typeof InputEvent !== "undefined") {
    return pmDom.dispatchEvent(
      new InputEvent("beforeinput", {
        inputType: "insertText",
        data: text,
        bubbles: true,
        cancelable: true,
      }),
    );
  }
  return false;
}

function wrapDomSelectionWithMarkdownToken(
  pmDom: HTMLElement,
  token: string,
  preserveBlur = false,
): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  if (!pmDom.contains(range.commonAncestorContainer)) return false;

  const selected = range.toString();
  const wrapped = selected.length > 0 ? `${token}${selected}${token}` : `${token}${token}`;
  return insertPlainTextIntoOutline(pmDom, wrapped, preserveBlur);
}

function wrapDomSelectionWithHtmlHighlight(
  pmDom: HTMLElement,
  color: string,
  preserveBlur = false,
): boolean {
  if (color === "amber") {
    return wrapDomSelectionWithMarkdownToken(pmDom, "==", preserveBlur);
  }
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return false;
  const range = sel.getRangeAt(0);
  if (!pmDom.contains(range.commonAncestorContainer)) return false;
  const selected = range.toString();
  const wrapped = `<mark data-inkade-mark="true" data-color="${color}">${selected}</mark>`;
  return insertPlainTextIntoOutline(pmDom, wrapped, preserveBlur);
}

function insertOutlineLink(
  pmDom: HTMLElement,
  payload?: Readonly<Record<string, unknown>>,
  preserveBlur = false,
): boolean {
  const rawHref = typeof payload?.href === "string" ? payload.href.trim() : "";
  if (
    !rawHref ||
    (!rawHref.startsWith("/") && !rawHref.startsWith("#") && !isSafeExternalUrl(rawHref))
  ) {
    return false;
  }
  const sel = typeof window !== "undefined" ? window.getSelection() : null;
  const selected =
    sel && sel.rangeCount > 0 && pmDom.contains(sel.getRangeAt(0).commonAncestorContainer)
      ? sel.getRangeAt(0).toString().trim()
      : "";
  const label =
    selected ||
    (typeof payload?.text === "string" && payload.text.trim() ? payload.text.trim() : rawHref);
  return insertPlainTextIntoOutline(pmDom, `[${label}](${rawHref})`, preserveBlur);
}

function executeOutlineEditCommand(params: {
  readonly container: HTMLElement | null;
  readonly pmDom: HTMLElement;
  readonly command: MobileEditorCommand;
  readonly payload?: Readonly<Record<string, unknown>> | undefined;
  readonly modInit: KeyboardEventInit;
  readonly undoAriaLabel: string;
  readonly redoAriaLabel: string;
  readonly preserveBlur: boolean;
}): boolean {
  const { container, pmDom, command, payload, modInit, undoAriaLabel, redoAriaLabel, preserveBlur } =
    params;

  switch (command) {
    case "indent":
      return dispatchOutlineKeydown(pmDom, { key: "Tab" }, preserveBlur);
    case "outdent":
      return dispatchOutlineKeydown(pmDom, { key: "Tab", shiftKey: true }, preserveBlur);
    case "moveUp":
      return dispatchOutlineKeydown(pmDom, { key: "ArrowUp", altKey: true }, preserveBlur);
    case "moveDown":
      return dispatchOutlineKeydown(pmDom, { key: "ArrowDown", altKey: true }, preserveBlur);
    case "taskList":
      return dispatchOutlineKeydown(pmDom, { key: "Enter", ...modInit }, preserveBlur);
    case "insert_date": {
      const rawDate =
        typeof payload?.date === "string" && payload.date.trim()
          ? payload.date.trim()
          : todayLocalDateString();
      const text = payload?.asWikilink === true ? `[[${rawDate}]] ` : rawDate;
      return insertPlainTextIntoOutline(pmDom, text, preserveBlur);
    }
    case "toggle_highlight": {
      const color = normalizeHighlightColor(
        typeof payload?.color === "string" ? payload.color : "amber",
      );
      return wrapDomSelectionWithHtmlHighlight(pmDom, color, preserveBlur);
    }
    case "insert_callout": {
      const kind = normalizeCalloutKind(
        typeof payload?.kind === "string" ? payload.kind : "note",
      ).toUpperCase();
      return insertPlainTextIntoOutline(pmDom, `> [!${kind}] `, preserveBlur);
    }
    case "insert_table":
      return insertPlainTextIntoOutline(pmDom, "| Col 1 | Col 2 |", preserveBlur);
    case "horizontalRule":
    case "insert_divider":
      return insertPlainTextIntoOutline(pmDom, "---", preserveBlur);
    case "backspace": {
      if (!preserveBlur) pmDom.focus();
      const ev = new KeyboardEvent("keydown", { key: "Backspace", bubbles: true, cancelable: true });
      const notCancelled = pmDom.dispatchEvent(ev);
      if (notCancelled && typeof document !== "undefined" && typeof document.execCommand === "function") {
        return document.execCommand("delete");
      }
      return true;
    }
    case "insert_newline":
      return dispatchOutlineKeydown(pmDom, { key: "Enter" }, preserveBlur);
    case "edit_link":
      return insertOutlineLink(pmDom, payload, preserveBlur);
    case "undo": {
      if (!preserveBlur) {
        const btn = findOutlineToolbarButton(container, undoAriaLabel);
        if (btn && !btn.disabled) {
          btn.click();
          return true;
        }
      }
      return dispatchOutlineKeydown(pmDom, { key: "z", ...modInit }, preserveBlur);
    }
    case "redo": {
      if (!preserveBlur) {
        const btn = findOutlineToolbarButton(container, redoAriaLabel);
        if (btn && !btn.disabled) {
          btn.click();
          return true;
        }
      }
      return dispatchOutlineKeydown(pmDom, { key: "z", shiftKey: true, ...modInit }, preserveBlur);
    }
    default:
      return false;
  }
}

export interface ExecuteOutlineCommandParams {
  readonly container: HTMLElement | null;
  readonly command: MobileEditorCommand;
  readonly payload?: Readonly<Record<string, unknown>> | undefined;
  readonly outlineNodes: readonly OutlineNode[];
  readonly focusRootId: OutlineNodeId | null;
  readonly onZoomToNode: (nextRootId: OutlineNodeId | null) => void;
  readonly outlineHandle?: ProseMirrorOutlineEditorHandle | null | undefined;
  readonly undoAriaLabel: string;
  readonly redoAriaLabel: string;
  readonly preserveBlur?: boolean | undefined;
}

export function executeOutlineCommand({
  container,
  command,
  payload,
  outlineNodes,
  focusRootId,
  onZoomToNode,
  outlineHandle,
  undoAriaLabel,
  redoAriaLabel,
  preserveBlur: preserveBlurOption,
}: ExecuteOutlineCommandParams): boolean {
  const pmDom = container?.querySelector<HTMLElement>(".ProseMirror") ?? null;
  const modInit: KeyboardEventInit = isApplePlatform() ? { metaKey: true } : { ctrlKey: true };
  const preserveBlur = Boolean(preserveBlurOption || payload?.preserveBlur === true);

  if (command === "zoomIn") {
    const requestedId =
      typeof payload?.nodeId === "string" && payload.nodeId.trim()
        ? payload.nodeId.trim()
        : findFocusedOutlineItemEl(container)?.getAttribute("data-node-id")?.trim() ?? null;
    if (!requestedId) return false;
    onZoomToNode(asOutlineNodeId(requestedId));
    return true;
  }

  if (command === "zoomOut") {
    if (!focusRootId) return false;
    const currentRoot = outlineNodes.find((n) => n.id === focusRootId);
    onZoomToNode(currentRoot?.parentNodeId ?? null);
    return true;
  }

  if (command === "focus") {
    if (pmDom) {
      pmDom.focus();
      return true;
    }
    outlineHandle?.focusStart();
    return Boolean(outlineHandle);
  }

  if (command === "blur") {
    pmDom?.blur();
    if (typeof document !== "undefined" && document.activeElement instanceof HTMLElement) {
      document.activeElement.blur();
    }
    return true;
  }

  if (!pmDom) return false;

  const wrapToken = OUTLINE_INLINE_WRAP_TOKENS[command];
  if (wrapToken) {
    return wrapDomSelectionWithMarkdownToken(pmDom, wrapToken, preserveBlur);
  }

  return executeOutlineEditCommand({
    container,
    pmDom,
    command,
    payload,
    modInit,
    undoAriaLabel,
    redoAriaLabel,
    preserveBlur,
  });
}
