import type { AdeThreadStatus } from "@inkade/core";
import { ADE_STATUS_META } from "@inkade/editor/core";
import type { useInkadeTranslation } from "@inkade/i18n";

export type AdeStatusLabelLength = "short" | "full";

type AdeStatusLabelKey =
  | (typeof ADE_STATUS_META)[AdeThreadStatus]["labelKey"]
  | "common.statusWaitingShort";

const SHORT_ADE_STATUS_LABEL_KEYS: Readonly<Record<AdeThreadStatus, AdeStatusLabelKey>> = {
  waiting_input: "common.statusWaitingShort",
  running: ADE_STATUS_META.running.labelKey,
  queued: ADE_STATUS_META.queued.labelKey,
  failed: ADE_STATUS_META.failed.labelKey,
  completed: ADE_STATUS_META.completed.labelKey,
  archived: ADE_STATUS_META.archived.labelKey,
  canceled: ADE_STATUS_META.canceled.labelKey,
  expired: ADE_STATUS_META.expired.labelKey,
};

/**
 * Resolves the localized label for an `AdeThreadStatus` across compact badges (`short`)
 * and detail panels (`full`), keeping full-length labels aligned with `@inkade/editor/core`.
 */
export function getAdeStatusLabel(
  status: AdeThreadStatus,
  t: ReturnType<typeof useInkadeTranslation>["t"],
  length: AdeStatusLabelLength = "short",
): string {
  const key =
    length === "full" ? ADE_STATUS_META[status].labelKey : SHORT_ADE_STATUS_LABEL_KEYS[status];
  return t(key);
}
