"use client";

import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { Checkbox } from "@ctrl-ui/react/ui/checkbox";
import { Kbd } from "@ctrl-ui/react/ui/kbd";
import { ScrollArea } from "../control-ui/adapters/inkade-scroll-area.tsx";
import { CheckIcon, PlusIcon } from "../icons/index.ts";
import { cn } from "../lib/utils.ts";

export interface SelectPopoverOption<T extends string = string> {
  readonly value: T;
  readonly label: React.ReactNode;
  readonly description?: React.ReactNode | undefined;
  readonly leading?: React.ReactNode | undefined;
  readonly trailing?: React.ReactNode | undefined;
  readonly shortcut?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly selected?: boolean | undefined;
  readonly testId?: string | undefined;
  readonly dataAttributes?: Readonly<Record<string, string>> | undefined;
}

export interface SelectPopoverCreateOption {
  readonly label: React.ReactNode;
  readonly onSelect: () => void;
  readonly testId?: string | undefined;
}

export interface SelectPopoverListProps<T extends string = string> {
  readonly options: readonly SelectPopoverOption<T>[];
  readonly selectedValue?: T | null | undefined;
  readonly selectedValues?: ReadonlySet<T> | undefined;
  readonly multiple?: boolean | undefined;
  readonly showCheckIcon?: boolean | undefined;
  readonly activeIndex?: number | undefined;
  readonly onActiveIndexChange?: ((index: number) => void) | undefined;
  readonly onSelect: (option: SelectPopoverOption<T>, index: number) => void;
  readonly onOptionMouseDown?: ((event: React.MouseEvent<HTMLButtonElement>) => void) | undefined;
  readonly title?: React.ReactNode | undefined;
  readonly emptyLabel?: React.ReactNode | undefined;
  readonly createOption?: SelectPopoverCreateOption | undefined;
  readonly footer?: React.ReactNode | undefined;
  readonly ariaLabel?: string | undefined;
  readonly listboxId?: string | undefined;
  readonly testId?: string | undefined;
  readonly listRef?: React.Ref<HTMLDivElement> | undefined;
  readonly tabIndex?: number | undefined;
  readonly onKeyDown?: ((event: React.KeyboardEvent<HTMLDivElement>) => void) | undefined;
  readonly scrollable?: boolean | undefined;
  readonly maxHeightClassName?: string | undefined;
  readonly className?: string | undefined;
  readonly listClassName?: string | undefined;
  readonly overlay?: boolean | undefined;
}

function isOptionSelected<T extends string>(
  option: SelectPopoverOption<T>,
  selectedValue: T | null | undefined,
  selectedValues: ReadonlySet<T> | undefined,
): boolean {
  if (option.selected !== undefined) return option.selected;
  if (selectedValues) return selectedValues.has(option.value);
  return selectedValue !== undefined && selectedValue !== null && option.value === selectedValue;
}

function findNextEnabledOptionIndex<T extends string>(
  options: readonly SelectPopoverOption<T>[],
  hasCreateOption: boolean,
  currentIndex: number,
  delta: 1 | -1,
): number {
  const len = options.length + (hasCreateOption ? 1 : 0);
  if (len === 0) return -1;
  const start =
    currentIndex < 0 || currentIndex >= len
      ? delta === 1
        ? 0
        : len - 1
      : (currentIndex + delta + len) % len;
  for (let step = 0; step < len; step += 1) {
    const idx = (((start + delta * step) % len) + len) % len;
    if (idx === options.length || !options[idx]?.disabled) return idx;
  }
  return -1;
}

function SelectPopoverOptionRow<T extends string>({
  option,
  optionId,
  selected,
  highlighted,
  multiple,
  showCheckIcon,
  onSelect,
  onHover,
  onMouseDown,
}: {
  readonly option: SelectPopoverOption<T>;
  readonly optionId?: string | undefined;
  readonly selected: boolean;
  readonly highlighted: boolean;
  readonly multiple: boolean;
  readonly showCheckIcon: boolean;
  readonly onSelect: () => void;
  readonly onHover: () => void;
  readonly onMouseDown?: ((event: React.MouseEvent<HTMLButtonElement>) => void) | undefined;
}): React.ReactElement {
  return (
    <button
      aria-selected={selected}
      className={cn(
        "flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item,0.375rem)] px-2 py-1.5 text-left text-xs transition-colors duration-[var(--duration-micro)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--border-focus)]",
        highlighted ? "bg-accent text-accent-foreground" : "text-foreground hover:bg-accent/70",
        option.disabled && "pointer-events-none opacity-50",
      )}
      data-slot="select-popover-option"
      data-testid={option.testId}
      disabled={option.disabled}
      id={optionId}
      onClick={onSelect}
      onMouseDown={onMouseDown}
      onMouseEnter={onHover}
      role="option"
      type="button"
      {...option.dataAttributes}
    >
      {multiple ? <Checkbox checked={selected} className="pointer-events-none shrink-0" tabIndex={-1} /> : null}
      {option.leading ? <span className="inline-flex shrink-0 items-center">{option.leading}</span> : null}
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{option.label}</span>
        {option.description ? (
          <span className="block truncate text-[11px] text-muted-foreground">{option.description}</span>
        ) : null}
      </span>
      {option.trailing ? <span className="shrink-0">{option.trailing}</span> : null}
      {!multiple && showCheckIcon && selected ? (
        <CheckIcon className="size-3.5 shrink-0 text-primary" />
      ) : null}
      {option.shortcut ? (
        <Kbd aria-hidden="true" className="shrink-0 font-mono text-[11px] text-muted-foreground/80">
          {option.shortcut}
        </Kbd>
      ) : null}
    </button>
  );
}

/**
 * Shared `role="listbox"` option list for searchable/keyboard-driven popovers and inline pickers.
 */
export function SelectPopoverList<T extends string = string>({
  options,
  selectedValue,
  selectedValues,
  multiple = false,
  showCheckIcon = true,
  activeIndex: controlledActiveIndex,
  onActiveIndexChange,
  onSelect,
  onOptionMouseDown,
  title,
  emptyLabel,
  createOption,
  footer,
  ariaLabel,
  listboxId,
  testId,
  listRef,
  tabIndex,
  onKeyDown,
  scrollable = true,
  maxHeightClassName = "max-h-60",
  className,
  listClassName,
  overlay = false,
}: SelectPopoverListProps<T>): React.ReactElement {
  const [uncontrolledIndex, setUncontrolledIndex] = useState(-1);
  const internalListRef = useRef<HTMLDivElement | null>(null);
  const effectiveActiveIndex = controlledActiveIndex ?? uncontrolledIndex;

  const setActive = (idx: number): void => {
    if (controlledActiveIndex === undefined) setUncontrolledIndex(idx);
    onActiveIndexChange?.(idx);
  };

  const mergedListRef = useCallback(
    (node: HTMLDivElement | null) => {
      internalListRef.current = node;
      if (typeof listRef === "function") {
        listRef(node);
      } else if (listRef) {
        listRef.current = node;
      }
    },
    [listRef],
  );

  useEffect(() => {
    if (effectiveActiveIndex < 0) return;
    const listEl = internalListRef.current;
    if (!listEl) return;
    const rows = listEl.querySelectorAll<HTMLElement>('[data-slot="select-popover-option"]');
    const target = rows[effectiveActiveIndex];
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ block: "nearest" });
    }
  }, [effectiveActiveIndex]);

  const handleListKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    onKeyDown?.(event);
    if (event.defaultPrevented || event.nativeEvent.isComposing) return;
    const hasCreateOption = Boolean(createOption);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      const nextIdx = findNextEnabledOptionIndex(
        options,
        hasCreateOption,
        effectiveActiveIndex,
        event.key === "ArrowDown" ? 1 : -1,
      );
      if (nextIdx >= 0) {
        event.preventDefault();
        setActive(nextIdx);
      }
      return;
    }
    if (event.key === "Home" || event.key === "End") {
      const nextIdx = findNextEnabledOptionIndex(
        options,
        hasCreateOption,
        -1,
        event.key === "Home" ? 1 : -1,
      );
      if (nextIdx >= 0) {
        event.preventDefault();
        setActive(nextIdx);
      }
      return;
    }
    if (event.key === "Enter") {
      const target = event.target instanceof Element ? event.target : null;
      const focusedOption = target?.closest<HTMLElement>('[data-slot="select-popover-option"]') ?? null;
      const listEl = internalListRef.current;
      const focusedIndex =
        focusedOption && listEl
          ? Array.from(listEl.querySelectorAll<HTMLElement>('[data-slot="select-popover-option"]')).indexOf(
              focusedOption,
            )
          : -1;
      // Let non-option buttons handle their own native Enter activation.
      if (target && target !== event.currentTarget && !focusedOption && target.closest("button")) return;
      const selectionIndex = focusedIndex >= 0 ? focusedIndex : effectiveActiveIndex;
      if (createOption && selectionIndex === options.length) {
        event.preventDefault();
        createOption.onSelect();
        return;
      }
      const selectionOption = options[selectionIndex];
      if (selectionOption && !selectionOption.disabled) {
        event.preventDefault();
        onSelect(selectionOption, selectionIndex);
      }
    }
  };

  const rowsNode = (
    <div
      aria-label={ariaLabel}
      aria-multiselectable={multiple ? "true" : undefined}
      className={cn("flex flex-col gap-0.5 outline-none", listClassName)}
      data-inkade-ui-overlay={overlay ? "true" : undefined}
      data-slot="select-popover-list"
      data-testid={testId}
      id={listboxId}
      onKeyDown={handleListKeyDown}
      ref={mergedListRef}
      role="listbox"
      tabIndex={tabIndex}
    >
      {title ? (
        <p className="px-2 py-1 text-[11px] font-medium text-muted-foreground">{title}</p>
      ) : null}
      {options.length === 0 && !createOption ? (
        emptyLabel ? (
          <p className="px-2 py-3 text-center text-xs text-muted-foreground">{emptyLabel}</p>
        ) : null
      ) : (
        options.map((option, idx) => (
          <SelectPopoverOptionRow
            highlighted={idx === effectiveActiveIndex}
            key={option.value}
            multiple={multiple}
            onHover={() => setActive(idx)}
            onMouseDown={onOptionMouseDown}
            onSelect={() => onSelect(option, idx)}
            option={option}
            optionId={listboxId ? `${listboxId}-opt-${idx}` : undefined}
            selected={isOptionSelected(option, selectedValue, selectedValues)}
            showCheckIcon={showCheckIcon}
          />
        ))
      )}
      {createOption ? (
        <button
          aria-selected={effectiveActiveIndex === options.length}
          className={cn(
            "flex w-full cursor-pointer items-center gap-2 rounded-[var(--radius-menu-item,0.375rem)] px-2 py-1.5 text-left text-xs font-medium text-primary transition-colors duration-[var(--duration-micro)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--border-focus)]",
            effectiveActiveIndex === options.length ? "bg-accent" : "hover:bg-accent",
          )}
          data-active={effectiveActiveIndex === options.length ? "true" : undefined}
          data-slot="select-popover-option"
          data-testid={createOption.testId}
          onClick={createOption.onSelect}
          onMouseDown={onOptionMouseDown}
          onMouseEnter={() => setActive(options.length)}
          role="option"
          type="button"
        >
          <PlusIcon className="size-3.5 shrink-0" />
          <span className="truncate">{createOption.label}</span>
        </button>
      ) : null}
    </div>
  );

  return (
    <div className={cn("flex flex-col", className)}>
      {scrollable ? (
        <ScrollArea
          className={maxHeightClassName}
          lockAxis="x"
          scrollbarGutter="stable"
          scrollFade
          viewportClassName={maxHeightClassName}
        >
          {rowsNode}
        </ScrollArea>
      ) : (
        rowsNode
      )}
      {footer}
    </div>
  );
}
