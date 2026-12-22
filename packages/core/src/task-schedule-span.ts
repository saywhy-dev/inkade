import { InkadeError } from "./errors.ts";
import type { TaskScheduleSlot } from "./types/task.ts";

export interface TaskScheduleSpan {
  readonly scheduledDate: string | null;
  readonly scheduledEndDate: string | null;
}

export interface TaskScheduleFields {
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledEndDate?: string | null | undefined;
  readonly scheduledSlot?: TaskScheduleSlot | null | undefined;
  readonly scheduledStartMin?: number | null | undefined;
  readonly durationMin?: number | null | undefined;
}

export interface ClearTaskSchedulePatch {
  readonly scheduledDate: null;
  readonly scheduledEndDate: null;
  readonly scheduledSlot: null;
  readonly scheduledStartMin: null;
  readonly durationMin: null;
}

export interface TaskInstanceIdentity {
  readonly taskId: string;
  readonly instanceDate?: string | null | undefined;
}

export interface DedupeTaskInstancesOptions<T> {
  /** Return `true` when `candidate` should replace an already-recorded `existing` item. */
  readonly prefer?: ((candidate: T, existing: T) => boolean) | undefined;
}

export interface ResolveSafeTaskSourceExcerptInput {
  readonly sourceSpaceId: string | null | undefined;
  readonly targetSpaceId: string | null | undefined;
  readonly excerpt?: string | null | undefined;
  readonly sourceRef?: string | null | undefined;
  /** Must be explicitly set when copying a quote across spaces or into a wider-visibility target. */
  readonly allowCrossSpaceExcerpt?: boolean | undefined;
  /** Set when the target task is visible to a broader audience than the source document. */
  readonly targetHasBroaderAccess?: boolean | undefined;
}

export type TaskSourceExcerptDecisionReason =
  | "empty_excerpt"
  | "same_space"
  | "explicit_allow"
  | "cross_space_redacted"
  | "broader_target_redacted";

export interface SafeTaskSourceExcerptResult {
  readonly allowed: boolean;
  readonly excerpt: string | null;
  readonly sourceRef: string | null;
  readonly reason: TaskSourceExcerptDecisionReason;
}

const TASK_INSTANCE_DATE_PREFIX_RE = /^(\d{4}-\d{2}-\d{2})/;

function trimToNonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Cross-field invariant for a task's scheduled span: a trailing end date may never precede the
 * scheduled start date. Omitted / `null` bounds always pass; unscheduled tasks cannot span days.
 *
 * Shared by every REST, sync-push, and local-first write schema so validation stays single-sourced.
 */
export function isTaskScheduleSpanValid(span: {
  readonly scheduledDate?: string | null | undefined;
  readonly scheduledEndDate?: string | null | undefined;
}): boolean {
  if (span.scheduledDate == null || span.scheduledEndDate == null) return true;
  return span.scheduledEndDate >= span.scheduledDate;
}

/**
 * Normalizes a persisted task's scheduled span: clearing `scheduledDate` also clears
 * `scheduledEndDate`, and a multi-day span may never end before it starts.
 *
 * Throws `VALIDATION_ERROR` (HTTP 400) instead of silently storing an inverted span.
 */
export function resolveTaskScheduleSpan(input: {
  readonly scheduledDate: string | null;
  readonly scheduledEndDate?: string | null | undefined;
}): TaskScheduleSpan {
  const scheduledEndDate = input.scheduledDate === null ? null : (input.scheduledEndDate ?? null);
  if (!isTaskScheduleSpanValid({ scheduledDate: input.scheduledDate, scheduledEndDate })) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `scheduledEndDate "${scheduledEndDate}" must be on or after scheduledDate "${input.scheduledDate}"`,
      { field: "scheduledEndDate", scheduledDate: input.scheduledDate, scheduledEndDate },
    );
  }
  return { scheduledDate: input.scheduledDate, scheduledEndDate };
}

/**
 * Canonical patch for unscheduling a task without touching `dueDate` or `dueTimeMin`.
 * Uses Inkade's actual `TaskRecord` scheduling columns (`scheduledStartMin`, `durationMin`).
 */
export function buildClearTaskSchedulePatch(): ClearTaskSchedulePatch {
  return {
    scheduledDate: null,
    scheduledEndDate: null,
    scheduledSlot: null,
    scheduledStartMin: null,
    durationMin: null,
  };
}

/**
 * Normalizes a partial schedule update while keeping `dueDate` strictly decoupled:
 * - Clearing `scheduledDate` (`null`) cascades to `scheduledEndDate`, `scheduledSlot`,
 *   `scheduledStartMin`, and `durationMin`, never returning or mutating `dueDate` / `dueTimeMin`.
 * - Non-null multi-day spans enforce `scheduledEndDate >= scheduledDate`.
 */
export function normalizeTaskScheduleUpdate(
  existing: TaskScheduleFields,
  patch: TaskScheduleFields,
): TaskScheduleFields {
  if (patch.scheduledDate === null) {
    return buildClearTaskSchedulePatch();
  }
  const hasSpanUpdate =
    patch.scheduledDate !== undefined || patch.scheduledEndDate !== undefined;
  const normalized: {
    scheduledDate?: string | null;
    scheduledEndDate?: string | null;
    scheduledSlot?: TaskScheduleSlot | null;
    scheduledStartMin?: number | null;
    durationMin?: number | null;
  } = {};
  if (hasSpanUpdate) {
    const span = resolveTaskScheduleSpan({
      scheduledDate:
        patch.scheduledDate !== undefined
          ? patch.scheduledDate
          : (existing.scheduledDate ?? null),
      scheduledEndDate:
        patch.scheduledEndDate !== undefined
          ? patch.scheduledEndDate
          : (existing.scheduledEndDate ?? null),
    });
    if (patch.scheduledDate !== undefined) {
      normalized.scheduledDate = span.scheduledDate;
    }
    if (patch.scheduledEndDate !== undefined || span.scheduledDate === null) {
      normalized.scheduledEndDate = span.scheduledEndDate;
    }
  }
  if (patch.scheduledSlot !== undefined) {
    normalized.scheduledSlot = patch.scheduledSlot;
  }
  if (patch.scheduledStartMin !== undefined) {
    normalized.scheduledStartMin = patch.scheduledStartMin;
  }
  if (patch.durationMin !== undefined) {
    normalized.durationMin = patch.durationMin;
  }
  return normalized;
}

/**
 * Produces the canonical `(taskId, instanceDate)` identity key used to deduplicate recurring
 * projections and yesterday carry-over rows without creating shadow tasks.
 */
export function resolveTaskInstanceKey(
  taskId: string,
  instanceDate?: string | null,
): string {
  const normalizedTaskId = taskId.trim();
  const rawDate = trimToNonEmpty(instanceDate);
  if (!rawDate) return `${normalizedTaskId}::unscheduled`;
  const isoMatch = TASK_INSTANCE_DATE_PREFIX_RE.exec(rawDate);
  return `${normalizedTaskId}::${isoMatch ? isoMatch[1] : rawDate}`;
}

/**
 * Deduplicates task rows or recurring occurrence projections by `(taskId, instanceDate)`.
 * Preserves first-seen order; when `prefer(candidate, existing)` returns `true`, the existing
 * slot is replaced in place (e.g. letting a real `TaskRecord` supersede a virtual preview).
 */
export function dedupeTaskInstances<T>(
  items: readonly T[],
  getIdentity: (item: T) => TaskInstanceIdentity,
  options?: DedupeTaskInstancesOptions<T>,
): T[] {
  const result: T[] = [];
  const indexByKey = new Map<string, number>();
  for (const item of items) {
    const identity = getIdentity(item);
    const key = resolveTaskInstanceKey(identity.taskId, identity.instanceDate);
    const existingIndex = indexByKey.get(key);
    if (existingIndex === undefined) {
      indexByKey.set(key, result.length);
      result.push(item);
      continue;
    }
    const existing = result[existingIndex];
    if (existing !== undefined && options?.prefer?.(item, existing)) {
      result[existingIndex] = item;
    }
  }
  return result;
}

/**
 * Guards against leaking private source document excerpts into a task in a different space
 * or wider visibility scope unless cross-space copying is explicitly allowed.
 * Fails closed when either space ID is missing.
 */
export function resolveSafeTaskSourceExcerpt(
  input: ResolveSafeTaskSourceExcerptInput,
): SafeTaskSourceExcerptResult {
  const sourceRef = trimToNonEmpty(input.sourceRef);
  const excerpt = trimToNonEmpty(input.excerpt);
  if (excerpt === null) {
    return { allowed: true, excerpt: null, sourceRef, reason: "empty_excerpt" };
  }
  const sourceSpace = trimToNonEmpty(input.sourceSpaceId);
  const targetSpace = trimToNonEmpty(input.targetSpaceId);
  const sameSpace = sourceSpace !== null && targetSpace !== null && sourceSpace === targetSpace;
  const targetBroader = input.targetHasBroaderAccess === true;
  if (sameSpace && !targetBroader) {
    return { allowed: true, excerpt, sourceRef, reason: "same_space" };
  }
  if (input.allowCrossSpaceExcerpt === true) {
    return { allowed: true, excerpt, sourceRef, reason: "explicit_allow" };
  }
  return {
    allowed: false,
    excerpt: null,
    sourceRef,
    reason: targetBroader ? "broader_target_redacted" : "cross_space_redacted",
  };
}
