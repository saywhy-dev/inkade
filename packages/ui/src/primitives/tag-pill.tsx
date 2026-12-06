"use client";

import { Book2Icon } from "@solar-icons/react/linear/book-2";
import { BookIcon } from "@solar-icons/react/linear/book";
import { BugIcon } from "@solar-icons/react/linear/bug";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CheckSquareIcon } from "@solar-icons/react/linear/check-square";
import { Code2Icon } from "@solar-icons/react/linear/code-2";
import { HashtagIcon } from "@solar-icons/react/linear/hashtag";
import { LightbulbIcon } from "@solar-icons/react/linear/lightbulb";
import { MicroscopeIcon } from "@solar-icons/react/linear/microscope";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { normalizeTagKey, stripTagPrefix } from "../lib/tag.ts";
import { cn } from "../lib/utils.ts";
import { SEMANTIC_PALETTE, type SemanticHue } from "../theme/semantic-palette.ts";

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
  BookOpen: Book2Icon,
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

export interface TagPillProps {
  readonly tag: string;
  readonly count?: number | undefined;
  readonly active?: boolean | undefined;
  readonly tone?: "neutral" | "tinted" | undefined;
  readonly onClick?: (() => void) | undefined;
  readonly size?: "sm" | "md" | undefined;
  readonly className?: string | undefined;
}

/**
 * Calm monochrome-by-default tag pill with optional Bear-style pastel tinting and semantic TagCon icon.
 */
export function TagPill({
  tag,
  count,
  active = false,
  tone = "neutral",
  onClick,
  size = "sm",
  className,
}: TagPillProps): React.ReactElement {
  const cleanLabel = stripTagPrefix(tag);
  const colorName = getTagColor(tag);
  const iconName = getTagIconName(tag);
  const token = SEMANTIC_PALETTE[colorName];
  const Icon = TAG_ICON_COMPONENTS[iconName];

  const classes = cn(
    "inline-flex max-w-full shrink-0 items-center gap-1 rounded-sm border border-transparent font-medium transition-[transform,background-color,color,border-color] duration-[var(--duration-micro)] ease-[var(--ease-out-strong)]",
    size === "sm" ? "h-4.5 px-1.5 text-[11px]" : "h-5.5 px-2 text-xs",
    tone === "tinted"
      ? cn(
          "inkade-tinted-tag",
          token.chipBg,
          token.iconText,
          active && "border-current/40! brightness-95 dark:brightness-115",
          onClick && "cursor-pointer active:scale-[0.96] hover:brightness-95 dark:hover:brightness-115",
        )
      : cn(
          active
            ? "border-border bg-foreground/8 text-foreground"
            : "bg-muted/65 text-muted-foreground",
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
      <Icon
        aria-hidden="true"
        className={cn("size-3 shrink-0", tone === "tinted" ? "opacity-85" : "opacity-65")}
      />
      <span className="min-w-0 truncate">{cleanLabel}</span>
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
