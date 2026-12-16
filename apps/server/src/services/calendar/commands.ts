import { InkadeError, type ActorType, type CalendarSubId, type CalendarSubscription, type WorkspaceId } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { convertIcsCalendar } from "ts-ics";
import { defineCommand } from "../../application/command-contract.ts";
import type { ExecutionContext } from "../../application/execution-context.ts";
import { spaceEntityChanged } from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import {
  buildCalendarEventCacheRecords,
  type CachedEventInput,
} from "../calendar-service-ics.ts";

/** What a lock-free ICS fetch resolved to (ETag/If-Modified-Since aware). */
export interface CalendarIcsFetchResult {
  readonly notModified: boolean;
  readonly etag?: string | null | undefined;
  readonly lastModified?: string | null | undefined;
  readonly rawText?: string | undefined;
}

/** The only network capability the refresh command needs: injected, never imported. */
export type CalendarIcsFetcher = (
  subscription: CalendarSubscription,
) => Promise<CalendarIcsFetchResult> | CalendarIcsFetchResult;

export interface CalendarRefreshCommandInput {
  readonly subscriptionId: CalendarSubId;
  /** Overrides the emitted entity-event actor (background scheduler writes are `system`). */
  readonly actorType?: ActorType | undefined;
}

export interface CalendarIcsRefreshDeps {
  readonly fetchIcs: CalendarIcsFetcher;
  readonly now?: (() => Date) | undefined;
}

export interface PreparedCalendarRefresh {
  readonly subscription: CalendarSubscription;
  readonly fetchedAt: string;
  readonly notModified: boolean;
  readonly etag?: string | null | undefined;
  readonly lastModified?: string | null | undefined;
  readonly records: readonly CachedEventInput[];
  /** On `304 Not Modified` the sync reports the still-cached event count, exactly like before. */
  readonly cachedEventCount: number;
}

export interface CalendarRefreshCommandOutput {
  readonly subscription: CalendarSubscription;
  readonly syncedCount: number;
}

async function loadSubscription(
  kernel: Pick<InkadeDbKernel, "work">,
  workspaceId: WorkspaceId,
  subscriptionId: CalendarSubId,
): Promise<CalendarSubscription> {
  const subscription = await kernel.work.getCalendarSubscriptionById(workspaceId, subscriptionId);
  if (subscription === null) {
    throw new InkadeError(
      "NOT_FOUND",
      `Calendar subscription "${subscriptionId}" not found`,
    );
  }
  return subscription;
}

function enqueueCalendarSynced(
  execCtx: ExecutionContext,
  principal: Principal,
  subscriptionId: CalendarSubId,
  actorType: ActorType = principal.actorType,
): void {
  execCtx.postCommit?.enqueueEntityEvent(
    spaceEntityChanged(
      { workspaceId: principal.workspaceId, actorType },
      null,
      { entity: "space", action: "synced", entityId: subscriptionId },
    ),
  );
}

/**
 * Calendar ICS refresh: the HTTP fetch and the `ts-ics` parse both run in the lock-free
 * `prepare` phase, while the short `commit` only writes the event cache and channel metadata.
 */
export function createCalendarRefreshCommand(deps: CalendarIcsRefreshDeps) {
  return defineCommand<
    CalendarRefreshCommandInput,
    PreparedCalendarRefresh,
    CalendarRefreshCommandOutput
  >({
    kind: "calendar.refresh",
    // The refresh is a cache swap, not a user-visible mutation: `mutating: false` keeps a network or
    // `ts-ics` parse failure from writing a bogus audit row in `prepare`, and a successful refresh
    // from appending a generic envelope row on top of the channel metadata it persists.
    mutating: false,
    // Only a replaced cache writes sync changelog rows; `304` and metadata-only syncs do not.
    mutatesSync: (_input, prepared) => !prepared.notModified,
    pokeReason: "calendar_refresh",
    auditTarget: () => ({}),
    prepare: async ({ kernel, principal, input }) => {
      const subscription = await loadSubscription(
        kernel,
        principal.workspaceId,
        input.subscriptionId,
      );
      const fetchedAt = (deps.now?.() ?? new Date()).toISOString();
      const fetched = await deps.fetchIcs(subscription);
      if (fetched.notModified) {
        const cached = await kernel.work.listCalendarEventsCache(principal.workspaceId, {
          subscriptionId: subscription.id,
          onlyEnabledSubscriptions: false,
        });
        return {
          subscription,
          fetchedAt,
          notModified: true,
          ...(fetched.etag !== undefined ? { etag: fetched.etag } : {}),
          ...(fetched.lastModified !== undefined ? { lastModified: fetched.lastModified } : {}),
          records: [],
          cachedEventCount: cached.length,
        };
      }
      const rawText = fetched.rawText ?? "";
      if (rawText.length === 0) {
        throw new InkadeError("VALIDATION_ERROR", "Calendar feed returned an empty body");
      }
      const parsed = convertIcsCalendar(undefined, rawText);
      return {
        subscription,
        fetchedAt,
        notModified: false,
        ...(fetched.etag !== undefined ? { etag: fetched.etag } : {}),
        ...(fetched.lastModified !== undefined ? { lastModified: fetched.lastModified } : {}),
        records: buildCalendarEventCacheRecords(parsed.events ?? []),
        cachedEventCount: 0,
      };
    },
    commit: async ({ kernel, principal, input, prepared, execCtx }) => {
      if (prepared.notModified) {
        const updated = await kernel.work.updateCalendarSubscription(
          principal.workspaceId,
          input.subscriptionId,
          { lastSyncedAt: prepared.fetchedAt, lastError: null },
        );
        enqueueCalendarSynced(execCtx, principal, input.subscriptionId, input.actorType);
        return { subscription: updated, syncedCount: prepared.cachedEventCount };
      }
      await kernel.work.replaceCalendarEventsCache(
        principal.workspaceId,
        input.subscriptionId,
        prepared.records,
      );
      const updated = await kernel.work.updateCalendarSubscription(
        principal.workspaceId,
        input.subscriptionId,
        {
          etag: prepared.etag ?? null,
          lastModified: prepared.lastModified ?? null,
          lastSyncedAt: prepared.fetchedAt,
          lastError: null,
        },
      );
      enqueueCalendarSynced(execCtx, principal, input.subscriptionId, input.actorType);
      return { subscription: updated, syncedCount: prepared.records.length };
    },
  });
}

export interface CalendarRefreshErrorInput {
  readonly subscriptionId: CalendarSubId;
  /** Truncated transport/parse failure message persisted on the subscription row. */
  readonly message: string;
}

/**
 * Failure half of the refresh: a network/parse error must still persist `lastError` in its own
 * short transaction. It writes no sync changelog rows, so it never pokes replicas.
 */
export function createCalendarRefreshErrorCommand() {
  return defineCommand<CalendarRefreshErrorInput, undefined, CalendarSubscription>({
    kind: "calendar.refresh.failure",
    mutatesSync: false,
    auditTarget: () => ({}),
    commit: ({ kernel, principal, input }) =>
      kernel.work.updateCalendarSubscription(principal.workspaceId, input.subscriptionId, {
        lastError: input.message.slice(0, 500),
      }),
  });
}
