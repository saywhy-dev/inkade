import { BRIEFING_EXECUTION_PATHS, TASK_RECURRENCE_RULES } from "@inkade/core";
import type {
  AdeThreadBinding,
  ApiTokenRecord,
  BriefingJobId,
  Space,
  SpaceId,
} from "@inkade/core";
import { useInkadeLocale, useInkadeTranslation } from "@inkade/i18n";
import {
  Button,
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
  Input,
  OptionalSelect,
  SegmentedControl,
  SegmentedControlItem,
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  Textarea,
  TimePicker,
} from "@inkade/ui";
import type React from "react";
import { useMemo } from "react";
import { isImeReactKeyEvent } from "../../lib/shortcuts.ts";
import {
  buildCronFromSimpleSchedule,
  type SimpleBriefingScheduleFrequency,
  computeNextBriefingOccurrence,
  formatTimeInputValue,
  parseCronToSimpleSchedule,
  parseTimeInputValue,
} from "./briefing-schedule.ts";
import { BriefingSourcesSection, BriefingTargetSection } from "./BriefingDialogSections.tsx";
import type { BriefingDraftState, useBriefingJobs } from "./useBriefingJobs.ts";

export interface BriefingJobDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly editingJobId: BriefingJobId | null;
  readonly draft: BriefingDraftState;
  readonly setDraft: React.Dispatch<React.SetStateAction<BriefingDraftState>>;
  readonly isAdmin: boolean;
  readonly activeTokens: readonly ApiTokenRecord[];
  readonly activeBindings: readonly AdeThreadBinding[];
  readonly activeSpaces: readonly Space[];
  readonly defaultArticleSpaceId: SpaceId | null;
  readonly contextPacks: ReturnType<typeof useBriefingJobs>["contextPacks"];
  readonly savingPending: boolean;
  readonly onSave: (e: React.FormEvent) => Promise<void>;
}

function BriefingIdentityFields({
  draft,
  setDraft,
}: Pick<BriefingJobDialogProps, "draft" | "setDraft">): React.ReactElement {
  const { t } = useInkadeTranslation();
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-medium text-foreground">{t("briefings.fieldName")}</span>
        <Input onChange={(e) => setDraft((p) => ({ ...p, name: e.target.value }))} placeholder={t("briefings.fieldNamePlaceholder")} required size="sm" value={draft.name} />
      </label>
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-medium text-foreground">{t("briefings.fieldDesc")}</span>
        <Input onChange={(e) => setDraft((p) => ({ ...p, description: e.target.value }))} placeholder={t("briefings.fieldDescPlaceholder")} size="sm" value={draft.description} />
      </label>
    </div>
  );
}

function BriefingPlainScheduleFields({
  draft,
  setDraft,
}: Pick<BriefingJobDialogProps, "draft" | "setDraft">): React.ReactElement {
  const { t } = useInkadeTranslation();
  const { locale } = useInkadeLocale();
  const parsed = useMemo(() => parseCronToSimpleSchedule(draft.cronExpr), [draft.cronExpr]);
  const nextRunText = useMemo(
    () => computeNextBriefingOccurrence(draft.cronExpr, draft.timezone, locale),
    [draft.cronExpr, draft.timezone, locale],
  );
  const weekdayOptions = useMemo(
    () =>
      [1, 2, 3, 4, 5, 6, 0].map((day) => ({
        value: String(day),
        label: new Intl.DateTimeFormat(locale, { weekday: "short", timeZone: "UTC" }).format(
          new Date(Date.UTC(2024, 0, 7 + day)),
        ),
      })),
    [locale],
  );

  const applyFrequency = (nextFreq: SimpleBriefingScheduleFrequency): void => {
    const nextCron = buildCronFromSimpleSchedule({
      frequency: nextFreq,
      hour: parsed.hour ?? 9,
      minute: parsed.minute ?? 0,
      weekday: parsed.weekday,
    });
    setDraft((p) => ({ ...p, cronExpr: nextCron }));
  };
  const isCustom = parsed.frequency === "custom";
  let timePickerValue = "";
  if (parsed.frequency === "custom") {
    if (parsed.hour !== null && parsed.minute !== null) {
      timePickerValue = formatTimeInputValue(parsed.hour, parsed.minute);
    }
  } else {
    timePickerValue = formatTimeInputValue(parsed.hour, parsed.minute);
  }

  const tzLabel = draft.timezone.trim();
  const displayTz = tzLabel.length > 0 ? tzLabel : "UTC";

  return (
    <div
      className="flex flex-col gap-2.5 rounded-lg border border-border/70 bg-muted/20 p-3 text-xs"
      data-testid="briefing-plain-schedule"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium text-foreground">{t("settings.briefingScheduleTitle")}</span>
        {isCustom ? (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[11px] text-muted-foreground">
              {t("settings.briefingScheduleFreqCustom")}
            </span>
            <Button
              data-testid="briefing-custom-to-simple"
              onClick={() => applyFrequency("daily")}
              size="xs"
              type="button"
              variant="outline"
            >
              {t("settings.briefingScheduleSwitchToSimple")}
            </Button>
          </div>
        ) : null}
      </div>

      <SegmentedControl className="w-full" size="sm">
        <SegmentedControlItem
          className="flex-1 justify-center"
          data-testid="briefing-freq-daily"
          disabled={isCustom}
          onClick={() => applyFrequency("daily")}
          pressed={parsed.frequency === "daily"}
        >
          {t("settings.briefingScheduleFreqDaily")}
        </SegmentedControlItem>
        <SegmentedControlItem
          className="flex-1 justify-center"
          data-testid="briefing-freq-weekdays"
          disabled={isCustom}
          onClick={() => applyFrequency("weekdays")}
          pressed={parsed.frequency === "weekdays"}
        >
          {t("settings.briefingScheduleFreqWeekdays")}
        </SegmentedControlItem>
        <SegmentedControlItem
          className="flex-1 justify-center"
          data-testid="briefing-freq-weekly"
          disabled={isCustom}
          onClick={() => applyFrequency("weekly")}
          pressed={parsed.frequency === "weekly"}
        >
          {t("settings.briefingScheduleFreqWeekly")}
        </SegmentedControlItem>
      </SegmentedControl>

      <div className="grid gap-2.5 sm:grid-cols-3">
        {parsed.frequency === "weekly" ? (
          <div className="flex flex-col gap-1">
            <span className="text-[11px] text-muted-foreground">{t("settings.briefingScheduleWeekdayLabel")}</span>
            <Select
              onValueChange={(val) => {
                if (!val || parsed.frequency !== "weekly") return;
                const nextCron = buildCronFromSimpleSchedule({
                  frequency: TASK_RECURRENCE_RULES.byKey.Weekly,
                  hour: parsed.hour,
                  minute: parsed.minute,
                  weekday: Number(val),
                });
                setDraft((p) => ({ ...p, cronExpr: nextCron }));
              }}
              value={String(parsed.weekday)}
            >
              <SelectTrigger aria-label={t("settings.briefingScheduleWeekdayLabel")} size="sm">
                <SelectValue>
                  {weekdayOptions.find((o) => o.value === String(parsed.weekday))?.label}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup>
                {weekdayOptions.map((opt) => (
                  <SelectItem key={opt.value} value={opt.value}>{opt.label}</SelectItem>
                ))}
              </SelectPopup>
            </Select>
          </div>
        ) : null}

        <label className="flex flex-col gap-1">
          <span className="text-[11px] text-muted-foreground">{t("settings.briefingScheduleTimeLabel")}</span>
          <TimePicker
            ariaLabel={t("settings.briefingScheduleTimeLabel")}
            clearable={false}
            disabled={isCustom}
            onChange={(nextVal) => {
              if (parsed.frequency === "custom") return;
              const nextTime = parseTimeInputValue(nextVal);
              if (!nextTime) return;
              setDraft((p) => ({
                ...p,
                cronExpr: buildCronFromSimpleSchedule({
                  frequency: parsed.frequency,
                  hour: nextTime.hour,
                  minute: nextTime.minute,
                  weekday: parsed.weekday,
                }),
              }));
            }}
            size="sm"
            stepMinutes={15}
            testId="briefing-schedule-time"
            value={timePickerValue}
          />
        </label>

        <label className={parsed.frequency === "weekly" ? "flex flex-col gap-1" : "flex flex-col gap-1 sm:col-span-2"}>
          <span className="text-[11px] text-muted-foreground">{t("briefings.fieldTimezone")}</span>
          <Input
            aria-label={t("briefings.fieldTimezone")}
            onChange={(e) => setDraft((p) => ({ ...p, timezone: e.target.value }))}
            placeholder={t("briefings.fieldTimezonePlaceholder")}
            size="sm"
            value={draft.timezone}
          />
        </label>
      </div>

      <p className="text-[11px] text-muted-foreground" data-testid="briefing-next-run-preview">
        {nextRunText
          ? t("settings.briefingScheduleNextPreview", {
              time: nextRunText,
              tz: displayTz,
            })
          : t("settings.briefingScheduleCustomPreview")}
      </p>
    </div>
  );
}

function BriefingAdvancedFields({
  draft,
  setDraft,
  isAdmin,
  activeTokens,
  activeBindings,
  activeSpaces,
  defaultArticleSpaceId,
  contextPacks,
}: Pick<
  BriefingJobDialogProps,
  "draft" | "setDraft" | "isAdmin" | "activeTokens" | "activeBindings" | "activeSpaces" | "defaultArticleSpaceId" | "contextPacks"
>): React.ReactElement {
  const { t } = useInkadeTranslation();

  return (
    <div className="flex flex-col gap-3.5 pt-2">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-foreground">{t("briefings.fieldCron")}</span>
          <Input onChange={(e) => setDraft((p) => ({ ...p, cronExpr: e.target.value }))} placeholder={t("briefings.fieldCronPlaceholder")} required size="sm" value={draft.cronExpr} />
        </label>
        <div className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-foreground">{t("briefings.fieldExecutionPath")}</span>
          <div className="flex flex-wrap gap-1.5">
            <Button onClick={() => setDraft((p) => ({ ...p, executionPath: BRIEFING_EXECUTION_PATHS.byKey.BuiltinRag }))} size="xs" type="button" variant={draft.executionPath === BRIEFING_EXECUTION_PATHS.byKey.BuiltinRag ? "default" : "outline"}>{t("briefings.pathBuiltinRag")}</Button>
            <Button onClick={() => setDraft((p) => ({ ...p, executionPath: BRIEFING_EXECUTION_PATHS.byKey.ExternalAde }))} size="xs" type="button" variant={draft.executionPath === BRIEFING_EXECUTION_PATHS.byKey.ExternalAde ? "default" : "outline"}>{t("briefings.pathExternalAde")}</Button>
          </div>
        </div>
      </div>
      {isAdmin ? (
        <div className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-foreground">{t("briefings.fieldTokenPolicy")}</span>
          <OptionalSelect
            emptyLabel={t("briefings.fieldTokenPolicyNone")}
            onValueChange={(next) => setDraft((p) => ({ ...p, tokenRuleId: next }))}
            options={activeTokens.map((tk) => ({ value: tk.id, label: `${tk.name} (${tk.tokenPrefix}…)` }))}
            size="sm"
            value={draft.tokenRuleId}
          />
          <span className="text-[11px] text-muted-foreground">{t("briefings.tokenPolicyHint")}</span>
        </div>
      ) : null}
      {draft.executionPath === BRIEFING_EXECUTION_PATHS.byKey.ExternalAde ? (
        <div className="flex flex-col gap-1 text-xs">
          <span className="font-medium text-foreground">{t("briefings.fieldBinding")}</span>
          <OptionalSelect
            emptyLabel={t("briefings.fieldBindingNone")}
            onValueChange={(next) => setDraft((p) => ({ ...p, bindingId: next }))}
            options={activeBindings.map((b) => ({ value: b.id, label: `${b.title} (${b.adeKind})` }))}
            size="sm"
            value={draft.bindingId}
          />
        </div>
      ) : null}
      <label className="flex flex-col gap-1 text-xs">
        <span className="font-medium text-foreground">{t("briefings.fieldPrompt")}</span>
        <Textarea className="min-h-20 text-xs" onChange={(e) => setDraft((p) => ({ ...p, promptTemplate: e.target.value }))} placeholder={t("briefings.fieldPromptPlaceholder")} required value={draft.promptTemplate} />
      </label>
      <BriefingSourcesSection activeSpaces={activeSpaces} contextPacks={contextPacks} draft={draft} setDraft={setDraft} />
      <BriefingTargetSection activeSpaces={activeSpaces} defaultArticleSpaceId={defaultArticleSpaceId} draft={draft} setDraft={setDraft} />
    </div>
  );
}

export function BriefingJobDialog({
  open,
  onOpenChange,
  editingJobId,
  draft,
  setDraft,
  isAdmin,
  activeTokens,
  activeBindings,
  activeSpaces,
  defaultArticleSpaceId,
  contextPacks,
  savingPending,
  onSave,
}: BriefingJobDialogProps): React.ReactElement {
  const { t } = useInkadeTranslation();
  const missingSourceSpaces = !draft.sourceAllSpaces && draft.sourceSpaceIds.length === 0;

  return (
    <Dialog onOpenChange={onOpenChange} open={open}>
      <DialogPopup className="max-w-2xl">
        <form
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
          onKeyDown={(e) => {
            if (e.key === "Enter" && isImeReactKeyEvent(e)) e.preventDefault();
          }}
          onSubmit={(e) => {
            if (missingSourceSpaces) {
              e.preventDefault();
              return;
            }
            void onSave(e);
          }}
        >
          <DialogHeader>
            <DialogTitle>{editingJobId ? t("briefings.dialogEditTitle") : t("briefings.dialogCreateTitle")}</DialogTitle>
            <DialogDescription>{t("briefings.dialogSubtitle")}</DialogDescription>
          </DialogHeader>
          <DialogPanel className="flex flex-col gap-3.5">
            <BriefingIdentityFields draft={draft} setDraft={setDraft} />
            <BriefingPlainScheduleFields draft={draft} setDraft={setDraft} />
            <details className="rounded-lg border border-border/70 bg-muted/15 px-3 py-2" data-slot="briefing-advanced-config">
              <summary className="cursor-pointer text-xs font-medium text-foreground">
                {t("briefings.advancedTitle")}
              </summary>
              <p className="mt-1 text-[11px] leading-relaxed text-muted-foreground">
                {t("briefings.advancedDesc")}
              </p>
              <BriefingAdvancedFields
                activeBindings={activeBindings}
                activeSpaces={activeSpaces}
                activeTokens={activeTokens}
                contextPacks={contextPacks}
                defaultArticleSpaceId={defaultArticleSpaceId}
                draft={draft}
                isAdmin={isAdmin}
                setDraft={setDraft}
              />
            </details>
          </DialogPanel>
          <DialogFooter>
            <Button onClick={() => onOpenChange(false)} size="sm" type="button" variant="ghost">{t("briefings.cancelBtn")}</Button>
            <Button disabled={missingSourceSpaces} loading={savingPending} size="sm" type="submit" variant="default">{editingJobId ? t("briefings.saveUpdateBtn") : t("briefings.saveCreateBtn")}</Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
