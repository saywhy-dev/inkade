import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "../control-ui/adapters/inkade-button.tsx";
import { Input } from "../control-ui/adapters/inkade-input.tsx";
import {
  Popover,
  PopoverAnchor,
  PopoverPopup,
  PopoverTrigger,
} from "../control-ui/adapters/inkade-popover.tsx";
import { CloseIcon, SearchIcon } from "../icons/index.ts";
import { isImeReactKeyEvent } from "../lib/shortcuts.ts";
import { cn } from "../lib/utils.ts";
import { SelectPopoverList } from "./SelectPopoverList.tsx";

export interface EntityPickerOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly description?: string | undefined;
  readonly keywords?: string | undefined;
  readonly icon?: React.ReactNode | undefined;
  readonly shortcut?: string | undefined;
  readonly trailing?: React.ReactNode | undefined;
  readonly disabled?: boolean | undefined;
  readonly skipValueMatch?: boolean | undefined;
  readonly dataAttributes?: Readonly<Record<string, string>> | undefined;
}

export interface EntityPickerPopoverBaseProps<T extends string = string> {
  readonly trigger?: React.ReactElement | undefined;
  readonly anchor?: React.ReactElement | undefined;
  readonly options: readonly EntityPickerOption<T>[];
  readonly open?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly disabled?: boolean | undefined;
  readonly align?: "start" | "center" | "end" | undefined;
  readonly side?: "top" | "bottom" | "left" | "right" | undefined;
  readonly sideOffset?: number | undefined;
  readonly collisionPadding?: number | undefined;
  readonly searchMode?: "always" | "auto" | "never" | undefined;
  readonly searchThreshold?: number | undefined;
  readonly searchableCount?: number | undefined;
  readonly searchPlaceholder?: string | undefined;
  readonly emptyLabel?: string | undefined;
  readonly title?: React.ReactNode | undefined;
  readonly listAriaLabel?: string | undefined;
  readonly listTestId?: string | undefined;
  readonly scrollable?: boolean | undefined;
  readonly popupClassName?: string | undefined;
  readonly testId?: string | undefined;
  readonly onCreateOption?: ((query: string) => void) | undefined;
  readonly onEscape?: (() => void) | undefined;
  readonly onPopupClick?: ((event: React.MouseEvent<HTMLElement>) => void) | undefined;
  readonly headerSlot?: React.ReactNode | undefined;
  /**
   * Renders `1…9` affordance keycaps so the picker advertises its digit quick-select.
   * Disabled automatically when options declare custom `shortcut` bindings.
   */
  readonly showDigitHints?: boolean | undefined;
  readonly footerSlot?:
    | React.ReactNode
    | ((ctx: { readonly close: () => void }) => React.ReactNode)
    | undefined;
}

export interface EntityPickerSingleProps<T extends string = string>
  extends EntityPickerPopoverBaseProps<T> {
  readonly multiple?: false | undefined;
  readonly value: T | null;
  readonly onChange: (value: T) => void;
}

export interface EntityPickerMultiProps<T extends string = string>
  extends EntityPickerPopoverBaseProps<T> {
  readonly multiple: true;
  readonly values: readonly T[];
  readonly onChange: (values: readonly T[]) => void;
}

export type EntityPickerPopoverProps<T extends string = string> =
  | EntityPickerSingleProps<T>
  | EntityPickerMultiProps<T>;

function matchesPickerOption<T extends string>(
  option: EntityPickerOption<T>,
  normalizedQuery: string,
): boolean {
  if (!normalizedQuery) return true;
  return (
    option.label.toLowerCase().includes(normalizedQuery) ||
    Boolean(option.description?.toLowerCase().includes(normalizedQuery)) ||
    Boolean(option.keywords?.toLowerCase().includes(normalizedQuery)) ||
    (!option.skipValueMatch && option.value.toLowerCase().includes(normalizedQuery))
  );
}

const DIGIT_KEYS = new Set(["1", "2", "3", "4", "5", "6", "7", "8", "9"]);
const BARE_DIGIT_KEY_RE = /^[0-9]$/;

function isPickerImeEvent(event: React.KeyboardEvent<HTMLElement>): boolean {
  return isImeReactKeyEvent(event) || event.nativeEvent.isComposing;
}

function resolveShortcutOption<T extends string>(
  event: React.KeyboardEvent<HTMLElement>,
  query: string,
  filteredOptions: readonly EntityPickerOption<T>[],
  hasCustomShortcuts: boolean,
): EntityPickerOption<T> | null {
  const noCtrlMetaShift = !event.metaKey && !event.ctrlKey && !event.shiftKey;
  if (!noCtrlMetaShift) return null;
  const allowBare = !event.altKey && query.length === 0;
  const allowAlt = event.altKey;
  if (!allowBare && !allowAlt) return null;

  if (hasCustomShortcuts) {
    return (
      filteredOptions.find((opt) => !opt.disabled && opt.shortcut === event.key) ?? null
    );
  }
  if (!DIGIT_KEYS.has(event.key)) return null;
  return filteredOptions[Number(event.key) - 1] ?? null;
}

function resolveMoveDelta(
  event: React.KeyboardEvent<HTMLElement>,
  query: string,
  allowVimNav: boolean,
): 1 | -1 | 0 {
  if (event.key === "ArrowDown") return 1;
  if (event.key === "ArrowUp") return -1;
  const isTextInput =
    event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement;
  const canUseVimNav =
    allowVimNav &&
    !isTextInput &&
    query.length === 0 &&
    !event.metaKey &&
    !event.ctrlKey &&
    !event.altKey &&
    !event.shiftKey;
  if (!canUseVimNav) return 0;
  const lower = event.key.toLowerCase();
  if (lower === "j") return 1;
  if (lower === "k") return -1;
  return 0;
}

function resolveInitialActiveIndex<T extends string>(
  props: EntityPickerPopoverProps<T>,
): number {
  if (props.multiple === true || props.value === null) return 0;
  const idx = props.options.findIndex((opt) => opt.value === props.value);
  return idx >= 0 ? idx : 0;
}

function useEntityPickerState<T extends string>(props: EntityPickerPopoverProps<T>) {
  const { options, open: controlledOpen, onOpenChange, onCreateOption, onEscape, disabled = false } = props;
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [activeIndex, setActiveIndex] = useState(() => resolveInitialActiveIndex(props));
  const isControlled = controlledOpen !== undefined;
  const resolvedOpen = isControlled ? controlledOpen : uncontrolledOpen;
  const open = disabled ? false : resolvedOpen;
  const isMultiple = props.multiple === true;
  const hasCustomShortcuts = useMemo(
    () => options.some((opt) => Boolean(opt.shortcut)),
    [options],
  );
  const prevOpenRef = useRef(open);

  useEffect(() => {
    if (open && !prevOpenRef.current) {
      setActiveIndex(resolveInitialActiveIndex(props));
    }
    prevOpenRef.current = open;
  }, [open, props]);

  const setOpen = useCallback(
    (next: boolean) => {
      if (disabled && next) return;
      if (!next) {
        setQuery("");
        setActiveIndex(0);
      }
      if (!isControlled) setUncontrolledOpen(next);
      onOpenChange?.(next);
    },
    [disabled, isControlled, onOpenChange],
  );

  const selectedSet = useMemo(() => {
    if (props.multiple === true) return new Set<T>(props.values);
    if (props.value === null) return new Set<T>();
    return new Set<T>([props.value]);
  }, [props]);
  const trimmedQuery = query.trim();
  const normalizedQuery = trimmedQuery.toLowerCase();
  const filteredOptions = useMemo(
    () => options.filter((opt) => matchesPickerOption(opt, normalizedQuery)),
    [normalizedQuery, options],
  );
  const canCreate = Boolean(
    onCreateOption &&
      trimmedQuery &&
      !options.some(
        (opt) =>
          opt.label.toLowerCase() === normalizedQuery ||
          (!opt.skipValueMatch && opt.value.toLowerCase() === normalizedQuery),
      ),
  );
  const safeActiveIndex =
    filteredOptions.length === 0 ? 0 : Math.min(activeIndex, filteredOptions.length - 1);

  const selectOption = useCallback(
    (option: EntityPickerOption<T>) => {
      if (option.disabled) return;
      if (props.multiple === true) {
        const next = new Set(props.values);
        if (next.has(option.value)) next.delete(option.value);
        else next.add(option.value);
        props.onChange([...next]);
        return;
      }
      props.onChange(option.value);
      setOpen(false);
    },
    [props, setOpen],
  );

  const handleCreate = useCallback(() => {
    if (!onCreateOption || !trimmedQuery) return;
    onCreateOption(trimmedQuery);
    setQuery("");
    setActiveIndex(0);
    if (!isMultiple) setOpen(false);
  }, [isMultiple, onCreateOption, setOpen, trimmedQuery]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLElement>): void => {
    if (event.defaultPrevented || isPickerImeEvent(event)) return;
    const shortcutTarget = resolveShortcutOption(event, query, filteredOptions, hasCustomShortcuts);
    if (shortcutTarget) {
      event.preventDefault();
      event.stopPropagation();
      selectOption(shortcutTarget);
      return;
    }
    const allowVimNav = props.searchMode === "never";
    const moveDelta = resolveMoveDelta(event, query, allowVimNav);
    if (moveDelta !== 0 && filteredOptions.length > 0) {
      event.preventDefault();
      event.stopPropagation();
      setActiveIndex((prev) => (prev + moveDelta + filteredOptions.length) % filteredOptions.length);
      return;
    }
    if (event.key === "Escape") {
      if (query.length > 0) {
        event.preventDefault();
        event.stopPropagation();
        setQuery("");
        setActiveIndex(0);
        return;
      }
      if (onEscape) {
        event.preventDefault();
        event.stopPropagation();
        onEscape();
      }
      return;
    }
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      const target = filteredOptions[safeActiveIndex];
      if (target) selectOption(target);
      else if (canCreate) handleCreate();
    }
  };

  return {
    open,
    setOpen,
    query,
    setQuery,
    setActiveIndex,
    isMultiple,
    hasCustomShortcuts,
    selectedSet,
    trimmedQuery,
    filteredOptions,
    canCreate,
    safeActiveIndex,
    selectOption,
    handleCreate,
    handleKeyDown,
  };
}

const DEFAULT_AUTO_SEARCH_THRESHOLD = 7;

export function EntityPickerPopover<T extends string = string>(
  props: EntityPickerPopoverProps<T>,
): React.ReactElement {
  const {
    trigger,
    anchor,
    align = "start",
    side = "bottom",
    sideOffset = 4,
    collisionPadding,
    searchPlaceholder,
    emptyLabel,
    title,
    listAriaLabel,
    listTestId,
    scrollable = true,
    popupClassName,
    testId,
    headerSlot,
    footerSlot,
    showDigitHints,
    onPopupClick,
    searchMode = "always",
    searchThreshold = DEFAULT_AUTO_SEARCH_THRESHOLD,
    searchableCount,
  } = props;
  const { t } = useInkadeTranslation();
  const s = useEntityPickerState(props);
  const effectiveSearchCount = searchableCount ?? props.options.length;
  const showExplicitSearch =
    searchMode === "always" ||
    (searchMode === "auto" && effectiveSearchCount > searchThreshold);
  const allowTypeToFilter = searchMode === "auto" && !showExplicitSearch;
  const containerRef = useRef<HTMLDivElement | null>(null);
  const digitHintsEnabled =
    showDigitHints ??
    (!s.hasCustomShortcuts &&
      s.isMultiple === false &&
      s.filteredOptions.length > 1 &&
      s.filteredOptions.length <= 9);

  useEffect(() => {
    if (!s.open || showExplicitSearch) return;
    containerRef.current?.focus();
    const frame =
      typeof window !== "undefined" && typeof window.requestAnimationFrame === "function"
        ? window.requestAnimationFrame(() => containerRef.current?.focus())
        : null;
    return () => {
      if (frame !== null && typeof window !== "undefined") window.cancelAnimationFrame(frame);
    };
  }, [s.open, showExplicitSearch]);

  const handleContainerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.defaultPrevented || isPickerImeEvent(event)) return;
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement) return;
    if (event.target instanceof Element) {
      const btn = event.target.closest("button");
      if (btn && !btn.matches('[data-slot="select-popover-option"]')) {
        if (event.key === "Enter" || event.key === " ") return;
      }
    }
    s.handleKeyDown(event);
    if (event.defaultPrevented || !allowTypeToFilter) return;
    if (event.key === "Backspace" && s.query.length > 0) {
      event.preventDefault();
      s.setQuery((prev) => prev.slice(0, -1));
      s.setActiveIndex(0);
    } else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
      if (s.hasCustomShortcuts && s.query.length === 0 && BARE_DIGIT_KEY_RE.test(event.key)) {
        return;
      }
      event.preventDefault();
      s.setQuery((prev) => prev + event.key);
      s.setActiveIndex(0);
    }
  };

  let triggerNode: React.ReactNode = null;
  if (anchor) triggerNode = <PopoverAnchor>{anchor}</PopoverAnchor>;
  else if (trigger) triggerNode = <PopoverTrigger render={trigger} />;

  let searchNode: React.ReactNode = null;
  if (showExplicitSearch) {
    searchNode = (
      <Input
        aria-label={searchPlaceholder ?? t("common.pickerSearchPlaceholder")}
        autoFocus
        onChange={(e) => {
          s.setQuery(e.target.value);
          s.setActiveIndex(0);
        }}
        onKeyDown={s.handleKeyDown}
        placeholder={searchPlaceholder ?? t("common.pickerSearchPlaceholder")}
        size="xs"
        startAddon={<SearchIcon />}
        value={s.query}
      />
    );
  } else if (allowTypeToFilter && s.query.length > 0) {
    searchNode = (
      <div
        className="flex items-center justify-between gap-1 rounded-md border border-border/60 bg-muted/40 px-2 py-1 text-xs text-muted-foreground"
        data-testid={testId ? `${testId}-type-filter` : undefined}
      >
        <SearchIcon className="size-3 shrink-0" />
        <span className="min-w-0 flex-1 truncate font-medium text-foreground">{s.query}</span>
        <Button
          aria-label={t("common.clear")}
          className="size-4 shrink-0"
          onClick={() => {
            containerRef.current?.focus();
            s.setQuery("");
            s.setActiveIndex(0);
          }}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <CloseIcon className="size-2.5" />
        </Button>
      </div>
    );
  }

  return (
    <Popover onOpenChange={s.setOpen} open={s.open}>
      {triggerNode}
      <PopoverPopup
        align={align}
        className={cn("w-60 p-1.5", popupClassName)}
        collisionPadding={collisionPadding}
        density="flush"
        onClick={onPopupClick}
        side={side}
        sideOffset={sideOffset}
      >
        <div
          className="flex flex-col gap-1 outline-none"
          data-testid={testId}
          onKeyDown={handleContainerKeyDown}
          ref={containerRef}
          tabIndex={showExplicitSearch ? undefined : -1}
        >
          {headerSlot}
          {searchNode}
          <SelectPopoverList<T>
            activeIndex={s.safeActiveIndex}
            ariaLabel={listAriaLabel}
            createOption={
              s.canCreate
                ? {
                    label: t("common.pickerCreateOption", { value: s.trimmedQuery }),
                    onSelect: s.handleCreate,
                    testId: "picker-create-option",
                  }
                : undefined
            }
            emptyLabel={emptyLabel ?? t("common.pickerEmpty")}
            listClassName="py-0.5"
            maxHeightClassName="max-h-60"
            multiple={s.isMultiple}
            onActiveIndexChange={s.setActiveIndex}
            onSelect={(opt) => {
              const matched = s.filteredOptions.find((item) => item.value === opt.value);
              if (matched) s.selectOption(matched);
            }}
            options={s.filteredOptions.map((option, idx) => ({
              value: option.value,
              label: option.label,
              description: option.description,
              leading: option.icon,
              trailing: option.trailing,
              shortcut:
                option.shortcut ??
                (digitHintsEnabled && idx < 9 ? String(idx + 1) : undefined),
              disabled: option.disabled,
              dataAttributes: {
                "data-picker-option": option.value,
                ...option.dataAttributes,
              },
            }))}
            scrollable={scrollable}
            selectedValue={props.multiple ? undefined : props.value}
            selectedValues={s.isMultiple ? s.selectedSet : undefined}
            testId={listTestId}
            title={title}
          />
          {typeof footerSlot === "function"
            ? footerSlot({ close: () => s.setOpen(false) })
            : footerSlot}
        </div>
      </PopoverPopup>
    </Popover>
  );
}
