import { useInkadeTranslation } from "@inkade/i18n";
import { Button, Checkbox, cn } from "@inkade/ui";
import type React from "react";
import { readStorageJson, readStorageString } from "../../lib/storage.ts";

export const ONBOARDING_DISMISSED_STORAGE_KEY = "inkade:onboarding:dismissed";
export const ONBOARDING_STEPS_STORAGE_KEY = "inkade:onboarding:completed-steps";

export type OnboardingStepId = "commandHub" | "appearance" | "dailyFlow" | "libraryStudio";

export interface OnboardingStepDescriptor {
  readonly id: OnboardingStepId;
  readonly title: string;
  readonly description: string;
  readonly actionLabel: string;
  readonly icon: React.ReactElement;
  readonly run: () => void;
}

const ALL_STEP_IDS: readonly OnboardingStepId[] = [
  "commandHub",
  "appearance",
  "dailyFlow",
  "libraryStudio",
];

export function getBrowserLocalStorage(): Storage | undefined {
  return typeof window !== "undefined" ? window.localStorage : undefined;
}

export function readDismissedFlag(): boolean {
  return readStorageString(getBrowserLocalStorage(), ONBOARDING_DISMISSED_STORAGE_KEY) === "true";
}

export function readCompletedSteps(): Set<OnboardingStepId> {
  const parsed = readStorageJson<unknown>(getBrowserLocalStorage(), ONBOARDING_STEPS_STORAGE_KEY);
  if (!Array.isArray(parsed)) return new Set();
  return new Set(
    parsed.filter(
      (item): item is OnboardingStepId =>
        typeof item === "string" && ALL_STEP_IDS.includes(item as OnboardingStepId),
    ),
  );
}

export function OnboardingProgressBar({
  steps,
  completedSteps,
  variant,
}: {
  readonly steps: readonly OnboardingStepDescriptor[];
  readonly completedSteps: ReadonlySet<OnboardingStepId>;
  readonly variant: "sidebar" | "card";
}): React.ReactElement {
  return (
    <div
      aria-hidden="true"
      className={cn("grid grid-cols-4", variant === "sidebar" ? "gap-1" : "mt-1.5 gap-1.5")}
      data-slot="onboarding-progress-segments"
    >
      {steps.map((step) => {
        const isDone = completedSteps.has(step.id);
        let fillClass = variant === "sidebar" ? "bg-border opacity-80" : "bg-border/80 opacity-80";
        if (isDone) {
          fillClass =
            variant === "sidebar"
              ? "bg-foreground/80 opacity-100"
              : "bg-primary opacity-100";
        }
        return (
          <span
            className={cn(
              "rounded-full transition-[background-color,opacity] duration-[var(--duration-fast)] ease-[var(--ease-smooth-out)]",
              variant === "sidebar" ? "h-[3px]" : "h-1",
              fillClass,
            )}
            data-completed={isDone ? "true" : "false"}
            key={step.id}
          />
        );
      })}
    </div>
  );
}

export function OnboardingStepList({
  steps,
  completedSteps,
  onToggleStep,
  variant,
}: {
  readonly steps: readonly OnboardingStepDescriptor[];
  readonly completedSteps: ReadonlySet<OnboardingStepId>;
  readonly onToggleStep: (stepId: OnboardingStepId, done: boolean) => void;
  readonly variant: "sidebar" | "card";
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  const isSidebar = variant === "sidebar";

  return (
    <div className={cn(isSidebar ? "flex flex-col gap-1.5" : "grid grid-cols-1 gap-2 sm:grid-cols-2")}>
      {steps.map((step) => {
        const isDone = completedSteps.has(step.id);
        return (
          <div
            className={cn(
              "flex items-start justify-between rounded-md transition-colors",
              isSidebar
                ? cn(
                    "gap-2 border px-2.5 py-2",
                    isDone ? "border-border/50 bg-muted/40 text-muted-foreground" : "border-border bg-background hover:border-foreground/25",
                  )
                : cn(
                    "gap-2.5 px-3 py-2.5",
                    isDone ? "bg-muted/30 text-muted-foreground" : "bg-muted/45 hover:bg-muted/70",
                  ),
            )}
            data-completed={isDone ? "true" : "false"}
            data-step-id={step.id}
            key={step.id}
          >
            <div className={cn("flex min-w-0 items-start", isSidebar ? "gap-2" : "gap-2.5")}>
              <Checkbox
                aria-label={t("library.onboarding.markStepAria", { title: step.title })}
                checked={isDone}
                className="mt-0.5"
                onCheckedChange={(checked) => onToggleStep(step.id, Boolean(checked))}
              />
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  {!isSidebar && step.icon}
                  <span
                    className={cn(
                      "truncate text-xs",
                      isSidebar ? "font-medium" : "font-semibold",
                      isDone ? "line-through opacity-75" : "text-foreground",
                    )}
                  >
                    {step.title}
                  </span>
                </div>
                <p
                  className={cn(
                    "mt-0.5 line-clamp-2 text-[11px] text-muted-foreground",
                    isSidebar ? "leading-snug" : "leading-relaxed",
                  )}
                >
                  {step.description}
                </p>
              </div>
            </div>
            <Button
              className="shrink-0"
              onClick={step.run}
              size="xs"
              variant={isDone ? "ghost" : "outline"}
            >
              {step.actionLabel}
            </Button>
          </div>
        );
      })}
    </div>
  );
}
