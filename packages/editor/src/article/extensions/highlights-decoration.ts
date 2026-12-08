import {
  createNormalizedTextIndex,
  matchHighlightAnchorContextualWithIndex,
  type DocumentHighlight,
  type HighlightId,
} from "@inkade/core";
import { Extension } from "@tiptap/react";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

export const inkadeHighlightsDecorationKey = new PluginKey("inkadeHighlightsDecoration");

export interface HighlightsDecorationOptions {
  readonly getHighlights: () => readonly DocumentHighlight[];
  readonly getActiveHighlightId: () => HighlightId | null;
  readonly getHoveredHighlightId?: (() => HighlightId | null) | undefined;
}

interface TextSegment {
  readonly pmStart: number;
  readonly textStart: number;
  readonly textEnd: number;
}

function buildHighlightDecorations(
  doc: PMNode,
  highlights: readonly DocumentHighlight[],
  activeHighlightId: HighlightId | null,
  hoveredHighlightId: HighlightId | null = null,
): DecorationSet {
  if (highlights.length === 0) return DecorationSet.empty;
  const focusedHighlightId = hoveredHighlightId ?? activeHighlightId;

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
  for (const hl of highlights) {
    const match = matchHighlightAnchorContextualWithIndex(textIndex, {
      quote: hl.quote,
      prefixContext: hl.prefixContext,
      suffixContext: hl.suffixContext,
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
          "data-highlight-id": hl.id,
          "data-color": hl.color,
          ...(focusedHighlightId === hl.id ? { "data-active": "true" } : {}),
          ...(focusedHighlightId && focusedHighlightId !== hl.id ? { "data-dimmed": "true" } : {}),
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
      getHighlights: () => [],
      getActiveHighlightId: () => null,
      getHoveredHighlightId: () => null,
    };
  },

  addProseMirrorPlugins() {
    const { getHighlights, getActiveHighlightId, getHoveredHighlightId } = this.options;
    let cachedDoc: PMNode | null = null;
    let cachedHighlights: readonly DocumentHighlight[] | null = null;
    let cachedActiveId: string | null = null;
    let cachedHoveredId: string | null = null;
    let cachedDecos = DecorationSet.empty;

    return [
      new Plugin({
        key: inkadeHighlightsDecorationKey,
        props: {
          decorations(state) {
            const highlights = getHighlights();
            const activeId = getActiveHighlightId();
            const hoveredId = getHoveredHighlightId?.() ?? null;
            if (
              cachedDoc === state.doc &&
              cachedHighlights === highlights &&
              cachedActiveId === activeId &&
              cachedHoveredId === hoveredId
            ) {
              return cachedDecos;
            }
            cachedDoc = state.doc;
            cachedHighlights = highlights;
            cachedActiveId = activeId;
            cachedHoveredId = hoveredId;
            cachedDecos = buildHighlightDecorations(state.doc, highlights, activeId, hoveredId);
            return cachedDecos;
          },
        },
      }),
    ];
  },
});
