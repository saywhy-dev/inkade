"use client";

import * as React from "react";
import { CheckIcon } from "../icons/index.ts";
import { cn } from "../lib/utils.ts";

export type ColorSwatchSize = "sm" | "md";
export type ColorSwatchLayout = "dots" | "labeled";
export type ColorSwatchSelectionMode = "radio" | "toggle" | "action";

export interface ColorSwatchOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly swatchClassName: string;
  readonly dataColor?: string | undefined;
}

export interface ColorSwatchPickerProps<T extends string = string> {
  readonly options: readonly ColorSwatchOption<T>[];
  readonly value: T | null | undefined;
  readonly onChange: (value: T) => void;
  readonly size?: ColorSwatchSize | undefined;
  readonly layout?: ColorSwatchLayout | undefined;
  readonly selectionMode?: ColorSwatchSelectionMode | undefined;
  readonly allowDeselect?: boolean | undefined;
  readonly onDeselect?: (() => void) | undefined;
  readonly ariaLabel?: string | undefined;
  readonly ariaLabelledBy?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
  readonly itemTestIdPrefix?: string | undefined;
  readonly renderLabel?: ((option: ColorSwatchOption<T>) => React.ReactNode) | undefined;
  readonly onItemMouseDown?:
    | ((event: React.MouseEvent<HTMLButtonElement>, option: ColorSwatchOption<T>) => void)
    | undefined;
  readonly preventFocusOnPointerDown?: boolean | undefined;
  readonly selectOnKeyboardNav?: boolean | undefined;
}

const LIGHT_SWATCH_TIER_RE = /(?:^|\s)bg-[a-z]+-(?:50|100|200|300|400)\b/;

function isLightSwatchClass(swatchClassName: string): boolean {
  return LIGHT_SWATCH_TIER_RE.test(swatchClassName);
}

const SIZE_CLASSES: Readonly<
  Record<ColorSwatchSize, { readonly gap: string; readonly button: string; readonly check: string }>
> = {
  sm: { gap: "gap-1.5", button: "size-4", check: "size-2.5" },
  md: { gap: "gap-2", button: "size-6", check: "size-3" },
};

/**
 * Shared accessible color swatch picker. `selectionMode="radio"` keeps the radiogroup
 * keyboard contract; `"toggle"` renders a pressed-state group for deselectable filters;
 * `"action"` renders a plain button group for immediate actions. `layout="labeled"` renders
 * a compact labeled swatch grid while preserving the same roving tabindex behavior.
 */
export function ColorSwatchPicker<T extends string = string>({
  options,
  value,
  onChange,
  size = "md",
  layout = "dots",
  selectionMode = "radio",
  allowDeselect = false,
  onDeselect,
  ariaLabel,
  ariaLabelledBy,
  disabled = false,
  className,
  testId,
  itemTestIdPrefix,
  renderLabel,
  onItemMouseDown,
  preventFocusOnPointerDown = false,
  selectOnKeyboardNav = true,
}: ColorSwatchPickerProps<T>): React.ReactElement {
  const itemRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const sizing = SIZE_CLASSES[size];
  const selectedIndex = options.findIndex((option) => option.value === value);
  const [focusedIndex, setFocusedIndex] = React.useState(() => (selectedIndex >= 0 ? selectedIndex : 0));
  const safeFocusedIndex =
    options.length === 0 ? 0 : Math.min(Math.max(focusedIndex, 0), options.length - 1);
  const isRadio = selectionMode === "radio";
  const trackFocusIndex = !isRadio || !selectOnKeyboardNav || value === null || value === undefined;
  let tabbableIndex = safeFocusedIndex;
  if (!trackFocusIndex && selectedIndex >= 0) tabbableIndex = selectedIndex;

  const moveFocus = (nextIndex: number, select: boolean): void => {
    const nextOption = options[nextIndex];
    if (!nextOption || disabled) return;
    setFocusedIndex(nextIndex);
    if (select) onChange(nextOption.value);
    itemRefs.current[nextIndex]?.focus();
  };

  const handleItemKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ): void => {
    if (disabled || options.length === 0) return;
    const shouldSelect = isRadio && selectOnKeyboardNav;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      moveFocus((index + 1) % options.length, shouldSelect);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocus((index - 1 + options.length) % options.length, shouldSelect);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveFocus(0, shouldSelect);
    } else if (event.key === "End") {
      event.preventDefault();
      moveFocus(options.length - 1, shouldSelect);
    }
  };

  const handleItemMouseDown = (
    event: React.MouseEvent<HTMLButtonElement>,
    option: ColorSwatchOption<T>,
  ): void => {
    if (preventFocusOnPointerDown) event.preventDefault();
    onItemMouseDown?.(event, option);
  };

  return (
    <div
      aria-disabled={disabled || undefined}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={cn(
        layout === "labeled"
          ? "grid grid-cols-3 gap-1.5"
          : cn("flex flex-wrap items-center", sizing.gap),
        className,
      )}
      data-layout={layout}
      data-selection-mode={selectionMode}
      data-size={size}
      data-slot="color-swatch-picker"
      data-testid={testId}
      role={isRadio ? "radiogroup" : "group"}
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        let tabIndex = 0;
        if (disabled || (isRadio && index !== tabbableIndex)) {
          tabIndex = -1;
        }
        const itemTestId = itemTestIdPrefix ? `${itemTestIdPrefix}${option.value}` : undefined;
        let content: React.ReactNode = null;
        if (layout === "labeled") {
          content = (
            <>
              <span
                aria-hidden="true"
                className={cn("size-2 shrink-0 rounded-full", option.swatchClassName)}
              />
              {renderLabel ? (
                renderLabel(option)
              ) : (
                <span className="truncate">{option.label}</span>
              )}
            </>
          );
        } else if (selected) {
          content = (
            <CheckIcon
              aria-hidden="true"
              className={cn(
                sizing.check,
                isLightSwatchClass(option.swatchClassName)
                  ? "text-black/85"
                  : "text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.45)]",
              )}
            />
          );
        }
        return (
          <button
            aria-checked={isRadio ? selected : undefined}
            aria-label={option.label}
            aria-pressed={selectionMode === "toggle" ? selected : undefined}
            className={cn(
              "relative inline-flex shrink-0 cursor-pointer items-center justify-center border transition-[transform,border-color,box-shadow,background-color,color] duration-[var(--duration-quick)] focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)] disabled:cursor-not-allowed disabled:opacity-50",
              layout === "dots" && "hover:scale-105",
              layout === "labeled"
                ? cn(
                    "h-7 min-w-0 gap-1.5 rounded-[var(--radius-control)] px-2 text-[11.5px]",
                    selected
                      ? "border-foreground/30 bg-foreground/8 text-foreground"
                      : "border-border/70 bg-background text-muted-foreground hover:text-foreground",
                  )
                : cn(
                    "rounded-full",
                    sizing.button,
                    option.swatchClassName,
                    selected
                      ? "border-foreground/40 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.42)]"
                      : "border-foreground/12",
                  ),
            )}
            data-color={option.dataColor ?? option.value}
            data-selected={selected ? "true" : undefined}
            data-slot="color-swatch-item"
            data-testid={itemTestId}
            disabled={disabled}
            key={option.value}
            onClick={() => {
              if (disabled) return;
              setFocusedIndex(index);
              if (selectionMode !== "action" && selected && allowDeselect) {
                onDeselect?.();
                return;
              }
              onChange(option.value);
            }}
            onFocus={() => setFocusedIndex(index)}
            onKeyDown={(event) => handleItemKeyDown(event, index)}
            onMouseDown={(event) => handleItemMouseDown(event, option)}
            ref={(el) => {
              itemRefs.current[index] = el;
            }}
            role={isRadio ? "radio" : undefined}
            tabIndex={tabIndex}
            title={option.label}
            type="button"
          >
            {content}
          </button>
        );
      })}
    </div>
  );
}
