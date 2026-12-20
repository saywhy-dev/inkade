"use client";

import type { AgentStepItem, AgentStepSource, AgentStepStatus } from "@inkade/core";
import { useInkadeTranslation } from "@inkade/i18n";
import { Badge, Card, cn, GridDisclosure, StatusDot, ThinkingIndicator } from "@inkade/ui";
import { CheckIcon, ChevronDownIcon } from "@inkade/ui/icons";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatElapsedDuration, type SharedI18nTranslateFn } from "../shared/formatters.ts";
import { AGENT_STEP_STATUSES } from "@inkade/core";

const MAX_VISIBLE_SOURCE_PILLS = 3;

const STEP_DOT_CLASS: Readonly<Record<AgentStepStatus, string>> = {
  pending: "bg-muted-foreground/45",
  running: "bg-info",
  completed: "bg-success",
  failed: "bg-destructive",
};

const STEP_LABEL_CLASS: Readonly<Record<AgentStepStatus, string>> = {
  pending: "text-muted-foreground",
  running: "inkade-shimmer-text font-medium",
  completed: "text-foreground/90",
  failed: "font-medium text-destructive-text",
};

const STEP_DURATION_CLASS: Readonly<Record<AgentStepStatus, string>> = {
  pending: "text-muted-foreground",
  running: "font-medium text-info-text",
  completed: "text-muted-foreground",
  failed: "text-destructive-text",
};

export function collectUniqueStepSources(
  steps: readonly AgentStepItem[],
  maxVisible = MAX_VISIBLE_SOURCE_PILLS,
): { readonly visible: readonly AgentStepSource[]; readonly overflowCount: number } {
  const unique: AgentStepSource[] = [];
  const seen = new Set<string>();
  for (const step of steps) {
    for (const src of step.sources ?? []) {
      const normalizedLabel = src.label.trim();
      if (!normalizedLabel) continue;
      const key = `${(src.kind ?? "").trim().toUpperCase()}::${normalizedLabel.toUpperCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      unique.push({ label: normalizedLabel, ...(src.kind ? { kind: src.kind } : {}) });
    }
  }
  const safeMax = Math.max(1, maxVisible);
  const visible = unique.slice(0, safeMax);
  return { visible, overflowCount: Math.max(0, unique.length - visible.length) };
}

export function shouldAutoCollapseSteps(
  wasRunning: boolean,
  steps: readonly AgentStepItem[],
  collapseOnComplete: boolean,
): boolean {
  if (!collapseOnComplete || !wasRunning || steps.length === 0) return false;
  return !steps.some((s) => s.status === AGENT_STEP_STATUSES.byKey.Running) && steps.every((s) => s.status === AGENT_STEP_STATUSES.byKey.Completed);
}

function formatStepDurationLabel(step: AgentStepItem, t: SharedI18nTranslateFn): string {
  if (step.status === AGENT_STEP_STATUSES.byKey.Running) return t("agentControl.stepStatusRunning");
  if (step.status === AGENT_STEP_STATUSES.byKey.Failed && step.durationMs == null) return t("agentControl.stepStatusFailed");
  if (step.durationMs == null) return t("agentControl.stepStatusPending");
  return formatElapsedDuration(step.durationMs, t);
}

function AgentStepsHeaderButton({
  expanded,
  hasRunning,
  hasFailed,
  resolvedHeaderLabel,
  completedCount,
  totalCount,
  formattedTotalDuration,
  visibleSources,
  overflowCount,
  onToggle,
}: {
  readonly expanded: boolean;
  readonly hasRunning: boolean;
  readonly hasFailed: boolean;
  readonly resolvedHeaderLabel: string;
  readonly completedCount: number;
  readonly totalCount: number;
  readonly formattedTotalDuration: string | null;
  readonly visibleSources: readonly AgentStepSource[];
  readonly overflowCount: number;
  readonly onToggle: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <button
      aria-expanded={expanded}
      aria-label={t("agentControl.toggleStepsAria")}
      className="flex w-full cursor-pointer items-center justify-between gap-2 px-3 py-2 text-left transition-colors duration-[var(--duration-micro)] ease-[var(--ease-smooth-out)] hover:bg-muted/35"
      onClick={onToggle}
      type="button"
    >
      <div className="flex min-w-0 items-center gap-2">
        {hasRunning ? (
          <ThinkingIndicator shimmer={false} size="sm" />
        ) : hasFailed ? (
          <StatusDot size="xs" tone="danger" />
        ) : (
          <span
            aria-hidden="true"
            className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-success/12 text-success-text"
          >
            <CheckIcon className="size-2.5" />
          </span>
        )}
        <span className="truncate text-xs font-medium text-foreground">{resolvedHeaderLabel}</span>
        <span className="shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground">
          {t("agentControl.stepsProgressCount", { completed: completedCount, total: totalCount })}
        </span>
        {formattedTotalDuration ? (
          <span className="hidden shrink-0 font-mono text-[11px] tabular-nums text-muted-foreground/80 sm:inline">
            {formattedTotalDuration}
          </span>
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        {visibleSources.length > 0 ? (
          <div className="flex items-center" data-slot="agent-steps-sources">
            {visibleSources.map((src, idx) => (
              <Badge
                className="-ml-1.5 rounded-full border-2 border-card px-1.5 font-mono text-foreground/85 first:ml-0"
                key={`${src.kind ?? "src"}-${src.label}-${idx}`}
                size="sm"
                title={src.label}
                variant="secondary"
              >
                {src.label}
              </Badge>
            ))}
            {overflowCount > 0 ? (
              <Badge
                className="-ml-1.5 rounded-full border-2 border-card px-1.5 font-mono tabular-nums text-muted-foreground"
                size="sm"
                variant="secondary"
              >
                {t("agentControl.hostOverflowCount", { count: overflowCount })}
              </Badge>
            ) : null}
          </div>
        ) : null}
        <ChevronDownIcon
          aria-hidden="true"
          className={cn(
            "size-3.5 text-muted-foreground transition-transform duration-[var(--duration-quick)] ease-[var(--ease-out-strong)]",
            expanded && "rotate-180",
          )}
        />
      </div>
    </button>
  );
}

export interface AgentStepsLogProps {
  readonly steps: readonly AgentStepItem[];
  readonly collapseOnComplete?: boolean | undefined;
  readonly defaultExpanded?: boolean | undefined;
  readonly elapsedMs?: number | undefined;
  readonly statusLabel?: string | undefined;
  readonly variant?: "card" | "embedded" | undefined;
  readonly className?: string | undefined;
}

export function AgentStepsLog({
  steps,
  collapseOnComplete = false,
  defaultExpanded = true,
  elapsedMs,
  statusLabel,
  variant = "card",
  className,
}: AgentStepsLogProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [expanded, setExpanded] = useState(defaultExpanded);

  const hasRunning = steps.some((s) => s.status === AGENT_STEP_STATUSES.byKey.Running);
  const hasFailed = steps.some((s) => s.status === AGENT_STEP_STATUSES.byKey.Failed);
  const completedCount = steps.filter((s) => s.status === AGENT_STEP_STATUSES.byKey.Completed).length;
  const wasRunningRef = useRef<boolean>(hasRunning);

  useEffect(() => {
    if (shouldAutoCollapseSteps(wasRunningRef.current, steps, collapseOnComplete)) {
      setExpanded(false);
    }
    wasRunningRef.current = hasRunning;
  }, [collapseOnComplete, hasRunning, steps]);

  const { visible: visibleSources, overflowCount } = useMemo(
    () => collectUniqueStepSources(steps, MAX_VISIBLE_SOURCE_PILLS),
    [steps],
  );

  if (steps.length === 0) return null;

  const resolvedHeaderLabel =
    statusLabel ??
    (hasRunning
      ? t("agentControl.stepsRunning")
      : hasFailed
        ? t("agentControl.stepsFailed")
        : completedCount === steps.length
          ? t("agentControl.stepsCompleted")
          : t("agentControl.stepsIdle"));

  const formattedTotalDuration =
    elapsedMs !== undefined && Number.isFinite(elapsedMs) ? formatElapsedDuration(elapsedMs, t) : null;

  const stepsBody = (
    <>
      <AgentStepsHeaderButton
        completedCount={completedCount}
        expanded={expanded}
        formattedTotalDuration={formattedTotalDuration}
        hasFailed={hasFailed}
        hasRunning={hasRunning}
        onToggle={() => setExpanded((prev) => !prev)}
        overflowCount={overflowCount}
        resolvedHeaderLabel={resolvedHeaderLabel}
        totalCount={steps.length}
        visibleSources={visibleSources}
      />

      <GridDisclosure open={expanded}>
        <ul
          className="relative divide-y divide-border/70 border-t border-border/70 before:pointer-events-none before:absolute before:top-3.5 before:bottom-3.5 before:left-[14.5px] before:w-px before:bg-border/75"
          data-slot="agent-steps-list"
        >
          {steps.map((step) => (
            <li
              className="relative z-10 flex items-center justify-between gap-3 px-3 py-2 text-xs transition-colors duration-[var(--duration-micro)] hover:bg-muted/25"
              data-step-id={step.id}
              data-step-status={step.status}
              key={step.id}
            >
              <div className="flex min-w-0 flex-1 items-center gap-2">
                <StatusDot
                  className={cn("ring-2 ring-card", STEP_DOT_CLASS[step.status])}
                  pulse={step.status === AGENT_STEP_STATUSES.byKey.Running}
                  size="xs"
                />
                <span className={cn("truncate", STEP_LABEL_CLASS[step.status])}>{step.label}</span>
              </div>
              <span
                className={cn("shrink-0 font-mono text-[11px] tabular-nums", STEP_DURATION_CLASS[step.status])}
                style={{ fontVariantNumeric: "tabular-nums" }}
              >
                {formatStepDurationLabel(step, t)}
              </span>
            </li>
          ))}
        </ul>
      </GridDisclosure>
    </>
  );

  if (variant === "card") {
    return (
      <Card
        className={cn("gap-0 overflow-hidden p-0", className)}
        data-expanded={expanded ? "true" : "false"}
        data-slot="agent-steps-log"
        elevation="raised"
      >
        {stepsBody}
      </Card>
    );
  }

  return (
    <div
      className={cn("overflow-hidden rounded-md bg-muted/30", className)}
      data-expanded={expanded ? "true" : "false"}
      data-slot="agent-steps-log"
    >
      {stepsBody}
    </div>
  );
}
