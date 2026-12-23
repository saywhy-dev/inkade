import { ignoreExpectedError } from "@inkade/core/pure";
import { closeHistory } from "@tiptap/pm/history";
import type { Node as ProseMirrorNode, Slice } from "@tiptap/pm/model";
import { Fragment } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { ReplaceStep } from "@tiptap/pm/transform";
import type { Editor } from "@tiptap/react";

export const INLINE_ATOM_PLACEHOLDER = "\ufffc";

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
  | "EMPTY_REPLACEMENT"
  | "INLINE_ATOM_PROTECTED";

export interface InlineRewriteInversePlan {
  readonly inverseFrom: number;
  readonly inverseTo: number;
  readonly originalFragment: Fragment;
  readonly originalSlice?: Slice | undefined;
  readonly expectedRegionText: string;
}

export interface InlineRewriteAppliedRange {
  readonly appliedFrom: number;
  readonly appliedTo: number;
  readonly originalText: string;
  readonly replacementText: string;
  readonly inversePlan?: InlineRewriteInversePlan | undefined;
}

export type InlineRewriteValidationResult =
  | { readonly ok: true; readonly from: number; readonly to: number }
  | {
      readonly ok: false;
      readonly reason: InlineRewriteValidationFailureReason;
      readonly currentText?: string | undefined;
    };

export type InlineRewriteApplyResult =
  | ({ readonly applied: true } & InlineRewriteAppliedRange)
  | {
      readonly applied: false;
      readonly reason: InlineRewriteValidationFailureReason;
      readonly currentText?: string | undefined;
    };

export type InlineRewriteRevertResult =
  | { readonly reverted: true }
  | {
      readonly reverted: false;
      readonly reason: InlineRewriteValidationFailureReason;
      readonly currentText?: string | undefined;
    };

function rangeContainsInlineAtom(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): boolean {
  let found = false;
  doc.nodesBetween(from, to, (node) => {
    if (node.isAtom && !node.isText && node.type.name !== "hardBreak") {
      found = true;
    }
    return !found;
  });
  return found;
}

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

  if (rangeContainsInlineAtom(doc, anchor.from, anchor.to)) {
    return { ok: false, reason: "INLINE_ATOM_PROTECTED" };
  }

  if (anchor.originalText !== undefined) {
    const currentText = doc.textBetween(
      anchor.from,
      anchor.to,
      "\n",
      INLINE_ATOM_PLACEHOLDER,
    );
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
  readonly beforeBlockSize: number;
  readonly blockFragmentSize: number;
  readonly originalFragment: Fragment;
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
      beforeBlockSize,
      blockFragmentSize: blockFragment.size,
      originalFragment: Fragment.from($from.parent),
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

function captureOriginalRangeFragment(
  doc: ProseMirrorNode,
  from: number,
  to: number,
): Fragment {
  try {
    const $from = doc.resolve(from);
    const $to = doc.resolve(to);
    if ($from.parent.isTextblock && $from.sameParent($to)) {
      return $from.parent.content.cut(from - $from.start(), to - $from.start());
    }
  } catch (err) {
    ignoreExpectedError(err, "parse_invalid");
  }
  return doc.slice(from, to).content;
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
    anchor.originalText ??
    state.doc.textBetween(validation.from, validation.to, "\n", INLINE_ATOM_PLACEHOLDER);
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
  const originalFragment = blockPlan
    ? blockPlan.originalFragment
    : captureOriginalRangeFragment(state.doc, validation.from, validation.to);
  const tr = closeHistory(
    state.tr
      .replaceWith(replaceFrom, replaceTo, replaceFragment)
      .setMeta("inkadeInlineRewrite", true),
  );
  let mappedRegionFrom = tr.mapping.map(replaceFrom, 1);
  let mappedRegionTo = tr.mapping.map(replaceTo, -1);
  let stepOldEnd = replaceTo;
  let originalSlice: Slice | undefined;
  const firstStep = tr.steps[0];
  if (firstStep) {
    firstStep.getMap().forEach((_oldStart, oldEnd, newStart, newEnd) => {
      mappedRegionFrom = newStart;
      mappedRegionTo = newEnd;
      stepOldEnd = oldEnd;
    });
    const inverted = firstStep.invert(state.doc);
    if (inverted instanceof ReplaceStep) {
      originalSlice = inverted.slice;
    }
  }
  const appliedFrom = blockPlan
    ? mappedRegionFrom + blockPlan.beforeBlockSize
    : mappedRegionFrom;
  const appliedTo = blockPlan
    ? Math.min(appliedFrom + blockPlan.blockFragmentSize, tr.doc.content.size)
    : mappedRegionTo;
  const clampedNextTo = Math.min(
    Math.max(mappedRegionFrom, appliedTo),
    tr.doc.content.size,
  );
  tr.setSelection(TextSelection.near(tr.doc.resolve(clampedNextTo))).scrollIntoView();
  view.dispatch(tr);
  view.focus();

  const docAfter = view.state.doc;
  let inverseTo = mappedRegionTo;
  // Tiptap's TrailingNode plugin may append an empty paragraph after a block rewrite that ends
  // with a non-paragraph block (e.g. a bullet list). Include that auto-appended tail in the
  // inverse region so reverting restores the exact original document shape.
  if (
    stepOldEnd === state.doc.content.size &&
    inverseTo < docAfter.content.size
  ) {
    let onlyEmptyTrailingParagraphs = true;
    docAfter.nodesBetween(inverseTo, docAfter.content.size, (node) => {
      if (node.isTextblock && node.content.size > 0) {
        onlyEmptyTrailingParagraphs = false;
        return false;
      }
      if (!node.isTextblock && node.isLeaf) {
        onlyEmptyTrailingParagraphs = false;
        return false;
      }
      return true;
    });
    if (onlyEmptyTrailingParagraphs) {
      inverseTo = docAfter.content.size;
    }
  }
  const inversePlan: InlineRewriteInversePlan = {
    inverseFrom: mappedRegionFrom,
    inverseTo,
    originalFragment,
    originalSlice,
    expectedRegionText: docAfter.textBetween(
      mappedRegionFrom,
      inverseTo,
      "\n",
      INLINE_ATOM_PLACEHOLDER,
    ),
  };

  const appliedResult = {
    applied: true as const,
    appliedFrom,
    appliedTo,
    originalText,
    replacementText,
  };
  Object.defineProperty(appliedResult, "inversePlan", {
    value: inversePlan,
    enumerable: false,
    writable: false,
    configurable: false,
  });
  return appliedResult;
}

export function revertInlineRewriteTransaction(
  editor: Editor,
  applied: InlineRewriteAppliedRange,
  explicitPlan?: InlineRewriteInversePlan,
): InlineRewriteRevertResult {
  if (editor.isDestroyed) {
    return { reverted: false, reason: "DOCUMENT_MISMATCH" };
  }
  const { state, view } = editor;
  const maxPos = state.doc.content.size;
  const plan = explicitPlan ?? applied.inversePlan;
  if (!plan) {
    if (
      !Number.isInteger(applied.appliedFrom) ||
      !Number.isInteger(applied.appliedTo) ||
      applied.appliedFrom < 0 ||
      applied.appliedTo < applied.appliedFrom ||
      applied.appliedTo > maxPos
    ) {
      return { reverted: false, reason: "RANGE_INVALID" };
    }
    const currentText = state.doc.textBetween(
      applied.appliedFrom,
      applied.appliedTo,
      "\n",
      INLINE_ATOM_PLACEHOLDER,
    );
    if (currentText !== applied.replacementText) {
      return { reverted: false, reason: "TEXT_CHANGED", currentText };
    }
    if (applied.originalText.length === 0) {
      return { reverted: false, reason: "EMPTY_REPLACEMENT" };
    }
    const fallbackTr = closeHistory(
      state.tr
        .replaceWith(
          applied.appliedFrom,
          applied.appliedTo,
          state.schema.text(applied.originalText),
        )
        .setMeta("inkadeInlineRewriteRevert", true),
    );
    const fallbackCursor = Math.min(
      applied.appliedFrom + applied.originalText.length,
      fallbackTr.doc.content.size,
    );
    fallbackTr.setSelection(TextSelection.near(fallbackTr.doc.resolve(fallbackCursor))).scrollIntoView();
    view.dispatch(fallbackTr);
    view.focus();
    return { reverted: true };
  }

  if (
    !Number.isInteger(plan.inverseFrom) ||
    !Number.isInteger(plan.inverseTo) ||
    plan.inverseFrom < 0 ||
    plan.inverseTo < plan.inverseFrom ||
    plan.inverseTo > maxPos
  ) {
    return { reverted: false, reason: "RANGE_INVALID" };
  }
  const currentRegionText = state.doc.textBetween(
    plan.inverseFrom,
    plan.inverseTo,
    "\n",
    INLINE_ATOM_PLACEHOLDER,
  );
  if (currentRegionText !== plan.expectedRegionText) {
    return { reverted: false, reason: "TEXT_CHANGED", currentText: currentRegionText };
  }
  const tr = closeHistory(
    (plan.originalSlice
      ? state.tr.replace(plan.inverseFrom, plan.inverseTo, plan.originalSlice)
      : state.tr.replaceWith(plan.inverseFrom, plan.inverseTo, plan.originalFragment)
    )
      .setMeta("inkadeInlineRewrite", true)
      .setMeta("inkadeInlineRewriteRevert", true),
  );
  const cursor = Math.min(
    plan.inverseFrom + plan.originalFragment.size,
    tr.doc.content.size,
  );
  tr.setSelection(TextSelection.near(tr.doc.resolve(cursor))).scrollIntoView();
  view.dispatch(tr);
  view.focus();
  return { reverted: true };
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
      } else if (child.isAtom && !child.isText) {
        parts.push(INLINE_ATOM_PLACEHOLDER);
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
export type ExactTextRewriteApplyResult =
  | {
      readonly applied: true;
      readonly appliedFrom?: number | undefined;
      readonly appliedTo?: number | undefined;
      readonly originalText?: string | undefined;
      readonly replacementText?: string | undefined;
      readonly revert?: (() => InlineRewriteRevertResult) | undefined;
    }
  | {
      readonly applied: false;
      readonly error: "MATCH_NOT_FOUND" | "AMBIGUOUS_MATCH" | "EMPTY_REPLACEMENT";
    };

function buildHiddenExactAppliedResult(
  editor: Editor,
  applied: Extract<InlineRewriteApplyResult, { readonly applied: true }>,
): ExactTextRewriteApplyResult {
  const result = { applied: true } as {
    readonly applied: true;
    readonly appliedFrom?: number | undefined;
    readonly appliedTo?: number | undefined;
    readonly originalText?: string | undefined;
    readonly replacementText?: string | undefined;
    readonly revert?: (() => InlineRewriteRevertResult) | undefined;
  };
  Object.defineProperties(result, {
    appliedFrom: { value: applied.appliedFrom, enumerable: false },
    appliedTo: { value: applied.appliedTo, enumerable: false },
    originalText: { value: applied.originalText, enumerable: false },
    replacementText: { value: applied.replacementText, enumerable: false },
    revert: {
      value: () => revertInlineRewriteTransaction(editor, applied),
      enumerable: false,
    },
  });
  return result;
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
): ExactTextRewriteApplyResult {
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
    {
      from,
      to,
      originalText: editor.state.doc.textBetween(
        from,
        to,
        "\n",
        INLINE_ATOM_PLACEHOLDER,
      ),
    },
    params.rewrittenText,
  );
  if (result.applied) return buildHiddenExactAppliedResult(editor, result);
  return {
    applied: false,
    error: result.reason === "EMPTY_REPLACEMENT" ? "EMPTY_REPLACEMENT" : "MATCH_NOT_FOUND",
  };
}
