import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import {
  asDocumentId,
  docIdParamSchema,
  embedShellEventInputSchema,
  InkadeError,
  type InkadeToHostMessage,
  updateViewerContextInputSchema,
} from "@inkade/core";
import type { TokenRuleRepo } from "@inkade/db";
import type { UseCaseDispatcher } from "../../application/dispatcher.ts";
import { resolveAuthorizedEmbedSessionId } from "../../auth/embed-session-guard.ts";
import type { EmbedTicketManager } from "../../auth/embed-ticket.ts";
import { resolveCurrentPrincipalScope } from "../../auth/principal.ts";
import type { SseHub } from "../../realtime/sse-hub.ts";
import type { YjsSyncHub } from "../../realtime/yjs-sync.ts";
import type { InkadeServices } from "../../services/index.ts";
import type { InkadeAppEnv } from "../../types.ts";
import { zValidate } from "../validation.ts";

export interface RealtimeRouteDeps {
  readonly sseHub: SseHub;
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly embedTickets?: EmbedTicketManager | undefined;
  readonly yjsHub: YjsSyncHub;
  readonly services: InkadeServices;
  readonly dispatcher: UseCaseDispatcher;
}

function extractDocumentIdFromInkadeMessage(message: InkadeToHostMessage): string | null {
  switch (message.type) {
    case "inkade.route_changed":
    case "inkade.place_changed":
    case "inkade.request.spawn_thread":
      return message.payload.documentId ?? null;
    case "inkade.request.open_thread":
      return message.payload.binding.documentId ?? null;
    default:
      return null;
  }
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

      const rawDocId = extractDocumentIdFromInkadeMessage(body.message);
      const doc = rawDocId
        ? await deps.services.document.getDocument(principal, asDocumentId(rawDocId))
        : null;

      const evt = deps.sseHub.publish({
        type: "embed.shell_event",
        workspaceId: principal.workspaceId,
        spaceId: doc?.spaceId ?? null,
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

  router.post("/sync/:docId/ticket", zValidate("param", docIdParamSchema), async (c) => {
    const principal = c.get("principal");
    const { docId: documentId } = c.req.valid("param");
    const sink = c.get("execCtx").auditSink;
    if (sink) {
      sink.action = "POST /api/v1/sync/:docId/ticket";
      sink.documentId = documentId;
      sink.resource = `/api/v1/sync/${documentId}/ticket`;
    }
    const issued = await deps.yjsHub.issueSyncTicket(principal, documentId);
    return c.json(issued, 201);
  });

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

      if (lastSeq !== null) {
        const missed = deps.sseHub.getEventsSince(lastSeq, principal.workspaceId);
        const visibleMissed = await deps.sseHub.filterEventsForScope(
          missed,
          principal.workspaceId,
          initialScope,
          subscriberIdentity,
        );
        for (const evt of visibleMissed) {
          if (closed) break;
          await stream.writeSSE({
            id: String(evt.seq),
            event: evt.type,
            data: JSON.stringify(evt),
          });
        }
      }

      const unsubscribe = deps.sseHub.subscribe({
        id: subscriberId,
        workspaceId: principal.workspaceId,
        ...subscriberIdentity,
        resolveScope: () =>
          resolveCurrentPrincipalScope(principal, deps.tokenRuleRepo,),
        send: async (envelope) => {
          if (closed) return;
          await stream.writeSSE({
            id: String(envelope.seq),
            event: envelope.type,
            data: JSON.stringify(envelope),
          });
        },
        onRevoked: () => {
          cleanup();
          void stream.close();
        },
      });
      cleanupFns.push(unsubscribe);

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
