"use client";

import { isSafeExternalUrl } from "@inkade/core";
import { cn, TagPill } from "@inkade/ui";
import type React from "react";
import { Fragment } from "react";
import type { ParsedWikilink } from "../markdown/syntax.ts";
import {
  isSafeInlineMarkdownHref,
  tokenizeInlineMarkdown,
} from "./inline-tokenizer.ts";

export { isSafeInlineMarkdownHref, tokenizeInlineMarkdown };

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

const MAX_INLINE_NESTING_DEPTH = 4;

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
                if (isInternal) e.preventDefault();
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
