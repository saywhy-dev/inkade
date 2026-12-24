import {
  formatScheduledStartMin,
  type ResolvedTaskCreateIntent,
  type TaskCreateContextDefaults,
} from "@inkade/core";
import { resolveTaskCreateIntent } from "@inkade/core/schedule-runtime";
import { formatTaskDurationLabel, type SharedI18nTranslateFn } from "../../shared/formatters.ts";

export interface ResolveTaskComposerIntentInput {
  readonly rawText: string;
  readonly referenceDate: string;
  readonly contextDefaults?: Partial<TaskCreateContextDefaults> | undefined;
  readonly explicitOverrides?: Partial<TaskCreateContextDefaults> | undefined;
  readonly dismissedTokenIds?: readonly string[] | undefined;
}

/**
 * Resolves the live task-creation intent of a composer on top of `@inkade/core`'s single pipeline.
 *
 * Core infers "today" whenever a bare time/slot/recurrence phrase exists (`09:00`, `下午`, `每天`)
 * because it has no idea which surface is asking. Inside a composer the surrounding context owns
 * that day (Daily date, Board column target, Tomorrow group, Agenda slot), so an *inferred*
 * reference date never beats an explicit context date. A typed date token (`@today`, `明天`,
 * `2026-12-12`) or an explicit override still wins, matching the documented precedence.
 */
export function resolveTaskComposerIntent(
  input: ResolveTaskComposerIntentInput,
): ResolvedTaskCreateIntent {
  const intent = resolveTaskCreateIntent({
    rawText: input.rawText,
    referenceDate: input.referenceDate,
    ...(input.contextDefaults ? { contextDefaults: input.contextDefaults } : {}),
    ...(input.explicitOverrides ? { explicitOverrides: input.explicitOverrides } : {}),
    ...(input.dismissedTokenIds?.length ? { dismissedTokenIds: input.dismissedTokenIds } : {}),
  });
  const contextDate = input.contextDefaults?.scheduledDate;
  if (contextDate === undefined) return intent;
  if (input.explicitOverrides?.scheduledDate !== undefined) return intent;
  if (intent.fields.scheduledDate !== input.referenceDate) return intent;
  if (intent.activeTokens.some((token) => token.kind === "scheduledDate")) return intent;
  return { ...intent, fields: { ...intent.fields, scheduledDate: contextDate } };
}

/** `14:00 – 15:30 · 1h 30m` label for locked Agenda slot / Document popover composers. */
export function formatTaskComposerTimeRange(
  startMin: number,
  durationMin: number | null,
  t: SharedI18nTranslateFn,
): string {
  const start = formatScheduledStartMin(startMin);
  const end = formatScheduledStartMin(Math.min(1439, startMin + (durationMin ?? 0)));
  return t("taskComposer.timeRange", {
    start,
    end,
    duration: formatTaskDurationLabel(durationMin ?? 0, t),
  });
}
