import { RRuleTemporal } from "rrule-temporal";
import { Temporal } from "temporal-polyfill";
import type { IcsDuration, IcsEvent, IcsRecurrenceRule } from "ts-ics";
import type { CalendarEventCacheRecord, CalendarEventInstance } from "@inkade/core";

export const MAX_ICS_BYTES = 5 * 1024 * 1024;
export const ICS_FETCH_TIMEOUT_MS = 15_000;
const MAX_RRULE_INSTANCES_PER_EVENT = 500;

export type CachedEventInput = Omit<
  CalendarEventCacheRecord,
  "id" | "subscriptionId" | "workspaceId" | "updatedAt"
>;

export type CachedCalendarEventWithMeta = CalendarEventCacheRecord & {
  readonly subscriptionName: string;
  readonly color: string;
};

export function normalizeCalendarFeedUrl(rawUrl: string): string {
  return rawUrl.trim().replace(/^webcal:\/\//i, "https://");
}

function durationToMilliseconds(duration?: IcsDuration): number {
  if (!duration) return 60 * 60 * 1000;
  const totalSeconds =
    (duration.weeks ?? 0) * 7 * 86400 +
    (duration.days ?? 0) * 86400 +
    (duration.hours ?? 0) * 3600 +
    (duration.minutes ?? 0) * 60 +
    (duration.seconds ?? 0);
  return Math.max(totalSeconds * 1000, 15 * 60 * 1000);
}

function serializeIcsRrule(rule?: IcsRecurrenceRule): string | null {
  if (!rule?.frequency) return null;
  const parts: string[] = [`FREQ=${rule.frequency}`];
  if (rule.interval && rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.count) parts.push(`COUNT=${rule.count}`);
  if (rule.until?.date) {
    const iso = rule.until.date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
    parts.push(`UNTIL=${iso}`);
  }
  if (rule.byDay && rule.byDay.length > 0) {
    parts.push(`BYDAY=${rule.byDay.map((d) => `${d.occurrence ?? ""}${d.day}`).join(",")}`);
  }
  if (rule.byMonth && rule.byMonth.length > 0) {
    parts.push(`BYMONTH=${rule.byMonth.join(",")}`);
  }
  if (rule.byMonthday && rule.byMonthday.length > 0) {
    parts.push(`BYMONTHDAY=${rule.byMonthday.join(",")}`);
  }
  if (rule.bySetPos && rule.bySetPos.length > 0) {
    parts.push(`BYSETPOS=${rule.bySetPos.join(",")}`);
  }
  if (rule.workweekStart) {
    parts.push(`WKST=${rule.workweekStart}`);
  }
  return parts.join(";");
}

function formatZonedCompactStamp(isoString: string, timeZone: string): string {
  const inst = Temporal.Instant.from(isoString);
  return inst
    .toZonedDateTimeISO(timeZone)
    .toPlainDateTime()
    .toString()
    .replace(/[-:]/g, "")
    .slice(0, 15);
}

export function parseWindowBoundary(
  raw: string,
  isEnd: boolean,
  timezone?: string | null,
): Temporal.Instant {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const tz = sanitizeTimeZone(timezone);
    const plain = Temporal.PlainDate.from(trimmed);
    const shifted = isEnd ? plain.add({ days: 1 }) : plain;
    return shifted.toZonedDateTime(tz).toInstant();
  }
  return Temporal.Instant.from(trimmed);
}

function toAllDayZoneInterval(
  startDate: string,
  endDate: string,
  timezone: string,
): { readonly start: Temporal.Instant; readonly end: Temporal.Instant } {
  const tz = sanitizeTimeZone(timezone);
  const startPlain = Temporal.PlainDate.from(startDate.slice(0, 10));
  const parsedEnd = Temporal.PlainDate.from(endDate.slice(0, 10));
  const endPlain =
    Temporal.PlainDate.compare(parsedEnd, startPlain) > 0
      ? parsedEnd
      : startPlain.add({ days: 1 });
  return {
    start: startPlain.toZonedDateTime(tz).toInstant(),
    end: endPlain.toZonedDateTime(tz).toInstant(),
  };
}

export function sanitizeTimeZone(tz: string | null | undefined): string {
  const candidate = tz?.trim();
  if (!candidate) return "UTC";
  try {
    Temporal.Now.zonedDateTimeISO(candidate);
    return candidate;
  } catch {
    // intentional-fallback: caller-supplied timezones are untrusted; fallback to UTC
    return "UTC";
  }
}

function computeEventDurationMs(
  ev: Pick<IcsEvent, "start" | "end" | "duration">,
  fallbackDurationMs?: number,
): number {
  const allDay = ev.start?.type === "DATE";
  if (ev.end?.date && ev.start?.date) {
    return Math.max(60_000, ev.end.date.getTime() - ev.start.date.getTime());
  }
  if (ev.duration) {
    return allDay ? 24 * 60 * 60 * 1000 : durationToMilliseconds(ev.duration);
  }
  if (fallbackDurationMs !== undefined) {
    return fallbackDurationMs;
  }
  return allDay ? 24 * 60 * 60 * 1000 : durationToMilliseconds(undefined);
}

function formatRecurrenceKey(date: Date, allDay: boolean): string {
  const iso = Temporal.Instant.from(date.toISOString()).toString();
  return allDay ? iso.slice(0, 10) : iso;
}

function parseIcsEventToCacheRecord(
  ev: IcsEvent,
  options?: {
    readonly forceNonRecurring?: boolean | undefined;
    readonly fallbackDurationMs?: number | undefined;
  },
): CachedEventInput | null {
  if (!ev.uid || !ev.start?.date) return null;
  const allDay = ev.start.type === "DATE";
  const startIso = ev.start.date.toISOString();
  let endIso: string;
  if (ev.end?.date) {
    endIso = ev.end.date.toISOString();
  } else {
    const durMs = computeEventDurationMs(ev, options?.fallbackDurationMs);
    endIso = new Date(ev.start.date.getTime() + durMs).toISOString();
  }

  const exdates = options?.forceNonRecurring
    ? []
    : (ev.exceptionDates ?? [])
        .map((d) => (d.date ? formatRecurrenceKey(d.date, allDay) : null))
        .filter((v): v is string => Boolean(v));

  return {
    uid: ev.uid,
    title: ev.summary?.trim() || "(Untitled Event)",
    description: ev.description?.trim() || null,
    location: ev.location?.trim() || null,
    startAt: startIso,
    endAt: endIso,
    allDay,
    timezone: ev.start.local?.timezone ?? null,
    rrule: options?.forceNonRecurring ? null : serializeIcsRrule(ev.recurrenceRule),
    exdates,
  };
}

interface WinningRecurrenceOverride {
  readonly uid: string;
  readonly recKey: string;
  readonly thisAndFuture: boolean;
  readonly event: IcsEvent;
}

function pickHigherSequenceEvent(existing: IcsEvent | undefined, candidate: IcsEvent): IcsEvent {
  if (!existing) return candidate;
  return (candidate.sequence ?? 0) >= (existing.sequence ?? 0) ? candidate : existing;
}

export function buildCalendarEventCacheRecords(
  icsEvents: readonly IcsEvent[],
): CachedEventInput[] {
  const mastersByUid = new Map<string, IcsEvent>();
  const rawOverrides: IcsEvent[] = [];

  for (const ev of icsEvents) {
    if (!ev.uid) continue;
    if (ev.recurrenceId?.value.date) {
      rawOverrides.push(ev);
    } else if (ev.start?.date) {
      mastersByUid.set(ev.uid, pickHigherSequenceEvent(mastersByUid.get(ev.uid), ev));
    }
  }

  const overridesByKey = new Map<string, WinningRecurrenceOverride>();
  for (const ev of rawOverrides) {
    const master = mastersByUid.get(ev.uid);
    const recurrenceId = ev.recurrenceId;
    if (!recurrenceId?.value.date) continue;
    const isAllDayKey = master?.start?.type === "DATE" || recurrenceId.value.type === "DATE";
    const recKey = formatRecurrenceKey(recurrenceId.value.date, isAllDayKey);
    const mapKey = `${ev.uid}\u0000${recKey}`;
    const prev = overridesByKey.get(mapKey);
    const winner = pickHigherSequenceEvent(prev?.event, ev);
    overridesByKey.set(mapKey, {
      uid: ev.uid,
      recKey,
      thisAndFuture: ev.recurrenceId?.range === "THISANDFUTURE",
      event: winner,
    });
  }

  const overrideExdatesByUid = new Map<string, string[]>();
  for (const ov of overridesByKey.values()) {
    const token = ov.thisAndFuture ? `SINCE:${ov.recKey}` : ov.recKey;
    const list = overrideExdatesByUid.get(ov.uid);
    if (list) list.push(token);
    else overrideExdatesByUid.set(ov.uid, [token]);
  }

  const records: CachedEventInput[] = [];
  const cancelledMasterUids = new Set<string>();

  for (const master of mastersByUid.values()) {
    if (master.status === "CANCELLED") {
      cancelledMasterUids.add(master.uid);
      continue;
    }
    const baseRecord = parseIcsEventToCacheRecord(master);
    if (!baseRecord) continue;
    const extraExdates = overrideExdatesByUid.get(master.uid) ?? [];
    const mergedExdates =
      extraExdates.length > 0
        ? Array.from(new Set([...baseRecord.exdates, ...extraExdates]))
        : baseRecord.exdates;
    records.push({ ...baseRecord, exdates: mergedExdates });
  }

  for (const ov of overridesByKey.values()) {
    if (cancelledMasterUids.has(ov.uid) || ov.event.status === "CANCELLED") continue;
    const master = mastersByUid.get(ov.uid);
    const fallbackDurationMs = master ? computeEventDurationMs(master) : undefined;
    const record = parseIcsEventToCacheRecord(ov.event, {
      forceNonRecurring: true,
      fallbackDurationMs,
    });
    if (record) records.push(record);
  }

  return records;
}

interface ParsedExdates {
  readonly exactKeys: ReadonlySet<string>;
  readonly sinceCutoffs: readonly { readonly instant: Temporal.Instant; readonly date: string }[];
}

function parseExdates(rawExdates: readonly string[], allDay: boolean): ParsedExdates {
  const exactKeys = new Set<string>();
  const sinceCutoffs: Array<{ readonly instant: Temporal.Instant; readonly date: string }> = [];
  for (const rawEx of rawExdates) {
    if (rawEx.startsWith("SINCE:")) {
      const rawSince = rawEx.slice("SINCE:".length);
      if (/^\d{4}-\d{2}-\d{2}$/.test(rawSince)) {
        sinceCutoffs.push({
          instant: parseWindowBoundary(rawSince, false),
          date: rawSince,
        });
      } else {
        try {
          const inst = Temporal.Instant.from(rawSince);
          sinceCutoffs.push({ instant: inst, date: inst.toString().slice(0, 10) });
        } catch {
          // intentional-fallback: ignore malformed SINCE cutoff in external ICS feed
        }
      }
      continue;
    }
    if (allDay || /^\d{4}-\d{2}-\d{2}$/.test(rawEx)) {
      exactKeys.add(rawEx.slice(0, 10));
    } else {
      exactKeys.add(rawEx);
    }
  }
  return { exactKeys, sinceCutoffs };
}

function isOccurrenceExcluded(
  occInstant: Temporal.Instant,
  occKey: string,
  allDay: boolean,
  parsedExdates: ParsedExdates,
): boolean {
  if (parsedExdates.exactKeys.has(occKey)) return true;
  return parsedExdates.sinceCutoffs.some((cutoff) =>
    allDay ? occKey >= cutoff.date : Temporal.Instant.compare(occInstant, cutoff.instant) >= 0,
  );
}

function isIntervalOverlappingWindow(
  startInstant: Temporal.Instant,
  endInstant: Temporal.Instant,
  windowStart: Temporal.Instant,
  windowEnd: Temporal.Instant,
): boolean {
  return (
    Temporal.Instant.compare(endInstant, windowStart) > 0 &&
    Temporal.Instant.compare(startInstant, windowEnd) < 0
  );
}

function toCalendarEventInstance(params: {
  readonly id: string;
  readonly ev: CachedCalendarEventWithMeta;
  readonly startAt: string;
  readonly endAt: string;
  readonly recurring: boolean;
}): CalendarEventInstance {
  const { id, ev, startAt, endAt, recurring } = params;
  return {
    id,
    eventId: ev.id,
    subscriptionId: ev.subscriptionId,
    subscriptionName: ev.subscriptionName,
    color: ev.color,
    uid: ev.uid,
    title: ev.title,
    description: ev.description,
    location: ev.location,
    startAt,
    endAt,
    allDay: ev.allDay,
    timezone: ev.timezone,
    recurring,
    readOnly: true,
  };
}

export function expandCachedCalendarEvents(
  cached: readonly CachedCalendarEventWithMeta[],
  windowStart: Temporal.Instant,
  windowEnd: Temporal.Instant,
  timezone?: string | null,
): CalendarEventInstance[] {
  const viewerTz = sanitizeTimeZone(timezone);
  const uidRecordCounts = new Map<string, number>();
  for (const ev of cached) {
    const uidKey = `${ev.subscriptionId}\u0000${ev.uid}`;
    uidRecordCounts.set(uidKey, (uidRecordCounts.get(uidKey) ?? 0) + 1);
  }

  const emittedInstanceIds = new Set<string>();
  const allocateUniqueInstanceId = (baseId: string, fallbackSuffix: string): string => {
    const id = emittedInstanceIds.has(baseId) ? `${baseId}_${fallbackSuffix}` : baseId;
    emittedInstanceIds.add(id);
    return id;
  };

  const instances: CalendarEventInstance[] = [];
  for (const ev of cached) {
    const startInstant = Temporal.Instant.from(ev.startAt);
    const endInstant = Temporal.Instant.from(ev.endAt);
    const durationMs = Math.max(
      60_000,
      endInstant.epochMilliseconds - startInstant.epochMilliseconds,
    );
    const uidRecordCount = uidRecordCounts.get(`${ev.subscriptionId}\u0000${ev.uid}`) ?? 1;
    const startKey = ev.allDay ? ev.startAt.slice(0, 10) : startInstant.toString();

    if (!ev.rrule) {
      const overlapBounds = ev.allDay
        ? toAllDayZoneInterval(ev.startAt, ev.endAt, viewerTz)
        : { start: startInstant, end: endInstant };
      if (isIntervalOverlappingWindow(overlapBounds.start, overlapBounds.end, windowStart, windowEnd)) {
        const baseId =
          uidRecordCount > 1
            ? `${ev.subscriptionId}_${ev.uid}_${startKey}`
            : `${ev.subscriptionId}_${ev.uid}`;
        instances.push(
          toCalendarEventInstance({
            id: allocateUniqueInstanceId(baseId, ev.id),
            ev,
            startAt: ev.allDay ? ev.startAt.slice(0, 10) : ev.startAt,
            endAt: ev.allDay ? ev.endAt.slice(0, 10) : ev.endAt,
            recurring: false,
          }),
        );
      }
      continue;
    }

    const durationNs = BigInt(durationMs) * 1_000_000n;
    const allDaySearchPaddingNs = ev.allDay && viewerTz !== "UTC" ? 86_400_000_000_000n : 0n;
    const parsedExdates = parseExdates(ev.exdates, ev.allDay);
    try {
      const tz = sanitizeTimeZone(ev.timezone);
      const dtstartStamp = formatZonedCompactStamp(ev.startAt, tz);
      const rule = new RRuleTemporal({
        rruleString: `DTSTART;TZID=${tz}:${dtstartStamp}\nRRULE:${ev.rrule}`,
      });
      const searchAfter = Temporal.Instant.fromEpochNanoseconds(
        windowStart.epochNanoseconds - durationNs - allDaySearchPaddingNs,
      ).toZonedDateTimeISO(tz);
      const searchBefore = Temporal.Instant.fromEpochNanoseconds(
        windowEnd.epochNanoseconds + allDaySearchPaddingNs,
      ).toZonedDateTimeISO(tz);
      const occurrences = rule.between(searchAfter, searchBefore, true);

      for (let i = 0; i < occurrences.length && i < MAX_RRULE_INSTANCES_PER_EVENT; i++) {
        const occurrence = occurrences.at(i);
        if (!occurrence) continue;
        const occInstant = occurrence.toInstant();
        const occEndInstant = Temporal.Instant.fromEpochNanoseconds(
          occInstant.epochNanoseconds + durationNs,
        );
        const occKey = ev.allDay ? occInstant.toString().slice(0, 10) : occInstant.toString();
        const occEndKey = ev.allDay
          ? occEndInstant.toString().slice(0, 10)
          : occEndInstant.toString();
        const overlapBounds = ev.allDay
          ? toAllDayZoneInterval(occKey, occEndKey, viewerTz)
          : { start: occInstant, end: occEndInstant };
        if (
          !isIntervalOverlappingWindow(overlapBounds.start, overlapBounds.end, windowStart, windowEnd)
        ) {
          continue;
        }
        if (isOccurrenceExcluded(occInstant, occKey, ev.allDay, parsedExdates)) {
          continue;
        }
        instances.push(
          toCalendarEventInstance({
            id: allocateUniqueInstanceId(`${ev.subscriptionId}_${ev.uid}_${occKey}`, ev.id),
            ev,
            startAt: occKey,
            endAt: occEndKey,
            recurring: true,
          }),
        );
      }
    } catch (err) {
      console.warn("Failed to expand calendar RRULE, falling back to base DTSTART:", ev.id, err);
      const overlapBounds = ev.allDay
        ? toAllDayZoneInterval(ev.startAt, ev.endAt, viewerTz)
        : { start: startInstant, end: endInstant };
      if (
        !isOccurrenceExcluded(startInstant, startKey, ev.allDay, parsedExdates) &&
        isIntervalOverlappingWindow(overlapBounds.start, overlapBounds.end, windowStart, windowEnd)
      ) {
        instances.push(
          toCalendarEventInstance({
            id: allocateUniqueInstanceId(`${ev.subscriptionId}_${ev.uid}_${startKey}`, ev.id),
            ev,
            startAt: ev.allDay ? ev.startAt.slice(0, 10) : ev.startAt,
            endAt: ev.allDay ? ev.endAt.slice(0, 10) : ev.endAt,
            recurring: true,
          }),
        );
      }
    }
  }

  return instances.sort((a, b) => a.startAt.localeCompare(b.startAt));
}
