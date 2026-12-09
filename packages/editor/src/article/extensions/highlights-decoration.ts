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

export const inkadeHighlightsDecorationKey =
  new PluginKey<HighlightsDecorationPluginState>("inkadeHighlightsDecoration");

/** Dispatched meta value that forces a full re-anchor of every highlight decoration. */
export const REFRESH_HIGHLIGHT_DECORATIONS_META = "refresh";

interface HighlightsDecorationPluginState {
  readonly decorations: DecorationSet;
  readonly highlights: readonly DocumentHighlight[];
  readonly activeHighlightId: HighlightId | null;
  readonly hoveredHighlightId: HighlightId | null;
}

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

    return [
      new Plugin<HighlightsDecorationPluginState>({
        key: inkadeHighlightsDecorationKey,
        state: {
          init(_config, state): HighlightsDecorationPluginState {
            const highlights = getHighlights();
            const activeHighlightId = getActiveHighlightId();
            const hoveredHighlightId = getHoveredHighlightId?.() ?? null;
            return {
              decorations: buildHighlightDecorations(
                state.doc,
                highlights,
                activeHighlightId,
                hoveredHighlightId,
              ),
              highlights,
              activeHighlightId,
              hoveredHighlightId,
            };
          },
          /**
           * Decorations live in plugin state: plain document edits (every keystroke) remap the
           * existing set through `tr.mapping`, and the full text index + 50 contextual anchor scans
           * only rerun when the highlight list/active/hover identity changes or a refresh is
           * requested. Rebuilding on every keystroke cost ~5ms at 120k chars / 50 highlights.
           */
          apply(tr, value, _oldState, newState): HighlightsDecorationPluginState {
            const highlights = getHighlights();
            const activeHighlightId = getActiveHighlightId();
            const hoveredHighlightId = getHoveredHighlightId?.() ?? null;
            const refreshRequested =
              tr.getMeta(inkadeHighlightsDecorationKey) === REFRESH_HIGHLIGHT_DECORATIONS_META;
            const signatureChanged =
              refreshRequested ||
              value.highlights !== highlights ||
              value.activeHighlightId !== activeHighlightId ||
              value.hoveredHighlightId !== hoveredHighlightId;
            if (signatureChanged) {
              return {
                decorations: buildHighlightDecorations(
                  newState.doc,
                  highlights,
                  activeHighlightId,
                  hoveredHighlightId,
                ),
                highlights,
                activeHighlightId,
                hoveredHighlightId,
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
