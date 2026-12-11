import type { Node as PMNode } from "@tiptap/pm/model";
import { Decoration } from "@tiptap/pm/view";
import { normalizeImageUrl } from "../../article/markdown-utils.ts";
import {
  INKADE_BLOCK_REF_REGEX,
  INKADE_HIGHLIGHT_REGEX,
  INKADE_WIKILINK_REGEX,
  parseWikilinkInner,
} from "../../markdown/syntax.ts";
import { OUTLINE_INLINE_TAG_REGEX } from "../outline-diff-ops.ts";

const HIDDEN_MARKDOWN_DELIMITER_CLASS =
  "text-[0px] leading-none text-transparent opacity-0 select-none pointer-events-none";

export interface RelativeInlineSpec {
  readonly fromOffset: number;
  readonly toOffset: number;
  readonly attrs: Record<string, string>;
}

export interface RelativeWidgetSpec {
  readonly offset: number;
  readonly imageSrc: string;
  readonly alt: string;
}

export interface ComputedInlineDecoSpecs {
  readonly inline: readonly RelativeInlineSpec[];
  readonly widgets: readonly RelativeWidgetSpec[];
}

interface InlineRuleResolution {
  readonly from: number;
  readonly to: number;
  readonly attrs: Record<string, string>;
  readonly cursorAttrs?: Record<string, string>;
  readonly delimiterInnerRange?: readonly [number, number];
  readonly widget?: RelativeWidgetSpec;
}

export interface InlinePreviewRule {
  readonly id: string;
  readonly regex: RegExp;
  readonly resolve: (match: RegExpExecArray) => InlineRuleResolution | null;
}

function resolveLinkRuleAttrs(url: string): Record<string, string> {
  if (url.startsWith("inkade://pdf/")) {
    return {
      class:
        "inline [box-decoration-break:clone] rounded-sm border border-amber-500/35 bg-amber-500/12 px-1 py-[1px] text-amber-800 underline decoration-amber-500/45 underline-offset-2 cursor-pointer dark:text-amber-300",
      "data-inkade-pdf-citation": url,
    };
  }
  if (url.startsWith("inkade://doc/")) {
    return {
      class:
        "inline [box-decoration-break:clone] rounded-sm border border-teal-500/35 bg-teal-500/12 px-1 py-[1px] text-teal-800 underline decoration-teal-500/45 underline-offset-2 cursor-pointer dark:text-teal-300",
      "data-inkade-doc-block": url,
    };
  }
  return {
    class: "text-primary underline decoration-primary/45 underline-offset-2 cursor-pointer",
    "data-external-url": url,
  };
}

function delimitedRule(
  id: string,
  regex: RegExp,
  className: string,
  delimLen: number,
  prefixGroup = false,
): InlinePreviewRule {
  return {
    id,
    regex,
    resolve: (m) => {
      const s = m.index + (prefixGroup ? (m[1] ?? "").length : 0);
      const e = m.index + m[0].length;
      return { from: s, to: e, attrs: { class: className }, delimiterInnerRange: [s + delimLen, e - delimLen] };
    },
  };
}

export const INLINE_PREVIEW_RULES: readonly InlinePreviewRule[] = [
  delimitedRule("code", /`([^`\n]+)`/g, "rounded bg-muted px-1 py-0.5 font-mono text-[0.88em] text-foreground", 1),
  {
    id: "image",
    regex: /!\[([^\]\n]*)\]\(((?:https?:\/\/|\/)[^\s)]+)\)/g,
    resolve: (m) => {
      const safeSrc = normalizeImageUrl(m[2] ?? "");
      if (!safeSrc) return null;
      const s = m.index;
      const e = s + m[0].length;
      const altRaw = m[1] ?? "";
      return {
        from: s,
        to: e,
        cursorAttrs: { class: "font-mono text-[0.9em] text-muted-foreground" },
        attrs: { class: "text-[0.85em] text-muted-foreground underline decoration-dotted" },
        delimiterInnerRange: [s + 2, s + 2 + altRaw.length],
        widget: { offset: e, imageSrc: safeSrc, alt: altRaw.trim() },
      };
    },
  },
  {
    id: "link",
    regex: /\[([^\]\n]+)\]\(((?:https?:\/\/|inkade:\/\/|\/docs\/)[^\s)]+)\)/g,
    resolve: (m) => {
      const s = m.index;
      return {
        from: s,
        to: s + m[0].length,
        attrs: resolveLinkRuleAttrs(m[2] ?? ""),
        delimiterInnerRange: [s + 1, s + 1 + (m[1] ?? "").length],
      };
    },
  },
  {
    id: "wikilink",
    regex: new RegExp(INKADE_WIKILINK_REGEX.source, "g"),
    resolve: (m) => {
      const inner = m[1] ?? "";
      if (inner.includes("\n")) return null;
      const s = m.index;
      const e = s + m[0].length;
      const parsed = parseWikilinkInner(inner);
      return {
        from: s,
        to: e,
        attrs: {
          class:
            "inline [box-decoration-break:clone] rounded-sm bg-transparent px-0.5 py-[1px] text-foreground underline decoration-primary/45 underline-offset-[3px] hover:bg-brand-subtle/40 hover:decoration-primary cursor-pointer",
          "data-wikilink": parsed?.target ?? "",
        },
        delimiterInnerRange: [s + 2, e - 2],
      };
    },
  },
  {
    id: "blockref",
    regex: new RegExp(INKADE_BLOCK_REF_REGEX.source, "g"),
    resolve: (m) => ({
      from: m.index,
      to: m.index + m[0].length,
      attrs: {
        class:
          "rounded border border-teal-500/25 bg-teal-500/10 px-1 py-[1px] font-mono text-[0.85em] text-teal-700 dark:text-teal-300 cursor-pointer",
        "data-block-ref": (m[1] ?? "").trim(),
      },
    }),
  },
  delimitedRule(
    "highlight",
    new RegExp(INKADE_HIGHLIGHT_REGEX.source, "g"),
    "rounded-sm bg-amber-500/20 px-0.5 text-foreground dark:bg-amber-400/25",
    2,
  ),
  delimitedRule(
    "inlineMath",
    /(^|[^\\$])\$([^\n$]{1,200}?)\$(?!\$)/g,
    "rounded bg-muted/65 px-1 py-0.5 font-mono text-[0.88em] text-foreground",
    1,
    true,
  ),
  delimitedRule("bold", /\*\*([^*\n]+)\*\*/g, "font-semibold text-foreground", 2),
  delimitedRule("italic", /(^|[^*])\*([^*\n]+)\*(?!\*)/g, "italic", 1, true),
  delimitedRule("strike", /~~([^~\n]+)~~/g, "line-through text-muted-foreground", 2),
  {
    id: "tag",
    regex: new RegExp(OUTLINE_INLINE_TAG_REGEX.source, "g"),
    resolve: (m) => {
      const tagName = m[2] ?? "";
      if (!tagName) return null;
      return {
        from: m.index + (m[1] ?? "").length,
        to: m.index + m[0].length,
        attrs: {
          class:
            "mx-0.5 inline-block whitespace-nowrap rounded-sm border border-border/75 bg-muted/65 px-1.5 py-[1px] text-[0.85em] font-medium text-muted-foreground hover:bg-muted hover:text-foreground no-underline cursor-pointer align-baseline transition-colors duration-[var(--duration-micro)]",
          "data-outline-tag": tagName,
        },
      };
    },
  },
];

const outsideTextDecosCache = new WeakMap<PMNode, ComputedInlineDecoSpecs>();
const insideTextDecosCache = new WeakMap<
  PMNode,
  { readonly relFrom: number; readonly relTo: number; readonly specs: ComputedInlineDecoSpecs }
>();

function overlapsRange(ranges: readonly [number, number][], start: number, end: number): boolean {
  for (let i = 0; i < ranges.length; i += 1) {
    const pair = ranges[i]!;
    if (start < pair[1] && end > pair[0]) return true;
  }
  return false;
}

export function computeRelativeInlineSpecs(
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
      specs.push({ fromOffset: from, toOffset: openEnd, attrs: { class: HIDDEN_MARKDOWN_DELIMITER_CLASS } });
    }
    if (closeStart > openEnd) {
      specs.push({ fromOffset: openEnd, toOffset: closeStart, attrs });
    }
    if (to > closeStart) {
      specs.push({ fromOffset: closeStart, toOffset: to, attrs: { class: HIDDEN_MARKDOWN_DELIMITER_CLASS } });
    }
  };

  for (const rule of INLINE_PREVIEW_RULES) {
    rule.regex.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.regex.exec(text)) !== null) {
      const resolved = rule.resolve(m);
      if (!resolved || overlapsRange(occupied, resolved.from, resolved.to)) continue;
      occupied.push([resolved.from, resolved.to]);

      const inside = cursorInside(resolved.from, resolved.to);
      if (!resolved.delimiterInnerRange) {
        specs.push({ fromOffset: resolved.from, toOffset: resolved.to, attrs: resolved.attrs });
        continue;
      }
      if (inside) {
        specs.push({
          fromOffset: resolved.from,
          toOffset: resolved.to,
          attrs: resolved.cursorAttrs ?? resolved.attrs,
        });
      } else {
        const [openEnd, closeStart] = resolved.delimiterInnerRange;
        pushHiddenDelimited(resolved.from, resolved.to, resolved.attrs, openEnd, closeStart);
        if (resolved.widget) {
          widgets.push(resolved.widget);
        }
      }
    }
  }

  return { inline: specs, widgets };
}

export function appendNoteStructureDecorations(
  noteNode: PMNode,
  noteNodePos: number,
  out: Decoration[],
): void {
  const text = noteNode.textContent;
  if (!text || !text.includes("\n")) return;
  const textStart = noteNodePos + 1;
  let offset = 0;
  for (const line of text.split("\n")) {
    if (/^[ \t]*> ?/.test(line)) {
      out.push(
        Decoration.inline(textStart + offset, textStart + offset + line.length, {
          class: "border-l-2 border-border pl-2 italic text-muted-foreground",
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

export function appendTextNodeDecorations(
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
    computed = outsideTextDecosCache.get(node) ?? computeRelativeInlineSpecs(text, null, null);
    outsideTextDecosCache.set(node, computed);
  } else {
    const relFrom = Math.max(0, selFrom - textStart);
    const relTo = Math.min(text.length, selTo - textStart);
    const cachedInside = insideTextDecosCache.get(node);
    computed =
      cachedInside && cachedInside.relFrom === relFrom && cachedInside.relTo === relTo
        ? cachedInside.specs
        : computeRelativeInlineSpecs(text, relFrom, relTo);
    insideTextDecosCache.set(node, { relFrom, relTo, specs: computed });
  }

  for (const spec of computed.inline) {
    out.push(Decoration.inline(textStart + spec.fromOffset, textStart + spec.toOffset, spec.attrs));
  }
  for (const w of computed.widgets) {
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
