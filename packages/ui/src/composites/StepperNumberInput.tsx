"use client";

import type React from "react";
import { useEffect, useState } from "react";
import { Input } from "../control-ui/adapters/inkade-input.tsx";
import { MinusIcon, PlusIcon } from "../icons/index.ts";
import { cn } from "../lib/utils.ts";

export interface StepperNumberInputProps {
  readonly id?: string | undefined;
  readonly value: number;
  readonly onChange: (nextValue: number) => void;
  readonly min?: number | undefined;
  readonly max?: number | undefined;
  readonly step?: number | undefined;
  readonly unit?: string | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
  readonly ariaLabel?: string | undefined;
  readonly decrementLabel?: string | undefined;
  readonly incrementLabel?: string | undefined;
}

function clampNumeric(value: number, min?: number, max?: number): number {
  let result = value;
  if (typeof min === "number" && Number.isFinite(min)) result = Math.max(min, result);
  if (typeof max === "number" && Number.isFinite(max)) result = Math.min(max, result);
  return result;
}

/**
 * Bounded numeric stepper input that never clamps mid-keystroke (so users can freely clear
 * or type multi-digit numbers like "20" into a 13–24 field), committing clamped values on
 * blur, Enter, ArrowUp/ArrowDown, or stepper button clicks.
 */
export function StepperNumberInput({
  id,
  value,
  onChange,
  min,
  max,
  step = 1,
  unit,
  disabled = false,
  className,
  ariaLabel,
  decrementLabel,
  incrementLabel,
}: StepperNumberInputProps): React.ReactElement {
  const [draft, setDraft] = useState<string>(() => String(value));
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    if (!focused) {
      setDraft(String(value));
    }
  }, [value, focused]);

  const commitRaw = (raw: string) => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setDraft(String(value));
      return;
    }
    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      setDraft(String(value));
      return;
    }
    const next = clampNumeric(parsed, min, max);
    setDraft(String(next));
    if (next !== value) {
      onChange(next);
    }
  };

  const applyDelta = (delta: number) => {
    if (disabled) return;
    const base = Number.isFinite(Number(draft.trim())) && draft.trim() !== "" ? Number(draft.trim()) : value;
    const next = clampNumeric(base + delta, min, max);
    setDraft(String(next));
    if (next !== value) {
      onChange(next);
    }
  };

  const atMin = typeof min === "number" && value <= min;
  const atMax = typeof max === "number" && value >= max;

  return (
    <div
      className={cn(
        "inline-flex h-8 sm:h-7 items-center overflow-hidden rounded-[var(--radius-control)] border border-input bg-background shadow-xs/5 transition-[border-color,box-shadow] duration-[var(--duration-quick)] focus-within:border-[var(--border-focus)] focus-within:ring-2 focus-within:ring-[var(--border-focus)]/20",
        disabled && "opacity-60",
        className,
      )}
    >
      <button
        aria-label={decrementLabel ?? "-"}
        className="inline-flex h-full w-7 shrink-0 cursor-pointer items-center justify-center border-r border-border/60 text-muted-foreground transition-colors duration-[var(--duration-micro)] hover:bg-muted/70 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
        disabled={disabled || atMin}
        onClick={() => applyDelta(-step)}
        onMouseDown={(e) => e.preventDefault()}
        type="button"
      >
        <MinusIcon className="size-3" />
      </button>

      <div className="flex min-w-0 flex-1 items-center justify-center px-1.5">
        <Input
          aria-label={ariaLabel}
          className="h-full w-12 text-center text-xs font-medium tabular-nums"
          disabled={disabled}
          id={id}
          inputMode="numeric"
          onBlur={() => {
            setFocused(false);
            commitRaw(draft);
          }}
          onChange={(e) => {
            const raw = e.target.value;
            // Allow empty, leading minus (when negative allowed), and digits/decimal while typing
            if (/^-?\d*\.?\d*$/.test(raw)) {
              setDraft(raw);
            }
          }}
          onFocus={() => setFocused(true)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || e.keyCode === 229) return;
            if (e.key === "Enter") {
              e.preventDefault();
              commitRaw(draft);
              return;
            }
            if (e.key === "Escape") {
              setDraft(String(value));
              return;
            }
            if (e.key === "ArrowUp") {
              e.preventDefault();
              applyDelta(step);
              return;
            }
            if (e.key === "ArrowDown") {
              e.preventDefault();
              applyDelta(-step);
            }
          }}
          type="text"
          unstyled
          value={draft}
        />
        {unit ? (
          <span className="pointer-events-none select-none pr-0.5 text-[11px] text-muted-foreground">
            {unit}
          </span>
        ) : null}
      </div>

      <button
        aria-label={incrementLabel ?? "+"}
        className="inline-flex h-full w-7 shrink-0 cursor-pointer items-center justify-center border-l border-border/60 text-muted-foreground transition-colors duration-[var(--duration-micro)] hover:bg-muted/70 hover:text-foreground disabled:cursor-not-allowed disabled:opacity-40"
        disabled={disabled || atMax}
        onClick={() => applyDelta(step)}
        onMouseDown={(e) => e.preventDefault()}
        type="button"
      >
        <PlusIcon className="size-3" />
      </button>
    </div>
  );
}
