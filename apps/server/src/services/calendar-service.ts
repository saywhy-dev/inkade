import { RRuleTemporal } from "rrule-temporal";
import { Temporal } from "temporal-polyfill";
import { convertIcsCalendar, type IcsDuration, type IcsEvent, type IcsRecurrenceRule } from "ts-ics";
import {
  evaluateScopeAccess,
  InkadeError,
  type CalendarEventCacheRecord,
  type CalendarEventInstance,
  type CalendarSubId,
  type CalendarSubscription,
  type CreateCalendarSubscriptionInput,
  type ListCalendarEventsQuery,
  type UpdateCalendarSubscriptionInput,
} from "@inkade/core";
import type { CalendarRepo, SpaceRepo } from "@inkade/db";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  assertSafeExternalUrl,
  createSafeFetchTransport,
  readBytesWithLimit,
  safeFetchExternal,
  type DnsResolver,
  type FetchFn,
  type SafeFetchTransport,
} from "../lib/ssrf-fetch.ts";
import { getAllWorkspaceSpaces } from "./scope-guard.ts";
import { publishWorkspaceEntityChanged } from "../realtime/entity-events.ts";

const MAX_ICS_BYTES = 5 * 1024 * 1024;
const ICS_FETCH_TIMEOUT_MS = 15_000;
const MAX_RRULE_INSTANCES_PER_EVENT = 500;

function normalizeCalendarFeedUrl(rawUrl: string): string {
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

function parseWindowBoundary(raw: string, isEnd: boolean): Temporal.Instant {
  const trimmed = raw.trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) {
    const plain = Temporal.PlainDate.from(trimmed);
    const shifted = isEnd ? plain.add({ days: 1 }) : plain;
    return shifted.toZonedDateTime("UTC").toInstant();
  }
  return Temporal.Instant.from(trimmed);
}

function sanitizeTimeZone(tz: string | null | undefined): string {
  const candidate = tz?.trim();
  if (!candidate) return "UTC";
  try {
    Temporal.Now.zonedDateTimeISO(candidate);
    return candidate;
  } catch {
    // intentional-fallback: caller-supplied timezones are untrusted; an invalid IANA zone falls
    // back to UTC rather than throwing inside a background calendar sync tick.
    return "UTC";
  }
}

type CachedEventInput = Omit<
  CalendarEventCacheRecord,
  "id" | "subscriptionId" | "workspaceId" | "updatedAt"
>;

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
  const existingSeq = existing.sequence ?? 0;
  const candidateSeq = candidate.sequence ?? 0;
  return candidateSeq >= existingSeq ? candidate : existing;
}

function buildCalendarEventCacheRecords(icsEvents: readonly IcsEvent[]): CachedEventInput[] {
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
    if (!recurrenceId) continue;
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
    if (cancelledMasterUids.has(ov.uid)) continue;
    if (ov.event.status === "CANCELLED") continue;
    const master = mastersByUid.get(ov.uid);
    const fallbackDurationMs = master ? computeEventDurationMs(master) : undefined;
    const record = parseIcsEventToCacheRecord(ov.event, {
      forceNonRecurring: true,
      fallbackDurationMs,
    });
    if (record) {
      records.push(record);
    }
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
          // ignore malformed SINCE cutoff
        }
      }
      continue;
    }
    if (allDay || /^\d{4}-\d{2}-\d{2}$/.test(rawEx)) {
      exactKeys.add(rawEx.slice(0, 10));
    } else {
      try {
        exactKeys.add(Temporal.Instant.from(rawEx).toString());
      } catch {
        exactKeys.add(rawEx);
      }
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
  if (parsedExdates.exactKeys.has(occKey)) {
    return true;
  }
  return parsedExdates.sinceCutoffs.some((cutoff) =>
    allDay ? occKey >= cutoff.date : Temporal.Instant.compare(occInstant, cutoff.instant) >= 0,
  );
}

export interface CalendarServiceRepos {
  readonly calendarRepo: CalendarRepo;
  readonly spaceRepo: SpaceRepo;
}

export interface CalendarServiceOptions {
  readonly fetchFn?: FetchFn | undefined;
  readonly resolveDns?: DnsResolver | undefined;
  readonly allowLocalForTest?: boolean | undefined;
  /** Shortens the ICS fetch deadline in tests; production uses ICS_FETCH_TIMEOUT_MS. */
  readonly icsFetchTimeoutMs?: number | undefined;
}

export class CalendarService {
  private readonly transport: SafeFetchTransport;
  private readonly icsFetchTimeoutMs: number;

  constructor(
    private readonly repos: CalendarServiceRepos,
    private readonly sseHub: SseHub,
    options?: CalendarServiceOptions,
  ) {
    this.transport = createSafeFetchTransport(options);
    this.icsFetchTimeoutMs = options?.icsFetchTimeoutMs ?? ICS_FETCH_TIMEOUT_MS;
  }

  private async assertSubscriptionPermission(
    principal: Principal,
    action: "read" | "write",
  ): Promise<void> {
    if (principal.scope.permission === "admin" && principal.scope.spaceIds === "*") return;
    const allSpaces = await getAllWorkspaceSpaces(
      this.repos.spaceRepo,
      principal.workspaceId,
    );
    const decision = evaluateScopeAccess(
      principal.scope,
      action,
      { spaceId: "*", resourceType: "space" },
      allSpaces,
    );
    if (!decision.allowed) {
      throw new InkadeError(
        "FORBIDDEN",
        decision.reason ??
          (action === "read"
            ? "Token lacks workspace-wide read permission for calendar subscriptions"
            : "Token lacks workspace-wide write permission to manage calendar subscriptions"),
      );
    }
  }

  async listSubscriptions(principal: Principal): Promise<readonly CalendarSubscription[]> {
    await this.assertSubscriptionPermission(principal, "read");
    return this.repos.calendarRepo.listCalendarSubscriptions(principal.workspaceId);
  }

  async createSubscription(
    principal: Principal,
    input: CreateCalendarSubscriptionInput,
  ): Promise<{ readonly subscription: CalendarSubscription; readonly syncedCount: number }> {
    await this.assertSubscriptionPermission(principal, "write");
    const fetchUrl = normalizeCalendarFeedUrl(input.url);
    if (!this.transport.allowLocalForTest) {
      await assertSafeExternalUrl(fetchUrl, this.transport.resolveDns);
    }

    const created = await this.repos.calendarRepo.createCalendarSubscription(
      principal.workspaceId,
      input,
    );

    const synced = await this.syncSubscriptionInternal(principal, created, {
      throwOnNetworkError: false,
    });
    return synced;
  }

  async updateSubscription(
    principal: Principal,
    subscriptionId: CalendarSubId,
    input: UpdateCalendarSubscriptionInput,
  ): Promise<CalendarSubscription> {
    await this.assertSubscriptionPermission(principal, "write");
    if (input.url !== undefined && !this.transport.allowLocalForTest) {
      await assertSafeExternalUrl(normalizeCalendarFeedUrl(input.url), this.transport.resolveDns);
    }
    const updated = await this.repos.calendarRepo.updateCalendarSubscription(
      principal.workspaceId,
      subscriptionId,
      input,
    );
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "calendar_subscription",
      action: "updated",
      entityId: updated.id,
    });
    return updated;
  }

  async deleteSubscription(principal: Principal, subscriptionId: CalendarSubId): Promise<void> {
    await this.assertSubscriptionPermission(principal, "write");
    await this.repos.calendarRepo.deleteCalendarSubscription(
      principal.workspaceId,
      subscriptionId,
    );
    publishWorkspaceEntityChanged(this.sseHub, principal, {
      entity: "calendar_subscription",
      action: "deleted",
      entityId: subscriptionId,
    });
  }

  async refreshSubscription(
    principal: Principal,
    subscriptionId: CalendarSubId,
  ): Promise<{ readonly subscription: CalendarSubscription; readonly syncedCount: number }> {
    await this.assertSubscriptionPermission(principal, "write");
    const existing = await this.repos.calendarRepo.getCalendarSubscriptionById(
      principal.workspaceId,
      subscriptionId,
    );
    if (!existing) {
      throw new InkadeError("NOT_FOUND", `Calendar subscription "${subscriptionId}" not found`);
    }
    return this.syncSubscriptionInternal(principal, existing, { throwOnNetworkError: false });
  }

  private async syncSubscriptionInternal(
    principal: Principal,
    sub: CalendarSubscription,
    options: { readonly throwOnNetworkError: boolean },
  ): Promise<{ readonly subscription: CalendarSubscription; readonly syncedCount: number }> {
    const normalizedUrl = normalizeCalendarFeedUrl(sub.url);
    const ts = new Date().toISOString();
    // One deadline covers the whole ICS fetch: headers AND body. Clearing it after headers
    // lets an upstream that stalls mid-body park this route indefinitely.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), this.icsFetchTimeoutMs);
    try {
      const headers: Record<string, string> = {
        Accept: "text/calendar, text/plain;q=0.9, */*;q=0.8",
      };
      if (sub.etag) headers["If-None-Match"] = sub.etag;
      if (sub.lastModified) headers["If-Modified-Since"] = sub.lastModified;

      const { response } = await safeFetchExternal(normalizedUrl, {
        transport: this.transport,
        maxRedirects: 5,
        init: {
          method: "GET",
          headers,
          signal: controller.signal,
        },
      });

      if (response.status === 304) {
        await response.body?.cancel().catch(() => { /* best-effort response drain on 304 Not Modified */ });
        const updated = await this.repos.calendarRepo.updateCalendarSubscription(
          principal.workspaceId,
          sub.id,
          { lastSyncedAt: ts, lastError: null },
        );
        const existingEvents = await this.repos.calendarRepo.listCalendarEventsCache(
          principal.workspaceId,
          { subscriptionId: sub.id, onlyEnabledSubscriptions: false },
        );
        return { subscription: updated, syncedCount: existingEvents.length };
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => { /* best-effort response drain on non-OK calendar response */ });
        throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      }

      const bytes = await readBytesWithLimit(response, MAX_ICS_BYTES, {
        signal: controller.signal,
      });
      const rawText = new TextDecoder().decode(bytes);

      const parsed = convertIcsCalendar(undefined, rawText);
      const eventRecords = buildCalendarEventCacheRecords(parsed.events ?? []);

      await this.repos.calendarRepo.replaceCalendarEventsCache(
        principal.workspaceId,
        sub.id,
        eventRecords,
      );

      const updated = await this.repos.calendarRepo.updateCalendarSubscription(
        principal.workspaceId,
        sub.id,
        {
          etag: response.headers.get("etag") ?? null,
          lastModified: response.headers.get("last-modified") ?? null,
          lastSyncedAt: ts,
          lastError: null,
        },
      );

      publishWorkspaceEntityChanged(this.sseHub, principal, {
        entity: "calendar_subscription",
        action: "synced",
        entityId: updated.id,
      });

      return { subscription: updated, syncedCount: eventRecords.length };
    } catch (error) {
      if (options.throwOnNetworkError) {
        throw error;
      }
      const message = error instanceof Error ? error.message : String(error);
      const failed = await this.repos.calendarRepo.updateCalendarSubscription(
        principal.workspaceId,
        sub.id,
        { lastError: message.slice(0, 500) },
      );
      return { subscription: failed, syncedCount: 0 };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async listEvents(
    principal: Principal,
    query: ListCalendarEventsQuery,
  ): Promise<readonly CalendarEventInstance[]> {
    await this.assertSubscriptionPermission(principal, "read");
    const windowStart = parseWindowBoundary(query.start, false);
    const windowEnd = parseWindowBoundary(query.end, true);
    if (Temporal.Instant.compare(windowStart, windowEnd) >= 0) {
      return [];
    }

    const cached = await this.repos.calendarRepo.listCalendarEventsCache(principal.workspaceId, {
      subscriptionId: query.subscriptionId,
      onlyEnabledSubscriptions: true,
    });

    const uidRecordCounts = new Map<string, number>();
    for (const ev of cached) {
      const uidKey = `${ev.subscriptionId}\u0000${ev.uid}`;
      uidRecordCounts.set(uidKey, (uidRecordCounts.get(uidKey) ?? 0) + 1);
    }
    const emittedInstanceIds = new Set<string>();
    const allocateUniqueInstanceId = (baseId: string, fallbackSuffix: string): string => {
      let id = baseId;
      if (emittedInstanceIds.has(id)) {
        id = `${baseId}_${fallbackSuffix}`;
      }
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
        if (isIntervalOverlappingWindow(startInstant, endInstant, windowStart, windowEnd)) {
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

      instances.push(
        ...expandRecurringCalendarEvent({
          ev,
          startInstant,
          endInstant,
          durationMs,
          startKey,
          windowStart,
          windowEnd,
          allocateUniqueInstanceId,
        }),
      );
    }

    return instances.sort((a, b) => a.startAt.localeCompare(b.startAt));
  }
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

type CachedCalendarEventWithMeta = CalendarEventCacheRecord & {
  readonly subscriptionName: string;
  readonly color: string;
};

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

function expandRecurringCalendarEvent(params: {
  readonly ev: CachedCalendarEventWithMeta;
  readonly startInstant: Temporal.Instant;
  readonly endInstant: Temporal.Instant;
  readonly durationMs: number;
  readonly startKey: string;
  readonly windowStart: Temporal.Instant;
  readonly windowEnd: Temporal.Instant;
  readonly allocateUniqueInstanceId: (baseId: string, fallbackSuffix: string) => string;
}): CalendarEventInstance[] {
  const {
    ev,
    startInstant,
    endInstant,
    durationMs,
    startKey,
    windowStart,
    windowEnd,
    allocateUniqueInstanceId,
  } = params;
  const durationNs = BigInt(durationMs) * 1_000_000n;
  const parsedExdates = parseExdates(ev.exdates, ev.allDay);
  const emitted: CalendarEventInstance[] = [];

  try {
    const tz = sanitizeTimeZone(ev.timezone);
    const dtstartStamp = formatZonedCompactStamp(ev.startAt, tz);
    const rule = new RRuleTemporal({
      rruleString: `DTSTART;TZID=${tz}:${dtstartStamp}\nRRULE:${ev.rrule}`,
    });
    const searchAfter = Temporal.Instant.fromEpochNanoseconds(
      windowStart.epochNanoseconds - durationNs,
    ).toZonedDateTimeISO(tz);
    const searchBefore = windowEnd.toZonedDateTimeISO(tz);
    const occurrences = rule.between(searchAfter, searchBefore, true);

    for (let i = 0; i < occurrences.length && i < MAX_RRULE_INSTANCES_PER_EVENT; i++) {
      const occurrence = occurrences.at(i);
      if (!occurrence) continue;
      const occInstant = occurrence.toInstant();
      const occEndInstant = Temporal.Instant.fromEpochNanoseconds(
        occInstant.epochNanoseconds + durationNs,
      );
      if (!isIntervalOverlappingWindow(occInstant, occEndInstant, windowStart, windowEnd)) {
        continue;
      }
      const occKey = ev.allDay ? occInstant.toString().slice(0, 10) : occInstant.toString();
      if (isOccurrenceExcluded(occInstant, occKey, ev.allDay, parsedExdates)) {
        continue;
      }
      emitted.push(
        toCalendarEventInstance({
          id: allocateUniqueInstanceId(`${ev.subscriptionId}_${ev.uid}_${occKey}`, ev.id),
          ev,
          startAt: occKey,
          endAt: ev.allDay ? occEndInstant.toString().slice(0, 10) : occEndInstant.toString(),
          recurring: true,
        }),
      );
    }
    return emitted;
  } catch (err) {
    console.warn("Failed to expand calendar RRULE, falling back to base DTSTART:", ev.id, err);
    if (
      !isOccurrenceExcluded(startInstant, startKey, ev.allDay, parsedExdates) &&
      isIntervalOverlappingWindow(startInstant, endInstant, windowStart, windowEnd)
    ) {
      return [
        toCalendarEventInstance({
          id: allocateUniqueInstanceId(`${ev.subscriptionId}_${ev.uid}`, ev.id),
          ev,
          startAt: ev.allDay ? ev.startAt.slice(0, 10) : ev.startAt,
          endAt: ev.allDay ? ev.endAt.slice(0, 10) : ev.endAt,
          recurring: false,
        }),
      ];
    }
    return [];
  }
}
