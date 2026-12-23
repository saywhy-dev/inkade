"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { HashtagIcon, CloseIcon } from "../icons/index.ts";
import React from "react";
import { normalizeTagKey, stripTagPrefix } from "../lib/tag.ts";
import { cn } from "../lib/utils.ts";
import { isSemanticHue, SEMANTIC_HUES, SEMANTIC_PALETTE, type SemanticHue } from "../theme/semantic-palette.ts";

const TAG_HUE_POOL: readonly SemanticHue[] = SEMANTIC_HUES.filter(
  (hue) => hue !== SEMANTIC_PALETTE.slate.id,
);

const TAG_KEYWORD_COLOR_RULES: ReadonlyArray<{
  readonly keywords: readonly string[];
  readonly preferredColor: SemanticHue;
}> = [
  { keywords: ["research", "study", "analysis"], preferredColor: "emerald" },
  { keywords: ["paper", "papers", "literature"], preferredColor: "teal" },
  { keywords: ["bug", "bugs", "fix", "hotfix", "issue"], preferredColor: "rose" },
  { keywords: ["idea", "ideas", "brainstorm"], preferredColor: "amber" },
  { keywords: ["meeting", "meetings", "sync", "standup"], preferredColor: "blue" },
  { keywords: ["code", "dev", "arch", "architecture", "eng"], preferredColor: "indigo" },
  { keywords: ["book", "books", "read", "reading"], preferredColor: "orange" },
  { keywords: ["todo", "todos", "task", "tasks"], preferredColor: "teal" },
  { keywords: ["ai", "agent", "agents", "mcp", "llm"], preferredColor: "violet" },
];

export function normalizeTagName(tag: string): string {
  return normalizeTagKey(tag);
}

function hashTagString(normalized: string): number {
  let hash = 2166136261;
  for (let i = 0; i < normalized.length; i += 1) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function extractTagSegments(normalized: string): readonly string[] {
  return normalized.split(/[/\-_:.\s]+/).filter(Boolean);
}

/**
 * Deterministically maps a tag string to a low-glare pastel hue from the palette.
 */
export function getTagColor(tag: string): SemanticHue {
  const normalized = normalizeTagName(tag);
  if (!normalized) return "indigo";
  const segments = extractTagSegments(normalized);

  for (const rule of TAG_KEYWORD_COLOR_RULES) {
    for (const seg of segments) {
      if (rule.keywords.includes(seg)) {
        return rule.preferredColor;
      }
    }
  }

  const index = hashTagString(normalized) % TAG_HUE_POOL.length;
  return TAG_HUE_POOL[index] ?? "indigo";
}

function renderTagLabel(cleanLabel: string): React.ReactNode {
  if (!cleanLabel.includes("/")) {
    return cleanLabel;
  }
  const segments = cleanLabel.split("/").filter((seg) => seg.length > 0);
  if (segments.length <= 1) {
    return cleanLabel;
  }
  const lastIndex = segments.length - 1;
  return segments.map((segment, index) => {
    const isLeaf = index === lastIndex;
    return (
      <React.Fragment key={`${index}-${segment}`}>
        {index > 0 ? <span className="px-[1px] opacity-45">/</span> : null}
        <span className={isLeaf ? "font-medium" : "opacity-65"}>{segment}</span>
      </React.Fragment>
    );
  });
}

export type TagPillSize = "xs" | "sm" | "md";

const TAG_PILL_SIZE_CLASSES: Readonly<Record<TagPillSize, string>> = {
  xs: "h-[var(--inkade-pill-h-compact)] px-1.5 text-[length:var(--inkade-pill-text)]",
  sm: "h-5 px-2 text-[11px]",
  md: "h-6 px-2.5 text-xs",
};

const TAG_PILL_REMOVABLE_SIZE_CLASSES: Readonly<Record<TagPillSize, string>> = {
  xs: "h-[var(--inkade-pill-h-compact)] pl-1.5 pr-1 text-[length:var(--inkade-pill-text)]",
  sm: "h-5 pl-2 pr-1 text-[11px]",
  md: "h-6 pl-2.5 pr-1.5 text-xs",
};

export interface TagPillProps {
  readonly tag: string;
  readonly count?: number | undefined;
  readonly active?: boolean | undefined;
  readonly tone?: "neutral" | "tinted" | undefined;
  readonly color?: SemanticHue | null | undefined;
  readonly onClick?: (() => void) | undefined;
  readonly onRemove?: (() => void) | undefined;
  readonly removeLabel?: string | undefined;
  readonly disabled?: boolean | undefined;
  /** Unified micro-pill tiers: `xs` (18px dense/hover), `sm` (20px default metadata), `md` (24px hero). */
  readonly size?: TagPillSize | undefined;
  readonly className?: string | undefined;
}

/**
 * Soft-tinted semantic tag pill with optional custom workspace color, monochrome fallback,
 * hierarchical parent/child formatting, uniform fine hashtag prefix, and optional inline remove button.
 */
export function TagPill({
  tag,
  count,
  active = false,
  tone = "tinted",
  color,
  onClick,
  onRemove,
  removeLabel,
  disabled = false,
  size = "sm",
  className,
}: TagPillProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const cleanLabel = stripTagPrefix(tag);
  const colorName = isSemanticHue(color) ? color : getTagColor(tag);
  const token = SEMANTIC_PALETTE[colorName];
  const clickable = Boolean(onClick && !disabled);

  const classes = cn(
    "inline-flex max-w-full shrink-0 items-center gap-1 rounded-[var(--nest-radius,var(--pill-radius))] border font-medium tracking-[0.01em] transition-[transform,background-color,color,border-color] duration-[var(--duration-micro)] ease-[var(--ease-out-strong)]",
    onRemove ? TAG_PILL_REMOVABLE_SIZE_CLASSES[size] : TAG_PILL_SIZE_CLASSES[size],
    tone === "tinted"
      ? cn(
          token.chipBorder,
          token.chipBg,
          token.chipText,
          clickable && "cursor-pointer active:scale-[0.96]",
          active
            ? cn(
                "border-current/35! bg-[color-mix(in_srgb,var(--tag-base)_20%,var(--background))]",
                clickable && "hover:bg-[color-mix(in_srgb,var(--tag-base)_26%,var(--background))]",
              )
            : clickable && "hover:bg-[color-mix(in_srgb,var(--tag-base)_14%,var(--background))]",
        )
      : cn(
          clickable && "cursor-pointer active:scale-[0.96]",
          active
            ? cn(
                "border-border bg-foreground/8 text-foreground",
                clickable && "hover:bg-foreground/12",
              )
            : cn(
                "border-border/55 bg-muted/65 text-muted-foreground",
                clickable && "hover:bg-muted hover:text-foreground",
              ),
        ),
    clickable &&
      !onRemove &&
      "relative after:absolute after:-inset-y-1 after:inset-x-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]",
    disabled && "opacity-60",
    className,
  );

  const style =
    tone === "tinted"
      ? ({ "--tag-base": token.oklchBase } as React.CSSProperties)
      : undefined;

  const inner = (
    <>
      <span
        aria-hidden="true"
        className={cn("inline-flex shrink-0", tone === "tinted" ? "opacity-85" : "opacity-65")}
        data-slot="tag-pill-icon"
      >
        <HashtagIcon aria-hidden="true" className="size-2.5 shrink-0" />
      </span>
      <span className="min-w-0 truncate">{renderTagLabel(cleanLabel)}</span>
      {typeof count === "number" ? (
        <span className="ml-0.5 tabular-nums opacity-70">{count}</span>
      ) : null}
    </>
  );

  if (onRemove) {
    return (
      <span
        className={classes}
        data-active={active ? "true" : undefined}
        data-removable="true"
        data-slot="tag-pill"
        data-tag-color={colorName}
        data-tone={tone}
        style={style}
      >
        {onClick ? (
          <button
            aria-pressed={active}
            className="inline-flex min-w-0 cursor-pointer items-center gap-1 rounded-[inherit] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)] disabled:cursor-default"
            disabled={disabled}
            onClick={onClick}
            type="button"
          >
            {inner}
          </button>
        ) : (
          inner
        )}
        <button
          aria-label={removeLabel ?? t("composites.removeTagAria", { tag: cleanLabel })}
          className="relative inline-flex size-3.5 shrink-0 cursor-pointer items-center justify-center rounded-full opacity-70 transition-[opacity,background-color] duration-[var(--duration-micro)] after:absolute after:-inset-1 after:content-[''] hover:bg-foreground/12 hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)] disabled:cursor-default [&_svg]:size-2.5"
          data-slot="tag-pill-remove"
          disabled={disabled}
          onClick={(event) => {
            event.stopPropagation();
            onRemove();
          }}
          onMouseDown={(event) => event.preventDefault()}
          tabIndex={0}
          type="button"
        >
          <CloseIcon aria-hidden="true" />
        </button>
      </span>
    );
  }

  if (onClick) {
    return (
      <button
        aria-pressed={active}
        className={classes}
        data-active={active ? "true" : undefined}
        data-slot="tag-pill"
        data-tag-color={colorName}
        data-tone={tone}
        disabled={disabled}
        onClick={onClick}
        style={style}
        type="button"
      >
        {inner}
      </button>
    );
  }

  return (
    <span
      className={classes}
      data-active={active ? "true" : undefined}
      data-slot="tag-pill"
      data-tag-color={colorName}
      data-tone={tone}
      style={style}
    >
      {inner}
    </span>
  );
}
