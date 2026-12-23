import { ignoreExpectedError } from "@inkade/core/pure";
import type { Node as ProseMirrorNode } from "@tiptap/pm/model";
import { Fragment } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import type { Editor } from "@tiptap/react";

/**
 * Shared prefix recognized by `AiRewriteService` to force strictly read-only inline lookup mode.
 */
export const INLINE_LOOKUP_PROMPT_PREFIX = "[INKADE_LOOKUP_READ_ONLY]";

export interface InlineRewriteContextSnapshot {
  readonly workspaceId?: string | undefined;
  readonly documentId?: string | undefined;
  readonly expectedVersion?: number | undefined;
}

export interface InlineRewriteAnchor {
  readonly from: number;
  readonly to: number;
  readonly originalText?: string | undefined;
}

export type InlineRewriteValidationFailureReason =
  | "WORKSPACE_MISMATCH"
  | "DOCUMENT_MISMATCH"
  | "VERSION_MISMATCH"
  | "RANGE_INVALID"
  | "TEXT_CHANGED"
  | "EMPTY_REPLACEMENT";

export type InlineRewriteValidationResult =
  | { readonly ok: true; readonly from: number; readonly to: number }
  | {
      readonly ok: false;
      readonly reason: InlineRewriteValidationFailureReason;
      readonly currentText?: string | undefined;
    };

export type InlineRewriteApplyResult =
  | {
      readonly applied: true;
      readonly from: number;
      readonly to: number;
      readonly originalText: string;
      readonly replacementText: string;
    }
  | {
      readonly applied: false;
      readonly reason: InlineRewriteValidationFailureReason;
      readonly currentText?: string | undefined;
    };

/**
 * Runs the 5-point safety check before applying an AI rewrite to a ProseMirror document:
 * 1. workspaceId unchanged
 * 2. documentId unchanged
 * 3. expectedVersion unchanged
 * 4. [from, to] still within document bounds
 * 5. text inside [from, to] strictly equals `anchor.originalText` (when provided)
 */
export function validateInlineRewriteTarget(
  doc: ProseMirrorNode,
  anchor: InlineRewriteAnchor,
  initialContext: InlineRewriteContextSnapshot,
  currentContext: InlineRewriteContextSnapshot,
): InlineRewriteValidationResult {
  if (
    initialContext.workspaceId !== undefined &&
    currentContext.workspaceId !== undefined &&
    initialContext.workspaceId !== currentContext.workspaceId
  ) {
    return { ok: false, reason: "WORKSPACE_MISMATCH" };
  }
  if (
    initialContext.documentId !== undefined &&
    currentContext.documentId !== undefined &&
    initialContext.documentId !== currentContext.documentId
  ) {
    return { ok: false, reason: "DOCUMENT_MISMATCH" };
  }
  if (
    initialContext.expectedVersion !== undefined &&
    currentContext.expectedVersion !== undefined &&
    initialContext.expectedVersion !== currentContext.expectedVersion
  ) {
    return { ok: false, reason: "VERSION_MISMATCH" };
  }

  const maxPos = doc.content.size;
  if (
    !Number.isInteger(anchor.from) ||
    !Number.isInteger(anchor.to) ||
    anchor.from < 0 ||
    anchor.to < anchor.from ||
    anchor.to > maxPos
  ) {
    return { ok: false, reason: "RANGE_INVALID" };
  }

  if (anchor.originalText !== undefined) {
    const currentText = doc.textBetween(anchor.from, anchor.to, "\n");
    if (currentText !== anchor.originalText) {
      return { ok: false, reason: "TEXT_CHANGED", currentText };
    }
  }

  return { ok: true, from: anchor.from, to: anchor.to };
}

interface ReplacementFragmentResult {
  readonly fragment: Fragment;
  readonly isBlock: boolean;
}

function hasMeaningfulNodeContent(docNode: ProseMirrorNode): boolean {
  if (docNode.content.size === 0) return false;
  if (docNode.textContent.trim().length > 0) return true;
  let hasAtom = false;
  docNode.descendants((node) => {
    if (node.isAtom && !node.isText) {
      hasAtom = true;
      return false;
    }
    return true;
  });
  return hasAtom;
}

function buildReplacementFragment(
  editor: Editor,
  replacementText: string,
  insideSingleTextblock: boolean,
): ReplacementFragmentResult {
  const plainFallback = (): ReplacementFragmentResult => ({
    fragment: Fragment.from(editor.state.schema.text(replacementText)),
    isBlock: false,
  });
  const markdownParser = editor.markdown;
  if (markdownParser && typeof markdownParser.parse === "function") {
    try {
      const parsed = markdownParser.parse(replacementText);
      if (parsed && typeof parsed === "object") {
        const docNode = editor.state.schema.nodeFromJSON(parsed);
        if (!hasMeaningfulNodeContent(docNode)) {
          return plainFallback();
        }
        if (
          insideSingleTextblock &&
          docNode.childCount === 1 &&
          docNode.firstChild?.type.name === "paragraph"
        ) {
          const inlineContent = docNode.firstChild.content;
          if (inlineContent.size === 0) {
            return plainFallback();
          }
          return { fragment: inlineContent, isBlock: false };
        }
        return { fragment: docNode.content, isBlock: true };
      }
    } catch (err) {
      ignoreExpectedError(err, "parse_invalid");
    }
  }
  return plainFallback();
}

function buildBlockReplacementInTextblock(
  doc: ProseMirrorNode,
  from: number,
  to: number,
  blockFragment: Fragment,
): {
  readonly replaceFrom: number;
  readonly replaceTo: number;
  readonly fragment: Fragment;
  readonly cursorOffset: number;
} | null {
  try {
    const $from = doc.resolve(from);
    const $to = doc.resolve(to);
    if ($from.depth < 1 || !$from.parent.isTextblock || !$from.sameParent($to)) {
      return null;
    }
    const parentStart = $from.start();
    const parentEnd = $from.end();
    const before = $from.parent.content.cut(0, from - parentStart);
    const after = $from.parent.content.cut(to - parentStart, parentEnd - parentStart);
    const nodes: ProseMirrorNode[] = [];
    let beforeBlockSize = 0;
    if (before.size > 0) {
      const beforeNode = $from.parent.copy(before);
      nodes.push(beforeNode);
      beforeBlockSize = beforeNode.nodeSize;
    }
    blockFragment.forEach((child) => {
      nodes.push(child);
    });
    if (after.size > 0) {
      nodes.push($from.parent.copy(after));
    }
    const replaceFrom = $from.before();
    const replaceTo = $from.after();
    return {
      replaceFrom,
      replaceTo,
      fragment: Fragment.fromArray(nodes),
      cursorOffset: replaceFrom + beforeBlockSize + blockFragment.size,
    };
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return null;
  }
}

function isRangeInsideSingleTextblock(doc: ProseMirrorNode, from: number, to: number): boolean {
  try {
    const $from = doc.resolve(from);
    const $to = doc.resolve(to);
    return $from.parent.isTextblock && $from.sameParent($to);
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
    return false;
  }
}

/**
 * Replaces `[anchor.from, anchor.to]` in **one single ProseMirror transaction** after passing
 * all 5 safety checks, guaranteeing single-step `Cmd/Ctrl+Z` undo and zero partial history writes.
 */
export function applyInlineRewriteSingleTransaction(
  editor: Editor,
  anchor: InlineRewriteAnchor,
  replacementText: string,
  initialContext: InlineRewriteContextSnapshot = {},
  currentContext: InlineRewriteContextSnapshot = initialContext,
): InlineRewriteApplyResult {
  if (editor.isDestroyed) {
    return { applied: false, reason: "DOCUMENT_MISMATCH" };
  }
  const { state, view } = editor;
  const validation = validateInlineRewriteTarget(state.doc, anchor, initialContext, currentContext);
  if (!validation.ok) {
    return {
      applied: false,
      reason: validation.reason,
      ...(validation.currentText !== undefined ? { currentText: validation.currentText } : {}),
    };
  }

  if (replacementText.trim().length === 0) {
    return { applied: false, reason: "EMPTY_REPLACEMENT" };
  }

  const originalText =
    anchor.originalText ?? state.doc.textBetween(validation.from, validation.to, "\n");
  const insideSingleTextblock = isRangeInsideSingleTextblock(
    state.doc,
    validation.from,
    validation.to,
  );
  const { fragment, isBlock } = buildReplacementFragment(
    editor,
    replacementText,
    insideSingleTextblock,
  );
  const blockPlan =
    isBlock && insideSingleTextblock
      ? buildBlockReplacementInTextblock(state.doc, validation.from, validation.to, fragment)
      : null;
  const replaceFrom = blockPlan ? blockPlan.replaceFrom : validation.from;
  const replaceTo = blockPlan ? blockPlan.replaceTo : validation.to;
  const replaceFragment = blockPlan ? blockPlan.fragment : fragment;
  const tr = state.tr
    .replaceWith(replaceFrom, replaceTo, replaceFragment)
    .setMeta("inkadeInlineRewrite", true);
  const rawCursor = blockPlan ? blockPlan.cursorOffset : validation.from + fragment.size;
  const clampedNextTo = Math.min(Math.max(replaceFrom, rawCursor), tr.doc.content.size);
  tr.setSelection(TextSelection.near(tr.doc.resolve(clampedNextTo))).scrollIntoView();
  view.dispatch(tr);
  view.focus();

  return {
    applied: true,
    from: replaceFrom,
    to: clampedNextTo,
    originalText,
    replacementText,
  };
}

interface TextSegment {
  readonly startOffset: number;
  readonly pmFrom: number;
  readonly text: string;
}

function collectLinearizedDocumentText(doc: ProseMirrorNode): {
  readonly fullText: string;
  readonly segments: readonly TextSegment[];
} {
  const segments: TextSegment[] = [];
  const parts: string[] = [];
  let offset = 0;

  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (parts.length > 0) {
      parts.push("\n\n");
      offset += 2;
    }
    node.forEach((child, childOffset) => {
      if (child.isText && child.text) {
        segments.push({
          startOffset: offset,
          pmFrom: pos + 1 + childOffset,
          text: child.text,
        });
        parts.push(child.text);
        offset += child.text.length;
      } else if (child.type.name === "hardBreak") {
        parts.push("\n");
        offset += 1;
      }
    });
    return false;
  });

  return { fullText: parts.join(""), segments };
}

function offsetToPmPos(segments: readonly TextSegment[], offset: number, preferEnd: boolean): number | null {
  for (const seg of segments) {
    const segEnd = seg.startOffset + seg.text.length;
    const within = preferEnd
      ? offset > seg.startOffset && offset <= segEnd
      : offset >= seg.startOffset && offset < segEnd;
    if (within) {
      return seg.pmFrom + (offset - seg.startOffset);
    }
  }
  return null;
}

function findUniqueOffset(
  haystack: string,
  pattern: string,
): number | "AMBIGUOUS_MATCH" | null {
  if (!pattern) return null;
  const first = haystack.indexOf(pattern, 0);
  if (first < 0) return null;
  const second = haystack.indexOf(pattern, first + Math.max(1, pattern.length));
  if (second >= 0) return "AMBIGUOUS_MATCH";
  return first;
}

function findUniqueTextRange(
  haystack: string,
  needle: string,
  prefixContext?: string,
  suffixContext?: string,
):
  | { readonly ok: true; readonly start: number; readonly end: number }
  | { readonly ok: false; readonly error: "MATCH_NOT_FOUND" | "AMBIGUOUS_MATCH" } {
  const candidates: ReadonlyArray<{
    readonly pattern: string;
    readonly shift: number;
    readonly len: number;
  }> = [
    ...(prefixContext && suffixContext
      ? [{ pattern: `${prefixContext}${needle}${suffixContext}`, shift: prefixContext.length, len: needle.length }]
      : []),
    ...(prefixContext
      ? [{ pattern: `${prefixContext}${needle}`, shift: prefixContext.length, len: needle.length }]
      : []),
    ...(suffixContext
      ? [{ pattern: `${needle}${suffixContext}`, shift: 0, len: needle.length }]
      : []),
    { pattern: needle, shift: 0, len: needle.length },
  ];

  for (const candidate of candidates) {
    const match = findUniqueOffset(haystack, candidate.pattern);
    if (match === "AMBIGUOUS_MATCH") {
      return { ok: false, error: "AMBIGUOUS_MATCH" };
    }
    if (match !== null) {
      const start = match + candidate.shift;
      return { ok: true, start, end: start + candidate.len };
    }
  }
  return { ok: false, error: "MATCH_NOT_FOUND" };
}

/**
 * Finds a unique exact occurrence inside a live TipTap editor and replaces it in one single
 * ProseMirror transaction so undo reverts the entire rewrite atomically.
 */
export function applyExactTextRewriteSingleTx(
  editor: Editor | null,
  params: {
    readonly originalText: string;
    readonly rewrittenText: string;
    readonly prefixContext?: string | undefined;
    readonly suffixContext?: string | undefined;
  },
):
  | { readonly applied: true }
  | {
      readonly applied: false;
      readonly error: "MATCH_NOT_FOUND" | "AMBIGUOUS_MATCH" | "EMPTY_REPLACEMENT";
    } {
  if (!editor || editor.isDestroyed || !params.originalText) {
    return { applied: false, error: "MATCH_NOT_FOUND" };
  }
  if (params.rewrittenText.trim().length === 0) {
    return { applied: false, error: "EMPTY_REPLACEMENT" };
  }
  const { fullText, segments } = collectLinearizedDocumentText(editor.state.doc);
  const match = findUniqueTextRange(
    fullText,
    params.originalText,
    params.prefixContext,
    params.suffixContext,
  );
  if (!match.ok) {
    return { applied: false, error: match.error };
  }
  const from = offsetToPmPos(segments, match.start, false);
  const to = offsetToPmPos(segments, match.end, true);
  if (from === null || to === null || to < from) {
    return { applied: false, error: "MATCH_NOT_FOUND" };
  }
  const result = applyInlineRewriteSingleTransaction(
    editor,
    { from, to, originalText: editor.state.doc.textBetween(from, to, "\n") },
    params.rewrittenText,
  );
  if (result.applied) return { applied: true };
  return {
    applied: false,
    error: result.reason === "EMPTY_REPLACEMENT" ? "EMPTY_REPLACEMENT" : "MATCH_NOT_FOUND",
  };
}
