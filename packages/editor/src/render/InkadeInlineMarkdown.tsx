"use client";

import {
  isSafeExportHref,
  isSafeExternalDeepLink,
  isSafeExternalUrl,
} from "@inkade/core";
import { cn, TagPill } from "@inkade/ui";
import type React from "react";
import { Fragment } from "react";
import {
  parseWikilinkInner,
  type ParsedWikilink,
} from "../markdown/syntax.ts";

export interface InkadeInlineMarkdownProps {
  readonly text: string;
  readonly hideTags?: boolean | undefined;
  readonly interactive?: boolean | undefined;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
  readonly renderCitation?: ((index: number) => React.ReactNode) | undefined;
  readonly renderWikilink?:
    | ((parsed: ParsedWikilink, defaultNode: React.ReactElement) => React.ReactNode)
    | undefined;
  readonly onOpenWikilink?:
    | ((targetSlugOrTitle: string, event?: React.MouseEvent) => void)
    | undefined;
  readonly onOpenBlockRef?:
    | ((nodeId: string, event?: React.MouseEvent) => void)
    | undefined;
  readonly onOpenAdeThread?:
    | ((bindingId: string, event?: React.MouseEvent) => void)
    | undefined;
  readonly onOpenLink?:
    | ((url: string, event?: React.MouseEvent) => void)
    | undefined;
  readonly onClickTag?: ((tag: string) => void) | undefined;
}

type InlineToken =
  | { readonly kind: "text"; readonly value: string }
  | { readonly kind: "code"; readonly value: string }
  | { readonly kind: "bold"; readonly inner: string }
  | { readonly kind: "italic"; readonly inner: string }
  | { readonly kind: "strike"; readonly inner: string }
  | { readonly kind: "highlight"; readonly inner: string }
  | { readonly kind: "link"; readonly label: string; readonly url: string; readonly safe: boolean }
  | { readonly kind: "wikilink"; readonly parsed: ParsedWikilink }
  | { readonly kind: "blockref"; readonly refId: string }
  | { readonly kind: "tag"; readonly tag: string }
  | { readonly kind: "citation"; readonly index: number };

const WORD_OR_UNDERSCORE_RE = /[\p{L}\p{N}_]/u;
const TAG_BODY_RE = /^([a-zA-Z0-9_\u4e00-\u9fa5][a-zA-Z0-9_/\-\u4e00-\u9fa5]*)/;
const TAG_BOUNDARY_BEFORE_RE = /[\s(（【「]/;
const MAX_INLINE_NESTING_DEPTH = 4;

function isWordBoundaryChar(ch: string | undefined): boolean {
  if (!ch) return true;
  return !WORD_OR_UNDERSCORE_RE.test(ch);
}

/**
 * Validates rendered `[label](url)` targets against `@inkade/core`'s entity/percent-decoding
 * allowlist (`https:`, `http:`, `mailto:`, `tel:`, `/path`, `#anchor`, `inkade://`),
 * explicitly rejecting `javascript:`, `vbscript:`, `data:image/svg+xml`, `data:text/html`, and `//`.
 */
export function isSafeInlineMarkdownHref(rawUrl: string): boolean {
  const trimmed = rawUrl.trim();
  if (!trimmed || trimmed.startsWith("//")) return false;
  if (trimmed.startsWith("wikilink:") || trimmed.startsWith("ade-thread:")) return false;
  return isSafeExportHref(trimmed) || isSafeExternalDeepLink(trimmed);
}

function findClosingInlineCode(src: string, openIdx: number): { endIdx: number; inner: string } | null {
  let tickEnd = openIdx + 1;
  while (tickEnd < src.length && src[tickEnd] === "`") {
    tickEnd += 1;
  }
  const tickLen = tickEnd - openIdx;
  let scan = tickEnd;
  while (scan < src.length) {
    if (src[scan] === "\n") return null;
    if (src[scan] === "`") {
      let runEnd = scan + 1;
      while (runEnd < src.length && src[runEnd] === "`") {
        runEnd += 1;
      }
      if (runEnd - scan === tickLen) {
        return { endIdx: runEnd, inner: src.slice(tickEnd, scan) };
      }
      scan = runEnd;
      continue;
    }
    scan += 1;
  }
  return null;
}

function findDelimitedPair(
  src: string,
  startIdx: number,
  delim: string,
  requireWordBoundaries = false,
): { endIdx: number; inner: string } | null {
  const len = delim.length;
  const openCharAfter = src[startIdx + len];
  if (!openCharAfter || /\s/.test(openCharAfter)) return null;
  if (delim.length === 1 && openCharAfter === delim) return null;
  if (requireWordBoundaries && !isWordBoundaryChar(src[startIdx - 1])) {
    return null;
  }

  let scan = startIdx + len;
  while (scan < src.length) {
    if (src[scan] === "\n") return null;
    if (src.startsWith(delim, scan)) {
      const charBeforeClose = src[scan - 1];
      const charAfterClose = src[scan + len];
      if (charBeforeClose && !/\s/.test(charBeforeClose) && scan > startIdx + len) {
        if (len === 1 && (charAfterClose === delim || src[scan - 1] === delim)) {
          scan += 1;
          continue;
        }
        if (!requireWordBoundaries || isWordBoundaryChar(charAfterClose)) {
          return {
            endIdx: scan + len,
            inner: src.slice(startIdx + len, scan),
          };
        }
      }
    }
    scan += 1;
  }
  return null;
}

function parseMarkdownLinkAt(
  src: string,
  openBracketIdx: number,
): { endIdx: number; label: string; url: string } | null {
  if (src[openBracketIdx + 1] === "[") return null;
  let scan = openBracketIdx + 1;
  let bracketDepth = 1;
  let closeBracket = -1;
  while (scan < src.length) {
    const ch = src[scan];
    if (ch === "\n") return null;
    if (ch === "\\" && scan + 1 < src.length) {
      scan += 2;
      continue;
    }
    if (ch === "[") bracketDepth += 1;
    else if (ch === "]") {
      bracketDepth -= 1;
      if (bracketDepth === 0) {
        closeBracket = scan;
        break;
      }
    }
    scan += 1;
  }
  if (closeBracket < 0 || src[closeBracket + 1] !== "(") return null;

  let urlScan = closeBracket + 2;
  let parenDepth = 1;
  while (urlScan < src.length) {
    const ch = src[urlScan];
    if (ch === "\n" || /\s/.test(ch ?? "")) {
      if (ch === " " && parenDepth > 0) return null;
      if (ch === "\n") return null;
    }
    if (ch === "(") parenDepth += 1;
    else if (ch === ")") {
      parenDepth -= 1;
      if (parenDepth === 0) {
        const label = src.slice(openBracketIdx + 1, closeBracket);
        const url = src.slice(closeBracket + 2, urlScan).trim();
        if (!url) return null;
        return { endIdx: urlScan + 1, label, url };
      }
    }
    urlScan += 1;
  }
  return null;
}

/**
 * Single-pass O(N) lexical inline tokenizer with zero catastrophic backtracking regexes.
 * Never treats word-internal underscores (`snake_case_identifier`) as emphasis delimiters.
 */
export function tokenizeInlineMarkdown(
  src: string,
  options: { readonly allowCitations?: boolean | undefined } = {},
): InlineToken[] {
  const tokens: InlineToken[] = [];
  const allowCitations = Boolean(options.allowCitations);
  let i = 0;
  let plainBuf = "";

  const flushPlain = () => {
    if (plainBuf.length > 0) {
      tokens.push({ kind: "text", value: plainBuf });
      plainBuf = "";
    }
  };

  while (i < src.length) {
    const ch = src[i]!;

    // Escaped punctuation literal
    if (ch === "\\" && i + 1 < src.length && /[\\`*_[\]()~=#$]/.test(src[i + 1]!)) {
      plainBuf += src[i + 1]!;
      i += 2;
      continue;
    }

    if (ch === "`") {
      const code = findClosingInlineCode(src, i);
      if (code) {
        flushPlain();
        tokens.push({ kind: "code", value: code.inner });
        i = code.endIdx;
        continue;
      }
    }

    if (ch === "[") {
      // Wikilink `[[...]]`
      if (src[i + 1] === "[") {
        const closeWiki = src.indexOf("]]", i + 2);
        const lineBreak = src.indexOf("\n", i + 2);
        if (closeWiki > i + 2 && (lineBreak === -1 || closeWiki < lineBreak)) {
          const rawInner = src.slice(i + 2, closeWiki);
          if (!rawInner.includes("[")) {
            const parsed = parseWikilinkInner(rawInner);
            if (parsed) {
              flushPlain();
              tokens.push({ kind: "wikilink", parsed });
              i = closeWiki + 2;
              continue;
            }
          }
        }
      }

      // Markdown link `[label](url)`
      const mdLink = parseMarkdownLinkAt(src, i);
      if (mdLink) {
        flushPlain();
        tokens.push({
          kind: "link",
          label: mdLink.label,
          url: mdLink.url,
          safe: isSafeInlineMarkdownHref(mdLink.url),
        });
        i = mdLink.endIdx;
        continue;
      }

      // Citation `[1]`
      if (allowCitations) {
        const citeMatch = /^\[(\d{1,3})\](?![(:])/.exec(src.slice(i));
        if (citeMatch?.[1]) {
          const num = Number.parseInt(citeMatch[1], 10);
          if (num > 0) {
            flushPlain();
            tokens.push({ kind: "citation", index: num });
            i += citeMatch[0].length;
            continue;
          }
        }
      }
    }

    // Block ref `((nodeId))`
    if (ch === "(" && src[i + 1] === "(") {
      const closeRef = src.indexOf("))", i + 2);
      const lineBreak = src.indexOf("\n", i + 2);
      if (closeRef > i + 2 && (lineBreak === -1 || closeRef < lineBreak)) {
        const innerRef = src.slice(i + 2, closeRef).trim();
        if (innerRef.length > 0 && !innerRef.includes("(")) {
          flushPlain();
          tokens.push({ kind: "blockref", refId: innerRef });
          i = closeRef + 2;
          continue;
        }
      }
    }

    // Highlight `==...==`
    if (ch === "=" && src[i + 1] === "=" && src[i + 2] !== "=") {
      const hl = findDelimitedPair(src, i, "==", false);
      if (hl) {
        flushPlain();
        tokens.push({ kind: "highlight", inner: hl.inner });
        i = hl.endIdx;
        continue;
      }
    }

    // Bold `**...**` or Italic `*...*`
    if (ch === "*") {
      if (src[i + 1] === "*") {
        const bold = findDelimitedPair(src, i, "**", false);
        if (bold) {
          flushPlain();
          tokens.push({ kind: "bold", inner: bold.inner });
          i = bold.endIdx;
          continue;
        }
      } else {
        const italic = findDelimitedPair(src, i, "*", false);
        if (italic) {
          flushPlain();
          tokens.push({ kind: "italic", inner: italic.inner });
          i = italic.endIdx;
          continue;
        }
      }
    }

    // Underscore bold `__...__` / italic `_..._` strictly guarded against snake_case
    if (ch === "_") {
      if (src[i + 1] === "_") {
        const bold = findDelimitedPair(src, i, "__", true);
        if (bold) {
          flushPlain();
          tokens.push({ kind: "bold", inner: bold.inner });
          i = bold.endIdx;
          continue;
        }
      } else {
        const italic = findDelimitedPair(src, i, "_", true);
        if (italic) {
          flushPlain();
          tokens.push({ kind: "italic", inner: italic.inner });
          i = italic.endIdx;
          continue;
        }
      }
    }

    // Strikethrough `~~...~~`
    if (ch === "~" && src[i + 1] === "~") {
      const strike = findDelimitedPair(src, i, "~~", false);
      if (strike) {
        flushPlain();
        tokens.push({ kind: "strike", inner: strike.inner });
        i = strike.endIdx;
        continue;
      }
    }

    // Inline `#tag`
    if (ch === "#") {
      const prevChar = i > 0 ? src[i - 1] : undefined;
      if (prevChar === undefined || TAG_BOUNDARY_BEFORE_RE.test(prevChar)) {
        const tagMatch = TAG_BODY_RE.exec(src.slice(i + 1));
        if (tagMatch?.[1]) {
          flushPlain();
          tokens.push({ kind: "tag", tag: tagMatch[1] });
          i += 1 + tagMatch[1].length;
          continue;
        }
      }
    }

    plainBuf += ch;
    i += 1;
  }

  flushPlain();
  return tokens;
}

function renderTokenList(
  src: string,
  depth: number,
  props: InkadeInlineMarkdownProps,
): React.ReactNode {
  if (depth >= MAX_INLINE_NESTING_DEPTH) {
    return src;
  }
  const interactive = props.interactive !== false;
  const tokens = tokenizeInlineMarkdown(src, {
    allowCitations: Boolean(props.renderCitation),
  });

  return tokens.map((token, idx) => {
    switch (token.kind) {
      case "text":
        return <Fragment key={idx}>{token.value}</Fragment>;

      case "code":
        return (
          <code
            className="break-all rounded bg-muted/85 px-1 py-0.5 font-mono text-[0.88em] text-foreground"
            key={idx}
          >
            {token.value}
          </code>
        );

      case "bold":
        return (
          <strong className="font-semibold text-foreground" key={idx}>
            {renderTokenList(token.inner, depth + 1, props)}
          </strong>
        );

      case "italic":
        return (
          <em className="italic" key={idx}>
            {renderTokenList(token.inner, depth + 1, props)}
          </em>
        );

      case "strike":
        return (
          <del className="line-through opacity-75" key={idx}>
            {renderTokenList(token.inner, depth + 1, props)}
          </del>
        );

      case "highlight":
        return (
          <mark
            className="rounded-sm bg-amber-500/20 px-0.5 text-foreground dark:bg-amber-400/25"
            data-color="amber"
            data-inkade-mark="true"
            key={idx}
          >
            {renderTokenList(token.inner, depth + 1, props)}
          </mark>
        );

      case "link": {
        const renderedLabel = renderTokenList(token.label, depth + 1, props);
        if (!token.safe) {
          return <Fragment key={idx}>{renderedLabel}</Fragment>;
        }
        const isExternal = isSafeExternalUrl(token.url);
        const isInternal = token.url.startsWith("/") || token.url.startsWith("inkade://");
        if (!interactive) {
          return (
            <span
              className="text-primary underline decoration-primary/45 underline-offset-2"
              key={idx}
            >
              {renderedLabel}
            </span>
          );
        }
        return (
          <a
            className="text-primary underline decoration-primary/45 underline-offset-2 transition-colors hover:decoration-primary"
            href={token.url}
            key={idx}
            onClick={(e) => {
              if (props.onOpenLink) {
                if (isInternal) {
                  e.preventDefault();
                }
                e.stopPropagation();
                props.onOpenLink(token.url, e);
              } else {
                e.stopPropagation();
              }
            }}
            rel={isExternal ? "noopener noreferrer" : undefined}
            target={isExternal ? "_blank" : undefined}
          >
            {renderedLabel}
          </a>
        );
      }

      case "wikilink": {
        const { parsed } = token;
        const defaultNode = interactive ? (
          <button
            className="inline cursor-pointer [box-decoration-break:clone] rounded-sm bg-brand-subtle/75 px-1 py-[1px] font-medium text-brand-subtle-foreground underline decoration-primary/40 underline-offset-2 transition-colors hover:bg-brand-subtle"
            data-wikilink={parsed.fullTarget}
            key={idx}
            onClick={(e) => {
              e.stopPropagation();
              if (parsed.isAdeThread && parsed.adeBindingId && props.onOpenAdeThread) {
                e.preventDefault();
                props.onOpenAdeThread(parsed.adeBindingId, e);
                return;
              }
              if (props.onOpenWikilink) {
                e.preventDefault();
                props.onOpenWikilink(parsed.fullTarget, e);
              }
            }}
            type="button"
          >
            {parsed.displayText}
          </button>
        ) : (
          <span
            className="inline [box-decoration-break:clone] rounded-sm bg-brand-subtle/75 px-1 py-[1px] font-medium text-brand-subtle-foreground underline decoration-primary/40 underline-offset-2"
            data-wikilink={parsed.fullTarget}
            key={idx}
          >
            {parsed.displayText}
          </span>
        );
        return props.renderWikilink ? (
          <Fragment key={idx}>{props.renderWikilink(parsed, defaultNode)}</Fragment>
        ) : (
          defaultNode
        );
      }

      case "blockref":
        if (!interactive) {
          return (
            <span
              className="inline rounded border border-teal-500/25 bg-teal-500/10 px-1 py-[1px] font-mono text-[0.85em] text-teal-700 dark:text-teal-300"
              data-block-ref={token.refId}
              key={idx}
            >
              (({token.refId}))
            </span>
          );
        }
        return (
          <button
            className="inline cursor-pointer rounded border border-teal-500/25 bg-teal-500/10 px-1 py-[1px] font-mono text-[0.85em] text-teal-700 transition-colors hover:bg-teal-500/15 dark:text-teal-300"
            data-block-ref={token.refId}
            key={idx}
            onClick={(e) => {
              if (props.onOpenBlockRef) {
                e.preventDefault();
                e.stopPropagation();
                props.onOpenBlockRef(token.refId, e);
              }
            }}
            type="button"
          >
            (({token.refId}))
          </button>
        );

      case "tag":
        if (props.hideTags) return null;
        return (
          <TagPill
            className="mx-0.5 align-baseline"
            key={idx}
            onClick={interactive && props.onClickTag ? () => props.onClickTag?.(token.tag) : undefined}
            size="sm"
            tag={token.tag}
          />
        );

      case "citation":
        return props.renderCitation ? (
          <Fragment key={idx}>{props.renderCitation(token.index)}</Fragment>
        ) : (
          <Fragment key={idx}>[{token.index}]</Fragment>
        );
    }
  });
}

/**
 * Lightweight inline Markdown renderer for single/clamped UI text lines (tasks, Kanban cards,
 * Daily focus lists, hover previews, backlinks, and cards). Never injects raw HTML and never
 * corrupts `snake_case` identifiers.
 */
export function InkadeInlineMarkdown(props: InkadeInlineMarkdownProps): React.ReactElement {
  return (
    <span
      className={cn("min-w-0 [overflow-wrap:anywhere]", props.className)}
      data-slot="inkade-inline-markdown"
    >
      {renderTokenList(props.text, 0, props)}
    </span>
  );
}
