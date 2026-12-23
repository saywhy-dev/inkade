"use client";

import * as React from "react";
import { tryReleasePointerCapture, trySetPointerCapture } from "../lib/pointer-capture.ts";
import { clamp, cn } from "../lib/utils.ts";

/**
 * Clamps and rounds a numeric scrub value cleanly to `[min, max]` snapped by `step`.
 */
export function clampScrubValue(
  value: number,
  min: number,
  max: number,
  step = 1,
): number {
  const safeStep = Number.isFinite(step) && step > 0 ? step : 1;
  const snapped = Number.isFinite(value) ? Math.round(value / safeStep) * safeStep : value;
  return Number(clamp(snapped, min, max).toFixed(6));
}

export type ScrubInputSize = "xs" | "sm" | "default";

const SCRUB_SIZE_CLASSES: Readonly<Record<ScrubInputSize, string>> = {
  xs: "h-7 sm:h-6",
  sm: "h-8 sm:h-7",
  default: "h-9 sm:h-8",
};

export interface ScrubInputProps {
  readonly label: string;
  readonly ariaLabel?: string | undefined;
  readonly value: number;
  readonly onChange: (next: number) => void;
  readonly min: number;
  readonly max: number;
  readonly step?: number | undefined;
  readonly size?: ScrubInputSize | undefined;
  readonly suffix?: string | undefined;
  readonly modified?: boolean | undefined;
  readonly disabled?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * Compact Figma-style numeric field supporting horizontal drag-scrubbing, keyboard stepping (`Shift` x10),
 * and draft-buffered direct numeric input (commits clamped value on blur or Enter).
 */
export function ScrubInput({
  label,
  ariaLabel,
  value,
  onChange,
  min,
  max,
  step = 1,
  size = "sm",
  suffix,
  modified = false,
  disabled = false,
  className,
}: ScrubInputProps): React.ReactElement {
  const dragRef = React.useRef<{ x: number; v: number } | null>(null);
  const inputLabelId = React.useId();
  const [scrubbing, setScrubbing] = React.useState(false);
  const [draft, setDraft] = React.useState<string>(() => String(value));
  const [focused, setFocused] = React.useState(false);
  const resolvedAriaLabel = ariaLabel ?? label;

  React.useEffect(() => {
    if (!focused) {
      setDraft(String(value));
    }
  }, [value, focused]);

  const commit = (raw: number) => {
    if (disabled) return;
    const next = clampScrubValue(raw, min, max, step);
    setDraft(String(next));
    onChange(next);
  };

  const commitDraft = (raw: string) => {
    if (disabled) return;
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
    const next = clampScrubValue(parsed, min, max, step);
    setDraft(String(next));
    if (next !== value) {
      onChange(next);
    }
  };

  return (
    <div
      className={cn(
        "flex min-w-0 items-center gap-1 rounded-[var(--radius-control)] border px-1.5 text-xs has-[input:focus-visible]:outline-2 has-[input:focus-visible]:outline-offset-1 has-[input:focus-visible]:outline-[var(--border-focus)]",
        SCRUB_SIZE_CLASSES[size],
        modified || scrubbing
          ? "border-primary/45 bg-brand-subtle text-foreground"
          : "border-transparent bg-muted/45 text-foreground",
        disabled && "pointer-events-none opacity-60",
        className,
      )}
      data-disabled={disabled ? "true" : undefined}
      data-inkade-field="surface"
      data-modified={modified ? "true" : "false"}
      data-slot="scrub-input"
    >
      <span
        aria-label={resolvedAriaLabel}
        aria-valuemax={max}
        aria-valuemin={min}
        aria-valuenow={value}
        className="flex h-full shrink-0 cursor-ew-resize touch-none items-center rounded-sm px-1 font-medium text-muted-foreground select-none hover:text-foreground focus-visible:text-foreground focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--border-focus)]"
        onKeyDown={(e) => {
          if (disabled) return;
          const mult = e.shiftKey ? 10 : 1;
          if (e.key === "ArrowUp" || e.key === "ArrowRight") {
            e.preventDefault();
            commit(value + step * mult);
          } else if (e.key === "ArrowDown" || e.key === "ArrowLeft") {
            e.preventDefault();
            commit(value - step * mult);
          }
        }}
        onPointerCancel={(e) => {
          if (dragRef.current) {
            tryReleasePointerCapture(e.currentTarget, e.pointerId);
          }
          dragRef.current = null;
          setScrubbing(false);
        }}
        onPointerDown={(e) => {
          if (disabled) return;
          e.preventDefault();
          trySetPointerCapture(e.currentTarget, e.pointerId);
          dragRef.current = { x: e.clientX, v: value };
          setScrubbing(true);
        }}
        onPointerMove={(e) => {
          if (!dragRef.current || disabled) return;
          const delta = ((e.clientX - dragRef.current.x) / 2) * step;
          commit(dragRef.current.v + delta);
        }}
        onPointerUp={(e) => {
          if (dragRef.current) {
            tryReleasePointerCapture(e.currentTarget, e.pointerId);
          }
          dragRef.current = null;
          setScrubbing(false);
        }}
        role="slider"
        tabIndex={disabled ? -1 : 0}
      >
        {label}
      </span>

      <span className="sr-only" id={inputLabelId}>
        {resolvedAriaLabel}
      </span>
      <input
        aria-labelledby={inputLabelId}
        className="min-w-0 flex-1 bg-transparent font-mono text-xs text-foreground tabular-nums outline-none"
        disabled={disabled}
        inputMode="decimal"
        onBlur={() => {
          setFocused(false);
          commitDraft(draft);
        }}
        onChange={(e) => {
          const raw = e.target.value;
          if (/^-?\d*\.?\d*$/.test(raw)) {
            setDraft(raw);
          }
        }}
        onFocus={() => setFocused(true)}
        onKeyDown={(e) => {
          if (e.nativeEvent.isComposing || e.keyCode === 229) return;
          if (e.key === "Enter") {
            e.preventDefault();
            commitDraft(draft);
          } else if (e.key === "Escape") {
            setDraft(String(value));
          }
        }}
        type="text"
        value={draft}
      />

      {suffix ? (
        <span className="shrink-0 font-mono text-[11px] text-muted-foreground select-none">
          {suffix}
        </span>
      ) : null}
    </div>
  );
}
