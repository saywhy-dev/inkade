import { formatClockSeconds, formatDurationMs } from "@inkade/core";
import type { useInkadeTranslation } from "@inkade/i18n";
import { format } from "date-fns";

export type SharedI18nTranslateFn = ReturnType<typeof useInkadeTranslation>["t"];

export { formatClockSeconds, formatDurationMs };

/**
 * Formats estimated task duration for compact badges and popovers
 * (`1h` / `1.5h` on 30-minute multiples >= 60m, otherwise minutes).
 */
export function formatTaskDurationLabel(
  durationMin: number,
  t: SharedI18nTranslateFn,
): string {
  if (durationMin >= 60 && durationMin % 30 === 0) {
    const hours = Number((durationMin / 60).toFixed(1));
    return t("tasks.durationHours", { hours });
  }
  return t("tasks.durationMinutes", { minutes: durationMin });
}

/**
 * Formats an identifier prefix (`8` chars by default) for compact audit/thread displays.
 */
export function formatShortId(id: string, length = 8): string {
  return id.slice(0, length);
}

/**
 * Formats an agent step/run millisecond duration via shared core & i18n keys.
 */
export function formatElapsedDuration(
  ms: number,
  t: SharedI18nTranslateFn,
): string {
  if (!Number.isFinite(ms) || ms <= 0) {
    return t("agentControl.stepDurationMs", { ms: 0 });
  }
  const safeMs = Math.round(ms);
  if (safeMs < 1000) {
    return t("agentControl.stepDurationMs", { ms: safeMs });
  }
  if (safeMs < 60_000) {
    return t("agentControl.stepDurationSec", { sec: (safeMs / 1000).toFixed(1) });
  }
  return formatDurationMs(safeMs);
}

/**
 * Formats approval countdown remaining milliseconds as `MM:SS`.
 */
export function formatCountdownMmSs(remainingMs: number): string {
  if (!Number.isFinite(remainingMs) || remainingMs <= 0) {
    return "00:00";
  }
  return formatClockSeconds(Math.ceil(remainingMs / 1000));
}

export function roundToTwoDecimals(value: number): number {
  return Number(value.toFixed(2));
}

/**
 * Formats an ISO timestamp as UTC `YYYY-MM-DD HH:mm` (acyclic helper for `agents/` & audit logs).
 */
export function formatIsoFullTimestamp(iso: string): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return /^\d{4}-\d{2}-\d{2}/.exec(iso)?.[0] ?? iso;
  return parsed.toISOString().slice(0, 16).replace("T", " ");
}

/**
 * Formats an ISO timestamp as local `HH:mm` (acyclic helper for `agents/`).
 */
export function formatLocalHmTimestamp(iso: string): string {
  if (!iso) return "";
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return format(parsed, "HH:mm");
}
