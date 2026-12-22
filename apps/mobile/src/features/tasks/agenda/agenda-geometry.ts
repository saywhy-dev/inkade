import type { TaskScheduleSlot } from "@inkade/core";

/**
 * Pure minute-space geometry for the native Mobile Agenda timeline.
 *
 * Zero React Native / DOM dependencies: the vertical grid is a plain linear map from
 * minutes-after-midnight to pixels, so every projection and conflict lane is unit tested
 * without a renderer.
 */

/** First minute rendered by the hourly grid (06:00). */
export const AGENDA_DAY_START_MIN = 6 * 60;
/** Last minute rendered by the hourly grid (23:00). */
export const AGENDA_DAY_END_MIN = 23 * 60;
/** Pixel height of one hour row. */
export const AGENDA_HOUR_HEIGHT = 60;
/** Minimum touch-visible height for very short blocks. */
export const AGENDA_MIN_BLOCK_HEIGHT = 24;
/** Duration assumed for scheduled tasks that only carry a start minute. */
export const AGENDA_DEFAULT_DURATION_MIN = 30;
/** Snap granularity for taps and quick rescheduling. */
const AGENDA_SLOT_STEP_MIN = 15;
/** Minimum horizontal travel before a swipe pages the agenda range. */
const AGENDA_SWIPE_THRESHOLD_PX = 44;
/** Working-hours dimming window start (09:00). */
export const AGENDA_WORK_START_MIN = 9 * 60;
/** Working-hours dimming window end (18:00). */
export const AGENDA_WORK_END_MIN = 18 * 60;

/** Hour marks 06:00..23:00 inclusive (labels use all but the last, rules use all). */
export const AGENDA_HOUR_MARKS = Array.from(
  { length: (AGENDA_DAY_END_MIN - AGENDA_DAY_START_MIN) / 60 + 1 },
  (_, index) => AGENDA_DAY_START_MIN / 60 + index,
);

export type AgendaRangeMode = "day" | "three-day";

export interface AgendaSchedulePatch {
  readonly scheduledDate: string | null;
  readonly scheduledEndDate?: string | null | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | null | undefined;
  readonly scheduledStartMin: number | null;
  readonly durationMin: number | null;
}

/** Minute interval used by conflict-lane packing. */
export interface AgendaLaneInterval {
  readonly startMin: number;
  readonly endMin: number;
}

export interface AgendaLanePlacement {
  readonly laneIndex: number;
  readonly laneCount: number;
}

export interface AgendaBlockFrame {
  readonly top: number;
  readonly height: number;
  readonly startMin: number;
  readonly endMin: number;
  readonly clippedBefore: boolean;
  readonly clippedAfter: boolean;
}

export interface AgendaFreeSlotOptions {
  readonly durationMin: number;
  readonly earliestMin: number;
  readonly latestMin: number;
  readonly stepMin?: number | undefined;
}

function clampAgendaMinute(minute: number): number {
  if (minute < AGENDA_DAY_START_MIN) return AGENDA_DAY_START_MIN;
  if (minute > AGENDA_DAY_END_MIN) return AGENDA_DAY_END_MIN;
  return minute;
}

function snapAgendaMinuteUp(minute: number, stepMin: number = AGENDA_SLOT_STEP_MIN): number {
  const step = Math.max(1, Math.floor(stepMin));
  return Math.ceil(minute / step) * step;
}

/**
 * Maps a horizontal pan delta to a range step: swiping left advances, swiping right goes back.
 * Returns 0 while the gesture stays below the activation threshold.
 */
export function resolveAgendaSwipeDirection(
  dx: number,
  threshold: number = AGENDA_SWIPE_THRESHOLD_PX,
): -1 | 1 | 0 {
  if (dx <= -threshold) return 1;
  if (dx >= threshold) return -1;
  return 0;
}

/** Clamps and snaps a minute onto the draft grid. */
export function snapAgendaMinute(minute: number, stepMin: number = AGENDA_SLOT_STEP_MIN): number {
  const snapped = Math.round(minute / Math.max(1, stepMin)) * Math.max(1, stepMin);
  return clampAgendaMinute(snapped);
}

/** Converts a minute-after-midnight into a pixel offset inside the hourly grid. */
export function agendaMinuteToOffset(minute: number): number {
  return ((clampAgendaMinute(minute) - AGENDA_DAY_START_MIN) / 60) * AGENDA_HOUR_HEIGHT;
}

/**
 * Projects a task/event interval into a clamped pixel frame. Short blocks receive a
 * minimum height so they stay tappable; the underlying `startMin`/`endMin` stay exact.
 */
export function computeAgendaBlockFrame(
  startMin: number,
  durationMin: number,
): AgendaBlockFrame {
  const clippedStart = startMin < AGENDA_DAY_START_MIN;
  const rawEnd = startMin + Math.max(1, durationMin);
  const start = clampAgendaMinute(startMin);
  const end = clampAgendaMinute(Math.max(start, rawEnd));
  const top = agendaMinuteToOffset(start);
  const naturalHeight = agendaMinuteToOffset(end) - top;
  return {
    top,
    height: Math.max(AGENDA_MIN_BLOCK_HEIGHT, naturalHeight),
    startMin: start,
    endMin: end,
    clippedBefore: clippedStart,
    clippedAfter: rawEnd > AGENDA_DAY_END_MIN,
  };
}

interface LaneClusterEntry<T> {
  readonly block: T;
  readonly laneIndex: number;
}

function flushLaneCluster<T>(
  cluster: readonly LaneClusterEntry<T>[],
): readonly (T & AgendaLanePlacement)[] {
  if (cluster.length === 0) return [];
  const laneCount = cluster.reduce(
    (max, entry) => Math.max(max, entry.laneIndex + 1),
    0,
  );
  return cluster.map((entry) => ({ ...entry.block, laneIndex: entry.laneIndex, laneCount }));
}

/**
 * Greedy interval partitioning: overlapping blocks get stable sibling lanes with a
 * per-cluster `laneCount`, so two overlapping meetings render side by side while an
 * unrelated later block still uses the full width.
 */
export function assignAgendaLanes<T extends AgendaLaneInterval>(
  blocks: readonly T[],
): readonly (T & AgendaLanePlacement)[] {
  const sorted = [...blocks].sort((a, b) => {
    if (a.startMin !== b.startMin) return a.startMin - b.startMin;
    if (a.endMin !== b.endMin) return b.endMin - a.endMin;
    return 0;
  });

  const placed: (T & AgendaLanePlacement)[] = [];
  let cluster: LaneClusterEntry<T>[] = [];
  let laneEnds: number[] = [];
  let clusterEnd = Number.NEGATIVE_INFINITY;

  for (const block of sorted) {
    if (cluster.length > 0 && block.startMin >= clusterEnd) {
      placed.push(...flushLaneCluster(cluster));
      cluster = [];
      laneEnds = [];
      clusterEnd = Number.NEGATIVE_INFINITY;
    }

    let laneIndex = laneEnds.findIndex((end) => end <= block.startMin);
    if (laneIndex === -1) {
      laneIndex = laneEnds.length;
      laneEnds.push(block.endMin);
    } else {
      laneEnds[laneIndex] = block.endMin;
    }
    clusterEnd = Math.max(clusterEnd, block.endMin);
    cluster.push({ block, laneIndex });
  }
  placed.push(...flushLaneCluster(cluster));
  return placed;
}

/**
 * Finds the first aligned free slot that fits `durationMin` between `earliestMin` and
 * `latestMin`, skipping every occupied interval.
 */
export function findAgendaFreeStartMin(
  blocks: readonly AgendaLaneInterval[],
  options: AgendaFreeSlotOptions,
): number | null {
  const duration = Math.max(1, options.durationMin);
  const step = Math.max(1, Math.floor(options.stepMin ?? AGENDA_SLOT_STEP_MIN));
  const earliest = snapAgendaMinuteUp(
    Math.max(AGENDA_DAY_START_MIN, options.earliestMin),
    step,
  );
  const latest = Math.min(AGENDA_DAY_END_MIN, options.latestMin);
  const occupied = [...blocks].sort((a, b) => a.startMin - b.startMin);

  for (let candidate = earliest; candidate + duration <= latest; candidate += step) {
    const overlaps = occupied.some(
      (block) => block.startMin < candidate + duration && block.endMin > candidate,
    );
    if (!overlaps) return candidate;
  }
  return null;
}
