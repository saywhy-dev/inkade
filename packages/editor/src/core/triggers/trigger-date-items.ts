import type { InkadeTranslate } from "../editor-formatters.ts";
import type { MentionDateCandidate, TriggerCandidate } from "./types.ts";

export type MentionDateTriggerCandidate = Extract<
  TriggerCandidate,
  { readonly triggerKind: "mention-date" }
>;

function toLocalIsoDate(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, "0");
  const d = String(date.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * Generates dynamic Today / Tomorrow / Next Monday ISO dates for `@` mention triggers.
 */
export function computeMentionDateCandidates(
  referenceDate: Date = new Date(),
): readonly MentionDateCandidate[] {
  const today = new Date(
    referenceDate.getFullYear(),
    referenceDate.getMonth(),
    referenceDate.getDate(),
  );
  const tomorrow = new Date(today);
  tomorrow.setDate(today.getDate() + 1);

  const dayOfWeek = today.getDay(); // 0 = Sun, 1 = Mon, ...
  const daysUntilNextMonday = dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
  const nextMonday = new Date(today);
  nextMonday.setDate(today.getDate() + daysUntilNextMonday);

  return [
    { id: "date-today", isoDate: toLocalIsoDate(today) },
    { id: "date-tomorrow", isoDate: toLocalIsoDate(tomorrow) },
    { id: "date-next-monday", isoDate: toLocalIsoDate(nextMonday) },
  ];
}

/**
 * Builds localized `@` date trigger items shared between `RichMarkdownComposer` and `ArticleEditor`.
 */
export function buildMentionDateTriggerItems(
  t: InkadeTranslate,
  referenceDate?: Date,
): readonly MentionDateTriggerCandidate[] {
  return computeMentionDateCandidates(referenceDate).map((entry) => {
    if (entry.id === "date-today") {
      return {
        triggerKind: "mention-date",
        id: entry.id,
        isoDate: entry.isoDate,
        label: t("editor.mentionDateToday", { date: entry.isoDate }),
        description: t("editor.mentionDateTodayDesc", { date: entry.isoDate }),
        keywords: `today 今天 ${entry.isoDate}`,
      };
    }
    if (entry.id === "date-tomorrow") {
      return {
        triggerKind: "mention-date",
        id: entry.id,
        isoDate: entry.isoDate,
        label: t("editor.mentionDateTomorrow", { date: entry.isoDate }),
        description: t("editor.mentionDateTomorrowDesc", { date: entry.isoDate }),
        keywords: `tomorrow 明天 ${entry.isoDate}`,
      };
    }
    return {
      triggerKind: "mention-date",
      id: entry.id,
      isoDate: entry.isoDate,
      label: t("editor.mentionDateNextWeek", { date: entry.isoDate }),
      description: t("editor.mentionDateNextWeekDesc", { date: entry.isoDate }),
      keywords: `next monday 下周 周一 ${entry.isoDate}`,
    };
  });
}
