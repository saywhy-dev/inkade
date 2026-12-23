"use client";

import * as React from "react";
import { CheckIcon } from "../icons/index.ts";
import { cn } from "../lib/utils.ts";

export type ColorSwatchSize = "sm" | "md";

export interface ColorSwatchOption<T extends string = string> {
  readonly value: T;
  readonly label: string;
  readonly swatchClassName: string;
  readonly dataColor?: string | undefined;
}

export interface ColorSwatchPickerProps<T extends string = string> {
  readonly options: readonly ColorSwatchOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly size?: ColorSwatchSize | undefined;
  readonly ariaLabel?: string | undefined;
  readonly ariaLabelledBy?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

const SIZE_CLASSES: Readonly<
  Record<ColorSwatchSize, { readonly gap: string; readonly button: string; readonly check: string }>
> = {
  sm: { gap: "gap-1.5", button: "size-4", check: "size-2.5" },
  md: { gap: "gap-2", button: "size-6", check: "size-3" },
};

/**
 * Shared accessible color swatch radiogroup. Selected swatches show a centered checkmark
 * with a tight hairline border instead of an expanding `ring-2 ring-offset-2` halo so
 * adjacent dots never collide inside compact gaps.
 */
export function ColorSwatchPicker<T extends string = string>({
  options,
  value,
  onChange,
  size = "md",
  ariaLabel,
  ariaLabelledBy,
  disabled = false,
  className,
  testId,
}: ColorSwatchPickerProps<T>): React.ReactElement {
  const itemRefs = React.useRef<Array<HTMLButtonElement | null>>([]);
  const sizing = SIZE_CLASSES[size];
  const selectedIndex = options.findIndex((option) => option.value === value);
  const tabbableIndex = selectedIndex >= 0 ? selectedIndex : 0;

  const moveFocusAndSelect = (nextIndex: number): void => {
    const nextOption = options[nextIndex];
    if (!nextOption || disabled) return;
    onChange(nextOption.value);
    itemRefs.current[nextIndex]?.focus();
  };

  const handleRadioKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    index: number,
  ): void => {
    if (disabled || options.length === 0) return;
    if (event.key === "ArrowRight" || event.key === "ArrowDown") {
      event.preventDefault();
      moveFocusAndSelect((index + 1) % options.length);
    } else if (event.key === "ArrowLeft" || event.key === "ArrowUp") {
      event.preventDefault();
      moveFocusAndSelect((index - 1 + options.length) % options.length);
    } else if (event.key === "Home") {
      event.preventDefault();
      moveFocusAndSelect(0);
    } else if (event.key === "End") {
      event.preventDefault();
      moveFocusAndSelect(options.length - 1);
    }
  };

  return (
    <div
      aria-disabled={disabled || undefined}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      className={cn("flex flex-wrap items-center", sizing.gap, className)}
      data-size={size}
      data-slot="color-swatch-picker"
      data-testid={testId}
      role="radiogroup"
    >
      {options.map((option, index) => {
        const selected = option.value === value;
        const tabIndex = !disabled && index === tabbableIndex ? 0 : -1;
        return (
          <button
            aria-checked={selected}
            aria-label={option.label}
            className={cn(
              "relative inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full border transition-[transform,border-color,box-shadow] duration-[var(--duration-quick)] hover:scale-105 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)] disabled:cursor-not-allowed disabled:opacity-50",
              sizing.button,
              option.swatchClassName,
              selected
                ? "border-foreground/40 shadow-[inset_0_0_0_1px_rgba(255,255,255,0.42)]"
                : "border-foreground/12",
            )}
            data-color={option.dataColor ?? option.value}
            data-selected={selected ? "true" : undefined}
            data-slot="color-swatch-item"
            disabled={disabled}
            key={option.value}
            onClick={() => {
              if (!disabled) onChange(option.value);
            }}
            onKeyDown={(event) => handleRadioKeyDown(event, index)}
            ref={(el) => {
              itemRefs.current[index] = el;
            }}
            role="radio"
            tabIndex={tabIndex}
            title={option.label}
            type="button"
          >
            {selected ? (
              <CheckIcon
                aria-hidden="true"
                className={cn(
                  sizing.check,
                  "text-white drop-shadow-[0_1px_1px_rgba(0,0,0,0.45)]",
                )}
              />
            ) : null}
          </button>
        );
      })}
    </div>
  );
}
