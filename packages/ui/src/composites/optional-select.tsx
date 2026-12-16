"use client";

import type React from "react";
import { useMemo } from "react";
import {
  Select,
  SelectItem,
  SelectPopup,
  type SelectPopupProps,
  SelectTrigger,
  SelectValue,
} from "../control-ui/adapters/inkade-select.tsx";
import { cn } from "../lib/utils.ts";

const NONE_SENTINEL = "__none__";
const ALL_SENTINEL = "__all__";

export interface SelectOption<T extends string = string> {
  readonly value: T;
  readonly label: React.ReactNode;
  readonly disabled?: boolean | undefined;
}

interface SentinelSelectSharedProps<T extends string> {
  readonly value: T | null;
  readonly onValueChange: (next: T | null) => void;
  readonly options?: readonly SelectOption<T>[] | undefined;
  readonly children?: React.ReactNode | undefined;
  readonly placeholder?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly size?: "xs" | "sm" | "default" | "lg" | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly popupClassName?: string | undefined;
  readonly portalContainer?: SelectPopupProps["portalContainer"];
  readonly open?: boolean | undefined;
  readonly defaultOpen?: boolean | undefined;
  readonly onOpenChange?: ((open: boolean) => void) | undefined;
  readonly id?: string | undefined;
  readonly testId?: string | undefined;
}

function SentinelSelect<T extends string>({
  sentinel,
  sentinelLabel,
  preferPlaceholderWhenNull = false,
  value,
  onValueChange,
  options,
  children,
  placeholder,
  ariaLabel,
  size = "default",
  disabled = false,
  className,
  popupClassName,
  portalContainer,
  open,
  defaultOpen,
  onOpenChange,
  id,
  testId,
}: SentinelSelectSharedProps<T> & {
  readonly sentinel: string;
  readonly sentinelLabel: string;
  readonly preferPlaceholderWhenNull?: boolean | undefined;
}): React.ReactElement {
  const items = useMemo(() => {
    if (!options) return undefined;
    return [
      { value: sentinel, label: sentinelLabel },
      ...options.map((opt) => ({ value: opt.value, label: opt.label })),
    ];
  }, [options, sentinel, sentinelLabel]);

  const rawValue = value === null ? sentinel : value;

  const selectedOption = options?.find((opt) => opt.value === value);
  let displayValue: React.ReactNode;
  if (value === null) {
    displayValue =
      preferPlaceholderWhenNull && placeholder !== undefined ? (
        <span className="truncate text-muted-foreground">{placeholder}</span>
      ) : (
        sentinelLabel
      );
  } else if (selectedOption) {
    displayValue = selectedOption.label;
  }

  return (
    <Select
      {...(defaultOpen !== undefined ? { defaultOpen } : {})}
      disabled={disabled}
      {...(items !== undefined ? { items } : {})}
      {...(onOpenChange !== undefined ? { onOpenChange } : {})}
      onValueChange={(nextRaw) => {
        if (nextRaw === null || nextRaw === sentinel) {
          onValueChange(null);
        } else {
          onValueChange(nextRaw as T);
        }
      }}
      {...(open !== undefined ? { open } : {})}
      value={rawValue}
    >
      <SelectTrigger
        {...(ariaLabel !== undefined ? { "aria-label": ariaLabel } : {})}
        className={cn(className)}
        data-testid={testId}
        id={id}
        size={size}
      >
        <SelectValue placeholder={placeholder ?? sentinelLabel}>
          {displayValue}
        </SelectValue>
      </SelectTrigger>
      <SelectPopup className={popupClassName} portalContainer={portalContainer}>
        <SelectItem value={sentinel}>{sentinelLabel}</SelectItem>
        {options?.map((option) => (
          <SelectItem
            {...(option.disabled !== undefined ? { disabled: option.disabled } : {})}
            key={option.value}
            value={option.value}
          >
            {option.label}
          </SelectItem>
        ))}
        {children}
      </SelectPopup>
    </Select>
  );
}

export interface OptionalSelectProps<T extends string = string>
  extends SentinelSelectSharedProps<T> {
  /** Localized label for the empty (`null`) option. */
  readonly emptyLabel: string;
}

/**
 * Strongly-typed Select for nullable values (`T | null`), encapsulating the non-empty
 * Base UI sentinel internally so callers never write `"__none__"` magic strings.
 */
export function OptionalSelect<T extends string = string>({
  emptyLabel,
  ...props
}: OptionalSelectProps<T>): React.ReactElement {
  return (
    <SentinelSelect
      {...props}
      preferPlaceholderWhenNull
      sentinel={NONE_SENTINEL}
      sentinelLabel={emptyLabel}
    />
  );
}

export interface FilterSelectProps<T extends string = string>
  extends SentinelSelectSharedProps<T> {
  /** Localized label for the unfiltered (`null`) "All" option. */
  readonly allLabel: string;
}

/**
 * Strongly-typed Select for filter controls (`T | null`, where `null` means all items),
 * encapsulating the non-empty Base UI sentinel internally so callers never write `"__all__"`.
 */
export function FilterSelect<T extends string = string>({
  allLabel,
  ...props
}: FilterSelectProps<T>): React.ReactElement {
  return <SentinelSelect {...props} sentinel={ALL_SENTINEL} sentinelLabel={allLabel} />;
}
