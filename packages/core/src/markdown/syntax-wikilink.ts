export interface MdastTextNode {
  type: "text";
  value: string;
}

export interface MdastLinkNode {
  type: "link";
  url: string;
  data?: { hProperties?: Record<string, unknown> } | undefined;
  children: MdastNode[];
}

export interface MdastParagraphNode {
  type: "paragraph";
  children: MdastNode[];
}

export interface MdastBlockquoteNode {
  type: "blockquote";
  data?: { hProperties?: Record<string, unknown> } | undefined;
  children: MdastNode[];
}

export interface MdastNode {
  type: string;
  value?: string;
  url?: string;
  data?: { hName?: string | undefined; hProperties?: Record<string, unknown> | undefined } | undefined;
  children?: MdastNode[];
}

export interface MdastRoot {
  type: "root";
  children: MdastNode[];
}

export interface ParsedWikilink {
  readonly raw: string;
  readonly target: string;
  readonly heading: string | null;
  readonly alias: string | null;
  readonly displayText: string;
  readonly fullTarget: string;
  readonly isAdeThread: boolean;
  readonly adeBindingId?: string | undefined;
  readonly adeKind?: string | undefined;
}

/** Canonical inline wikilink syntax shared across AST plugins, ProseMirror outliner live preview, mobile renderers, and exporters. */
export const INKADE_WIKILINK_REGEX: RegExp = /\[\[([^[\]]+?)\]\]/g;

/** Canonical outline block reference syntax `((nodeId))`. */
export const INKADE_BLOCK_REF_REGEX: RegExp = /\(\(([^()\n]+)\)\)/g;

const BLOCK_REF_UNESCAPE_RE = /\\([_*`~[\]()])/g;
const SAFE_BLOCK_REF_ID_RE = /^[A-Za-z0-9_:.-]+$/;

/**
 * Canonicalizes a raw `((...))` block reference body into a usable `nodeId`.
 *
 * Markdown serializers escape `_` inside plain text (`((blk\_abc123))`), so the raw captured
 * body must be unescaped before it can be used as a block reference id. Only ids that stay within
 * a safe character boundary (alphanumeric + `_:.-`) are accepted; anything else returns `null`
 * so callers fall back to rendering the raw text instead of a broken reference.
 */
export function parseBlockRefId(rawInner: string | null | undefined): string | null {
  const trimmed = rawInner?.trim();
  if (!trimmed) return null;
  const unescaped = trimmed.replace(BLOCK_REF_UNESCAPE_RE, "$1");
  if (unescaped.length === 0 || !SAFE_BLOCK_REF_ID_RE.test(unescaped)) return null;
  return unescaped;
}

/** Canonical `==highlighted text==` syntax shared across TipTap extensions, Remark AST, mobile renderers, and exporters. */
export const INKADE_HIGHLIGHT_REGEX: RegExp = /==(?!=)(?!\s)([^\n=]|[^\n=][^\n]*?[^\s=])==/g;

/** Canonical numeric citation pill `[1]`..`[999]` not followed by Markdown link parens. */
export const INKADE_CITATION_REGEX: RegExp = /\[(\d{1,3})\](?!\()/g;

const CSS_HEX_COLOR_TAG_RE = /^(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * Returns true for bare 3/6/8-digit CSS hex color literals (e.g. `0B0C0E`, `FFFFFF`, `fff`, `14161BFF`)
 * so `#0B0C0E` in prose is never misclassified as an inline `#tag`.
 */
export function isCssHexColorLiteral(value: string): boolean {
  return CSS_HEX_COLOR_TAG_RE.test(value);
}

export const SKIPPED_INLINE_SYNTAX_NODES = new Set([
  "code",
  "inlineCode",
  "html",
  "link",
  "linkReference",
  "definition",
  "math",
  "inlineMath",
]);

/**
 * Parses the inner text of `[[...]]` into target, optional heading anchor, and optional alias.
 * Also recognizes `[[ade:bindingId:adeKind|Title]]` inline ADE references.
 */
export function parseWikilinkInner(rawInner: string): ParsedWikilink | null {
  const inner = rawInner.trim();
  if (!inner) return null;

  const pipeIdx = inner.indexOf("|");
  const targetPart = (pipeIdx >= 0 ? inner.slice(0, pipeIdx) : inner).trim();
  const aliasRaw = pipeIdx >= 0 ? inner.slice(pipeIdx + 1).trim() : "";
  const alias = aliasRaw.length > 0 ? aliasRaw : null;

  if (targetPart.startsWith("ade:")) {
    const [, bindingId = "", adeKind = "any"] = targetPart.split(":");
    const displayText = alias ?? (bindingId || "ADE Thread");
    return {
      raw: `[[${rawInner}]]`,
      target: targetPart,
      heading: null,
      alias,
      displayText,
      fullTarget: targetPart,
      isAdeThread: true,
      adeBindingId: bindingId,
      adeKind,
    };
  }

  const hashIdx = targetPart.indexOf("#");
  const target = (hashIdx >= 0 ? targetPart.slice(0, hashIdx) : targetPart).trim();
  const headingRaw = hashIdx >= 0 ? targetPart.slice(hashIdx + 1).trim() : "";
  const heading = headingRaw.length > 0 ? headingRaw : null;

  if (!target) return null;

  const fullTarget = heading ? `${target}#${heading}` : target;
  const displayText = alias ?? (heading ? `${target} › ${heading}` : target);

  return {
    raw: `[[${rawInner}]]`,
    target,
    heading,
    alias,
    displayText,
    fullTarget,
    isAdeThread: false,
  };
}

function splitTextIntoWikilinkNodes(value: string): Array<MdastTextNode | MdastLinkNode> | null {
  if (!value.includes("[[")) return null;
  INKADE_WIKILINK_REGEX.lastIndex = 0;

  const nodes: Array<MdastTextNode | MdastLinkNode> = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let matchedAny = false;

  while ((match = INKADE_WIKILINK_REGEX.exec(value)) !== null) {
    const rawInner = match[1] ?? "";
    const parsed = parseWikilinkInner(rawInner);
    if (!parsed) continue;

    matchedAny = true;
    if (match.index > lastIndex) {
      nodes.push({ type: "text", value: value.slice(lastIndex, match.index) });
    }

    const url = parsed.isAdeThread
      ? `ade-thread:${encodeURIComponent(parsed.adeBindingId ?? "")}?kind=${encodeURIComponent(parsed.adeKind ?? "any")}&title=${encodeURIComponent(parsed.displayText)}`
      : `wikilink:${encodeURIComponent(parsed.fullTarget)}`;

    nodes.push({
      type: "link",
      url,
      data: {
        hProperties: {
          "data-wikilink": parsed.fullTarget,
          "data-wikilink-target": parsed.target,
          ...(parsed.heading ? { "data-wikilink-heading": parsed.heading } : {}),
          ...(parsed.alias ? { "data-wikilink-alias": parsed.alias } : {}),
        },
      },
      children: [{ type: "text", value: parsed.displayText }],
    });

    lastIndex = match.index + match[0].length;
  }

  if (!matchedAny) return null;

  if (lastIndex < value.length) {
    nodes.push({ type: "text", value: value.slice(lastIndex) });
  }
  return nodes;
}

function transformChildrenWithSplitter(
  children: MdastNode[],
  splitter: (value: string) => MdastNode[] | null,
): void {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!child || SKIPPED_INLINE_SYNTAX_NODES.has(child.type)) continue;

    if (child.type === "text" && typeof child.value === "string") {
      const replacement = splitter(child.value);
      if (replacement) {
        children.splice(i, 1, ...replacement);
        i += replacement.length - 1;
      }
      continue;
    }

    if (Array.isArray(child.children)) {
      transformChildrenWithSplitter(child.children, splitter);
    }
  }
}

/**
 * MIT remark AST plugin converting `[[Title]]` and `[[Title#Heading|Alias]]`
 * into interactive `wikilink:` AST nodes while ignoring fenced and inline code.
 */
export function remarkInkadeWikilinks(): (tree: MdastRoot) => void {
  return (tree: MdastRoot) => {
    if (!Array.isArray(tree.children)) return;
    transformChildrenWithSplitter(tree.children, splitTextIntoWikilinkNodes);
  };
}

function splitTextIntoHighlightNodes(value: string): MdastNode[] | null {
  if (!value.includes("==")) return null;
  INKADE_HIGHLIGHT_REGEX.lastIndex = 0;

  const nodes: MdastNode[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;
  let matchedAny = false;

  while ((match = INKADE_HIGHLIGHT_REGEX.exec(value)) !== null) {
    const innerText = match[1];
    if (!innerText) continue;
    matchedAny = true;
    if (match.index > lastIndex) {
      nodes.push({ type: "text", value: value.slice(lastIndex, match.index) });
    }
    nodes.push({
      type: "emphasis",
      data: {
        hName: "mark",
        hProperties: {
          "data-inkade-mark": "true",
          "data-color": "amber",
        },
      },
      children: [{ type: "text", value: innerText }],
    });
    lastIndex = match.index + match[0].length;
  }

  if (!matchedAny) return null;
  if (lastIndex < value.length) {
    nodes.push({ type: "text", value: value.slice(lastIndex) });
  }
  return nodes;
}

/**
 * MIT remark AST plugin converting `==highlighted text==` syntax into `<mark data-inkade-mark="true" data-color="amber">`.
 */
export function remarkInkadeHighlights(): (tree: MdastRoot) => void {
  return (tree: MdastRoot) => {
    if (!Array.isArray(tree.children)) return;
    transformChildrenWithSplitter(tree.children, splitTextIntoHighlightNodes);
  };
}
