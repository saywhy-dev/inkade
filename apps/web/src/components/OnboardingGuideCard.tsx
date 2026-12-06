import { useInkadeTranslation } from "@inkade/i18n";
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  cn,
  Popover,
  PopoverPopup,
  PopoverTrigger,
} from "@inkade/ui";
import { AltArrowRightIcon } from "@solar-icons/react/linear/alt-arrow-right";
import { CalendarIcon } from "@solar-icons/react/linear/calendar";
import { CloseIcon } from "@solar-icons/react/linear/close";
import { CommandIcon } from "@solar-icons/react/linear/command";
import { Grid2x2Icon } from "@solar-icons/react/linear/grid-2x2";
import { SliderHorizontalIcon } from "@solar-icons/react/linear/slider-horizontal";
import { SparklesIcon } from "@solar-icons/react/linear/sparkles";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { useWorkspaceShellStore } from "../features/shell/workspace-shell-store.ts";
import { writeStorageJson, writeStorageString } from "../lib/storage.ts";
import {
  getBrowserLocalStorage,
  ONBOARDING_DISMISSED_STORAGE_KEY,
  ONBOARDING_STEPS_STORAGE_KEY,
  OnboardingProgressBar,
  OnboardingStepList,
  readCompletedSteps,
  readDismissedFlag,
  type OnboardingStepDescriptor,
  type OnboardingStepId,
} from "./onboarding/OnboardingParts.tsx";
import type { WorkspaceNavRoutePath } from "./shell/route-meta-resolver.ts";

export { ONBOARDING_DISMISSED_STORAGE_KEY, ONBOARDING_STEPS_STORAGE_KEY, type OnboardingStepId };

function defaultOpenCommandPalette(): void {
  useWorkspaceShellStore.getState().setCommandOpen(true);
}

function defaultOpenSettings(): void {
  useWorkspaceShellStore.getState().openSettingsModal("appearance");
}

function defaultNavigate(to: WorkspaceNavRoutePath): void {
  if (typeof window === "undefined") return;
  try {
    window.history.pushState({}, "", to);
    window.dispatchEvent(new PopStateEvent("popstate"));
  } catch {
    // ignore navigation errors in standalone harnesses
  }
}

export interface OnboardingGuideCardProps {
  readonly variant?: "card" | "sidebar" | undefined;
  readonly forceVisible?: boolean | undefined;
  readonly onOpenCommandPalette?: (() => void) | undefined;
  readonly onOpenSettings?: (() => void) | undefined;
  readonly onNavigate?: ((to: WorkspaceNavRoutePath) => void) | undefined;
  readonly onDismiss?: (() => void) | undefined;
  readonly onAfterDismiss?: (() => void) | undefined;
  readonly className?: string | undefined;
}

export function OnboardingGuideCard({
  variant = "card",
  forceVisible = false,
  onOpenCommandPalette,
  onOpenSettings,
  onNavigate,
  onDismiss,
  onAfterDismiss,
  className,
}: OnboardingGuideCardProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const [dismissed, setDismissed] = useState<boolean>(readDismissedFlag);
  const [completedSteps, setCompletedSteps] = useState<Set<OnboardingStepId>>(readCompletedSteps);

  const markStepCompleted = useCallback((stepId: OnboardingStepId, done = true) => {
    setCompletedSteps((prev) => {
      const next = new Set(prev);
      if (done) next.add(stepId);
      else next.delete(stepId);
      writeStorageJson(getBrowserLocalStorage(), ONBOARDING_STEPS_STORAGE_KEY, [...next]);
      return next;
    });
  }, []);

  const handleDismiss = useCallback(() => {
    setDismissed(true);
    writeStorageString(getBrowserLocalStorage(), ONBOARDING_DISMISSED_STORAGE_KEY, "true");
    onDismiss?.();
    onAfterDismiss?.();
  }, [onAfterDismiss, onDismiss]);

  const steps = useMemo<readonly OnboardingStepDescriptor[]>(
    () => [
      {
        id: "commandHub",
        title: t("library.onboarding.stepCommandTitle"),
        description: t("library.onboarding.stepCommandDesc"),
        actionLabel: t("library.onboarding.stepCommandAction"),
        icon: <CommandIcon className="size-3.5 text-primary" />,
        run: () => {
          markStepCompleted("commandHub", true);
          (onOpenCommandPalette ?? defaultOpenCommandPalette)();
        },
      },
      {
        id: "appearance",
        title: t("library.onboarding.stepAppearanceTitle"),
        description: t("library.onboarding.stepAppearanceDesc"),
        actionLabel: t("library.onboarding.stepAppearanceAction"),
        icon: <SliderHorizontalIcon className="size-3.5 text-primary" />,
        run: () => {
          markStepCompleted("appearance", true);
          (onOpenSettings ?? defaultOpenSettings)();
        },
      },
      {
        id: "dailyFlow",
        title: t("library.onboarding.stepDailyTitle"),
        description: t("library.onboarding.stepDailyDesc"),
        actionLabel: t("library.onboarding.stepDailyAction"),
        icon: <CalendarIcon className="size-3.5 text-primary" />,
        run: () => {
          markStepCompleted("dailyFlow", true);
          onNavigate?.("/daily");
        },
      },
      {
        id: "libraryStudio",
        title: t("library.onboarding.stepLibraryTitle"),
        description: t("library.onboarding.stepLibraryDesc"),
        actionLabel: t("library.onboarding.stepLibraryAction"),
        icon: <Grid2x2Icon className="size-3.5 text-primary" />,
        run: () => {
          markStepCompleted("libraryStudio", true);
          (onNavigate ?? defaultNavigate)("/library");
        },
      },
    ],
    [t, markStepCompleted, onOpenCommandPalette, onOpenSettings, onNavigate],
  );

  if (dismissed && !forceVisible) return null;

  const progressText = t("library.onboarding.progress", {
    completed: completedSteps.size,
    total: steps.length,
  });

  if (variant === "sidebar") {
    return (
      <div
        className={cn(
          "mx-2.5 mb-2 flex flex-col gap-1.5 rounded-md border border-border/75 bg-background/70 px-2.5 py-2",
          className,
        )}
        data-slot="onboarding-guide-card"
        data-variant="sidebar"
      >
        <div className="flex items-center justify-between gap-1.5">
          <Popover>
            <PopoverTrigger
              render={
                <button
                  aria-label={t("nav.expandOnboardingAria")}
                  className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-1.5 rounded text-left text-xs font-medium text-foreground transition-colors hover:text-foreground/80"
                  type="button"
                />
              }
            >
              <span className="flex min-w-0 items-center gap-1.5">
                <SparklesIcon className="size-3 shrink-0 text-muted-foreground" />
                <span className="truncate">{t("library.onboarding.title")}</span>
              </span>
              <span className="flex shrink-0 items-center gap-0.5 font-mono text-[10px] text-muted-foreground tabular-nums">
                <span>{progressText}</span>
                <AltArrowRightIcon className="size-3" />
              </span>
            </PopoverTrigger>

            <PopoverPopup align="start" className="w-80" side="right" viewportClassName="p-3">
              <div className="flex flex-col gap-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-foreground">{t("library.onboarding.title")}</div>
                    <div className="text-[11px] text-muted-foreground">{progressText}</div>
                  </div>
                  <Button aria-label={t("library.onboarding.dismissAria")} onClick={handleDismiss} size="xs" variant="ghost">
                    <CloseIcon />
                    <span>{t("library.onboarding.dismiss")}</span>
                  </Button>
                </div>
                <OnboardingStepList
                  completedSteps={completedSteps}
                  onToggleStep={markStepCompleted}
                  steps={steps}
                  variant="sidebar"
                />
              </div>
            </PopoverPopup>
          </Popover>

          <button
            aria-label={t("library.onboarding.dismissAria")}
            className="inline-flex size-5 shrink-0 cursor-pointer items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            onClick={handleDismiss}
            type="button"
          >
            <CloseIcon className="size-3" />
          </button>
        </div>

        <OnboardingProgressBar completedSteps={completedSteps} steps={steps} variant="sidebar" />
      </div>
    );
  }

  return (
    <Card className={cn("border-border bg-card", className)} data-slot="onboarding-guide-card">
      <CardHeader className="gap-2 pb-3 sm:p-5 sm:pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge size="sm" variant="info">
                <SparklesIcon className="size-3" />
                <span>{t("library.onboarding.badge")}</span>
              </Badge>
              <span className="font-mono text-xs text-muted-foreground tabular-nums">{progressText}</span>
            </div>
            <CardTitle className="text-base">{t("library.onboarding.title")}</CardTitle>
            <CardDescription className="text-xs">{t("library.onboarding.subtitle")}</CardDescription>
            <OnboardingProgressBar completedSteps={completedSteps} steps={steps} variant="card" />
          </div>
          <Button aria-label={t("library.onboarding.dismissAria")} className="shrink-0" onClick={handleDismiss} size="xs" variant="ghost">
            <CloseIcon />
            <span>{t("library.onboarding.dismiss")}</span>
          </Button>
        </div>
      </CardHeader>

      <CardContent className="pb-5 sm:px-5">
        <OnboardingStepList
          completedSteps={completedSteps}
          onToggleStep={markStepCompleted}
          steps={steps}
          variant="card"
        />
      </CardContent>
    </Card>
  );
}
