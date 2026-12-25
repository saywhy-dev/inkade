import { detectEditorTrigger, TRIGGER_KINDS } from "@inkade/core";
import {
  INLINE_TAG_BOUNDARY_BEFORE_CHARS,
  MOBILE_CANVAS_TRIGGER_KINDS,
  MOBILE_CAPTURE_TARGETS,
  type MobileCanvasTriggerKind,
  type MobileCaptureTarget,
} from "@inkade/core/pure";

export interface CaptureSelection {
  readonly start: number;
  readonly end: number;
}

export type CaptureTriggerKind =
  | Extract<MobileCanvasTriggerKind, "wikilink">
  | Extract<MobileCanvasTriggerKind, "tag">;

export interface CaptureTriggerMatch {
  readonly kind: CaptureTriggerKind;
  readonly query: string;
  readonly rangeFrom: number;
  readonly rangeTo: number;
}

export interface CaptureEditResult {
  readonly text: string;
  readonly selection: CaptureSelection;
}

export interface CaptureDocCandidate {
  readonly id: string;
  readonly title: string;
}

const CLIP_SCROLL_PADDING = 112;
const KEYBOARD_DOCK_PADDING = 172;
const CLOSED_DOCK_PADDING = 124;

/**
 * Resolves the composer scroll padding needed to keep content clear of the floating single-layer
 * accessory dock (and trigger bar when the keyboard is open).
 */
export function resolveCaptureScrollPaddingBottom(
  target: MobileCaptureTarget,
  bottomInset: number,
  keyboardHeight: number,
): number {
  if (target === MOBILE_CAPTURE_TARGETS.byKey.Clip) return Math.max(bottomInset, 16) + CLIP_SCROLL_PADDING;
  if (keyboardHeight > 0) return keyboardHeight + KEYBOARD_DOCK_PADDING;
  return Math.max(bottomInset, 16) + CLOSED_DOCK_PADDING;
}

function clampSelection(text: string, selection: CaptureSelection): CaptureSelection {
  const len = text.length;
  const start = Math.max(0, Math.min(len, selection.start));
  const end = Math.max(start, Math.min(len, selection.end));
  return { start, end };
}

/**
 * Detects an active `[[` wikilink (via `@inkade/core`'s `detectEditorTrigger`) or `#` tag trigger
 * immediately preceding `cursorPos`.
 */
export function detectCaptureTrigger(
  text: string,
  cursorPos: number,
): CaptureTriggerMatch | null {
  const safeCursor = Math.max(0, Math.min(text.length, cursorPos));
  const textBefore = text.slice(0, safeCursor);

  const editorTrigger = detectEditorTrigger(textBefore, safeCursor);
  if (editorTrigger && editorTrigger.kind === TRIGGER_KINDS.byKey.Wikilink) {
    return {
      kind: MOBILE_CANVAS_TRIGGER_KINDS.byKey.Wikilink,
      query: editorTrigger.query,
      rangeFrom: editorTrigger.rangeFrom,
      rangeTo: editorTrigger.rangeTo,
    };
  }

  // Only consider the current line for `#tag` so markdown headings (`# Heading`) do not trigger
  const lineStart = textBefore.lastIndexOf("\n") + 1;
  const currentLineBefore = textBefore.slice(lineStart);
  const tagMatch = new RegExp(
    `(?:^|[${INLINE_TAG_BOUNDARY_BEFORE_CHARS}])(#([^\\s#[\\]]*))$`,
  ).exec(currentLineBefore);
  if (tagMatch?.[1]) {
    const token = tagMatch[1];
    return {
      kind: MOBILE_CANVAS_TRIGGER_KINDS.byKey.Tag,
      query: tagMatch[2] ?? "",
      rangeFrom: safeCursor - token.length,
      rangeTo: safeCursor,
    };
  }

  return null;
}

/**
 * Replaces the active trigger span (`[[...` or `#...`) with the chosen suggestion and places
 * the caret cleanly after the inserted token.
 */
export function applyTriggerSuggestion(
  text: string,
  trigger: CaptureTriggerMatch,
  value: string,
): CaptureEditResult {
  const clean = value.trim();
  if (!clean) {
    return { text, selection: { start: trigger.rangeTo, end: trigger.rangeTo } };
  }
  const formatted = trigger.kind === MOBILE_CANVAS_TRIGGER_KINDS.byKey.Wikilink ? `[[${clean}]] ` : `#${clean.replace(/^#+/, "")} `;
  const before = text.slice(0, trigger.rangeFrom);
  const after = text.slice(trigger.rangeTo);
  const nextText = `${before}${formatted}${after}`;
  const nextCaret = before.length + formatted.length;
  return {
    text: nextText,
    selection: { start: nextCaret, end: nextCaret },
  };
}

/**
 * Wraps the current selection with inline markdown markers (e.g. `**` for bold, `*` for italic).
 * When selection is collapsed, inserts the pair and positions the caret inside.
 */
export function applyMarkdownInlineWrap(
  text: string,
  selection: CaptureSelection,
  prefix: string,
  suffix: string = prefix,
): CaptureEditResult {
  const { start, end } = clampSelection(text, selection);
  const before = text.slice(0, start);
  const selected = text.slice(start, end);
  const after = text.slice(end);
  const nextText = `${before}${prefix}${selected}${suffix}${after}`;

  if (start === end) {
    const caret = start + prefix.length;
    return { text: nextText, selection: { start: caret, end: caret } };
  }
  const nextStart = start + prefix.length;
  const nextEnd = nextStart + selected.length;
  return { text: nextText, selection: { start: nextStart, end: nextEnd } };
}

/**
 * Inserts a GFM checklist line (`- [ ] `) cleanly at the current line or on a fresh line.
 */
export function insertChecklistLine(
  text: string,
  selection: CaptureSelection,
): CaptureEditResult {
  const { start, end } = clampSelection(text, selection);
  const before = text.slice(0, start);
  const after = text.slice(end);
  const needsNewline = before.length > 0 && !before.endsWith("\n");
  const snippet = needsNewline ? "\n- [ ] " : "- [ ] ";
  const nextText = `${before}${snippet}${after}`;
  const caret = before.length + snippet.length;
  return {
    text: nextText,
    selection: { start: caret, end: caret },
  };
}

/**
 * Inserts a Markdown blockquote line (`> `) cleanly at the current line or on a fresh line.
 */
export function insertBlockquoteLine(
  text: string,
  selection: CaptureSelection,
): CaptureEditResult {
  const { start, end } = clampSelection(text, selection);
  const before = text.slice(0, start);
  const after = text.slice(end);
  const needsNewline = before.length > 0 && !before.endsWith("\n");
  const snippet = needsNewline ? "\n> " : "> ";
  const nextText = `${before}${snippet}${after}`;
  const caret = before.length + snippet.length;
  return {
    text: nextText,
    selection: { start: caret, end: caret },
  };
}

/**
 * Inserts a trigger prefix (`[[` or `#`) at the caret with clean spacing so live suggestions open immediately.
 */
export function insertTriggerPrefix(
  text: string,
  selection: CaptureSelection,
  token: "[[" | "#",
): CaptureEditResult {
  const { start, end } = clampSelection(text, selection);
  const before = text.slice(0, start);
  const after = text.slice(end);
  const needsSpace = before.length > 0 && !/[\s(\[]$/.test(before);
  const insertion = needsSpace ? ` ${token}` : token;
  const nextText = `${before}${insertion}${after}`;
  const caret = before.length + insertion.length;
  return {
    text: nextText,
    selection: { start: caret, end: caret },
  };
}

/**
 * Filters and ranks candidate documents for `[[` wikilink suggestions.
 */
export function filterDocSuggestions(
  docs: readonly CaptureDocCandidate[],
  query: string,
  limit = 8,
): readonly CaptureDocCandidate[] {
  const clean = query.trim().toLowerCase();
  const seen = new Set<string>();
  const matches: CaptureDocCandidate[] = [];

  for (const doc of docs) {
    const title = doc.title.trim();
    if (!title || seen.has(doc.id)) continue;
    if (!clean || title.toLowerCase().includes(clean)) {
      seen.add(doc.id);
      matches.push({ id: doc.id, title });
    }
    if (matches.length >= limit) break;
  }

  return matches;
}

/**
 * Filters candidate tags for `#` tag autocomplete suggestions.
 */
export function filterTagSuggestions(
  tags: readonly string[],
  query: string,
  limit = 8,
): readonly string[] {
  const clean = query.trim().toLowerCase().replace(/^#+/, "");
  const seen = new Set<string>();
  const matches: string[] = [];

  for (const raw of tags) {
    const tag = raw.trim().replace(/^#+/, "");
    const key = tag.toLowerCase();
    if (!tag || seen.has(key)) continue;
    if (!clean || key.includes(clean)) {
      seen.add(key);
      matches.push(tag);
    }
    if (matches.length >= limit) break;
  }

  return matches;
}
