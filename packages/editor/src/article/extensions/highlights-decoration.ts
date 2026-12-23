import {
  COMMENT_ANCHOR_KINDS,
  createNormalizedTextIndex,
  matchHighlightAnchorContextualWithIndex,
  CORE_ENTITY_TYPES,
} from "@inkade/core/pure";
import type { EntityCommentId, EntityCommentRecord, EntityType } from "@inkade/core";
import { Extension } from "@tiptap/react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export const inkadeHighlightsDecorationKey =
  new PluginKey<HighlightsDecorationPluginState>("inkadeHighlightsDecoration");

/** Dispatched meta value that forces a full re-anchor of every comment decoration. */
export const REFRESH_HIGHLIGHT_DECORATIONS_META = "refresh";

interface HighlightsDecorationPluginState {
  readonly decorations: DecorationSet;
  readonly comments: readonly EntityCommentRecord[];
  readonly activeCommentId: EntityCommentId | null;
  readonly hoveredCommentId: EntityCommentId | null;
  readonly targetType: EntityType;
}

export interface HighlightsDecorationOptions {
  readonly targetType?: EntityType | undefined;
  readonly getComments: () => readonly EntityCommentRecord[];
  readonly getActiveCommentId: () => EntityCommentId | null;
  readonly getHoveredCommentId?: (() => EntityCommentId | null) | undefined;
}

interface TextSegment {
  readonly pmStart: number;
  readonly textStart: number;
  readonly textEnd: number;
}

function buildCommentDecorations(
  doc: PMNode,
  comments: readonly EntityCommentRecord[],
  activeCommentId: EntityCommentId | null,
  hoveredCommentId: EntityCommentId | null = null,
  targetType: EntityType = CORE_ENTITY_TYPES.byKey.Document,
): DecorationSet {
  const anchorCandidates = comments.filter(
    (comment) =>
      comment.deletedAt === null &&
      comment.parentId === null &&
      comment.targetType === targetType &&
      comment.anchorKind === COMMENT_ANCHOR_KINDS.byKey.TextQuote &&
      Boolean(comment.anchor?.quote?.trim()),
  );
  if (anchorCandidates.length === 0) return DecorationSet.empty;
  const focusedCommentId = hoveredCommentId ?? activeCommentId;

  const segments: TextSegment[] = [];
  let fullText = "";
  let seenTextblock = false;
  let pendingBlockSeparator = false;

  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      if (seenTextblock && fullText.length > 0) {
        pendingBlockSeparator = true;
      }
      seenTextblock = true;
    }
    if (node.isText && node.text) {
      if (pendingBlockSeparator) {
        if (!/\s$/.test(fullText) && !/^\s/.test(node.text)) {
          fullText += " ";
        }
        pendingBlockSeparator = false;
      }
      const len = node.text.length;
      segments.push({
        pmStart: pos,
        textStart: fullText.length,
        textEnd: fullText.length + len,
      });
      fullText += node.text;
    }
    return true;
  });

  if (!fullText) return DecorationSet.empty;

  const textIndex = createNormalizedTextIndex(fullText);
  const decorations: Decoration[] = [];
  for (const comment of anchorCandidates) {
    const quote = comment.anchor?.quote?.trim();
    if (!quote) continue;
    const match = matchHighlightAnchorContextualWithIndex(textIndex, {
      quote,
      prefixContext: comment.anchor?.prefixContext,
      suffixContext: comment.anchor?.suffixContext,
    });
    if (!match) continue;

    for (const seg of segments) {
      if (seg.textEnd <= match.start || seg.textStart >= match.end) continue;
      let localStart = Math.max(0, match.start - seg.textStart);
      let localEnd = Math.min(seg.textEnd - seg.textStart, match.end - seg.textStart);
      while (localStart < localEnd && /\s/.test(fullText[seg.textStart + localStart] ?? "")) {
        localStart += 1;
      }
      while (localEnd > localStart && /\s/.test(fullText[seg.textStart + localEnd - 1] ?? "")) {
        localEnd -= 1;
      }
      if (localEnd <= localStart) continue;

      decorations.push(
        Decoration.inline(seg.pmStart + localStart, seg.pmStart + localEnd, {
          nodeName: "mark",
          "data-inkade-mark": "true",
          "data-comment-id": comment.id,
          "data-highlight-id": comment.id,
          "data-color": comment.color,
          ...(focusedCommentId === comment.id ? { "data-active": "true" } : {}),
          ...(focusedCommentId && focusedCommentId !== comment.id ? { "data-dimmed": "true" } : {}),
        }),
      );
    }
  }

  return DecorationSet.create(doc, decorations);
}

export const InkadeHighlightsDecorationExtension = Extension.create<HighlightsDecorationOptions>({
  name: "inkadeHighlightsDecoration",

  addOptions() {
    return {
      targetType: CORE_ENTITY_TYPES.byKey.Document,
      getComments: () => [],
      getActiveCommentId: () => null,
      getHoveredCommentId: () => null,
    };
  },

  addProseMirrorPlugins() {
    const {
      targetType = "document",
      getComments,
      getActiveCommentId,
      getHoveredCommentId,
    } = this.options;

    return [
      new Plugin<HighlightsDecorationPluginState>({
        key: inkadeHighlightsDecorationKey,
        state: {
          init(_config, state): HighlightsDecorationPluginState {
            const comments = getComments();
            const activeCommentId = getActiveCommentId();
            const hoveredCommentId = getHoveredCommentId?.() ?? null;
            return {
              decorations: buildCommentDecorations(
                state.doc,
                comments,
                activeCommentId,
                hoveredCommentId,
                targetType,
              ),
              comments,
              activeCommentId,
              hoveredCommentId,
              targetType,
            };
          },
          /**
           * Decorations live in plugin state: plain document edits (every keystroke) remap the
           * existing set through `tr.mapping`, and the full text index + 50 contextual anchor scans
           * only rerun when the comment list/active/hover identity changes or a refresh is requested.
           */
          apply(tr, value, _oldState, newState): HighlightsDecorationPluginState {
            const comments = getComments();
            const activeCommentId = getActiveCommentId();
            const hoveredCommentId = getHoveredCommentId?.() ?? null;
            const refreshRequested =
              tr.getMeta(inkadeHighlightsDecorationKey) === REFRESH_HIGHLIGHT_DECORATIONS_META;
            const signatureChanged =
              refreshRequested ||
              value.comments !== comments ||
              value.activeCommentId !== activeCommentId ||
              value.hoveredCommentId !== hoveredCommentId ||
              value.targetType !== targetType;
            if (signatureChanged) {
              return {
                decorations: buildCommentDecorations(
                  newState.doc,
                  comments,
                  activeCommentId,
                  hoveredCommentId,
                  targetType,
                ),
                comments,
                activeCommentId,
                hoveredCommentId,
                targetType,
              };
            }
            if (!tr.docChanged) return value;
            return { ...value, decorations: value.decorations.map(tr.mapping, tr.doc) };
          },
        },
        props: {
          decorations(state) {
            return inkadeHighlightsDecorationKey.getState(state)?.decorations ?? null;
          },
        },
      }),
    ];
  },
});
