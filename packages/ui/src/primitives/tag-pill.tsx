"use client";

import {
  BookIcon,
  BookOpenIcon,
  BugIcon,
  CalendarIcon,
  CheckSquareIcon,
  Code2Icon,
  HashtagIcon,
  LightbulbIcon,
  MicroscopeIcon,
  SparklesIcon,
} from "../icons/index.ts";
import React from "react";
import { normalizeTagKey, stripTagPrefix } from "../lib/tag.ts";
import { cn } from "../lib/utils.ts";
import { isSemanticHue, SEMANTIC_PALETTE, type SemanticHue } from "../theme/semantic-palette.ts";

const TAG_HUE_POOL: readonly SemanticHue[] = [
  "indigo",
  "blue",
  "teal",
  "emerald",
  "amber",
  "orange",
  "rose",
  "pink",
  "violet",
];

export type TagConName =
  | "BookOpen"
  | "Microscope"
  | "Bug"
  | "Lightbulb"
  | "Calendar"
  | "Code2"
  | "Book"
  | "CheckSquare"
  | "Sparkles"
  | "Hash";

type IconComponentType = React.ComponentType<{
  readonly className?: string | undefined;
  readonly "aria-hidden"?: boolean | "true" | "false" | undefined;
}>;

const TAG_ICON_COMPONENTS: Readonly<Record<TagConName, IconComponentType>> = {
  BookOpen: BookOpenIcon,
  Microscope: MicroscopeIcon,
  Bug: BugIcon,
  Lightbulb: LightbulbIcon,
  Calendar: CalendarIcon,
  Code2: Code2Icon,
  Book: BookIcon,
  CheckSquare: CheckSquareIcon,
  Sparkles: SparklesIcon,
  Hash: HashtagIcon,
};

const TAGCON_RULES: ReadonlyArray<{
  readonly keywords: readonly string[];
  readonly icon: TagConName;
  readonly preferredColor: SemanticHue;
}> = [
  { keywords: ["research", "study", "analysis"], icon: "Microscope", preferredColor: "emerald" },
  { keywords: ["paper", "papers", "literature"], icon: "BookOpen", preferredColor: "teal" },
  { keywords: ["bug", "bugs", "fix", "hotfix", "issue"], icon: "Bug", preferredColor: "rose" },
  { keywords: ["idea", "ideas", "brainstorm"], icon: "Lightbulb", preferredColor: "amber" },
  { keywords: ["meeting", "meetings", "sync", "standup"], icon: "Calendar", preferredColor: "blue" },
  { keywords: ["code", "dev", "arch", "architecture", "eng"], icon: "Code2", preferredColor: "indigo" },
  { keywords: ["book", "books", "read", "reading"], icon: "Book", preferredColor: "orange" },
  { keywords: ["todo", "todos", "task", "tasks"], icon: "CheckSquare", preferredColor: "teal" },
  { keywords: ["ai", "agent", "agents", "mcp", "llm"], icon: "Sparkles", preferredColor: "violet" },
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
 * Resolves the Bear-style semantic mini TagCon icon name for a given tag string.
 */
export function getTagIconName(tag: string): TagConName {
  const normalized = normalizeTagName(tag);
  if (!normalized) return "Hash";
  const segments = extractTagSegments(normalized);

  for (const rule of TAGCON_RULES) {
    for (const seg of segments) {
      if (rule.keywords.includes(seg)) {
        return rule.icon;
      }
    }
    for (const kw of rule.keywords) {
      if (normalized.startsWith(kw)) {
        return rule.icon;
      }
    }
  }
  return "Hash";
}

/**
 * Deterministically maps a tag string to a low-glare pastel hue from the palette.
 */
export function getTagColor(tag: string): SemanticHue {
  const normalized = normalizeTagName(tag);
  if (!normalized) return "indigo";
  const segments = extractTagSegments(normalized);

  for (const rule of TAGCON_RULES) {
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

export interface TagPillProps {
  readonly tag: string;
  readonly count?: number | undefined;
  readonly active?: boolean | undefined;
  readonly tone?: "neutral" | "tinted" | undefined;
  readonly color?: SemanticHue | null | undefined;
  readonly onClick?: (() => void) | undefined;
  readonly size?: "sm" | "md" | undefined;
  readonly className?: string | undefined;
}

/**
 * Soft-tinted semantic tag pill with optional custom workspace color, monochrome fallback,
 * hierarchical parent/child formatting, and Bear-style semantic TagCon icon.
 */
export function TagPill({
  tag,
  count,
  active = false,
  tone = "tinted",
  color,
  onClick,
  size = "sm",
  className,
}: TagPillProps): React.ReactElement {
  const cleanLabel = stripTagPrefix(tag);
  const colorName = isSemanticHue(color) ? color : getTagColor(tag);
  const iconName = getTagIconName(tag);
  const token = SEMANTIC_PALETTE[colorName];
  const Icon = TAG_ICON_COMPONENTS[iconName];

  const classes = cn(
    "inline-flex max-w-full shrink-0 items-center gap-1 rounded-full border font-medium transition-[transform,background-color,color,border-color] duration-[var(--duration-micro)] ease-[var(--ease-out-strong)]",
    size === "sm" ? "h-5 px-2 text-[11px]" : "h-6 px-2.5 text-xs",
    tone === "tinted"
      ? cn(
          "inkade-tinted-tag",
          token.chipBg,
          token.chipBorder,
          token.chipText,
          active && "border-current/40! brightness-95 dark:brightness-115",
          onClick && "cursor-pointer active:scale-[0.96] hover:brightness-95 dark:hover:brightness-115",
        )
      : cn(
          active
            ? "border-border bg-foreground/8 text-foreground"
            : "border-transparent bg-muted/65 text-muted-foreground",
          onClick && "cursor-pointer active:scale-[0.96] hover:bg-muted hover:text-foreground",
        ),
    onClick &&
      "relative after:absolute after:-inset-y-1 after:inset-x-0 after:content-[''] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]",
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
        <Icon aria-hidden="true" className="size-3 shrink-0" />
      </span>
      <span className="min-w-0 truncate">{renderTagLabel(cleanLabel)}</span>
      {typeof count === "number" ? (
        <span className="ml-0.5 tabular-nums opacity-70">{count}</span>
      ) : null}
    </>
  );

  if (onClick) {
    return (
      <button
        aria-pressed={active}
        className={classes}
        data-active={active ? "true" : undefined}
        data-slot="tag-pill"
        data-tag-color={colorName}
        data-tag-icon={iconName}
        data-tone={tone}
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
      data-tag-icon={iconName}
      data-tone={tone}
      style={style}
    >
      {inner}
    </span>
  );
}
