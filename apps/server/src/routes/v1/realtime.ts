import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  AUDIT_PRINCIPAL_KINDS,
  InkadeError,
  updateViewerContextInputSchema,
  type InkadeEvent,
} from "@inkade/core";
import { embedCommandInputSchema, embedShellEventInputSchema } from "@inkade/core/embed-bridge";
import {
  GET_VIEWER_CONTEXT_ENDPOINT,
  POST_EMBED_COMMAND_ENDPOINT,
  POST_EMBED_SHELL_EVENT_ENDPOINT,
  POST_VIEWER_CONTEXT_ENDPOINT,
} from "@inkade/core/contracts";
import type { InkadeDbKernel } from "@inkade/db";
import {
  authorizeEmbedMessageTarget,
  resolveAuthorizedEmbedSessionId,
} from "../../auth/embed-session-guard.ts";
import type { EmbedTicketManager } from "../../auth/embed-ticket.ts";
import { resolveCurrentPrincipalScope } from "../../auth/principal.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import {
  contractJson,
  v1Subpath,
  validateContractJson,
} from "../contract-route.ts";
import { restWriteCommand } from "./write-command.ts";

/** Upper bound on live SSE events buffered while a reconnecting stream finishes history replay. */
export const MAX_STAGED_REPLAY_EVENTS = 500;

export interface RealtimeRouteDeps {
  readonly sseHub: SseHub;
  readonly kernel: Pick<InkadeDbKernel, "workspaceAuth">;
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly services: InkadeServices;
  readonly maxStagedReplayEvents?: number | undefined;
}

export function registerRealtimeRoutes(
  router: Hono<InkadeAppEnv>,
  deps: RealtimeRouteDeps,
): void {
  const updateViewerContextCommand = restWriteCommand<
    Parameters<InkadeServices["viewerContext"]["updateContext"]>[1],
    Awaited<ReturnType<InkadeServices["viewerContext"]["updateContext"]>>
  >({
    kind: "viewer_context.update",
    auditAction: "update_viewer_context",
    mutating: false,
    mutatesSync: false,
    write: (principal, input) =>
      deps.services.viewerContext.updateContext(principal, input),
  });

  router.get(v1Subpath(GET_VIEWER_CONTEXT_ENDPOINT), async (c) => {
    const context = await deps.services.viewerContext.getContext(c.get("principal"));
    return contractJson(c, GET_VIEWER_CONTEXT_ENDPOINT, context);
  });

  router.post(
    v1Subpath(POST_VIEWER_CONTEXT_ENDPOINT),
    validateContractJson(POST_VIEWER_CONTEXT_ENDPOINT, updateViewerContextInputSchema),
    async (c) => {
      const result = await deps.services.commandPipeline.run(
        updateViewerContextCommand,
        c.get("principal"),
        c.req.valid("json"),
        c.get("execCtx"),
      );
      return contractJson(c, POST_VIEWER_CONTEXT_ENDPOINT, result);
    },
  );

  router.post(
    v1Subpath(POST_EMBED_SHELL_EVENT_ENDPOINT),
    validateContractJson(POST_EMBED_SHELL_EVENT_ENDPOINT, embedShellEventInputSchema),
    async (c) => {
      const principal = c.get("principal");
      const body = c.req.valid("json");
      const effectiveEmbedSessionId = await resolveAuthorizedEmbedSessionId({
        embedTickets: deps.embedTickets,
        kernel: deps.kernel,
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
          targetTokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null,
          targetUserId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? principal.userId : null,
          message: body.message,
        },
      });

      return contractJson(c, POST_EMBED_SHELL_EVENT_ENDPOINT, {
        ok: true,
        eventId: evt.eventId,
        seq: evt.seq,
        embedSessionId: effectiveEmbedSessionId,
      });
    },
  );

  router.post(
    v1Subpath(POST_EMBED_COMMAND_ENDPOINT),
    validateContractJson(POST_EMBED_COMMAND_ENDPOINT, embedCommandInputSchema),
    async (c) => {
      const body = c.req.valid("json");
      const principal = c.get("principal");
      const resolvedEmbedSessionId = await resolveAuthorizedEmbedSessionId({
        embedTickets: deps.embedTickets,
        kernel: deps.kernel,
        principal,
        authenticatedEmbedSessionId: c.get("embedSessionId") ?? null,
        requestedEmbedSessionId: body.embedSessionId,
      });

      // Host → Inkade direction only resolves document/space targets: the host owns the task and
      // project surfaces, so those targets are not addressable over this channel.
      const { doc, spaceId } = await authorizeEmbedMessageTarget(
        {
          getDocument: (p, id) => deps.services.document.getDocument(p, id),
          getSpace: (p, id) => deps.services.space.getSpace(p, id),
        },
        principal,
        body.message,
      );

      const evt = deps.sseHub.publish({
        type: "embed.shell_event",
        workspaceId: principal.workspaceId,
        spaceId,
        documentId: doc?.id,
        documentKind: doc?.kind,
        tags: doc?.tags,
        actorType: principal.actorType,
        payload: {
          direction: "host_to_inkade",
          embedSessionId: resolvedEmbedSessionId,
          targetTokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null,
          targetUserId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? principal.userId : null,
          message: body.message,
        },
      });

      return contractJson(c, POST_EMBED_COMMAND_ENDPOINT, {
        ok: true,
        eventId: evt.eventId,
        seq: evt.seq,
        embedSessionId: resolvedEmbedSessionId,
      });
    },
  );

  router.get("/events", async (c) => {
    const principal = c.get("principal");
    const subscriberIdentity = {
      tokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null,
      userId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? principal.userId : null,
      embedSessionId: c.get("embedSessionId") ?? null,
    };

    const lastEventIdRaw =
      c.req.header("last-event-id") ?? c.req.query("lastEventId") ?? undefined;
    const lastSeq =
      lastEventIdRaw !== undefined && /^\d+$/.test(lastEventIdRaw.trim())
        ? Number(lastEventIdRaw.trim())
        : null;

    const initialScope = await resolveCurrentPrincipalScope(principal, deps.kernel);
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
      const onRequestAbort = (): void => {
        cleanup();
      };
      c.req.raw.signal.addEventListener("abort", onRequestAbort, { once: true });
      cleanupFns.push(() => {
        c.req.raw.signal.removeEventListener("abort", onRequestAbort);
      });

      // Flush response headers immediately so fetch-based SSE clients open without waiting for the first domain event.
      await stream.writeln(": connected\n");
      if (closed) return;

      // Replay ordering contract: subscribe FIRST into a bounded per-connection staging queue,
      // then read + filter history from a live replay window, then flush staged events deduplicated
      // by unique eventId (transient events reuse seq, so deduping by seq can drop live frames).
      const maxStagedEvents = Math.max(
        1,
        deps.maxStagedReplayEvents ?? MAX_STAGED_REPLAY_EVENTS,
      );
      let replaying = lastSeq !== null;
      const replayedEventIds = new Set<string>();
      const staged: InkadeEvent[] = [];
      let stagedOverflowed = false;
      let stagedOverflowFromSeq: number | null = null;

      const writeEvent = async (envelope: InkadeEvent): Promise<void> => {
        if (closed) return;
        await stream.writeSSE({
          id: String(envelope.seq),
          event: envelope.type,
          data: JSON.stringify(envelope),
        });
      };

      const writeSyncGap = async (fromSeq: number): Promise<void> => {
        if (closed) return;
        await stream.writeSSE({
          event: "sync.gap",
          data: JSON.stringify({
            type: "sync.gap",
            workspaceId: principal.workspaceId,
            fromSeq,
            currentSeq: deps.sseHub.currentSeq,
          }),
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
        resolveScope: () => resolveCurrentPrincipalScope(principal, deps.kernel),
        send: async (envelope) => {
          if (closed) return;
          if (replaying) {
            if (stagedOverflowed) {
              if (stagedOverflowFromSeq === null || envelope.seq < stagedOverflowFromSeq) {
                stagedOverflowFromSeq = envelope.seq;
              }
              return;
            }
            if (staged.length >= maxStagedEvents) {
              stagedOverflowed = true;
              let minSeq = envelope.seq;
              for (const item of staged) {
                if (item.seq < minSeq) minSeq = item.seq;
              }
              stagedOverflowFromSeq = minSeq;
              staged.length = 0;
              return;
            }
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
      if (closed) {
        closeReplayWindowOnce();
        unsubscribeOnce();
        return;
      }

      if (replayWindow && lastSeq !== null) {
        try {
          if (replayWindow.gapFromSeq !== null) {
            // Explicit gap signal: events before this seq were evicted from the workspace ring
            // buffer, so the client must reconcile through a delta pull / checksum sweep.
            await writeSyncGap(replayWindow.gapFromSeq);
          }
          const visibleMissed = await deps.sseHub.filterEventsForScope(
            replayWindow.events,
            principal.workspaceId,
            initialScope,
            subscriberIdentity,
          );
          for (const evt of visibleMissed) {
            if (closed) break;
            replayedEventIds.add(evt.eventId);
            await writeEvent(evt);
          }
          replaying = false;
          if (stagedOverflowed) {
            await writeSyncGap(stagedOverflowFromSeq ?? lastSeq + 1);
          } else {
            for (const evt of staged.splice(0)) {
              if (closed) break;
              if (replayedEventIds.has(evt.eventId)) continue;
              replayedEventIds.add(evt.eventId);
              await writeEvent(evt);
            }
          }
          replayedEventIds.clear();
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
      keepAliveTimer.unref?.();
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
