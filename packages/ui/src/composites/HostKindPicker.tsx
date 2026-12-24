"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { Button } from "../control-ui/adapters/inkade-button.tsx";
import { Input } from "../control-ui/adapters/inkade-input.tsx";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../control-ui/adapters/inkade-select.tsx";
import { CheckIcon, PlusIcon } from "../icons/index.ts";
import { isImeReactKeyEvent } from "../lib/shortcuts.ts";
import { cn } from "../lib/utils.ts";
import {
  FilterChip,
  type FilterChipShape,
  type FilterChipVariant,
} from "../primitives/filter-chip.tsx";
import { GridDisclosure } from "../primitives/grid-disclosure.tsx";
import { StatusDot, type StatusDotTone } from "../primitives/status-dot.tsx";

export interface HostKindOption {
  readonly value: string;
  readonly label: string;
  readonly icon?: React.ReactNode | undefined;
  readonly activeIcon?: React.ReactNode | undefined;
  readonly renderIcon?: ((active: boolean) => React.ReactNode) | undefined;
  readonly badge?: React.ReactNode | undefined;
  readonly dotTone?: StatusDotTone | undefined;
  readonly dataAttributes?: Readonly<Record<string, string>> | undefined;
}

export interface HostKindPickerProps {
  readonly variant?: "select" | "chips" | undefined;
  readonly options: readonly HostKindOption[];
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly allowCustom?: boolean | undefined;
  readonly customValue?: string | undefined;
  readonly customPrefillValue?: string | undefined;
  readonly onCustomValueChange?: ((value: string) => void) | undefined;
  readonly customPlaceholder?: string | undefined;
  readonly customLabel?: string | undefined;
  readonly customSubmitLabel?: string | undefined;
  readonly customToggleLabel?: string | undefined;
  readonly onSubmitCustom?: ((value: string) => void) | undefined;
  readonly disabled?: boolean | undefined;
  readonly size?: "xs" | "sm" | undefined;
  readonly id?: string | undefined;
  readonly customInputId?: string | undefined;
  readonly testId?: string | undefined;
  readonly className?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly leading?: React.ReactNode | undefined;
  readonly customSentinelValue?: string | undefined;
  readonly chipVariant?: FilterChipVariant | undefined;
  readonly chipShape?: FilterChipShape | undefined;
  readonly chipClassName?: string | undefined;
  readonly activeChipClassName?: string | undefined;
}

const DEFAULT_CUSTOM_SENTINEL = "__custom__";

function resolveOptionIcon(option: HostKindOption, active: boolean): React.ReactNode {
  if (option.renderIcon) return option.renderIcon(active);
  if (active && option.activeIcon !== undefined) return option.activeIcon;
  return option.icon;
}

function renderOptionContent(option: HostKindOption): React.ReactNode {
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      {option.dotTone ? <StatusDot size="xs" tone={option.dotTone} /> : null}
      {option.icon ? <span className="inline-flex shrink-0 items-center">{option.icon}</span> : null}
      <span className="truncate">{option.label}</span>
      {option.badge ? <span className="inline-flex shrink-0 items-center">{option.badge}</span> : null}
    </span>
  );
}

/**
 * Domain-free host/agent selector supporting a compact Select variant (with optional custom
 * slug input) and a FilterChip chips variant. Callers own host normalization and labels.
 */
export function HostKindPicker({
  variant = "select",
  options,
  value,
  onChange,
  allowCustom = false,
  customValue,
  customPrefillValue,
  onCustomValueChange,
  customPlaceholder,
  customLabel,
  customSubmitLabel,
  customToggleLabel,
  onSubmitCustom,
  disabled = false,
  size = "sm",
  id,
  customInputId,
  testId,
  className,
  ariaLabel,
  leading,
  customSentinelValue = DEFAULT_CUSTOM_SENTINEL,
  chipVariant = "neutral",
  chipShape = "rounded",
  chipClassName,
  activeChipClassName,
}: HostKindPickerProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [customOpen, setCustomOpen] = useState(false);
  const [internalDraft, setInternalDraft] = useState("");
  const inputRef = useRef<HTMLInputElement | null>(null);
  const draft = customValue ?? internalDraft;
  const resolvedCustomLabel = customLabel ?? t("common.customHostLabel");
  const resolvedCustomPlaceholder = customPlaceholder ?? t("common.customHostPlaceholder");
  const resolvedSubmitLabel = customSubmitLabel ?? t("common.useCustomHostBtn");
  const resolvedToggleLabel = customToggleLabel ?? resolvedCustomLabel;
  const selectedOption = options.find((option) => option.value === value);

  useEffect(() => {
    if (customOpen) inputRef.current?.focus();
  }, [customOpen]);

  const setDraft = (next: string): void => {
    if (customValue === undefined) setInternalDraft(next);
    onCustomValueChange?.(next);
  };

  const submitCustom = (): void => {
    onSubmitCustom?.(draft.trim());
    setDraft("");
    setCustomOpen(false);
  };

  const handleCustomKeyDown = (event: React.KeyboardEvent<HTMLInputElement>): void => {
    if (isImeReactKeyEvent(event) || event.nativeEvent.isComposing) return;
    if (event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      submitCustom();
    } else if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      setCustomOpen(false);
    }
  };

  if (variant === "chips") {
    let customControl: React.ReactNode = null;
    if (allowCustom) {
      customControl = customOpen ? (
        <div className="flex items-center gap-1 pl-1">
          <Input
            aria-label={resolvedCustomLabel}
            className="h-6 w-28 text-[11px]"
            disabled={disabled}
            id={customInputId}
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={handleCustomKeyDown}
            placeholder={resolvedCustomPlaceholder}
            ref={inputRef}
            size="sm"
            type="text"
            value={draft}
          />
          <Button
            disabled={disabled}
            onClick={submitCustom}
            size="xs"
            type="button"
            variant="outline"
          >
            {resolvedSubmitLabel}
          </Button>
        </div>
      ) : (
        <Button
          aria-label={resolvedToggleLabel}
          disabled={disabled}
          onClick={() => {
            setDraft(customPrefillValue ?? "");
            setCustomOpen(true);
          }}
          size="icon-xs"
          title={resolvedToggleLabel}
          type="button"
          variant="ghost"
        >
          <PlusIcon />
        </Button>
      );
    }
    return (
      <div
        className={cn("flex min-w-0 flex-wrap items-center gap-0.5", className)}
        data-testid={testId}
        role="group"
      >
        {leading}
        {options.map((option) => {
          const active = value === option.value;
          const iconNode = resolveOptionIcon(option, active);
          return (
            <FilterChip
              active={active}
              className={cn(chipClassName, active && activeChipClassName)}
              disabled={disabled}
              key={option.value}
              leading={
                iconNode ??
                (option.dotTone ? <StatusDot size="xs" tone={option.dotTone} /> : undefined)
              }
              onClick={() => onChange(option.value)}
              shape={chipShape}
              size={size === "sm" ? "sm" : "xs"}
              trailing={option.badge}
              variant={chipVariant}
              {...option.dataAttributes}
            >
              {option.label}
            </FilterChip>
          );
        })}
        {customControl}
      </div>
    );
  }

  return (
    <div className={cn("flex w-full min-w-0 flex-col", className)} data-testid={testId}>
      <Select
        disabled={disabled}
        onValueChange={(raw) => {
          if (raw === null) return;
          if (allowCustom && raw === customSentinelValue) {
            setDraft(customPrefillValue ?? "");
            setCustomOpen(true);
            return;
          }
          setCustomOpen(false);
          onChange(raw);
        }}
        value={value}
      >
        <SelectTrigger
          aria-label={ariaLabel}
          className="w-full min-w-0"
          disabled={disabled}
          id={id}
          size={size}
        >
          <SelectValue className="min-w-0 truncate">
            {selectedOption ? (
              renderOptionContent(selectedOption)
            ) : (
              <span className="truncate">{value}</span>
            )}
          </SelectValue>
        </SelectTrigger>
        <SelectPopup>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {renderOptionContent(option)}
            </SelectItem>
          ))}
          {allowCustom ? (
            <SelectItem value={customSentinelValue}>{resolvedCustomLabel}</SelectItem>
          ) : null}
        </SelectPopup>
      </Select>

      {allowCustom ? (
        <GridDisclosure open={customOpen}>
          <div className="mt-1.5 flex items-center gap-1.5">
            <Input
              aria-label={resolvedCustomLabel}
              className="min-w-0 flex-1"
              disabled={disabled}
              id={customInputId}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={handleCustomKeyDown}
              placeholder={resolvedCustomPlaceholder}
              ref={inputRef}
              size={size}
              value={draft}
            />
            <Button
              aria-label={resolvedSubmitLabel}
              disabled={disabled}
              onClick={submitCustom}
              size="icon-sm"
              title={resolvedSubmitLabel}
              type="button"
              variant="outline"
            >
              <CheckIcon className="size-3.5" />
            </Button>
          </div>
        </GridDisclosure>
      ) : null}
    </div>
  );
}
