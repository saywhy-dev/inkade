import type { DocumentId, Space, SpaceId, TaskScheduleSlot } from "@inkade/core";
import type { DailyFocusRailTaskEntry } from "./types.ts";

export type { DailyFocusRailTaskEntry };

export type DailyScheduleBucketKey = TaskScheduleSlot | "unslotted";

export interface VisibleScheduleGroup {
  readonly slot: DailyScheduleBucketKey;
  readonly entries: readonly DailyFocusRailTaskEntry[];
}

export type DailyScheduleSlotLabelKey =
  | "daily.scheduleSlotMorning"
  | "daily.scheduleSlotAfternoon"
  | "daily.scheduleSlotEvening"
  | "daily.scheduleSlotToday";

const DAILY_SCHEDULE_SLOT_LABEL_KEYS: Readonly<Record<DailyScheduleBucketKey, DailyScheduleSlotLabelKey>> = {
  morning: "daily.scheduleSlotMorning",
  afternoon: "daily.scheduleSlotAfternoon",
  evening: "daily.scheduleSlotEvening",
  unslotted: "daily.scheduleSlotToday",
};

export function getDailyScheduleSlotLabelKey(slot: DailyScheduleBucketKey): DailyScheduleSlotLabelKey {
  return DAILY_SCHEDULE_SLOT_LABEL_KEYS[slot];
}

const DAILY_SLOT_ORDER: readonly DailyScheduleBucketKey[] = ["morning", "afternoon", "evening", "unslotted"];

/**
 * Flattens schedule buckets into one deterministic, readable today-first list.
 */
export function flattenScheduleEntries(
  scheduleBuckets: Readonly<Record<DailyScheduleBucketKey, readonly DailyFocusRailTaskEntry[]>>,
  hasScheduledBlocks: boolean,
): readonly DailyFocusRailTaskEntry[] {
  const visibleSlots: readonly DailyScheduleBucketKey[] = hasScheduledBlocks
    ? DAILY_SLOT_ORDER
    : ["unslotted"];
  return visibleSlots.flatMap((slot) => [...scheduleBuckets[slot]]);
}

/**
 * Finds the most recent non-trashed outline document strictly preceding `currentDate`.
 */
export function findPrevRolloverDocId(
  outlineDocs: readonly { id: DocumentId; dailyDate: string | null; trashedAt: string | null }[],
  currentDate: string,
): DocumentId | null {
  const candidates = outlineDocs
    .filter((d) => d.trashedAt === null && d.dailyDate !== null && d.dailyDate < currentDate)
    .sort((a, b) => (b.dailyDate ?? "").localeCompare(a.dailyDate ?? ""));
  return candidates[0]?.id ?? null;
}

/**
 * Pre-slices focus rail tasks across schedule slots up to `limit` without mutating counters during render.
 */
export function buildVisibleScheduleGroups(
  scheduleBuckets: Readonly<Record<DailyScheduleBucketKey, readonly DailyFocusRailTaskEntry[]>>,
  hasScheduledBlocks: boolean,
  limit = 10,
): readonly VisibleScheduleGroup[] {
  const visibleSlots: readonly DailyScheduleBucketKey[] = hasScheduledBlocks
    ? DAILY_SLOT_ORDER.filter((slot) => scheduleBuckets[slot].length > 0)
    : ["unslotted"];

  const groups: VisibleScheduleGroup[] = [];
  let remaining = limit;
  for (const slot of visibleSlots) {
    if (remaining <= 0) break;
    const sliced = scheduleBuckets[slot].slice(0, remaining);
    if (sliced.length === 0) continue;
    remaining -= sliced.length;
    groups.push({ slot, entries: sliced });
  }
  return groups;
}

/**
 * Indexes workspace spaces by ID for O(1) lookup inside list/rail rows.
 */
export function indexSpacesById(spaces: readonly Space[]): ReadonlyMap<SpaceId, Space> {
  return new Map(spaces.map((space) => [space.id, space]));
}
