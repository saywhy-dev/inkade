"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { useEffect, useMemo, useRef, useState } from "react";
import type React from "react";
import { Badge } from "../control-ui/adapters/inkade-badge.tsx";
import { Button } from "../control-ui/adapters/inkade-button.tsx";
import { Input } from "../control-ui/adapters/inkade-input.tsx";
import { normalizeTagKey, stripTagPrefix } from "../lib/tag.ts";
import { cn } from "../lib/utils.ts";

export interface TagSuggestionItem {
  readonly tag: string;
  readonly count?: number | undefined;
}

export interface TagChipsInputProps {
  readonly id?: string | undefined;
  readonly tags: readonly string[];
  readonly onChange: (next: string[]) => void;
  readonly suggestions?: readonly TagSuggestionItem[] | undefined;
  readonly placeholder?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  /** Injects a business chip (e.g. Inkade TagPill) while the shell stays core-free. */
  readonly renderTag?: (tag: string, onRemove: () => void) => React.ReactNode;
}

export function TagChipsInput({
  id,
  tags,
  onChange,
  suggestions = [],
  placeholder,
  disabled = false,
  className,
  renderTag,
}: TagChipsInputProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);
  const blurTimerRef = useRef<number | null>(null);

  const normalizedTagSet = useMemo(
    () => new Set(tags.map((item) => normalizeTagKey(item))),
    [tags],
  );

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) {
        window.clearTimeout(blurTimerRef.current);
      }
    };
  }, []);

  const commitDraftTokens = (raw: string) => {
    const parts = raw
      .split(/[,，\n]/)
      .map(stripTagPrefix)
      .filter(Boolean);
    if (parts.length === 0) {
      setDraft("");
      return;
    }
    const seen = new Set(normalizedTagSet);
    const additions: string[] = [];
    for (const part of parts) {
      const key = normalizeTagKey(part);
      if (!seen.has(key)) {
        seen.add(key);
        additions.push(part);
      }
    }
    if (additions.length > 0) {
      onChange([...tags, ...additions]);
    }
    setDraft("");
  };

  const addSingleTag = (tag: string) => {
    const clean = stripTagPrefix(tag);
    if (!clean) return;
    if (normalizedTagSet.has(normalizeTagKey(clean))) return;
    onChange([...tags, clean]);
    setDraft("");
  };

  const removeTag = (target: string) => {
    onChange(tags.filter((item) => item !== target));
  };

  const visibleSuggestions = useMemo(() => {
    const q = normalizeTagKey(draft);
    return suggestions
      .filter((item) => !normalizedTagSet.has(normalizeTagKey(item.tag)))
      .filter((item) => !q || normalizeTagKey(item.tag).includes(q))
      .slice(0, 6);
  }, [normalizedTagSet, suggestions, draft]);

  const defaultRenderTag = (tag: string, onRemove: () => void): React.ReactNode => (
    <span
      className="inline-flex max-w-full items-center gap-0.5 rounded-md border border-border/75 bg-muted/60 pr-1"
      key={tag}
    >
      <Badge className="border-0 bg-transparent" size="sm" variant="secondary">
        {tag}
      </Badge>
      <button
        aria-label={t("composites.removeTagAria", { tag })}
        className="relative inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground transition-colors after:absolute after:-inset-0.5 after:content-[''] hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]"
        disabled={disabled}
        onClick={onRemove}
        type="button"
      >
        <CloseIcon className="size-2.5" />
      </button>
    </span>
  );

  return (
    <div className={cn("flex w-full flex-col gap-1.5", className)}>
      {tags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {tags.map((tag) =>
            renderTag ? (
              <span key={tag}>{renderTag(tag, () => removeTag(tag))}</span>
            ) : (
              defaultRenderTag(tag, () => removeTag(tag))
            ),
          )}
        </div>
      ) : null}

      <Input
        disabled={disabled}
        id={id}
        onBlur={() => {
          if (draft.trim()) {
            commitDraftTokens(draft);
          }
          if (blurTimerRef.current !== null) {
            window.clearTimeout(blurTimerRef.current);
          }
          // Delay collapsing inline suggestions so mousedown -> mouseup on buttons below never shifts mid-click
          blurTimerRef.current = window.setTimeout(() => {
            blurTimerRef.current = null;
            setFocused(false);
          }, 180);
        }}
        onChange={(e) => {
          const val = e.target.value;
          if (/[,，\n]/.test(val)) {
            commitDraftTokens(val);
          } else {
            setDraft(val);
          }
        }}
        onFocus={() => {
          if (blurTimerRef.current !== null) {
            window.clearTimeout(blurTimerRef.current);
            blurTimerRef.current = null;
          }
          setFocused(true);
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            e.preventDefault();
            if (draft.trim()) {
              commitDraftTokens(draft);
            }
            return;
          }
          if (e.key === "Backspace" && !draft && tags.length > 0) {
            removeTag(tags[tags.length - 1]!);
          }
        }}
        placeholder={placeholder}
        size="sm"
        type="text"
        value={draft}
      />

      {(focused || draft.trim().length > 0) && visibleSuggestions.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1">
          {visibleSuggestions.map((item) => (
            <Button
              className="h-5 px-1.5 text-[11px]"
              key={item.tag}
              onClick={() => addSingleTag(item.tag)}
              onMouseDown={(e) => e.preventDefault()}
              size="xs"
              variant="outline"
            >
              <span>{`#${item.tag}`}</span>
            </Button>
          ))}
        </div>
      ) : null}
    </div>
  );
}
