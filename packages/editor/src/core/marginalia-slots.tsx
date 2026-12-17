"use client";

import { cn, isImeReactKeyEvent, Textarea } from "@inkade/ui";
import type React from "react";
import Markdown from "react-markdown";
import {
  createInkadeLightRemarkPlugins,
  createInkadeMarkdownUrlTransform,
} from "../markdown/syntax.ts";

export interface MarginaliaRichTextSlotProps {
  readonly markdown: string;
  readonly compact?: boolean | undefined;
  readonly className?: string | undefined;
}

export interface MarginaliaComposerSlotProps {
  readonly value: string;
  readonly onChange: (next: string) => void;
  readonly onSubmit?: (() => void) | undefined;
  readonly onCancel?: (() => void) | undefined;
  readonly placeholder?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly autoFocus?: boolean | undefined;
  readonly minRows?: number | undefined;
  readonly preset?: "inline" | "composer" | "compact" | undefined;
  readonly variant?: "bordered" | "borderless" | undefined;
}

export interface MarginaliaRenderSlots {
  RichText?: React.ComponentType<MarginaliaRichTextSlotProps>;
  MarkdownComposer?: React.ComponentType<MarginaliaComposerSlotProps>;
}

const COMPACT_REMARK_PLUGINS = createInkadeLightRemarkPlugins({ includeInkadeSyntax: true });
const COMPACT_URL_TRANSFORM = createInkadeMarkdownUrlTransform({ allowInkadeSchemes: true });

function CoreCompactMarkdown({
  markdown,
  compact = true,
  className,
}: MarginaliaRichTextSlotProps): React.ReactElement {
  return (
    <div
      className={cn(
        "min-w-0 max-w-full [overflow-wrap:anywhere] text-xs leading-relaxed [&>*:first-child]:mt-0 [&>*:last-child]:mb-0 [&_p]:my-1 [&_code]:rounded [&_code]:bg-muted [&_code]:px-1 [&_code]:font-mono [&_code]:text-[0.88em] [&_a]:break-all [&_a]:text-primary [&_a]:underline",
        compact && "text-[11px] leading-snug",
        className,
      )}
    >
      <Markdown remarkPlugins={COMPACT_REMARK_PLUGINS} urlTransform={COMPACT_URL_TRANSFORM}>
        {markdown}
      </Markdown>
    </div>
  );
}

function FallbackMarginaliaComposer({
  value,
  onChange,
  onSubmit,
  onCancel,
  placeholder,
  ariaLabel,
  autoFocus,
  minRows = 2,
  variant = "bordered",
}: MarginaliaComposerSlotProps): React.ReactElement {
  return (
    <Textarea
      aria-label={ariaLabel ?? placeholder}
      autoFocus={autoFocus}
      className={cn(
        "min-w-0 text-xs",
        variant === "borderless" && "border-0 bg-transparent px-0 py-0.5 shadow-none focus-visible:ring-0",
      )}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => {
        if (isImeReactKeyEvent(e)) return;
        if (e.key === "Escape" && onCancel) {
          e.preventDefault();
          onCancel();
        } else if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && onSubmit) {
          e.preventDefault();
          onSubmit();
        }
      }}
      placeholder={placeholder}
      rows={minRows}
      value={value}
    />
  );
}

const slotRegistry: {
  RichText: React.ComponentType<MarginaliaRichTextSlotProps>;
  MarkdownComposer: React.ComponentType<MarginaliaComposerSlotProps>;
} = {
  RichText: CoreCompactMarkdown,
  MarkdownComposer: FallbackMarginaliaComposer,
};

/**
 * Registers enhanced upper-layer Markdown renderer / composer widgets without creating a cycle
 * back from `@inkade/editor/core` into `render/` or `composer/`.
 */
export function registerMarginaliaSlots(slots: MarginaliaRenderSlots): void {
  if (slots.RichText) {
    slotRegistry.RichText = slots.RichText;
  }
  if (slots.MarkdownComposer) {
    slotRegistry.MarkdownComposer = slots.MarkdownComposer;
  }
}

export function getMarginaliaSlots(): Readonly<typeof slotRegistry> {
  return slotRegistry;
}
