import { Hono, type MiddlewareHandler } from "hono";
import { asDocumentId, embedCommandInputSchema, InkadeError } from "@inkade/core";
import type { StorageDialect, TokenRuleRepo } from "@inkade/db";
import type { UseCaseDispatcher } from "../application/dispatcher.ts";
import type { EmbedTicketManager } from "../auth/embed-ticket.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { InkadeServices } from "../services/index.ts";
import type { InkadeAppEnv } from "../types.ts";
import { zValidate } from "./validation.ts";
import { registerAdminRoutes } from "./v1/admin.ts";
import { registerAiRoutes } from "./v1/ai.ts";
import { registerArtifactRoutes } from "./v1/artifacts.ts";
import { registerAttachmentRoutes } from "./v1/attachments.ts";
import { createRestAuditMiddleware } from "./v1/audit-middleware.ts";
import {
  registerAuthenticatedWorkspaceRoutes,
  registerPublicBootstrapRoutes,
} from "./v1/bootstrap.ts";
import { registerClipRoutes } from "./v1/clips.ts";
import { registerBriefingRoutes } from "./v1/briefings.ts";
import { registerContextPackRoutes } from "./v1/context-packs.ts";
import { registerDocumentRoutes } from "./v1/documents.ts";
import { registerHighlightRoutes } from "./v1/highlights.ts";
import {
  registerIngestAndPdfRoutes,
  registerPublicIngestRoutes,
} from "./v1/ingest-pdf.ts";
import { registerMaintenanceRoutes } from "./v1/maintenance.ts";
import { registerOutlineRoutes } from "./v1/outline.ts";
import { registerPreferencesRoutes } from "./v1/preferences.ts";
import { registerRealtimeRoutes } from "./v1/realtime.ts";
import { registerSearchRoutes } from "./v1/search.ts";
import { registerShareLinkRoutes } from "./v1/share-links.ts";
import { registerSpaceRoutes } from "./v1/spaces.ts";
import { registerTaskRoutes } from "./v1/tasks.ts";
import { registerThreadRoutes } from "./v1/threads.ts";

export interface ApiV1RouterDeps {
  readonly dialect: StorageDialect;
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly embedTickets: EmbedTicketManager;
  readonly sseHub: SseHub;
  readonly services: InkadeServices;
  readonly dispatcher: UseCaseDispatcher;
  readonly principalMiddleware: MiddlewareHandler<InkadeAppEnv>;
}

export function createApiV1Router(deps: ApiV1RouterDeps): Hono<InkadeAppEnv> {
  const router = new Hono<InkadeAppEnv>();
  const { services, dispatcher } = deps;

  registerPublicBootstrapRoutes(router, {
    dialect: deps.dialect,
    services,
    embedTickets: deps.embedTickets,
  });
  registerPublicIngestRoutes(router, services);

  router.use("*", deps.principalMiddleware);
  router.use("*", createRestAuditMiddleware(services.audit, services.wake));

  router.post(
    "/embed/command",
    zValidate("json", embedCommandInputSchema),
    async (c) => {
      const body = c.req.valid("json");
      const principal = c.get("principal");
      let resolvedEmbedSessionId: string | null = c.get("embedSessionId") ?? null;

      if (body.embedSessionId) {
        if (resolvedEmbedSessionId && resolvedEmbedSessionId !== body.embedSessionId) {
          throw new InkadeError("FORBIDDEN", "Embed session mismatch for bearer session");
        }
        const session = deps.embedTickets.resolveSessionById(body.embedSessionId);
        if (!session) {
          throw new InkadeError("UNAUTHORIZED", "Invalid or expired embed session");
        }
        if (session.principal.workspaceId !== principal.workspaceId) {
          throw new InkadeError("FORBIDDEN", "Embed session belongs to another workspace");
        }
        if (
          principal.kind === "token" &&
          (session.principal.kind !== "token" ||
            session.principal.tokenId !== principal.tokenId)
        ) {
          throw new InkadeError("FORBIDDEN", "Embed session belongs to another token");
        }
        if (
          principal.kind === "user" &&
          (session.principal.kind !== "user" ||
            session.principal.userId !== principal.userId)
        ) {
          throw new InkadeError("FORBIDDEN", "Embed session belongs to another user");
        }
        resolvedEmbedSessionId = session.embedSessionId;
      }

      const rawDocId =
        body.message.type === "host.goto_anchor" ? body.message.payload.documentId : null;
      const doc = rawDocId
        ? await services.document.getDocument(principal, asDocumentId(rawDocId))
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
          direction: "host_to_inkade",
          embedSessionId: resolvedEmbedSessionId,
          targetTokenId: principal.kind === "token" ? principal.tokenId : null,
          targetUserId: principal.kind === "user" ? principal.userId : null,
          message: body.message,
        },
      });

      return c.json({
        ok: true,
        eventId: evt.eventId,
        seq: evt.seq,
        embedSessionId: resolvedEmbedSessionId,
      });
    },
  );

  registerAuthenticatedWorkspaceRoutes(router, {
    services,
    dispatcher,
    embedTickets: deps.embedTickets,
  });
  registerSpaceRoutes(router, services, dispatcher);
  registerDocumentRoutes(router, services, dispatcher);
  registerHighlightRoutes(router, services, dispatcher);
  registerShareLinkRoutes(router, services);
  registerAttachmentRoutes(router, services);
  registerTaskRoutes(router, services, dispatcher);
  registerOutlineRoutes(router, services, dispatcher);
  registerThreadRoutes(router, services, dispatcher);
  registerClipRoutes(router, services, dispatcher);
  registerSearchRoutes(router, services, dispatcher);
  registerAdminRoutes(router, services, dispatcher);
  registerAiRoutes(router, services);
  registerArtifactRoutes(router, services, dispatcher);
  registerContextPackRoutes(router, services, dispatcher);
  registerBriefingRoutes(router, services);
  registerPreferencesRoutes(router, services);
  registerIngestAndPdfRoutes(router, services);
  registerMaintenanceRoutes(router, services);
  registerRealtimeRoutes(router, {
    sseHub: deps.sseHub,
    tokenRuleRepo: deps.tokenRuleRepo,
    embedTickets: deps.embedTickets,
    services,
    dispatcher,
  });

  return router;
}
