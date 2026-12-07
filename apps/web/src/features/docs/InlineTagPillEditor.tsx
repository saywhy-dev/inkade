import { stripTagPrefix } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Input, TagPill, cn } from "@inkade/ui";
import { CloseIcon, TagIcon } from "@inkade/ui/icons";
import type React from "react";
import { useLayoutEffect, useRef, useState } from "react";

export interface InlineTagPillEditorProps {
  readonly tags: readonly string[];
  readonly isReadOnly?: boolean | undefined;
  readonly onUpdateTags?: ((nextTags: readonly string[]) => void) | undefined;
  readonly variant: "strip" | "inspector";
  readonly listTestId?: string | undefined;
  readonly inputTestId?: string | undefined;
  readonly addButtonTestId?: string | undefined;
  readonly emptyFallback?: React.ReactNode | undefined;
}

export function InlineTagPillEditor({
  tags,
  isReadOnly = false,
  onUpdateTags,
  variant,
  listTestId,
  inputTestId,
  addButtonTestId,
  emptyFallback = null,
}: InlineTagPillEditorProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [tagInputOpen, setTagInputOpen] = useState(false);
  const [tagInput, setTagInput] = useState("");
  const [stripExpanded, setStripExpanded] = useState(false);
  const tagInputRef = useRef<HTMLInputElement>(null);
  const tagCommittedRef = useRef(false);
  const tagComposingRef = useRef(false);

  useLayoutEffect(() => {
    if (!tagInputOpen) return;
    tagCommittedRef.current = false;
    tagInputRef.current?.focus();
  }, [tagInputOpen]);

  const commitInlineTag = (): void => {
    const clean = stripTagPrefix(tagInput);
    if (clean && !tags.includes(clean)) {
      onUpdateTags?.([...tags, clean]);
    }
    setTagInput("");
    setTagInputOpen(false);
  };

  const isStrip = variant === "strip";
  const canEdit = !isReadOnly && Boolean(onUpdateTags);
  const STRIP_COLLAPSED_TAG_LIMIT = 5;
  const hiddenStripTagCount =
    isStrip && !stripExpanded && tags.length > STRIP_COLLAPSED_TAG_LIMIT
      ? tags.length - STRIP_COLLAPSED_TAG_LIMIT
      : 0;
  const visibleTags =
    hiddenStripTagCount > 0 ? tags.slice(0, STRIP_COLLAPSED_TAG_LIMIT) : tags;

  return (
    <div
      className={
        isStrip
          ? "flex shrink-0 flex-nowrap items-center gap-1"
          : "flex min-w-0 flex-1 flex-wrap items-center justify-end gap-1"
      }
      data-testid={listTestId}
    >
      {visibleTags.map((tag) => (
        <span
          className={
            isStrip
              ? "inline-flex h-6 items-center gap-0.5 rounded-sm bg-muted/45 pr-1"
              : "group/tag inline-flex items-center rounded-sm bg-muted/70 pr-0.5"
          }
          key={tag}
        >
          <TagPill
            className={cn(
              "bg-transparent",
              isStrip && "h-6 px-1.5 text-[11px] font-medium",
            )}
            size={isStrip ? undefined : "sm"}
            tag={tag}
          />
          {canEdit && (
            <button
              aria-label={t("document.removeTagAria", { tag })}
              className={
                isStrip
                  ? "inline-flex cursor-pointer items-center text-muted-foreground transition-colors hover:text-foreground"
                  : "relative inline-flex size-4 cursor-pointer items-center justify-center rounded-sm text-muted-foreground opacity-65 transition-opacity after:absolute after:-inset-1 after:content-[''] hover:text-foreground hover:opacity-100 focus-visible:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]"
              }
              onClick={() => onUpdateTags?.(tags.filter((item) => item !== tag))}
              type="button"
            >
              <CloseIcon className="size-2.5" />
            </button>
          )}
        </span>
      ))}

      {hiddenStripTagCount > 0 ? (
        <button
          className="inline-flex h-6 shrink-0 cursor-pointer items-center rounded-sm bg-muted/65 px-1.5 font-mono text-[11px] font-medium text-muted-foreground tabular-nums transition-colors hover:bg-muted hover:text-foreground"
          onClick={() => setStripExpanded(true)}
          type="button"
        >
          +{hiddenStripTagCount}
        </button>
      ) : null}

      {canEdit &&
        (tagInputOpen ? (
          <Input
            autoFocus={!isStrip}
            className={isStrip ? "h-6 w-28 px-2 text-xs" : "h-6 w-24 text-xs"}
            data-testid={inputTestId}
            onBlur={() => {
              if (tagCommittedRef.current || tagComposingRef.current) return;
              tagCommittedRef.current = true;
              commitInlineTag();
            }}
            onChange={(e) => setTagInput(e.target.value)}
            onCompositionEnd={() => {
              tagComposingRef.current = false;
            }}
            onCompositionStart={() => {
              tagComposingRef.current = true;
            }}
            onKeyDown={(e) => {
              if (!isStrip) e.stopPropagation();
              if (tagComposingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) {
                return;
              }
              if (e.key === "Enter" || (isStrip && e.key === ",")) {
                e.preventDefault();
                tagCommittedRef.current = true;
                commitInlineTag();
              } else if (e.key === "Escape") {
                e.preventDefault();
                tagCommittedRef.current = true;
                setTagInput("");
                setTagInputOpen(false);
              }
            }}
            placeholder={t("document.addTagPlaceholder")}
            ref={tagInputRef}
            size={isStrip ? "sm" : "xs"}
            value={tagInput}
          />
        ) : (
          <Button
            className={
              isStrip
                ? "h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground"
                : undefined
            }
            data-testid={addButtonTestId}
            onClick={() => setTagInputOpen(true)}
            size="xs"
            type="button"
            variant="ghost"
          >
            <TagIcon className="size-3" />
            {isStrip ? <span>{t("document.addTagBtn")}</span> : t("document.addTagBtn")}
          </Button>
        ))}

      {!canEdit && tags.length === 0 ? emptyFallback : null}
    </div>
  );
}
