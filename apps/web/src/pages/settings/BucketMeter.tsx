"use client";

import { useInkadeTranslation } from "@inkade/i18n";
import { cn } from "@inkade/ui";
import * as React from "react";

export type BucketMeterTone =
  | "primary"
  | "info"
  | "success"
  | "warning"
  | "destructive"
  | "neutral"
  | "violet"
  | "teal";

export type BucketMeterScaleMode = "capacity" | "used" | "auto";

export interface BucketMeterSegment {
  readonly id: string;
  readonly label: string;
  readonly value: number;
  readonly colorClass?: string | undefined;
  readonly tone?: BucketMeterTone | undefined;
}

export interface BucketMeterComputedSegment extends BucketMeterSegment {
  readonly cleanValue: number;
  readonly widthPercent: number;
  readonly sharePercent: number;
  readonly resolvedColorClass: string;
}

export type BucketMeterWarningLevel = "none" | "warning" | "critical";

export interface BucketMeterLayout {
  readonly segments: readonly BucketMeterComputedSegment[];
  readonly usedTotal: number;
  readonly capacityTotal: number;
  readonly usageRatio: number;
  readonly usagePercent: number;
  readonly warningLevel: BucketMeterWarningLevel;
  readonly resolvedScaleMode: "capacity" | "used";
}

export interface BucketMeterProps {
  readonly segments: readonly BucketMeterSegment[];
  readonly total?: number | undefined;
  readonly capacity?: number | undefined;
  readonly highWatermarkRatio?: number | undefined;
  readonly showWarning?: boolean | undefined;
  readonly showLegend?: boolean | undefined;
  readonly scaleMode?: BucketMeterScaleMode | undefined;
  readonly formatValue?: ((value: number) => string) | undefined;
  readonly ariaLabel?: string | undefined;
  readonly className?: string | undefined;
}

const TONE_DEFAULT_POOL: readonly BucketMeterTone[] = [
  "primary",
  "info",
  "teal",
  "violet",
  "success",
  "warning",
  "neutral",
  "destructive",
];

const TONE_BG_CLASS: Readonly<Record<BucketMeterTone, string>> = {
  primary: "bg-primary",
  info: "bg-info",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  neutral: "bg-muted-foreground/55",
  violet: "bg-violet-500 dark:bg-violet-400",
  teal: "bg-teal-500 dark:bg-teal-400",
};

function resolveScaleMode(
  hasExplicitCapacity: boolean,
  requestedMode: BucketMeterScaleMode,
  usedTotal: number,
  usageRatio: number,
): "capacity" | "used" {
  if (!hasExplicitCapacity || requestedMode === "used") return "used";
  if (requestedMode === "auto" && usedTotal > 0 && usageRatio < 0.05) return "used";
  return "capacity";
}

/**
 * Pure proportional layout and high-watermark calculator for multi-segment capacity meters.
 */
export function computeBucketMeterLayout(
  segments: readonly BucketMeterSegment[],
  options?: {
    readonly total?: number | undefined;
    readonly capacity?: number | undefined;
    readonly highWatermarkRatio?: number | undefined;
    readonly scaleMode?: BucketMeterScaleMode | undefined;
  },
): BucketMeterLayout {
  const cleaned = segments.map((seg, index) => {
    const cleanValue = Number.isFinite(seg.value) ? Math.max(0, seg.value) : 0;
    const tone = seg.tone ?? TONE_DEFAULT_POOL[index % TONE_DEFAULT_POOL.length] ?? "primary";
    const resolvedColorClass = seg.colorClass ?? TONE_BG_CLASS[tone];
    return { ...seg, cleanValue, tone, resolvedColorClass };
  });

  const usedTotal = cleaned.reduce((sum, seg) => sum + seg.cleanValue, 0);
  const explicitCapacity = options?.capacity ?? options?.total;
  const hasExplicitCapacity =
    explicitCapacity !== undefined && Number.isFinite(explicitCapacity) && explicitCapacity > 0;
  const capacityTotal = hasExplicitCapacity ? explicitCapacity : usedTotal;
  const usageRatio = capacityTotal > 0 ? usedTotal / capacityTotal : 0;
  const usagePercent = Math.round(usageRatio * 1000) / 10;

  const resolvedScaleMode = resolveScaleMode(
    hasExplicitCapacity,
    options?.scaleMode ?? "capacity",
    usedTotal,
    usageRatio,
  );
  const barDivisor = resolvedScaleMode === "used" ? usedTotal : Math.max(capacityTotal, usedTotal);
  const shareDivisor = resolvedScaleMode === "used" ? usedTotal : capacityTotal;

  const computedSegments: BucketMeterComputedSegment[] = cleaned.map((seg) => ({
    ...seg,
    widthPercent: barDivisor > 0 ? Math.round((seg.cleanValue / barDivisor) * 10000) / 100 : 0,
    sharePercent: shareDivisor > 0 ? Math.round((seg.cleanValue / shareDivisor) * 1000) / 10 : 0,
  }));

  const threshold = options?.highWatermarkRatio ?? 0.85;
  let warningLevel: BucketMeterWarningLevel = "none";
  if (hasExplicitCapacity && usageRatio > threshold) {
    warningLevel = usageRatio >= 0.95 ? "critical" : "warning";
  }

  return {
    segments: computedSegments,
    usedTotal,
    capacityTotal,
    usageRatio,
    usagePercent,
    warningLevel,
    resolvedScaleMode,
  };
}

interface BucketMeterFooterProps {
  readonly layout: BucketMeterLayout;
  readonly activeId: string | null;
  readonly showLegend: boolean;
  readonly hasWarning: boolean;
  readonly roundedPercent: number;
  readonly formatMetric: (val: number) => string;
  readonly onActivate: (id: string) => void;
  readonly onDeactivate: (id: string) => void;
}

function BucketMeterFooter({
  layout,
  activeId,
  showLegend,
  hasWarning,
  roundedPercent,
  formatMetric,
  onActivate,
  onDeactivate,
}: BucketMeterFooterProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      {showLegend ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1" data-slot="bucket-meter-legend">
          {layout.segments.map((seg) => {
            const isFocused = activeId === seg.id;
            const isDimmed = activeId !== null && !isFocused;
            return (
              <button
                className={cn(
                  "inline-flex cursor-pointer items-center gap-1.5 rounded px-1 py-0.5 text-left transition-opacity duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  isDimmed ? "opacity-40" : "opacity-100",
                )}
                data-active={isFocused ? "true" : undefined}
                data-segment-id={seg.id}
                data-slot="bucket-meter-legend-item"
                key={seg.id}
                onBlur={() => onDeactivate(seg.id)}
                onFocus={() => onActivate(seg.id)}
                onMouseEnter={() => onActivate(seg.id)}
                onMouseLeave={() => onDeactivate(seg.id)}
                type="button"
              >
                <span aria-hidden="true" className={cn("size-2 shrink-0 rounded-full", seg.resolvedColorClass)} />
                <span className="font-medium text-foreground">{seg.label}</span>
                <span className="font-mono text-[11px] tabular-nums text-muted-foreground">
                  {formatMetric(seg.cleanValue)} · {seg.sharePercent}%
                </span>
              </button>
            );
          })}
        </div>
      ) : (
        <span />
      )}

      {hasWarning ? (
        <span
          className={cn(
            "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 font-mono text-[11px] font-medium tabular-nums",
            layout.warningLevel === "critical"
              ? "border-rose-500/30 bg-rose-500/10 text-rose-700 dark:text-rose-300"
              : "border-warning/30 bg-warning/10 text-warning-text",
          )}
          data-slot="bucket-meter-warning"
          role="status"
        >
          {layout.warningLevel === "critical"
            ? t("common.capacityCritical", { percent: roundedPercent })
            : t("common.capacityWarning", { percent: roundedPercent })}
        </span>
      ) : null}
    </div>
  );
}

function getTrackRingClass(warningLevel: BucketMeterWarningLevel, hasWarning: boolean): string {
  if (!hasWarning) return "ring-border/60";
  if (warningLevel === "critical") return "ring-rose-500/45 bg-rose-500/10";
  if (warningLevel === "warning") return "ring-warning/45 bg-warning/10";
  return "ring-border/60";
}

/**
 * Multi-segment horizontal proportional bar with synchronized hover legend highlighting
 * and >85% high-watermark capacity transition.
 */
export function BucketMeter({
  segments,
  total,
  capacity,
  highWatermarkRatio = 0.85,
  showWarning = true,
  showLegend = true,
  scaleMode = "capacity",
  formatValue,
  ariaLabel,
  className,
}: BucketMeterProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const [activeId, setActiveId] = React.useState<string | null>(null);

  const layout = React.useMemo(
    () => computeBucketMeterLayout(segments, { total, capacity, highWatermarkRatio, scaleMode }),
    [segments, total, capacity, highWatermarkRatio, scaleMode],
  );

  const formatMetric = React.useCallback(
    (val: number): string => (formatValue ? formatValue(val) : String(val)),
    [formatValue],
  );

  const hasWarning = showWarning && layout.warningLevel !== "none";
  const roundedPercent = Math.min(100, Math.round(layout.usagePercent));
  const deactivateId = React.useCallback((id: string) => {
    setActiveId((prev) => (prev === id ? null : prev));
  }, []);

  return (
    <div
      aria-label={ariaLabel ?? t("common.capacityMeter")}
      className={cn("flex flex-col gap-2", className)}
      data-scale-mode={layout.resolvedScaleMode}
      data-slot="bucket-meter"
      data-warning-level={hasWarning ? layout.warningLevel : "none"}
      role="group"
    >
      <div
        className={cn(
          "flex h-2.5 w-full items-stretch overflow-hidden rounded-full bg-muted p-[1px] ring-1 transition-[box-shadow,background-color] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)]",
          getTrackRingClass(layout.warningLevel, hasWarning),
        )}
        data-slot="bucket-meter-track"
      >
        {layout.segments.map((seg) => {
          if (seg.cleanValue <= 0) return null;
          const isFocused = activeId === seg.id;
          const isDimmed = activeId !== null && !isFocused;
          const segmentAria = `${seg.label}: ${formatMetric(seg.cleanValue)} (${seg.sharePercent}%)`;
          return (
            <div
              aria-label={segmentAria}
              className={cn(
                "h-full origin-center first:rounded-l-full last:rounded-r-full transition-[opacity,transform,background-color] duration-[var(--duration-quick)] ease-[var(--ease-smooth-out)]",
                seg.resolvedColorClass,
                isFocused && "scale-y-125 brightness-105",
                isDimmed && "opacity-30",
              )}
              data-active={isFocused ? "true" : undefined}
              data-segment-id={seg.id}
              data-slot="bucket-meter-segment"
              key={seg.id}
              onMouseEnter={() => setActiveId(seg.id)}
              onMouseLeave={() => deactivateId(seg.id)}
              role="img"
              style={{ width: `${seg.widthPercent}%`, minWidth: "6px" }}
            />
          );
        })}
      </div>

      {(showLegend || hasWarning) && (
        <BucketMeterFooter
          activeId={activeId}
          formatMetric={formatMetric}
          hasWarning={hasWarning}
          layout={layout}
          onActivate={setActiveId}
          onDeactivate={deactivateId}
          roundedPercent={roundedPercent}
          showLegend={showLegend}
        />
      )}
    </div>
  );
}
