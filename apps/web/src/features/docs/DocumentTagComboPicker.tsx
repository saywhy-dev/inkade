import { stripTagPrefix, type WorkspaceTagEntry } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { useInkadeTags } from "@inkade/client-runtime";
import {
  Button,
  Input,
  Popover,
  PopoverPopup,
  PopoverTrigger,
  SelectPopoverList,
  StatusDot,
  isSemanticHue,
  type SemanticHue,
} from "@inkade/ui";
import { PlusIcon, TagIcon } from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";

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

/** Resolves workspace tag semantic colors for editors, hover cards, and command palette previews. */
export function useWorkspaceTagColorResolver(options?: {
  readonly enabled?: boolean | undefined;
}): (tag: string) => SemanticHue | undefined {
  const tagsQuery = useInkadeTags(options);
  const workspaceTags = tagsQuery.data;
  return useCallback(
    (tag: string): SemanticHue | undefined =>
      workspaceTags ? resolveTagSemanticHue(tag, workspaceTags) : undefined,
    [workspaceTags],
  );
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
  return (
    <SelectPopoverList
      activeIndex={safeActiveIdx}
      emptyLabel={t("document.addTagPlaceholder")}
      maxHeightClassName="max-h-48"
      onActiveIndexChange={onHoverIdx}
      onOptionMouseDown={(e) => e.preventDefault()}
      onSelect={(opt) => {
        const matched = options.find((item) => item.key === opt.value);
        if (matched) onSelect(matched.tagValue);
      }}
      options={options.map((opt) => ({
        value: opt.key,
        label: `#${opt.tagValue}`,
        leading: opt.isCreate ? (
          <PlusIcon className="size-3 shrink-0 text-primary" />
        ) : (
          <StatusDot color={opt.color} size="sm" tone={opt.color ? undefined : "neutral"} />
        ),
        trailing:
          opt.count !== undefined ? (
            <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
              {opt.count}
            </span>
          ) : undefined,
      }))}
      showCheckIcon={false}
    />
  );
}

export interface DocumentTagComboPickerProps {
  readonly existingTags: readonly string[];
  readonly workspaceTags: readonly WorkspaceTagEntry[];
  readonly isStrip: boolean;
  readonly addButtonTestId?: string | undefined;
  readonly inputTestId?: string | undefined;
  readonly onSelectTag: (tag: string) => void;
  readonly onSelectTags?: ((tags: readonly string[]) => void) | undefined;
}

const MULTI_TAG_SPLIT_RE = /[,，\n\s]+/;
const HAS_MULTI_TAG_SPLIT_RE = /[,，\n\s]/;

function splitMultiTagTokens(raw: string): string[] {
  return raw
    .split(MULTI_TAG_SPLIT_RE)
    .map(stripTagPrefix)
    .map((item) => item.trim())
    .filter(Boolean);
}

export function DocumentTagComboPicker({
  existingTags,
  workspaceTags,
  isStrip,
  addButtonTestId,
  inputTestId,
  onSelectTag,
  onSelectTags,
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
    const tokens = splitMultiTagTokens(value);
    if (tokens.length > 1 || HAS_MULTI_TAG_SPLIT_RE.test(value)) {
      const seen = new Set(existingKeySet);
      const uniqueNew: string[] = [];
      for (const token of tokens) {
        const key = token.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        uniqueNew.push(token);
      }
      if (uniqueNew.length > 0) {
        if (onSelectTags) onSelectTags(uniqueNew);
        else {
          for (const token of uniqueNew) onSelectTag(token);
        }
      }
    } else {
      const clean = stripTagPrefix(value).trim();
      if (clean && !existingKeySet.has(clean.toLowerCase())) onSelectTag(clean);
    }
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
            onChange={(e) => {
              const nextVal = e.target.value;
              if (!composingRef.current && HAS_MULTI_TAG_SPLIT_RE.test(nextVal) && splitMultiTagTokens(nextVal).length > 1) {
                commitOption(nextVal);
                return;
              }
              setQuery(nextVal);
              setActiveIdx(0);
            }}
            onCompositionEnd={() => { composingRef.current = false; }}
            onCompositionStart={() => { composingRef.current = true; }}
            onKeyDown={(e) => {
              if (composingRef.current || isImeReactKeyEvent(e)) return;
              if (e.key === "ArrowDown" && options.length > 0) {
                e.preventDefault();
                setActiveIdx((prev) => (prev + 1) % options.length);
              } else if (e.key === "ArrowUp" && options.length > 0) {
                e.preventDefault();
                setActiveIdx((prev) => (prev - 1 + options.length) % options.length);
              } else if (e.key === "Enter" || e.key === ",") {
                e.preventDefault();
                commitOption(HAS_MULTI_TAG_SPLIT_RE.test(query) ? query : (options[safeActiveIdx]?.tagValue ?? query));
              } else if (e.key === "Escape") {
                e.preventDefault();
                setOpen(false);
              }
            }}
            onPaste={(e) => {
              const pasted = e.clipboardData?.getData("text") ?? "";
              if (!pasted) return;
              if (HAS_MULTI_TAG_SPLIT_RE.test(pasted) || pasted.trim().startsWith("#")) {
                e.preventDefault();
                commitOption(`${query} ${pasted}`);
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
