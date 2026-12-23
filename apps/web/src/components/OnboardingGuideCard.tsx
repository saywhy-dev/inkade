import { QUICK_CAPTURE_DESTINATIONS, QUICK_CAPTURE_INTENTS } from "@inkade/core";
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
import {
  CalendarIcon,
  ChevronRightIcon,
  CloseIcon,
  FolderPlusIcon,
  Link2Icon,
  PencilIcon,
  SparklesIcon,
} from "@inkade/ui/icons";
import type React from "react";
import { useCallback, useMemo, useState } from "react";
import { useAppNavigation } from "../features/shell/navigation.ts";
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

export { ONBOARDING_DISMISSED_STORAGE_KEY, ONBOARDING_STEPS_STORAGE_KEY, type OnboardingStepId };

/** Real first-run actions: each step opens the surface a brand-new user actually needs. */
function defaultCreateNote(): void {
  useWorkspaceShellStore.getState().openQuickCapture({ intent: QUICK_CAPTURE_INTENTS.byKey.Note, destination: QUICK_CAPTURE_DESTINATIONS.byKey.Inbox });
}

function defaultCaptureLink(): void {
  useWorkspaceShellStore.getState().openQuickCapture({
    intent: QUICK_CAPTURE_INTENTS.byKey.Note,
    destination: QUICK_CAPTURE_DESTINATIONS.byKey.Inbox,
    showUrlField: true,
  });
}

function defaultCreateSpace(): void {
  useWorkspaceShellStore.getState().openCreateSpaceDialog();
}



export interface OnboardingGuideCardProps {
  readonly variant?: "card" | "sidebar" | undefined;
  readonly forceVisible?: boolean | undefined;
  readonly onCreateNote?: (() => void) | undefined;
  readonly onCaptureLink?: (() => void) | undefined;
  readonly onCreateSpace?: (() => void) | undefined;
  readonly onOpenToday?: (() => void) | undefined;
  readonly onDismiss?: (() => void) | undefined;
  readonly onAfterDismiss?: (() => void) | undefined;
  readonly className?: string | undefined;
}

function OnboardingSidebarCompact({
  className,
  progressText,
  steps,
  completedSteps,
  onToggleStep,
  onDismiss,
}: {
  readonly className?: string | undefined;
  readonly progressText: string;
  readonly steps: readonly OnboardingStepDescriptor[];
  readonly completedSteps: ReadonlySet<OnboardingStepId>;
  readonly onToggleStep: (stepId: OnboardingStepId, done?: boolean) => void;
  readonly onDismiss: () => void;
}): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div
      className={cn("mx-2.5 mb-2 flex flex-col gap-1.5 rounded-md border border-border/75 bg-background/70 px-2.5 py-2", className)}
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
            <span className="flex shrink-0 items-center gap-0.5 font-mono text-[11px] text-muted-foreground tabular-nums">
              <span>{progressText}</span>
              <ChevronRightIcon className="size-3" />
            </span>
          </PopoverTrigger>
          <PopoverPopup align="start" className="w-80 p-3" density="flush" side="right">
            <div className="flex flex-col gap-2.5">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-foreground">{t("library.onboarding.title")}</div>
                  <div className="text-[11px] text-muted-foreground">{progressText}</div>
                </div>
                <Button aria-label={t("library.onboarding.dismissAria")} onClick={onDismiss} size="xs" variant="ghost">
                  <CloseIcon /><span>{t("library.onboarding.dismiss")}</span>
                </Button>
              </div>
              <OnboardingStepList completedSteps={completedSteps} onToggleStep={onToggleStep} steps={steps} variant="sidebar" />
            </div>
          </PopoverPopup>
        </Popover>
        <Button
          aria-label={t("library.onboarding.dismissAria")}
          className="shrink-0"
          onClick={onDismiss}
          size="icon-xs"
          type="button"
          variant="ghost"
        >
          <CloseIcon />
        </Button>
      </div>
      <OnboardingProgressBar completedSteps={completedSteps} steps={steps} variant="sidebar" />
    </div>
  );
}

export function OnboardingGuideCard({
  variant = "card", forceVisible = false, onCreateNote, onCaptureLink, onCreateSpace, onOpenToday,
  onDismiss, onAfterDismiss, className,
}: OnboardingGuideCardProps): React.ReactElement | null {
  const { t } = useInkadeTranslation();
  const navigation = useAppNavigation();
  const [dismissed, setDismissed] = useState<boolean>(readDismissedFlag);
  const [completedSteps, setCompletedSteps] = useState<Set<OnboardingStepId>>(readCompletedSteps);
  const openToday = useCallback(() => {
    if (onOpenToday) onOpenToday();
    else navigation.openDaily();
  }, [navigation, onOpenToday]);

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

  const steps = useMemo<readonly OnboardingStepDescriptor[]>(() => [
    {
      id: "firstNote", title: t("library.onboarding.stepNoteTitle"), description: t("library.onboarding.stepNoteDesc"),
      actionLabel: t("library.onboarding.stepNoteAction"), icon: <PencilIcon className="size-3.5 text-primary" />,
      run: () => { markStepCompleted("firstNote", true); (onCreateNote ?? defaultCreateNote)(); },
    },
    {
      id: "firstClip", title: t("library.onboarding.stepClipTitle"), description: t("library.onboarding.stepClipDesc"),
      actionLabel: t("library.onboarding.stepClipAction"), icon: <Link2Icon className="size-3.5 text-primary" />,
      run: () => { markStepCompleted("firstClip", true); (onCaptureLink ?? defaultCaptureLink)(); },
    },
    {
      id: "firstSpace", title: t("library.onboarding.stepSpaceTitle"), description: t("library.onboarding.stepSpaceDesc"),
      actionLabel: t("library.onboarding.stepSpaceAction"), icon: <FolderPlusIcon className="size-3.5 text-primary" />,
      run: () => { markStepCompleted("firstSpace", true); (onCreateSpace ?? defaultCreateSpace)(); },
    },
    {
      id: "todayPage", title: t("library.onboarding.stepTodayTitle"), description: t("library.onboarding.stepTodayDesc"),
      actionLabel: t("library.onboarding.stepTodayAction"), icon: <CalendarIcon className="size-3.5 text-primary" />,
      run: () => { markStepCompleted("todayPage", true); openToday(); },
    },
  ], [t, markStepCompleted, onCreateNote, onCaptureLink, onCreateSpace, openToday]);

  if (dismissed && !forceVisible) return null;
  const progressText = t("library.onboarding.progress", { completed: completedSteps.size, total: steps.length });

  if (variant === "sidebar") {
    return (
      <OnboardingSidebarCompact
        className={className} completedSteps={completedSteps} onDismiss={handleDismiss}
        onToggleStep={markStepCompleted} progressText={progressText} steps={steps}
      />
    );
  }

  return (
    <Card className={cn("border-border bg-card", className)} data-slot="onboarding-guide-card">
      <CardHeader className="gap-2 pb-3 sm:p-5 sm:pb-3">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2">
              <Badge size="sm" variant="info"><SparklesIcon className="size-3" /><span>{t("library.onboarding.badge")}</span></Badge>
              <span className="font-mono text-xs text-muted-foreground tabular-nums">{progressText}</span>
            </div>
            <CardTitle className="text-base">{t("library.onboarding.title")}</CardTitle>
            <CardDescription className="text-xs">{t("library.onboarding.subtitle")}</CardDescription>
            <OnboardingProgressBar completedSteps={completedSteps} steps={steps} variant="card" />
          </div>
          <Button aria-label={t("library.onboarding.dismissAria")} className="shrink-0" onClick={handleDismiss} size="xs" variant="ghost">
            <CloseIcon /><span>{t("library.onboarding.dismiss")}</span>
          </Button>
        </div>
      </CardHeader>
      <CardContent className="pb-5 sm:px-5">
        <OnboardingStepList completedSteps={completedSteps} onToggleStep={markStepCompleted} steps={steps} variant="card" />
      </CardContent>
    </Card>
  );
}
