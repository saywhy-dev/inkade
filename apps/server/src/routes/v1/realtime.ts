import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  embedShellEventInputSchema,
  InkadeError,
  updateViewerContextInputSchema,
  type InkadeEvent,
} from "@inkade/core";
import type { TokenRuleRepo, WorkspaceRepo } from "@inkade/db";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import {
  authorizeEmbedMessageTarget,
  resolveAuthorizedEmbedSessionId,
} from "../../auth/embed-session-guard.ts";
import type { EmbedTicketManager } from "../../auth/embed-ticket.ts";
import { resolveCurrentPrincipalScope } from "../../auth/principal.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

export interface RealtimeRouteDeps {
  readonly sseHub: SseHub;
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly workspaceRepo?: WorkspaceRepo | undefined;
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly services: InkadeServices;
  readonly dispatcher: UseCaseDispatcher;
}

export function registerRealtimeRoutes(
  router: Hono<InkadeAppEnv>,
  deps: RealtimeRouteDeps,
): void {
  router.get("/viewer-context", async (c) => {
    const result = await deps.dispatcher.dispatch({
      op: "get_viewer_context",
      principal: c.get("principal"),
      input: {},
      ctx: c.get("execCtx"),
    });
    return c.json(result);
  });

  router.post(
    "/viewer-context",
    zValidate("json", updateViewerContextInputSchema),
    async (c) => {
      const result = await deps.services.viewerContext.updateContext(
        c.get("principal"),
        c.req.valid("json"),
      );
      return c.json(result);
    },
  );

  router.post(
    "/embed/shell-event",
    zValidate("json", embedShellEventInputSchema),
    async (c) => {
      const principal = c.get("principal");
      const body = c.req.valid("json");
      const effectiveEmbedSessionId = await resolveAuthorizedEmbedSessionId({
        embedTickets: deps.embedTickets,
        tokenRuleRepo: deps.tokenRuleRepo,
        principal,
        authenticatedEmbedSessionId: c.get("embedSessionId") ?? null,
        requestedEmbedSessionId: body.embedSessionId,
      });

      const { doc, spaceId, target } = await authorizeEmbedMessageTarget(
        {
          getDocument: (p, id) => deps.services.document.getDocument(p, id),
          getSpace: (p, id) => deps.services.space.getSpace(p, id),
          getTask: (p, id) => deps.services.task.getTask(p, id),
          getProject: (p, id) => deps.services.project.getProject(p, id),
        },
        principal,
        body.message,
      );

      const evt = deps.sseHub.publish({
        type: "embed.shell_event",
        workspaceId: principal.workspaceId,
        spaceId,
        ...(target ? { entityType: target.entityType, entityId: target.entityId } : {}),
        documentId: doc?.id,
        documentKind: doc?.kind,
        tags: doc?.tags,
        actorType: principal.actorType,
        payload: {
          direction: "inkade_to_host",
          embedSessionId: effectiveEmbedSessionId,
          targetTokenId: principal.kind === "token" ? principal.tokenId : null,
          targetUserId: principal.kind === "user" ? principal.userId : null,
          message: body.message,
        },
      });

      return c.json({
        ok: true,
        eventId: evt.eventId,
        seq: evt.seq,
        embedSessionId: effectiveEmbedSessionId,
      });
    },
  );

  router.get("/events", async (c) => {
    const principal = c.get("principal");
    const subscriberIdentity = {
      tokenId: principal.kind === "token" ? principal.tokenId : null,
      userId: principal.kind === "user" ? principal.userId : null,
      embedSessionId: c.get("embedSessionId") ?? null,
    };

    const lastEventIdRaw =
      c.req.header("last-event-id") ?? c.req.query("lastEventId") ?? undefined;
    const lastSeq =
      lastEventIdRaw !== undefined && /^\d+$/.test(lastEventIdRaw.trim())
        ? Number(lastEventIdRaw.trim())
        : null;

    const initialScope = await resolveCurrentPrincipalScope(
      principal,
      deps.tokenRuleRepo,
      deps.workspaceRepo,
    );
    if (!initialScope) {
      throw new InkadeError("UNAUTHORIZED", "Token is no longer active");
    }

    return streamSSE(c, async (stream) => {
      let closed = false;
      const subscriberId = `sub_${crypto.randomUUID()}`;

      const cleanupFns: Array<() => void> = [];
      const cleanup = () => {
        if (closed) return;
        closed = true;
        for (const fn of cleanupFns) {
          fn();
        }
      };

      stream.onAbort(cleanup);
      c.req.raw.signal.addEventListener("abort", cleanup, { once: true });

      // Flush response headers immediately so fetch-based SSE clients open without waiting for the first domain event.
      await stream.writeln(": connected\n");

      // Replay ordering contract: subscribe FIRST into a per-connection staging queue, then read +
      // filter history from a live replay window, then flush the staged events deduplicated by seq.
      // This closes the async window where an event published between `getEventsSince()` and
      // `subscribe()` was neither in the snapshot nor in the subscriber list and got lost forever.
      let replaying = lastSeq !== null;
      // Seq ids are only unique for replayable (non-transient) events, so dedupe strictly between
      // the replayed history and the staged live queue instead of filtering every write by seq.
      const replayedSeqs = new Set<number>();
      const staged: InkadeEvent[] = [];

      const writeEvent = async (envelope: InkadeEvent): Promise<void> => {
        if (closed) return;
        await stream.writeSSE({
          id: String(envelope.seq),
          event: envelope.type,
          data: JSON.stringify(envelope),
        });
      };

      const replayWindow =
        lastSeq !== null
          ? deps.sseHub.openReplayWindow(lastSeq, principal.workspaceId)
          : null;
      let replayWindowClosed = false;
      const closeReplayWindowOnce = (): void => {
        if (replayWindowClosed) return;
        replayWindowClosed = true;
        replayWindow?.close();
      };
      if (replayWindow) {
        cleanupFns.push(closeReplayWindowOnce);
      }

      const unsubscribe = deps.sseHub.subscribe({
        id: subscriberId,
        workspaceId: principal.workspaceId,
        ...subscriberIdentity,
        resolveScope: () =>
          resolveCurrentPrincipalScope(principal, deps.tokenRuleRepo, deps.workspaceRepo),
        send: async (envelope) => {
          if (closed) return;
          if (replaying) {
            staged.push(envelope);
            return;
          }
          await writeEvent(envelope);
        },
        onRevoked: () => {
          cleanup();
          void stream.close();
        },
      });
      let unsubscribed = false;
      const unsubscribeOnce = (): void => {
        if (unsubscribed) return;
        unsubscribed = true;
        unsubscribe();
      };
      cleanupFns.push(unsubscribeOnce);

      if (replayWindow && lastSeq !== null) {
        try {
          if (replayWindow.gapFromSeq !== null) {
            // Explicit gap signal: events before this seq were evicted from the workspace ring
            // buffer, so the client must reconcile through a delta pull / checksum sweep.
            await stream.writeSSE({
              event: "sync.gap",
              data: JSON.stringify({
                type: "sync.gap",
                workspaceId: principal.workspaceId,
                fromSeq: replayWindow.gapFromSeq,
                currentSeq: deps.sseHub.currentSeq,
              }),
            });
          }
          const visibleMissed = await deps.sseHub.filterEventsForScope(
            replayWindow.events,
            principal.workspaceId,
            initialScope,
            subscriberIdentity,
          );
          for (const evt of visibleMissed) {
            if (closed) break;
            replayedSeqs.add(evt.seq);
            await writeEvent(evt);
          }
          replaying = false;
          while (staged.length > 0) {
            const evt = staged.shift();
            if (evt === undefined) break;
            if (closed) break;
            if (replayedSeqs.has(evt.seq)) continue;
            await writeEvent(evt);
          }
          replayedSeqs.clear();
        } catch (error) {
          // A throwing scope filter / write must never leave a replay window or subscriber behind.
          unsubscribeOnce();
          throw error;
        } finally {
          closeReplayWindowOnce();
        }
      }

      const keepAliveTimer = setInterval(() => {
        if (closed) return;
        void stream.writeln(": keepalive\n").catch(() => {
          cleanup();
        });
      }, 20_000);
      if (typeof keepAliveTimer === "object" && "unref" in keepAliveTimer) {
        keepAliveTimer.unref();
      }
      cleanupFns.push(() => clearInterval(keepAliveTimer));

      await new Promise<void>((resolve) => {
        if (closed) {
          resolve();
          return;
        }
        cleanupFns.push(resolve);
      });
    });
  });
}
