import { Temporal } from "temporal-polyfill";
import {
  asUserId,
  AUDIT_PRINCIPAL_KINDS,
  createEntityChangedPayload,
  INKADE_ERROR_CODES,
  InkadeError,
  isInkadeError,
  matchesEntityTypePattern,
  resolveAllowedSpaceIds,
  type ActorType,
  type ApiTokenId,
  type CalendarEventInstance,
  type CalendarScheduledTaskItem,
  type CalendarScheduleOverview,
  type CalendarSubId,
  type CalendarSubscription,
  type CreateCalendarSubscriptionInput,
  type ListCalendarEventsQuery,
  type ListScheduledTasksQuery,
  type PublishableInkadeEvent,
  type SCOPE_ACTIONS,
  type UpdateCalendarSubscriptionInput,
  type WorkspaceId,
  ACTOR_TYPES,
  AUDIT_TRANSPORTS,
  CORE_ENTITY_TYPES,
  TOKEN_PERMISSIONS,
  WORKSPACE_ROLES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import {
  createCommandPipeline,
  type CommandPipeline,
} from "../application/command-pipeline.ts";
import {
  createExecutionContext,
  type CommandTransport,
  type ExecutionContext,
} from "../application/execution-context.ts";
import {
  assertSafeExternalUrl,
  createSafeFetchTransport,
  readBytesWithLimit,
  safeFetchExternal,
  type DnsResolver,
  type FetchFn,
  type SafeFetchTransport,
} from "../lib/ssrf-fetch.ts";
import { generateRawCalendarFeedToken, sha256Hex } from "../auth/tokens.ts";
import { SseHub } from "../realtime/sse-hub.ts";
import type { Principal } from "../types.ts";
import {
  createCalendarRefreshCommand,
  createCalendarRefreshErrorCommand,
  type CalendarIcsFetchResult,
} from "./calendar/commands.ts";
import { sanitizeTimeZone } from "./calendar-timezone.ts";
import {
  expandCachedCalendarEvents,
  ICS_FETCH_TIMEOUT_MS,
  MAX_ICS_BYTES,
  normalizeCalendarFeedUrl,
  parseWindowBoundary,
} from "./calendar-service-ics.ts";
import {
  assertAdminPrincipal,
  assertPrincipalGovernanceAllowed,
  assertScope,
  buildEntityScopePushdown,
  getAllWorkspaceSpaces,
  isUnrestrictedAdmin,
} from "./scope-guard.ts";

/**
 * The only SSE capability calendar sync needs: publish one `entity.changed` envelope. Declared
 * structurally so a real `SseHub` drops in unchanged while unit tests never build a full hub.
 */
export interface CalendarEventSink {
  publish(event: PublishableInkadeEvent<"entity.changed">): unknown;
}

export interface CalendarServiceDeps {
  readonly kernel: InkadeDbKernel;
  readonly sseHub: CalendarEventSink;
  readonly fetchFn?: FetchFn | undefined;
  readonly resolveDns?: DnsResolver | undefined;
  readonly allowLocalForTest?: boolean | undefined;
  readonly icsFetchTimeoutMs?: number | undefined;
  /** Shared transactional command pipeline; a local one is built when the host omits it. */
  readonly commandPipeline?: CommandPipeline | undefined;
}

export type {
  CalendarScheduleOverview,
  CalendarScheduledTaskItem,
  ListScheduledTasksQuery,
} from "@inkade/core";

/** Actor used for workspace-level, principal-less background calendar refreshes. */
export interface CalendarSyncActor {
  readonly workspaceId: WorkspaceId;
  readonly actorType: ActorType;
  readonly actorId: string;
}

/**
 * Background calendar refresh has no request principal, but the command pipeline needs a
 * workspace-scoped identity. This least-privilege read-only system user owns no data and every
 * scope assertion inside the refresh command stays fail-closed for it.
 */
function calendarSyncPrincipal(actor: CalendarSyncActor): Principal {
  const userId = asUserId("usr_calendar_refresh_scheduler");
  return {
    kind: "user",
    userId,
    workspaceId: actor.workspaceId,
    workspaceRole: WORKSPACE_ROLES.byKey.Viewer,
    scope: {
      permission: TOKEN_PERMISSIONS.byKey.Read,
      spaceIds: [],
      includeDescendants: false,
      denyHardDelete: true,
    },
    actorType: "human",
    actorId: userId,
  };
}

export interface CalendarSubscriptionRefreshResult {
  readonly subscription: CalendarSubscription;
  readonly syncedCount: number;
}

/**
 * Seams for a `CommandPipeline` route wrapper. `skipUrlValidation` says the caller already ran
 * `validateSubscriptionUrl()` inside its lock-free `prepare`; `skipInitialRefresh` says the caller
 * owns the post-commit refresh and will await it itself (so a REST caller keeps the
 * `{ subscription, syncedCount }` wire contract).
 */
export interface CalendarSubscriptionWriteOptions {
  readonly skipUrlValidation?: boolean | undefined;
  readonly skipInitialRefresh?: boolean | undefined;
}

/**
 * Bridges a private `entity.changed` sink onto the pipeline's full hub port: the fallback hub
 * stamps envelopes in memory (it has no subscribers) and forwards only entity frames, while
 * `sync.poke` frames wait for the shared pipeline that `create-services` injects.
 */
function createCalendarEventBridge(deps: CalendarServiceDeps): SseHub {
  const hub = new SseHub({ spaces: deps.kernel });
  hub.onPublish((event) => {
    if (event.type === "entity.changed") deps.sseHub.publish(event);
  });
  return hub;
}

export class CalendarService {
  private readonly transport: SafeFetchTransport;
  private readonly icsFetchTimeoutMs: number;
  private readonly pipeline: CommandPipeline;

  constructor(private readonly deps: CalendarServiceDeps) {
    this.transport = createSafeFetchTransport({
      fetchFn: deps.fetchFn,
      resolveDns: deps.resolveDns,
      allowLocalForTest: deps.allowLocalForTest,
    });
    this.icsFetchTimeoutMs = deps.icsFetchTimeoutMs ?? ICS_FETCH_TIMEOUT_MS;
    this.pipeline =
      deps.commandPipeline ??
      createCommandPipeline({
        kernel: deps.kernel,
        sseHub: createCalendarEventBridge(deps),
      });
  }

  private async assertSubscriptionPermission(
    principal: Principal,
    action: typeof SCOPE_ACTIONS.byKey.Read | typeof SCOPE_ACTIONS.byKey.Write,
  ): Promise<void> {
    if (isUnrestrictedAdmin(principal)) {
      return;
    }
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    assertScope(
      principal.scope,
      action,
      { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: null },
      allSpaces,
    );
  }

  private publishCalendarEvent(
    actor: CalendarSyncActor,
    action: "created" | "updated" | "deleted" | "synced",
    subscriptionId: CalendarSubId,
    ctx?: ExecutionContext,
  ): void {
    if (ctx?.suppressSse) return;
    const publish = (): void => {
      this.deps.sseHub.publish({
        type: "entity.changed",
        workspaceId: actor.workspaceId,
        spaceId: null,
        entityType: CORE_ENTITY_TYPES.byKey.Space,
        entityId: subscriptionId,
        actorType: actor.actorType,
        payload: createEntityChangedPayload({
          entity: "space",
          action,
          entityId: subscriptionId,
          meta: { calendarSubscriptionId: subscriptionId },
        }),
      });
    };
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      postCommit.enqueueSse(publish);
      return;
    }
    publish();
  }

  private static toSyncActor(principal: Principal): CalendarSyncActor {
    return {
      workspaceId: principal.workspaceId,
      actorType: principal.actorType,
      actorId: principal.actorId,
    };
  }

  async listSubscriptions(
    principal: Principal,
  ): Promise<readonly CalendarSubscription[]> {
    await this.assertSubscriptionPermission(principal, "read");
    return this.deps.kernel.work.listCalendarSubscriptions(principal.workspaceId);
  }

  /**
   * Lock-free write-scope preflight: routes call this in `prepare` before any URL/DNS validation so
   * an unauthorized token can never trigger outbound resolver lookups or see a DNS error.
   */
  async assertSubscriptionWriteAccess(principal: Principal): Promise<void> {
    await this.assertSubscriptionPermission(principal, "write");
  }

  /**
   * Lock-free URL guard: normalizes the feed URL and runs the SSRF/DNS check. REST routes call it
   * from their command `prepare` so no DNS lookup ever runs inside `BEGIN IMMEDIATE`.
   */
  async validateSubscriptionUrl(url: string): Promise<void> {
    const fetchUrl = normalizeCalendarFeedUrl(url);
    if (this.transport.allowLocalForTest) return;
    await assertSafeExternalUrl(fetchUrl, this.transport.resolveDns);
  }

  /**
   * Persists a subscription and (by default) performs its initial ICS refresh.
   *
   * Inside a `CommandPipeline` the row write is the only work that belongs to the caller's commit:
   * pass `skipUrlValidation` when the route already validated the URL in `prepare`, and
   * `skipInitialRefresh` when the route awaits the refresh itself after the commit. When a
   * `postCommit` queue is present but the caller did not opt out, the refresh is deferred onto it so
   * the ICS HTTP fetch can never run under the SQLite write lock.
   */
  async createSubscription(
    principal: Principal,
    input: CreateCalendarSubscriptionInput,
    ctx?: ExecutionContext,
    options?: CalendarSubscriptionWriteOptions,
  ): Promise<CalendarSubscriptionRefreshResult> {
    await this.assertSubscriptionPermission(principal, "write");
    if (options?.skipUrlValidation !== true) {
      await this.validateSubscriptionUrl(input.url);
    }

    const created = await this.deps.kernel.work.createCalendarSubscription(
      principal.workspaceId,
      input,
    );
    if (options?.skipInitialRefresh === true) {
      return { subscription: created, syncedCount: 0 };
    }
    const refreshParams = {
      principal,
      subscriptionId: created.id,
      commandTransport: "system" as const,
      actorType: principal.actorType,
    };
    const postCommit = ctx?.postCommit;
    if (postCommit !== undefined) {
      // The row is not durable yet: refresh strictly after the enclosing commit, lock-free.
      postCommit.enqueueCleanup("calendar.initial_refresh", () =>
        this.refreshThroughPipeline(refreshParams).then(
          () => undefined,
          () => undefined,
        ),
      );
      return { subscription: created, syncedCount: 0 };
    }
    return this.refreshThroughPipeline(refreshParams);
  }

  async updateSubscription(
    principal: Principal,
    subscriptionId: CalendarSubId,
    input: UpdateCalendarSubscriptionInput,
    ctx?: ExecutionContext,
    options?: CalendarSubscriptionWriteOptions,
  ): Promise<CalendarSubscription> {
    await this.assertSubscriptionPermission(principal, "write");
    if (input.url !== undefined && options?.skipUrlValidation !== true) {
      await this.validateSubscriptionUrl(input.url);
    }
    const updated = await this.deps.kernel.work.updateCalendarSubscription(
      principal.workspaceId,
      subscriptionId,
      input,
    );
    this.publishCalendarEvent(
      CalendarService.toSyncActor(principal),
      "updated",
      updated.id,
      ctx,
    );
    return updated;
  }

  async deleteSubscription(
    principal: Principal,
    subscriptionId: CalendarSubId,
    ctx?: ExecutionContext,
  ): Promise<void> {
    await this.assertSubscriptionPermission(principal, "write");
    await this.deps.kernel.work.deleteCalendarSubscription(
      principal.workspaceId,
      subscriptionId,
    );
    this.publishCalendarEvent(
      CalendarService.toSyncActor(principal),
      "deleted",
      subscriptionId,
      ctx,
    );
  }

  /**
   * Background scheduler seam: lists enabled subscriptions for a workspace without a request
   * principal. Routes must keep using `listSubscriptions(principal)`.
   */
  async listEnabledSubscriptionsForBackgroundRefresh(
    workspaceId: WorkspaceId,
  ): Promise<readonly CalendarSubscription[]> {
    const subscriptions = await this.deps.kernel.work.listCalendarSubscriptions(workspaceId);
    return subscriptions.filter((subscription) => subscription.enabled);
  }

  /**
   * Background scheduler seam: refreshes one subscription with the existing ETag /
   * If-Modified-Since caching and SSRF guards, isolating network failures into `lastError`.
   * Returns `null` when the subscription disappeared between listing and refreshing.
   */
  async refreshSubscriptionInBackground(
    workspaceId: WorkspaceId,
    subscriptionId: CalendarSubId,
  ): Promise<CalendarSubscriptionRefreshResult | null> {
    const existing = await this.deps.kernel.work.getCalendarSubscriptionById(
      workspaceId,
      subscriptionId,
    );
    if (!existing) return null;
    const actor: CalendarSyncActor = {
      workspaceId,
      actorType: ACTOR_TYPES.byKey.System,
      actorId: "calendar-refresh-scheduler",
    };
    return this.refreshThroughPipeline({
      principal: calendarSyncPrincipal(actor),
      subscriptionId: existing.id,
      commandTransport: "scheduler",
      actorType: actor.actorType,
    });
  }

  async refreshSubscription(
    principal: Principal,
    subscriptionId: CalendarSubId,
  ): Promise<{ readonly subscription: CalendarSubscription; readonly syncedCount: number }> {
    await this.assertSubscriptionPermission(principal, "write");
    const existing = await this.deps.kernel.work.getCalendarSubscriptionById(
      principal.workspaceId,
      subscriptionId,
    );
    if (!existing) {
      throw new InkadeError(
        "NOT_FOUND",
        `Calendar subscription "${subscriptionId}" not found`,
      );
    }
    return this.refreshThroughPipeline({
      principal,
      subscriptionId: existing.id,
      commandTransport: "rest",
      actorType: principal.actorType,
    });
  }

  /**
   * Runs one refresh through the command pipeline: the ICS fetch and its `ts-ics` parse stay in
   * the lock-free `prepare()` phase, the cache swap and channel metadata commit atomically, and
   * the `entity.changed` frame fires only after the commit. A transport/parse failure is isolated
   * into `lastError` (never thrown) exactly like the pre-pipeline behaviour.
   */
  private async refreshThroughPipeline(params: {
    readonly principal: Principal;
    readonly subscriptionId: CalendarSubId;
    readonly commandTransport: CommandTransport;
    readonly actorType: ActorType;
  }): Promise<CalendarSubscriptionRefreshResult> {
    const execCtx = createExecutionContext({
      transport: AUDIT_TRANSPORTS.byKey.System,
      commandTransport: params.commandTransport,
    });
    const input = { subscriptionId: params.subscriptionId, actorType: params.actorType };
    try {
      const command = createCalendarRefreshCommand({
        fetchIcs: (subscription) => this.fetchIcs(subscription),
      });
      const result = await this.pipeline.run(command, params.principal, input, execCtx);
      return { subscription: result.subscription, syncedCount: result.syncedCount };
    } catch (error) {
      // A subscription that vanished mid-refresh must stay a hard NOT_FOUND, not a recorded error.
      if (isInkadeError(error) && error.code === INKADE_ERROR_CODES.byKey.NotFound) throw error;
      const message = error instanceof Error ? error.message : String(error);
      const failed = await this.pipeline.run(
        createCalendarRefreshErrorCommand(),
        params.principal,
        { subscriptionId: params.subscriptionId, message },
        execCtx,
      );
      return { subscription: failed, syncedCount: 0 };
    }
  }

  /** Lock-free ICS network read: conditional headers, redirect/SSRF guards and a hard deadline. */
  private async fetchIcs(sub: CalendarSubscription): Promise<CalendarIcsFetchResult> {
    const normalizedUrl = normalizeCalendarFeedUrl(sub.url);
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
        init: { method: "GET", headers, signal: controller.signal },
      });

      if (response.status === 304) {
        await response.body?.cancel().catch(() => {
          /* best-effort response drain on 304 Not Modified */
        });
        return { notModified: true };
      }

      if (!response.ok) {
        await response.body?.cancel().catch(() => {
          /* best-effort response drain on non-OK calendar response */
        });
        throw new Error(`HTTP ${response.status} ${response.statusText}`.trim());
      }

      const bytes = await readBytesWithLimit(response, MAX_ICS_BYTES, {
        signal: controller.signal,
      });
      return {
        notModified: false,
        etag: response.headers.get("etag"),
        lastModified: response.headers.get("last-modified"),
        rawText: new TextDecoder().decode(bytes),
      };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async listEvents(
    principal: Principal,
    query: ListCalendarEventsQuery,
  ): Promise<readonly CalendarEventInstance[]> {
    await this.assertSubscriptionPermission(principal, "read");
    if (!(await this.canReadWorkspaceExternalCalendars(principal))) {
      return [];
    }
    return this.listEnabledCalendarEvents(principal.workspaceId, query);
  }

  /**
   * Workspace-level external calendars are read-only time reference data rather than
   * space-owned documents, so a space-scoped principal keeps visibility as long as it is not
   * zero-scope, does not exclude `space` entities, and resolves to at least one readable space in
   * this workspace. Everything else fails closed.
   */
  private async canReadWorkspaceExternalCalendars(principal: Principal): Promise<boolean> {
    const { scope } = principal;
    if (scope.allowedEntityTypes !== undefined) {
      if (scope.allowedEntityTypes.length === 0) return false;
      if (!scope.allowedEntityTypes.some((pattern) => matchesEntityTypePattern("space", pattern))) {
        return false;
      }
    }
    // Workspace-level external calendars carry neither tags nor trust tiers, so a token narrowed
    // to a tag allowlist or trust-tier allowlist can never prove access to them: fail closed.
    if (scope.tagAllowlist !== undefined) return false;
    if (scope.allowedTrustTiers !== undefined) return false;
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    const allowedSpaceIds = resolveAllowedSpaceIds(scope, allSpaces);
    return allowedSpaceIds === "*" || allowedSpaceIds.size > 0;
  }

  private async listEnabledCalendarEvents(
    workspaceId: WorkspaceId,
    query: ListCalendarEventsQuery,
  ): Promise<readonly CalendarEventInstance[]> {
    const windowStart = parseWindowBoundary(query.start, false, query.timezone);
    const windowEnd = parseWindowBoundary(query.end, true, query.timezone);
    if (Temporal.Instant.compare(windowStart, windowEnd) >= 0) {
      return [];
    }

    const cached = await this.deps.kernel.work.listCalendarEventsCache(workspaceId, {
      subscriptionId: query.subscriptionId,
      onlyEnabledSubscriptions: true,
    });
    return expandCachedCalendarEvents(cached, windowStart, windowEnd, query.timezone);
  }

  private resolveTaskDateBounds(
    startRaw: string,
    endRaw: string,
    timezone?: string | null,
  ): { readonly startKey: string; readonly endKey: string } | null {
    const startTrimmed = startRaw.trim();
    const endTrimmed = endRaw.trim();
    if (!startTrimmed || !endTrimmed) return null;
    const isPlain = (v: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(v);
    const hasOffset = (v: string): boolean => /(?:[+-]\d{2}:\d{2})$/.test(v);
    const explicitTz = timezone?.trim() ? sanitizeTimeZone(timezone) : undefined;

    let startInstant: Temporal.Instant | null = null;
    let startKey: string;
    if (isPlain(startTrimmed)) {
      startKey = startTrimmed;
      startInstant = Temporal.PlainDate.from(startTrimmed)
        .toZonedDateTime(explicitTz ?? "UTC")
        .toInstant();
    } else if (!explicitTz && hasOffset(startTrimmed)) {
      startKey = startTrimmed.slice(0, 10);
      startInstant = Temporal.Instant.from(startTrimmed);
    } else {
      startInstant = Temporal.Instant.from(startTrimmed);
      startKey = startInstant.toZonedDateTimeISO(explicitTz ?? "UTC").toPlainDate().toString();
    }

    let endKey: string;
    if (isPlain(endTrimmed)) {
      endKey = endTrimmed;
    } else {
      const offsetMatch = !explicitTz ? endTrimmed.match(/([+-]\d{2}:\d{2})$/) : null;
      const tz = explicitTz ?? offsetMatch?.[1] ?? "UTC";
      const endInstant = Temporal.Instant.from(endTrimmed);
      if (Temporal.Instant.compare(endInstant, startInstant) < 0) {
        return null;
      }
      const endZdt = endInstant.toZonedDateTimeISO(tz);
      const isExactMidnight =
        endZdt.hour === 0 &&
        endZdt.minute === 0 &&
        endZdt.second === 0 &&
        endZdt.millisecond === 0 &&
        endZdt.microsecond === 0 &&
        endZdt.nanosecond === 0;
      endKey =
        isExactMidnight && Temporal.Instant.compare(endInstant, startInstant) > 0
          ? endInstant.subtract({ nanoseconds: 1 }).toZonedDateTimeISO(tz).toPlainDate().toString()
          : endZdt.toPlainDate().toString();
    }
    return startKey <= endKey ? { startKey, endKey } : null;
  }

  async listScheduledTasks(
    principal: Principal,
    query: ListScheduledTasksQuery,
  ): Promise<readonly CalendarScheduledTaskItem[]> {
    const bounds = this.resolveTaskDateBounds(query.start, query.end, query.timezone);
    if (!bounds) {
      return [];
    }
    const { startKey, endKey } = bounds;

    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    if (query.spaceId) {
      if (!allSpaces.some((s) => s.id === query.spaceId)) {
        throw new InkadeError("NOT_FOUND", `Space "${query.spaceId}" not found`);
      }
      assertScope(
        principal.scope,
        "read",
        { entityType: CORE_ENTITY_TYPES.byKey.Task, spaceId: query.spaceId },
        allSpaces,
      );
    }

    const pushdown = buildEntityScopePushdown(principal, allSpaces, "task");
    if (pushdown.isEmpty) {
      return [];
    }

    const results: CalendarScheduledTaskItem[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await this.deps.kernel.work.listTasks(principal.workspaceId, {
        spaceId: query.spaceId,
        projectId: query.projectId,
        includeCompleted: query.includeCompleted ?? false,
        cursor,
        limit: 200,
        scope: pushdown.filter,
      });
      for (const task of res.tasks) {
        const primaryDate = task.scheduledDate ?? task.dueDate;
        const scheduledSpanEnd =
          task.scheduledEndDate !== null &&
          task.scheduledEndDate !== undefined &&
          task.scheduledDate !== null &&
          task.scheduledEndDate > task.scheduledDate
            ? task.scheduledEndDate
            : task.scheduledDate;
        const inScheduledRange =
          task.scheduledDate !== null &&
          task.scheduledDate <= endKey &&
          scheduledSpanEnd !== null &&
          scheduledSpanEnd >= startKey;
        const inDueRange =
          task.dueDate !== null &&
          task.dueDate >= startKey &&
          task.dueDate <= endKey;
        if (!primaryDate || (!inScheduledRange && !inDueRange)) continue;
        results.push({
          taskId: task.id,
          taskKey: task.taskKey,
          spaceId: task.spaceId,
          projectId: task.projectId,
          statusId: task.statusId,
          priority: task.priority,
          title: task.title,
          scheduledDate: task.scheduledDate,
          scheduledEndDate: task.scheduledEndDate ?? null,
          scheduledSlot: task.scheduledSlot,
          scheduledStartMin: task.scheduledStartMin,
          durationMin: task.durationMin,
          dueDate: task.dueDate,
          dueTimeMin: task.dueTimeMin,
          recurrenceRule: task.recurrenceRule,
          completedAt: task.completedAt,
          canceledAt: task.canceledAt,
        });
      }
      if (!res.hasMore || !res.nextCursor) break;
      cursor = res.nextCursor;
    }

    return results.sort((a, b) => {
      const da = a.scheduledDate ?? a.dueDate ?? "";
      const db = b.scheduledDate ?? b.dueDate ?? "";
      return (
        da.localeCompare(db) ||
        (a.scheduledStartMin ?? Number.MAX_SAFE_INTEGER) -
          (b.scheduledStartMin ?? Number.MAX_SAFE_INTEGER) ||
        a.taskId.localeCompare(b.taskId)
      );
    });
  }

  async getScheduleOverview(
    principal: Principal,
    query: ListScheduledTasksQuery & { readonly subscriptionId?: CalendarSubId | undefined },
  ): Promise<CalendarScheduleOverview> {
    const tasks = await this.listScheduledTasks(principal, query);
    let events: readonly CalendarEventInstance[] = [];
    if (await this.canReadWorkspaceExternalCalendars(principal)) {
      events = await this.listEnabledCalendarEvents(principal.workspaceId, {
        start: query.start,
        end: query.end,
        subscriptionId: query.subscriptionId,
        timezone: query.timezone,
      });
    }
    return { events, tasks };
  }

  async createFeedToken(
    principal: Principal,
  ): Promise<{
    readonly tokenId: ApiTokenId;
    readonly rawToken: string;
    readonly expiresAt: string;
  }> {
    assertPrincipalGovernanceAllowed(principal, "calendar.feed_token.create");
    const allSpaces = await getAllWorkspaceSpaces(this.deps.kernel, principal.workspaceId);
    assertAdminPrincipal(principal, allSpaces);

    const FEED_TOKEN_TTL_DAYS = 90;
    const expiresAt = new Date(
      Date.now() + FEED_TOKEN_TTL_DAYS * 24 * 60 * 60 * 1000,
    ).toISOString();
    const issuerRef =
      principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token
        ? `token:${principal.tokenId}`
        : `user:${principal.userId}`;
    const { rawToken, tokenPrefix } = generateRawCalendarFeedToken();
    const tokenHash = await sha256Hex(rawToken);
    const created = await this.deps.kernel.workspaceAuth.createApiToken(principal.workspaceId, {
      name: "Calendar ICS Feed",
      scope: {
        permission: TOKEN_PERMISSIONS.byKey.Read,
        spaceIds: principal.scope.spaceIds,
        includeDescendants: principal.scope.includeDescendants,
        ...(principal.scope.tagAllowlist !== undefined
          ? { tagAllowlist: principal.scope.tagAllowlist }
          : {}),
        ...(principal.scope.allowedTrustTiers !== undefined
          ? { allowedTrustTiers: principal.scope.allowedTrustTiers }
          : {}),
        allowedEntityTypes: ["task"],
        denyHardDelete: true,
      },
      issuerRef,
      tokenHash,
      tokenPrefix,
      expiresAt,
    });
    return { tokenId: created.id, rawToken, expiresAt };
  }
}
