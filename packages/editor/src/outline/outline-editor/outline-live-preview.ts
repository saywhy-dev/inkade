import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, type EditorState, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { normalizeImageUrl } from "../../article/markdown-utils.ts";
import {
  INKADE_BLOCK_REF_REGEX,
  INKADE_HIGHLIGHT_REGEX,
  INKADE_WIKILINK_REGEX,
  parseWikilinkInner,
} from "../../markdown/syntax.ts";
import { getOutlineItemAttrs, type OutlineItemAttrs } from "../outline-schema.ts";
import { findEnclosingOutlineItem, type EnclosingItemInfo } from "./pm-helpers.ts";

export const outlineDecoPluginKey = new PluginKey<OutlineDecoPluginState>(
  "inkadeOutlineDecorations",
);

const HIDDEN_MARKDOWN_DELIMITER_CLASS =
  "text-[0px] leading-none text-transparent opacity-0 select-none pointer-events-none";

const CODE_REGEX = /`([^`\n]+)`/g;
const IMAGE_MD_REGEX = /!\[([^\]\n]*)\]\(((?:https?:\/\/|\/)[^\s)]+)\)/g;
const LINK_REGEX = /\[([^\]\n]+)\]\(((?:https?:\/\/|inkade:\/\/|\/docs\/)[^\s)]+)\)/g;
const WIKILINK_REGEX = new RegExp(INKADE_WIKILINK_REGEX.source, "g");
const BLOCK_REF_REGEX = new RegExp(INKADE_BLOCK_REF_REGEX.source, "g");
const HIGHLIGHT_REGEX = new RegExp(INKADE_HIGHLIGHT_REGEX.source, "g");
const INLINE_MATH_REGEX = /(^|[^\\$])\$([^\n$]{1,200}?)\$(?!\$)/g;
const BOLD_REGEX = /\*\*([^*\n]+)\*\*/g;
const ITALIC_REGEX = /(^|[^*])\*([^*\n]+)\*(?!\*)/g;
const STRIKE_REGEX = /~~([^~\n]+)~~/g;
const TAG_REGEX = /(^|[\s(])#([a-zA-Z0-9_\u4e00-\u9fa5][a-zA-Z0-9_/\-\u4e00-\u9fa5]*)/g;

interface RelativeInlineSpec {
  readonly fromOffset: number;
  readonly toOffset: number;
  readonly attrs: Record<string, string>;
}

interface RelativeWidgetSpec {
  readonly offset: number;
  readonly imageSrc: string;
  readonly alt: string;
}

interface ComputedInlineDecoSpecs {
  readonly inline: readonly RelativeInlineSpec[];
  readonly widgets: readonly RelativeWidgetSpec[];
}

const outsideTextDecosCache = new WeakMap<PMNode, ComputedInlineDecoSpecs>();
const insideTextDecosCache = new WeakMap<
  PMNode,
  { readonly relFrom: number; readonly relTo: number; readonly specs: ComputedInlineDecoSpecs }
>();

export interface OutlineDecoPluginState {
  readonly decoSet: DecorationSet;
  readonly activeItemPos: number | null;
  readonly highlightedNodeId: string | null | undefined;
  readonly emptyLineHint: string | null;
}

export interface OutlineLivePreviewPluginOptions {
  readonly metaSlots: Map<string, HTMLElement>;
  readonly needsMetaSlot: (attrs: OutlineItemAttrs) => boolean;
  readonly getHighlightedNodeId: () => string | null | undefined;
  readonly getEmptyLineHint: () => string | null;
}

function overlapsRange(ranges: readonly [number, number][], start: number, end: number): boolean {
  for (let i = 0; i < ranges.length; i += 1) {
    const pair = ranges[i]!;
    if (start < pair[1] && end > pair[0]) return true;
  }
  return false;
}

function computeRelativeInlineSpecs(
  text: string,
  relSelFrom: number | null,
  relSelTo: number | null,
): ComputedInlineDecoSpecs {
  const specs: RelativeInlineSpec[] = [];
  const widgets: RelativeWidgetSpec[] = [];
  const occupied: Array<[number, number]> = [];
  const hasActiveCursor = relSelFrom !== null && relSelTo !== null;
  const cursorInside = (s: number, e: number): boolean =>
    hasActiveCursor && relSelFrom <= e && relSelTo >= s;

  const pushHiddenDelimited = (
    from: number,
    to: number,
    attrs: Record<string, string>,
    openEnd: number,
    closeStart: number,
  ) => {
    if (openEnd > from) {
      specs.push({
        fromOffset: from,
        toOffset: openEnd,
        attrs: { class: HIDDEN_MARKDOWN_DELIMITER_CLASS },
      });
    }
    if (closeStart > openEnd) {
      specs.push({ fromOffset: openEnd, toOffset: closeStart, attrs });
    }
    if (to > closeStart) {
      specs.push({
        fromOffset: closeStart,
        toOffset: to,
        attrs: { class: HIDDEN_MARKDOWN_DELIMITER_CLASS },
      });
    }
  };

  let m: RegExpExecArray | null;

  // 1. Inline code `...`
  CODE_REGEX.lastIndex = 0;
  while ((m = CODE_REGEX.exec(text)) !== null) {
    const s = m.index;
    const e = s + m[0].length;
    if (overlapsRange(occupied, s, e)) continue;
    occupied.push([s, e]);
    const attrs = {
      class: "rounded bg-muted px-1 py-0.5 font-mono text-[0.88em] text-foreground",
    };
    if (cursorInside(s, e)) {
      specs.push({ fromOffset: s, toOffset: e, attrs });
    } else {
      pushHiddenDelimited(s, e, attrs, s + 1, e - 1);
    }
  }

  // 1b. Image Markdown ![alt](url) thumbnail widget when cursor is outside
  IMAGE_MD_REGEX.lastIndex = 0;
  while ((m = IMAGE_MD_REGEX.exec(text)) !== null) {
    const s = m.index;
    const e = s + m[0].length;
    if (overlapsRange(occupied, s, e)) continue;
    const safeSrc = normalizeImageUrl(m[2] ?? "");
    if (!safeSrc) continue;
    occupied.push([s, e]);
    if (cursorInside(s, e)) {
      specs.push({
        fromOffset: s,
        toOffset: e,
        attrs: { class: "font-mono text-[0.9em] text-muted-foreground" },
      });
    } else {
      const alt = (m[1] ?? "").trim();
      pushHiddenDelimited(
        s,
        e,
        { class: "text-[0.85em] text-muted-foreground underline decoration-dotted" },
        s + 2,
        s + 2 + (m[1] ?? "").length,
      );
      widgets.push({ offset: e, imageSrc: safeSrc, alt });
    }
  }

  // 2. Markdown links [label](url) including inkade://pdf and inkade://doc deep links
  LINK_REGEX.lastIndex = 0;
  while ((m = LINK_REGEX.exec(text)) !== null) {
    const s = m.index;
    const e = s + m[0].length;
    if (overlapsRange(occupied, s, e)) continue;
    occupied.push([s, e]);
    const labelLen = (m[1] ?? "").length;
    const url = m[2] ?? "";
    const isPdfCitation = url.startsWith("inkade://pdf/");
    const isDocBlockLink = url.startsWith("inkade://doc/");
    const attrs: Record<string, string> = isPdfCitation
      ? {
          class:
            "inline [box-decoration-break:clone] rounded-sm border border-amber-500/35 bg-amber-500/12 px-1 py-[1px] text-amber-800 underline decoration-amber-500/45 underline-offset-2 cursor-pointer dark:text-amber-300",
          "data-inkade-pdf-citation": url,
        }
      : isDocBlockLink
        ? {
            class:
              "inline [box-decoration-break:clone] rounded-sm border border-teal-500/35 bg-teal-500/12 px-1 py-[1px] text-teal-800 underline decoration-teal-500/45 underline-offset-2 cursor-pointer dark:text-teal-300",
            "data-inkade-doc-block": url,
          }
        : {
            class:
              "text-primary underline decoration-primary/45 underline-offset-2 cursor-pointer",
            "data-external-url": url,
          };
    if (cursorInside(s, e)) {
      specs.push({ fromOffset: s, toOffset: e, attrs });
    } else {
      pushHiddenDelimited(s, e, attrs, s + 1, s + 1 + labelLen);
    }
  }

  // 3. Wikilinks [[target]] / [[target|alias]]
  WIKILINK_REGEX.lastIndex = 0;
  while ((m = WIKILINK_REGEX.exec(text)) !== null) {
    const s = m.index;
    const e = s + m[0].length;
    if ((m[1] ?? "").includes("\n") || overlapsRange(occupied, s, e)) continue;
    occupied.push([s, e]);
    const parsed = parseWikilinkInner(m[1] ?? "");
    const targetDoc = parsed?.target ?? "";
    const attrs = {
      class:
        "inline [box-decoration-break:clone] rounded-sm bg-brand-subtle/75 px-1 py-[1px] text-brand-subtle-foreground underline decoration-primary/40 underline-offset-2 cursor-pointer",
      "data-wikilink": targetDoc,
    };
    if (cursorInside(s, e)) {
      specs.push({ fromOffset: s, toOffset: e, attrs });
    } else {
      pushHiddenDelimited(s, e, attrs, s + 2, e - 2);
    }
  }

  // 4. Block references / mirrors ((nodeId))
  BLOCK_REF_REGEX.lastIndex = 0;
  while ((m = BLOCK_REF_REGEX.exec(text)) !== null) {
    const s = m.index;
    const e = s + m[0].length;
    if (overlapsRange(occupied, s, e)) continue;
    occupied.push([s, e]);
    const refId = (m[1] ?? "").trim();
    specs.push({
      fromOffset: s,
      toOffset: e,
      attrs: {
        class:
          "rounded border border-teal-500/25 bg-teal-500/10 px-1 py-[1px] font-mono text-[0.85em] text-teal-700 dark:text-teal-300 cursor-pointer",
        "data-block-ref": refId,
      },
    });
  }

  // 5. Inline Highlights ==...==
  HIGHLIGHT_REGEX.lastIndex = 0;
  while ((m = HIGHLIGHT_REGEX.exec(text)) !== null) {
    const s = m.index;
    const e = s + m[0].length;
    if (overlapsRange(occupied, s, e)) continue;
    occupied.push([s, e]);
    const attrs = {
      class: "rounded-sm bg-amber-500/20 px-0.5 text-foreground dark:bg-amber-400/25",
    };
    if (cursorInside(s, e)) {
      specs.push({ fromOffset: s, toOffset: e, attrs });
    } else {
      pushHiddenDelimited(s, e, attrs, s + 2, e - 2);
    }
  }

  // 5b. Inline Math $...$
  INLINE_MATH_REGEX.lastIndex = 0;
  while ((m = INLINE_MATH_REGEX.exec(text)) !== null) {
    const leadLen = (m[1] ?? "").length;
    const s = m.index + leadLen;
    const e = m.index + m[0].length;
    if (overlapsRange(occupied, s, e)) continue;
    occupied.push([s, e]);
    const attrs = {
      class: "rounded bg-muted/65 px-1 py-0.5 font-mono text-[0.88em] text-foreground",
    };
    if (cursorInside(s, e)) {
      specs.push({ fromOffset: s, toOffset: e, attrs });
    } else {
      pushHiddenDelimited(s, e, attrs, s + 1, e - 1);
    }
  }

  // 6. Bold **...**
  BOLD_REGEX.lastIndex = 0;
  while ((m = BOLD_REGEX.exec(text)) !== null) {
    const s = m.index;
    const e = s + m[0].length;
    if (overlapsRange(occupied, s, e)) continue;
    occupied.push([s, e]);
    const attrs = { class: "font-semibold text-foreground" };
    if (cursorInside(s, e)) {
      specs.push({ fromOffset: s, toOffset: e, attrs });
    } else {
      pushHiddenDelimited(s, e, attrs, s + 2, e - 2);
    }
  }

  // 6. Italic *...*
  ITALIC_REGEX.lastIndex = 0;
  while ((m = ITALIC_REGEX.exec(text)) !== null) {
    const leadLen = (m[1] ?? "").length;
    const s = m.index + leadLen;
    const e = m.index + m[0].length;
    if (overlapsRange(occupied, s, e)) continue;
    occupied.push([s, e]);
    const attrs = { class: "italic" };
    if (cursorInside(s, e)) {
      specs.push({ fromOffset: s, toOffset: e, attrs });
    } else {
      pushHiddenDelimited(s, e, attrs, s + 1, e - 1);
    }
  }

  // 7. Strikethrough ~~...~~
  STRIKE_REGEX.lastIndex = 0;
  while ((m = STRIKE_REGEX.exec(text)) !== null) {
    const s = m.index;
    const e = s + m[0].length;
    if (overlapsRange(occupied, s, e)) continue;
    occupied.push([s, e]);
    const attrs = { class: "line-through text-muted-foreground" };
    if (cursorInside(s, e)) {
      specs.push({ fromOffset: s, toOffset: e, attrs });
    } else {
      pushHiddenDelimited(s, e, attrs, s + 2, e - 2);
    }
  }

  // 8. Inline #tags styled with Bear TagPill palette
  TAG_REGEX.lastIndex = 0;
  while ((m = TAG_REGEX.exec(text)) !== null) {
    const leadLen = (m[1] ?? "").length;
    const s = m.index + leadLen;
    const e = m.index + m[0].length;
    const tagName = m[2] ?? "";
    if (!tagName || overlapsRange(occupied, s, e)) continue;
    occupied.push([s, e]);
    specs.push({
      fromOffset: s,
      toOffset: e,
      attrs: {
        class:
          "mx-0.5 inline-block whitespace-nowrap rounded-sm border border-border/75 bg-muted/65 px-1.5 py-[1px] text-[0.85em] font-medium text-muted-foreground hover:bg-muted hover:text-foreground no-underline cursor-pointer align-baseline transition-colors duration-[var(--duration-micro)]",
        "data-outline-tag": tagName,
      },
    });
  }

  return { inline: specs, widgets };
}

function appendNoteStructureDecorations(
  noteNode: PMNode,
  noteNodePos: number,
  out: Decoration[],
): void {
  const text = noteNode.textContent;
  if (!text || !text.includes("\n")) return;
  const textStart = noteNodePos + 1;
  let offset = 0;
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? "";
    if (/^[ \t]*> ?/.test(line)) {
      out.push(
        Decoration.inline(textStart + offset, textStart + offset + line.length, {
          class: "border-l-2 border-primary/45 pl-2 italic text-muted-foreground",
        }),
      );
    } else {
      const bulletMatch = /^[ \t]*([-*] )/.exec(line);
      if (bulletMatch?.[1]) {
        const markerStart = offset + bulletMatch[0].indexOf(bulletMatch[1]);
        out.push(
          Decoration.inline(
            textStart + markerStart,
            textStart + markerStart + bulletMatch[1].length,
            { class: "font-semibold text-primary" },
          ),
        );
      }
    }
    offset += line.length + 1;
  }
}

function appendTextNodeDecorations(
  node: PMNode,
  textNodePos: number,
  selFrom: number,
  selTo: number,
  out: Decoration[],
): void {
  const text = node.textContent;
  if (!text) return;
  const textStart = textNodePos + 1;
  const textEnd = textStart + text.length;
  const cursorIntersects = selFrom <= textEnd && selTo >= textStart;

  let computed: ComputedInlineDecoSpecs;
  if (!cursorIntersects) {
    const cached = outsideTextDecosCache.get(node);
    if (cached) {
      computed = cached;
    } else {
      computed = computeRelativeInlineSpecs(text, null, null);
      outsideTextDecosCache.set(node, computed);
    }
  } else {
    const relFrom = Math.max(0, selFrom - textStart);
    const relTo = Math.min(text.length, selTo - textStart);
    const cachedInside = insideTextDecosCache.get(node);
    if (cachedInside && cachedInside.relFrom === relFrom && cachedInside.relTo === relTo) {
      computed = cachedInside.specs;
    } else {
      computed = computeRelativeInlineSpecs(text, relFrom, relTo);
      insideTextDecosCache.set(node, { relFrom, relTo, specs: computed });
    }
  }

  for (let i = 0; i < computed.inline.length; i += 1) {
    const spec = computed.inline[i]!;
    out.push(
      Decoration.inline(textStart + spec.fromOffset, textStart + spec.toOffset, spec.attrs),
    );
  }
  for (let i = 0; i < computed.widgets.length; i += 1) {
    const w = computed.widgets[i]!;
    out.push(
      Decoration.widget(
        textStart + w.offset,
        () => {
          const img = document.createElement("img");
          img.src = w.imageSrc;
          img.alt = w.alt;
          img.loading = "lazy";
          img.className = "ml-1.5 inline-block h-6 w-auto rounded border border-border/70 object-cover align-middle";
          return img;
        },
        { side: 1, key: `img:${textStart + w.offset}:${w.imageSrc}` },
      ),
    );
  }
}

function getItemHeaderEnd(item: PMNode, itemPos: number): number {
  const para = item.child(0);
  let end = itemPos + 1 + para.nodeSize;
  if (item.childCount > 1 && item.child(1).type.name === "outlineNote") {
    end += item.child(1).nodeSize;
  }
  return end;
}

function isItemOwnDecoration(
  d: Decoration,
  itemPos: number,
  itemNodeSize: number,
  headerEnd: number,
): boolean {
  if (d.from === itemPos && d.to === itemPos + itemNodeSize) {
    return true;
  }
  return d.from >= itemPos + 1 && d.to <= headerEnd && !(d.from === headerEnd && d.to > headerEnd);
}

function collectItemOwnDecorations(
  item: PMNode,
  itemPos: number,
  selFrom: number,
  selTo: number,
  activeEnclosing: EnclosingItemInfo | null,
  metaSlots: Map<string, HTMLElement>,
  needsMetaSlot: (attrs: OutlineItemAttrs) => boolean,
  highlightedNodeId: string | null | undefined,
  emptyLineHint: string | null,
  out: Decoration[],
): void {
  if (activeEnclosing && activeEnclosing.itemPos === itemPos) {
    out.push(
      Decoration.node(itemPos, itemPos + item.nodeSize, {
        "data-focused": "true",
      }),
    );
    if (
      emptyLineHint &&
      selFrom === selTo &&
      !activeEnclosing.isNote &&
      activeEnclosing.textNode.type.name === "outlineParagraph" &&
      activeEnclosing.textNode.textContent.length === 0
    ) {
      out.push(
        Decoration.node(
          activeEnclosing.textPos,
          activeEnclosing.textPos + activeEnclosing.textNode.nodeSize,
          { "data-empty-hint": emptyLineHint },
        ),
      );
    }
  }

  const attrs = getOutlineItemAttrs(item.attrs);
  const keyId = attrs.nodeId;

  if (highlightedNodeId && keyId === highlightedNodeId) {
    out.push(
      Decoration.node(itemPos, itemPos + item.nodeSize, {
        class:
          "rounded-lg bg-brand-subtle/35 shadow-[inset_0_0_0_1px_color-mix(in_srgb,var(--primary)_48%,transparent)]",
      }),
    );
  }

  const para = item.child(0);
  const afterParaPos = itemPos + 1 + para.nodeSize;

  if (keyId && needsMetaSlot(attrs)) {
    out.push(
      Decoration.widget(
        afterParaPos,
        () => {
          let host = metaSlots.get(keyId);
          if (!host) {
            host = document.createElement("div");
            host.className = "inkade-pm-meta-host";
            metaSlots.set(keyId, host);
          }
          return host;
        },
        { side: -1, key: `meta:${keyId}` },
      ),
    );
  }

  appendTextNodeDecorations(para, itemPos + 1, selFrom, selTo, out);

  if (item.childCount > 1 && item.child(1).type.name === "outlineNote") {
    appendNoteStructureDecorations(item.child(1), afterParaPos, out);
    appendTextNodeDecorations(item.child(1), afterParaPos, selFrom, selTo, out);
  }
}

export function buildLivePreviewDecorations(
  doc: PMNode,
  selFrom: number,
  selTo: number,
  metaSlots: Map<string, HTMLElement>,
  needsMetaSlot: (attrs: OutlineItemAttrs) => boolean,
  highlightedNodeId: string | null | undefined,
  emptyLineHint: string | null,
): DecorationSet {
  const decorations: Decoration[] = [];
  const activeEnclosing =
    selFrom >= 0 && selFrom <= doc.content.size
      ? findEnclosingOutlineItem(doc.resolve(selFrom))
      : null;

  doc.descendants((node, pos) => {
    if (node.type.name === "outlineItem") {
      collectItemOwnDecorations(
        node,
        pos,
        selFrom,
        selTo,
        activeEnclosing,
        metaSlots,
        needsMetaSlot,
        highlightedNodeId,
        emptyLineHint,
        decorations,
      );
      return true;
    }
    return false;
  });

  return DecorationSet.create(doc, decorations);
}

function collectTouchedRanges(
  tr: Transaction,
  docSize: number,
): Array<readonly [number, number]> {
  const ranges: Array<readonly [number, number]> = [];
  const maps = tr.mapping.maps;
  for (let i = 0; i < maps.length; i += 1) {
    const stepMap = maps[i]!;
    const restMapping = tr.mapping.slice(i + 1);
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const from = Math.max(0, Math.min(docSize, restMapping.map(newStart, -1)));
      const to = Math.max(from, Math.min(docSize, restMapping.map(newEnd, 1)));
      ranges.push([from, to]);
    });
  }
  return ranges;
}

/**
 * Incremental ProseMirror decoration plugin for Inkade's recursive outliner.
 * Maps unchanged subtrees via `DecorationSet.map` and recomputes only touched or
 * focus-changed `outlineItem` headers, keeping 300-node keystroke updates O(1).
 */
export function createOutlineLivePreviewPlugin(
  options: OutlineLivePreviewPluginOptions,
): Plugin<OutlineDecoPluginState> {
  return new Plugin<OutlineDecoPluginState>({
    key: outlineDecoPluginKey,
    state: {
      init(_config, state: EditorState): OutlineDecoPluginState {
        const highlightedNodeId = options.getHighlightedNodeId();
        const emptyLineHint = options.getEmptyLineHint();
        const activeEnclosing =
          state.selection.from >= 0 && state.selection.from <= state.doc.content.size
            ? findEnclosingOutlineItem(state.doc.resolve(state.selection.from))
            : null;
        return {
          decoSet: buildLivePreviewDecorations(
            state.doc,
            state.selection.from,
            state.selection.to,
            options.metaSlots,
            options.needsMetaSlot,
            highlightedNodeId,
            emptyLineHint,
          ),
          activeItemPos: activeEnclosing?.itemPos ?? null,
          highlightedNodeId,
          emptyLineHint,
        };
      },
      apply(
        tr: Transaction,
        prev: OutlineDecoPluginState,
        _oldState: EditorState,
        newState: EditorState,
      ): OutlineDecoPluginState {
        const highlightedNodeId = options.getHighlightedNodeId();
        const emptyLineHint = options.getEmptyLineHint();
        const forceRefresh =
          Boolean(tr.getMeta("inkadeRefreshDecos")) ||
          highlightedNodeId !== prev.highlightedNodeId ||
          emptyLineHint !== prev.emptyLineHint;

        const selFrom = newState.selection.from;
        const selTo = newState.selection.to;
        const newActiveEnclosing =
          selFrom >= 0 && selFrom <= newState.doc.content.size
            ? findEnclosingOutlineItem(newState.doc.resolve(selFrom))
            : null;
        const newActiveItemPos = newActiveEnclosing?.itemPos ?? null;

        if (forceRefresh) {
          return {
            decoSet: buildLivePreviewDecorations(
              newState.doc,
              selFrom,
              selTo,
              options.metaSlots,
              options.needsMetaSlot,
              highlightedNodeId,
              emptyLineHint,
            ),
            activeItemPos: newActiveItemPos,
            highlightedNodeId,
            emptyLineHint,
          };
        }

        if (!tr.docChanged && !tr.selectionSet) {
          return prev;
        }

        let nextSet = prev.decoSet.map(tr.mapping, newState.doc);
        const affectedPositions = new Set<number>();

        if (prev.activeItemPos !== null) {
          const mappedOld = tr.mapping.mapResult(prev.activeItemPos, -1);
          if (!mappedOld.deleted && mappedOld.pos >= 0 && mappedOld.pos < newState.doc.content.size) {
            const oldNode = newState.doc.nodeAt(mappedOld.pos);
            if (oldNode?.type.name === "outlineItem") {
              affectedPositions.add(mappedOld.pos);
            }
          }
        }
        if (newActiveItemPos !== null) {
          affectedPositions.add(newActiveItemPos);
        }

        if (tr.docChanged) {
          const touchedRanges = collectTouchedRanges(tr, newState.doc.content.size);
          for (let i = 0; i < touchedRanges.length; i += 1) {
            const [rangeFrom, rangeTo] = touchedRanges[i]!;
            newState.doc.nodesBetween(rangeFrom, rangeTo, (node, pos) => {
              if (node.type.name === "outlineItem") {
                const headerEnd = getItemHeaderEnd(node, pos);
                if (rangeFrom <= headerEnd && rangeTo >= pos) {
                  affectedPositions.add(pos);
                }
                return true;
              }
              return false;
            });
          }
        }

        const toRemove: Decoration[] = [];
        const toAdd: Decoration[] = [];

        for (const itemPos of affectedPositions) {
          const item = newState.doc.nodeAt(itemPos);
          if (!item || item.type.name !== "outlineItem") continue;
          const headerEnd = getItemHeaderEnd(item, itemPos);
          const existing = nextSet.find(itemPos, headerEnd);
          for (let i = 0; i < existing.length; i += 1) {
            const d = existing[i]!;
            if (isItemOwnDecoration(d, itemPos, item.nodeSize, headerEnd)) {
              toRemove.push(d);
            }
          }
          collectItemOwnDecorations(
            item,
            itemPos,
            selFrom,
            selTo,
            newActiveEnclosing,
            options.metaSlots,
            options.needsMetaSlot,
            highlightedNodeId,
            emptyLineHint,
            toAdd,
          );
        }

        if (toRemove.length > 0) {
          nextSet = nextSet.remove(toRemove);
        }
        if (toAdd.length > 0) {
          nextSet = nextSet.add(newState.doc, toAdd);
        }

        return {
          decoSet: nextSet,
          activeItemPos: newActiveItemPos,
          highlightedNodeId,
          emptyLineHint,
        };
      },
    },
    props: {
      decorations: (state) => outlineDecoPluginKey.getState(state)?.decoSet ?? DecorationSet.empty,
    },
  });
}
