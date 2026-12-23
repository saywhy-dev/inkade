"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import {
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Input } from "../control-ui/adapters/inkade-input.tsx";
import { InkadePortal, isInsideInkadeOverlay } from "../lib/overlay.ts";
import { normalizeTagKey, stripTagPrefix } from "../lib/tag.ts";
import { cn } from "../lib/utils.ts";
import { TagPill } from "../primitives/tag-pill.tsx";
import { SelectPopoverList } from "./SelectPopoverList.tsx";

export interface TagSuggestionItem {
  readonly tag: string;
  readonly count?: number | undefined;
}

export interface TagChipsInputHandle {
  /** Commits any uncommitted inline draft text synchronously and returns the resulting tags list. */
  readonly flushPending: () => string[];
  readonly focus: () => void;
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
  readonly ref?: React.Ref<TagChipsInputHandle> | undefined;
}

function isImeKeyEvent(e: React.KeyboardEvent<HTMLInputElement>): boolean {
  return e.nativeEvent.isComposing || e.keyCode === 229;
}

const TAG_SPLIT_DELIMITER_RE = /[,，\n\s]+/;
const HAS_TAG_SPLIT_DELIMITER_RE = /[,，\n\s]/;

function splitTagInputTokens(raw: string): string[] {
  return raw
    .split(TAG_SPLIT_DELIMITER_RE)
    .map(stripTagPrefix)
    .filter(Boolean);
}

const SUGGESTION_MAX_HEIGHT_PX = 168;
const VIEWPORT_EDGE_MARGIN_PX = 8;

interface TagSuggestionsAnchorRect {
  readonly top?: number | undefined;
  readonly bottom?: number | undefined;
  readonly left: number;
  readonly width: number;
}

function computeTagSuggestionsAnchorRect(rect: DOMRect): TagSuggestionsAnchorRect {
  const viewportW = typeof window !== "undefined" ? window.innerWidth : 0;
  const viewportH = typeof window !== "undefined" ? window.innerHeight : 0;
  const rawWidth = Math.max(rect.width, 180);
  const clampedWidth =
    viewportW > VIEWPORT_EDGE_MARGIN_PX * 2
      ? Math.min(rawWidth, viewportW - VIEWPORT_EDGE_MARGIN_PX * 2)
      : rawWidth;
  const clampedLeft =
    viewportW > 0
      ? Math.max(
          VIEWPORT_EDGE_MARGIN_PX,
          Math.min(rect.left, viewportW - clampedWidth - VIEWPORT_EDGE_MARGIN_PX),
        )
      : rect.left;
  const spaceBelow =
    viewportH > 0 ? viewportH - rect.bottom - VIEWPORT_EDGE_MARGIN_PX : SUGGESTION_MAX_HEIGHT_PX;
  const spaceAbove = rect.top - VIEWPORT_EDGE_MARGIN_PX;
  const placeAbove =
    viewportH > 0 && spaceBelow < SUGGESTION_MAX_HEIGHT_PX && spaceAbove > spaceBelow;
  if (placeAbove) {
    return {
      bottom: Math.max(VIEWPORT_EDGE_MARGIN_PX, viewportH - rect.top + 4),
      left: clampedLeft,
      width: clampedWidth,
    };
  }
  return {
    top: rect.bottom + 4,
    left: clampedLeft,
    width: clampedWidth,
  };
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
  ref,
}: TagChipsInputProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const generatedId = useId();
  const listboxId = `${id ?? generatedId}-suggestions`;
  const [draft, setDraft] = useState("");
  const [focused, setFocused] = useState(false);
  const [suggestionsDismissed, setSuggestionsDismissed] = useState(false);
  const [activeIndex, setActiveIndex] = useState(-1);
  const [duplicateKey, setDuplicateKey] = useState<string | null>(null);
  const [anchorRect, setAnchorRect] = useState<TagSuggestionsAnchorRect | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const blurTimerRef = useRef<number | null>(null);
  const dupTimerRef = useRef<number | null>(null);
  const composingRef = useRef(false);
  const latestTagsRef = useRef<readonly string[]>(tags);
  const latestDraftRef = useRef<string>(draft);

  useLayoutEffect(() => {
    latestTagsRef.current = tags;
    latestDraftRef.current = draft;
  }, [tags, draft]);

  const normalizedTagSet = useMemo(
    () => new Set(tags.map((item) => normalizeTagKey(item))),
    [tags],
  );

  useEffect(() => {
    return () => {
      if (blurTimerRef.current !== null) window.clearTimeout(blurTimerRef.current);
      if (dupTimerRef.current !== null) window.clearTimeout(dupTimerRef.current);
    };
  }, []);

  const pulseDuplicate = useCallback((key: string) => {
    setDuplicateKey(key);
    if (dupTimerRef.current !== null) window.clearTimeout(dupTimerRef.current);
    dupTimerRef.current = window.setTimeout(() => {
      dupTimerRef.current = null;
      setDuplicateKey(null);
    }, 650);
  }, []);

  const commitDraftTokens = useCallback(
    (raw: string): string[] => {
      const currentTags = latestTagsRef.current;
      const parts = splitTagInputTokens(raw);
      if (parts.length === 0) {
        setDraft("");
        latestDraftRef.current = "";
        return [...currentTags];
      }
      const seen = new Set(currentTags.map((item) => normalizeTagKey(item)));
      const additions: string[] = [];
      let lastDupKey: string | null = null;
      for (const part of parts) {
        const key = normalizeTagKey(part);
        if (!seen.has(key)) {
          seen.add(key);
          additions.push(part);
        } else {
          lastDupKey = key;
        }
      }
      const nextTags = additions.length > 0 ? [...currentTags, ...additions] : [...currentTags];
      if (additions.length > 0) {
        latestTagsRef.current = nextTags;
        onChange(nextTags);
      } else if (lastDupKey) {
        pulseDuplicate(lastDupKey);
      }
      setDraft("");
      latestDraftRef.current = "";
      setActiveIndex(-1);
      return nextTags;
    },
    [onChange, pulseDuplicate],
  );

  const addSingleTag = useCallback(
    (tag: string) => {
      const clean = stripTagPrefix(tag);
      if (!clean) return;
      const key = normalizeTagKey(clean);
      const currentTags = latestTagsRef.current;
      if (currentTags.some((item) => normalizeTagKey(item) === key)) {
        pulseDuplicate(key);
        setDraft("");
        latestDraftRef.current = "";
        setActiveIndex(-1);
        return;
      }
      const nextTags = [...currentTags, clean];
      latestTagsRef.current = nextTags;
      onChange(nextTags);
      setDraft("");
      latestDraftRef.current = "";
      setActiveIndex(-1);
    },
    [onChange, pulseDuplicate],
  );

  const removeTag = useCallback(
    (target: string) => {
      const nextTags = latestTagsRef.current.filter((item) => item !== target);
      latestTagsRef.current = nextTags;
      onChange(nextTags);
    },
    [onChange],
  );

  useImperativeHandle(
    ref,
    () => ({
      flushPending: () => {
        const pending = latestDraftRef.current;
        if (!pending.trim()) return [...latestTagsRef.current];
        return commitDraftTokens(pending);
      },
      focus: () => {
        inputRef.current?.focus();
      },
    }),
    [commitDraftTokens],
  );

  const visibleSuggestions = useMemo(() => {
    const q = normalizeTagKey(draft);
    return suggestions
      .filter((item) => !normalizedTagSet.has(normalizeTagKey(item.tag)))
      .filter((item) => !q || normalizeTagKey(item.tag).includes(q))
      .slice(0, 8);
  }, [normalizedTagSet, suggestions, draft]);

  const showSuggestions =
    !disabled &&
    !suggestionsDismissed &&
    (focused || draft.trim().length > 0) &&
    visibleSuggestions.length > 0;

  useLayoutEffect(() => {
    if (!showSuggestions || typeof window === "undefined") {
      setAnchorRect(null);
      return undefined;
    }
    const syncRect = (): void => {
      const el = containerRef.current;
      if (!el) return;
      setAnchorRect(computeTagSuggestionsAnchorRect(el.getBoundingClientRect()));
    };
    syncRect();
    window.addEventListener("resize", syncRect);
    window.addEventListener("scroll", syncRect, true);
    return () => {
      window.removeEventListener("resize", syncRect);
      window.removeEventListener("scroll", syncRect, true);
    };
  }, [showSuggestions, tags.length, draft]);

  useEffect(() => {
    if (!showSuggestions) {
      setActiveIndex(-1);
    } else if (activeIndex >= visibleSuggestions.length) {
      setActiveIndex(visibleSuggestions.length - 1);
    }
  }, [showSuggestions, activeIndex, visibleSuggestions.length]);

  const activeOptionId =
    showSuggestions && activeIndex >= 0 && activeIndex < visibleSuggestions.length
      ? `${listboxId}-opt-${activeIndex}`
      : undefined;

  const defaultRenderTag = (tag: string, onRemove: () => void): React.ReactNode => {
    const isPulsing = duplicateKey === normalizeTagKey(tag);
    return (
      <TagPill
        className={cn(
          "transition-[box-shadow] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
          isPulsing && "ring-1 ring-primary/50",
        )}
        disabled={disabled}
        key={tag}
        onRemove={onRemove}
        removeLabel={t("composites.removeTagAria", { tag })}
        size="sm"
        tag={tag}
      />
    );
  };

  return (
    <div className={cn("relative flex w-full flex-col gap-1", className)}>
      {/* Single-box chip flow container */}
      <div
        className="flex min-h-9 w-full flex-wrap items-center gap-1 px-2 py-1 text-xs sm:min-h-8"
        data-disabled={disabled ? "true" : undefined}
        data-inkade-field="surface"
        onClick={() => {
          if (!disabled) inputRef.current?.focus();
        }}
        ref={containerRef}
      >
        {tags.map((tag) =>
          renderTag ? (
            <span key={tag}>{renderTag(tag, () => removeTag(tag))}</span>
          ) : (
            defaultRenderTag(tag, () => removeTag(tag))
          ),
        )}

        <Input
          aria-activedescendant={activeOptionId}
          aria-autocomplete="list"
          aria-controls={showSuggestions ? listboxId : undefined}
          aria-expanded={showSuggestions}
          aria-haspopup="listbox"
          className="h-5 min-w-20 flex-1 bg-transparent px-0.5 text-xs text-foreground placeholder:text-muted-foreground"
          disabled={disabled}
          id={id}
          onBlur={(e) => {
            const relatedTarget = e.relatedTarget as Node | null;
            if (
              relatedTarget &&
              (containerRef.current?.contains(relatedTarget) || isInsideInkadeOverlay(relatedTarget))
            ) {
              return;
            }
            const wasComposing = composingRef.current;
            composingRef.current = false;
            if (blurTimerRef.current !== null) {
              window.clearTimeout(blurTimerRef.current);
            }
            // Defer both draft commit and suggestion collapse past pointer mouseup->click
            // so wrapping a newly added chip never shifts a submit button below out from under the cursor.
            blurTimerRef.current = window.setTimeout(() => {
              blurTimerRef.current = null;
              if (!wasComposing && latestDraftRef.current.trim()) {
                commitDraftTokens(latestDraftRef.current);
              }
              setFocused(false);
              setActiveIndex(-1);
            }, 150);
          }}
          onChange={(e) => {
            const val = e.target.value;
            setSuggestionsDismissed(false);
            // Never split mid-IME composition (e.g. Chinese pinyin typing fullwidth comma)
            if (
              !composingRef.current &&
              !("isComposing" in e.nativeEvent && (e.nativeEvent as InputEvent).isComposing) &&
              HAS_TAG_SPLIT_DELIMITER_RE.test(val)
            ) {
              commitDraftTokens(val);
            } else {
              setDraft(val);
              latestDraftRef.current = val;
            }
          }}
          onCompositionEnd={(e) => {
            composingRef.current = false;
            const val = e.currentTarget.value;
            if (HAS_TAG_SPLIT_DELIMITER_RE.test(val)) {
              commitDraftTokens(val);
            }
          }}
          onCompositionStart={() => {
            composingRef.current = true;
          }}
          onPaste={(e) => {
            const pasted = e.clipboardData?.getData("text") ?? "";
            if (!pasted) return;
            const tokens = splitTagInputTokens(pasted);
            if (
              tokens.length > 1 ||
              HAS_TAG_SPLIT_DELIMITER_RE.test(pasted) ||
              pasted.trim().startsWith("#")
            ) {
              e.preventDefault();
              commitDraftTokens(`${latestDraftRef.current} ${pasted}`);
            }
          }}
          onFocus={() => {
            if (blurTimerRef.current !== null) {
              window.clearTimeout(blurTimerRef.current);
              blurTimerRef.current = null;
            }
            setFocused(true);
            setSuggestionsDismissed(false);
          }}
          onKeyDown={(e) => {
            if (isImeKeyEvent(e)) return;

            if (e.key === "ArrowDown" && showSuggestions) {
              e.preventDefault();
              setActiveIndex((prev) => (prev + 1) % visibleSuggestions.length);
              return;
            }
            if (e.key === "ArrowUp" && showSuggestions) {
              e.preventDefault();
              setActiveIndex((prev) =>
                prev <= 0 ? visibleSuggestions.length - 1 : prev - 1,
              );
              return;
            }
            if (e.key === "Escape" && showSuggestions) {
              e.preventDefault();
              e.stopPropagation();
              setSuggestionsDismissed(true);
              setActiveIndex(-1);
              return;
            }
            if (e.key === "Enter") {
              if (e.metaKey || e.ctrlKey) {
                // Allow parent Cmd/Ctrl+Enter submission while committing inline draft first
                if (latestDraftRef.current.trim()) {
                  commitDraftTokens(latestDraftRef.current);
                }
                return;
              }
              e.preventDefault();
              if (showSuggestions && activeIndex >= 0 && visibleSuggestions[activeIndex]) {
                addSingleTag(visibleSuggestions[activeIndex].tag);
              } else if (latestDraftRef.current.trim()) {
                commitDraftTokens(latestDraftRef.current);
              }
              return;
            }
            if (e.key === "Backspace" && !latestDraftRef.current && latestTagsRef.current.length > 0) {
              removeTag(latestTagsRef.current[latestTagsRef.current.length - 1]!);
            }
          }}
          placeholder={tags.length === 0 ? placeholder : undefined}
          ref={inputRef}
          role="combobox"
          type="text"
          unstyled
          value={draft}
        />
      </div>

      {showSuggestions ? (
        <InkadePortal
          anchor={containerRef.current}
          className="fixed z-[var(--z-popup)]"
          style={
            anchorRect
              ? {
                  ...(anchorRect.top !== undefined ? { top: anchorRect.top } : {}),
                  ...(anchorRect.bottom !== undefined ? { bottom: anchorRect.bottom } : {}),
                  left: anchorRect.left,
                  width: anchorRect.width,
                }
              : { top: -9999, left: -9999 }
          }
        >
          <SelectPopoverList
            activeIndex={activeIndex}
            className="rounded-[var(--radius-menu)] border border-border bg-popover p-1 text-xs text-popover-foreground shadow-[var(--elevation-raised)]"
            listboxId={listboxId}
            maxHeightClassName="max-h-40"
            onActiveIndexChange={setActiveIndex}
            onOptionMouseDown={(e) => e.preventDefault()}
            onSelect={(opt) => addSingleTag(opt.value)}
            options={visibleSuggestions.map((item) => ({
              value: item.tag,
              label: `#${stripTagPrefix(item.tag)}`,
              trailing:
                typeof item.count === "number" && item.count > 0 ? (
                  <span className="text-[11px] tabular-nums text-muted-foreground">{item.count}</span>
                ) : undefined,
            }))}
            overlay={false}
            scrollable={true}
            showCheckIcon={false}
          />
        </InkadePortal>
      ) : null}
    </div>
  );
}
