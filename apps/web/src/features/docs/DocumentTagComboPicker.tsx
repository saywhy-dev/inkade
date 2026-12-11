import { stripTagPrefix, type WorkspaceTagEntry } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeTags } from "@inkade/sdk/react";
import {
  Button,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SEMANTIC_PALETTE,
  cn,
  isSemanticHue,
  type SemanticHue,
} from "@inkade/ui";
import { PlusIcon, TagIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";

export function WorkspaceTagRegistryReader({
  onTags,
}: {
  readonly onTags: (tags: readonly WorkspaceTagEntry[]) => void;
}): null {
  const tagsQuery = useInkadeTags();
  useEffect(() => {
    if (tagsQuery.data) onTags(tagsQuery.data);
  }, [tagsQuery.data, onTags]);
  return null;
}

export function normalizeTagLookupKey(tag: string): string {
  return stripTagPrefix(tag).trim().toLowerCase();
}

export function resolveTagSemanticHue(
  tag: string,
  entries: readonly WorkspaceTagEntry[],
): SemanticHue | undefined {
  const key = normalizeTagLookupKey(tag);
  const found = entries.find((entry) => entry.tagKey.toLowerCase() === key);
  if (!found?.color) return undefined;
  return isSemanticHue(found.color) ? found.color : undefined;
}

interface ComboOptionItem {
  readonly key: string;
  readonly tagValue: string;
  readonly count?: number | undefined;
  readonly color?: SemanticHue | undefined;
  readonly isCreate?: boolean | undefined;
}

function buildTagComboOptions(
  query: string,
  workspaceTags: readonly WorkspaceTagEntry[],
  existingKeySet: ReadonlySet<string>,
): readonly ComboOptionItem[] {
  const clean = stripTagPrefix(query);
  const qLower = clean.toLowerCase();
  const matched = workspaceTags
    .filter(
      (entry) =>
        !existingKeySet.has(entry.tagKey.toLowerCase()) &&
        (!qLower ||
          entry.displayName.toLowerCase().includes(qLower) ||
          entry.tagKey.toLowerCase().includes(qLower)),
    )
    .slice(0, 12)
    .map<ComboOptionItem>((entry) => ({
      key: entry.tagKey,
      tagValue: entry.displayName || entry.tagKey,
      count: entry.count,
      color: isSemanticHue(entry.color) ? entry.color : undefined,
    }));
  const hasExact = matched.some(
    (opt) => opt.tagValue.toLowerCase() === qLower || opt.key.toLowerCase() === qLower,
  );
  if (clean && !hasExact && !existingKeySet.has(qLower)) {
    return [...matched, { key: `__create__:${qLower}`, tagValue: clean, isCreate: true }];
  }
  return matched;
}

function TagComboOptionsList({
  options,
  safeActiveIdx,
  onHoverIdx,
  onSelect,
}: {
  readonly options: readonly ComboOptionItem[];
  readonly safeActiveIdx: number;
  readonly onHoverIdx: (idx: number) => void;
  readonly onSelect: (tagValue: string) => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  if (options.length === 0) {
    return <p className="px-1.5 py-1 text-[11px] text-muted-foreground">{t("document.addTagPlaceholder")}</p>;
  }
  return (
    <div className="flex max-h-48 flex-col gap-0.5 overflow-y-auto pt-0.5" role="listbox">
      {options.map((opt, idx) => {
        const isSelected = idx === safeActiveIdx;
        const dotClass = opt.color ? SEMANTIC_PALETTE[opt.color].dotBg : "bg-muted-foreground/45";
        return (
          <button
            aria-selected={isSelected}
            className={cn(
              "flex w-full cursor-pointer items-center justify-between gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors",
              isSelected ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-accent/60",
            )}
            key={opt.key}
            onClick={() => onSelect(opt.tagValue)}
            onMouseDown={(e) => e.preventDefault()}
            onMouseEnter={() => onHoverIdx(idx)}
            role="option"
            type="button"
          >
            <span className="inline-flex min-w-0 items-center gap-1.5">
              {opt.isCreate ? (
                <PlusIcon className="size-3 shrink-0 text-primary" />
              ) : (
                <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", dotClass)} />
              )}
              <span className="truncate font-medium">#{opt.tagValue}</span>
            </span>
            {opt.count !== undefined ? (
              <span className="shrink-0 font-mono text-[10px] tabular-nums text-muted-foreground">{opt.count}</span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

export interface DocumentTagComboPickerProps {
  readonly existingTags: readonly string[];
  readonly workspaceTags: readonly WorkspaceTagEntry[];
  readonly isStrip: boolean;
  readonly addButtonTestId?: string | undefined;
  readonly inputTestId?: string | undefined;
  readonly onSelectTag: (tag: string) => void;
}

export function DocumentTagComboPicker({
  existingTags,
  workspaceTags,
  isStrip,
  addButtonTestId,
  inputTestId,
  onSelectTag,
}: DocumentTagComboPickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIdx, setActiveIdx] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const composingRef = useRef(false);

  const existingKeySet = useMemo(() => new Set(existingTags.map(normalizeTagLookupKey)), [existingTags]);
  const options = useMemo(
    () => buildTagComboOptions(query, workspaceTags, existingKeySet),
    [existingKeySet, query, workspaceTags],
  );
  const safeActiveIdx = options.length > 0 ? Math.min(activeIdx, options.length - 1) : 0;

  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => inputRef.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);

  const commitOption = (value: string): void => {
    const clean = stripTagPrefix(value);
    if (clean && !existingKeySet.has(clean.toLowerCase())) onSelectTag(clean);
    setQuery("");
    setActiveIdx(0);
    setOpen(false);
  };

  return (
    <Popover onOpenChange={(nextOpen) => { setOpen(nextOpen); if (nextOpen) setActiveIdx(0); else setQuery(""); }} open={open}>
      <PopoverTrigger
        render={
          <Button
            className={isStrip ? "h-6 gap-1 px-2 text-[11px] text-muted-foreground hover:text-foreground" : undefined}
            data-testid={addButtonTestId}
            size="xs"
            type="button"
            variant="ghost"
          />
        }
      >
        <TagIcon className="size-3" />
        <span>{t("document.addTagBtn")}</span>
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-60 p-2" collisionPadding={12} sideOffset={4}>
        <div className="flex flex-col gap-1.5" onKeyDown={(e) => { if (!isStrip) e.stopPropagation(); }}>
          <Input
            data-testid={inputTestId}
            onChange={(e) => { setQuery(e.target.value); setActiveIdx(0); }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onCompositionStart={() => { composingRef.current = true; }}
            onKeyDown={(e) => {
              if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
              if (e.key === "ArrowDown" && options.length > 0) {
                e.preventDefault();
                setActiveIdx((prev) => (prev + 1) % options.length);
              } else if (e.key === "ArrowUp" && options.length > 0) {
                e.preventDefault();
                setActiveIdx((prev) => (prev - 1 + options.length) % options.length);
              } else if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                commitOption(options[safeActiveIdx]?.tagValue ?? query);
              } else if (e.key === "Escape") {
                e.preventDefault();
                setOpen(false);
              }
            }}
            placeholder={t("document.addTagPlaceholder")}
            ref={inputRef}
            size="xs"
            value={query}
          />
          <TagComboOptionsList
            onHoverIdx={setActiveIdx}
            onSelect={commitOption}
            options={options}
            safeActiveIdx={safeActiveIdx}
          />
        </div>
      </PopoverPopup>
    </Popover>
  );
}
