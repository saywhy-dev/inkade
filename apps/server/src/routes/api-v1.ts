import { Hono, type MiddlewareHandler } from "hono";
import { embedCommandInputSchema } from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import type { InkadeAuth } from "../auth/better-auth.ts";
import type { PrincipalResolutionResult } from "../auth/principal.ts";
import {
  authorizeEmbedMessageTarget,
  resolveAuthorizedEmbedSessionId,
} from "../auth/embed-session-guard.ts";
import type { EmbedTicketManager } from "../auth/embed-ticket.ts";
import type { ServerLogger } from "../logger.ts";
import type { SseHub } from "../realtime/sse-hub.ts";
import type { InkadeServices } from "../services/index.ts";
import type { InkadeAppEnv } from "../types.ts";
import { zValidate } from "./validation.ts";
import { registerAccountRoutes } from "./v1/account.ts";
import { registerAdminRoutes } from "./v1/admin.ts";
import { registerAiRoutes } from "./v1/ai.ts";
import { registerArtifactRoutes } from "./v1/artifacts.ts";
import { registerAttachmentRoutes } from "./v1/attachments.ts";
import { createRestAuditMiddleware } from "./v1/audit-middleware.ts";
import { registerAudioIngestRoutes } from "./v1/audio-ingest.ts";
import {
  registerAuthenticatedWorkspaceRoutes,
  registerPublicBootstrapRoutes,
} from "./v1/bootstrap.ts";
import { registerBriefingRoutes } from "./v1/briefings.ts";
import { registerClipRoutes } from "./v1/clips.ts";
import { registerContextPackRoutes } from "./v1/context-packs.ts";
import { registerDocumentRoutes } from "./v1/documents.ts";
import { registerEntityCommentRoutes } from "./v1/entity-comments.ts";
import { registerEntityLinkRoutes } from "./v1/entity-links.ts";
import { registerEntityRoutes } from "./v1/entities.ts";
import { registerInboxRoutes } from "./v1/inbox.ts";
import { registerImportHubRoutes } from "./v1/import-hub.ts";
import {
  registerIngestFeedsAndWebhooksRoutes,
  registerPublicIngestRoutes,
} from "./v1/ingest-feeds-webhooks.ts";
import { registerMaintenanceRoutes } from "./v1/maintenance.ts";
import { registerMigrationRoutes } from "./v1/migration.ts";
import { registerObjectRoutes } from "./v1/objects.ts";
import { registerOutlineRoutes } from "./v1/outline.ts";
import { registerPdfRoutes } from "./v1/pdf.ts";
import { registerPreferencesRoutes } from "./v1/preferences.ts";
import { registerProjectRoutes } from "./v1/projects.ts";
import { registerRealtimeRoutes } from "./v1/realtime.ts";
import { registerSearchRoutes } from "./v1/search.ts";
import { registerShareLinkRoutes } from "./v1/share-links.ts";
import { registerSpaceRoutes } from "./v1/spaces.ts";
import { registerSyncRoutes } from "./v1/sync.ts";
import { registerTagRoutes } from "./v1/tags.ts";
import { registerTaskRoutes } from "./v1/tasks.ts";
import { registerThreadRoutes } from "./v1/threads.ts";
import { registerWorkflowRoutes } from "./v1/workflows.ts";
import {
  registerPublicInvitationRoutes,
  registerWorkspaceSaasRoutes,
} from "./v1/workspaces.ts";

export interface ApiV1RouterDeps {
  readonly kernel: InkadeDbKernel;
  readonly auth: InkadeAuth;
  readonly embedTickets: EmbedTicketManager;
  readonly sseHub: SseHub;
  readonly services: InkadeServices;
  readonly principalMiddleware: MiddlewareHandler<InkadeAppEnv>;
  readonly resolvePrincipal: (req: Request) => Promise<PrincipalResolutionResult>;
  readonly logger?: ServerLogger | undefined;
  /** Honour `X-Forwarded-*` only when the deployment trusts a reverse proxy. */
  readonly trustProxy?: boolean | undefined;
  /** Configured direct sub-path mount (INKADE_BASE_PATH) used for generated public URLs. */
  readonly configuredBasePath?: string | undefined;
}

export function createApiV1Router(deps: ApiV1RouterDeps): Hono<InkadeAppEnv> {
  const router = new Hono<InkadeAppEnv>();
  const { services } = deps;

  const forwardedTrust = { trustProxy: deps.trustProxy === true };
  const configuredBasePath = deps.configuredBasePath ?? "";
  registerPublicBootstrapRoutes(router, {
    services,
    embedTickets: deps.embedTickets,
    resolvePrincipal: deps.resolvePrincipal,
    configuredBasePath,
    forwardedTrust,
    trustProxy: deps.trustProxy,
  });
  registerPublicInvitationRoutes(router, services);
  registerPublicIngestRoutes(router, services);

  router.use("*", deps.principalMiddleware);
  router.use("*", createRestAuditMiddleware(services.audit, services.wake, deps.logger));

  router.post(
    "/embed/command",
    zValidate("json", embedCommandInputSchema),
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

      const { doc, spaceId } = await authorizeEmbedMessageTarget(
        {
          getDocument: (p, id) => services.document.getDocument(p, id),
          getSpace: (p, id) => services.space.getSpace(p, id),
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
    embedTickets: deps.embedTickets,
    trustProxy: deps.trustProxy,
  });
  registerWorkspaceSaasRoutes(router, services, deps.auth);
  registerAccountRoutes(router, services, deps.auth);
  registerSpaceRoutes(router, services, forwardedTrust, configuredBasePath);
  registerDocumentRoutes(router, services);
  registerProjectRoutes(router, services);
  registerWorkflowRoutes(router, services);
  registerEntityCommentRoutes(router, services);
  registerEntityLinkRoutes(router, services);
  registerEntityRoutes(router, services);
  registerObjectRoutes(router, services);
  registerShareLinkRoutes(router, services);
  registerAttachmentRoutes(router, services);
  registerTagRoutes(router, services);
  registerInboxRoutes(router, services);
  registerTaskRoutes(router, services);
  registerOutlineRoutes(router, services);
  registerThreadRoutes(router, services);
  registerClipRoutes(router, services);
  registerSearchRoutes(router, services, deps.kernel, deps.logger);
  registerAdminRoutes(router, services);
  registerAiRoutes(router, services);
  registerArtifactRoutes(router, services, forwardedTrust);
  registerContextPackRoutes(router, services, forwardedTrust, configuredBasePath);
  registerBriefingRoutes(router, services);
  registerPreferencesRoutes(router, services);
  registerImportHubRoutes(router, services);
  registerPdfRoutes(router, services);
  registerIngestFeedsAndWebhooksRoutes(router, services);
  registerAudioIngestRoutes(router, services);
  registerMaintenanceRoutes(router, services);
  registerMigrationRoutes(router, services);
  registerSyncRoutes(router, services);
  registerRealtimeRoutes(router, {
    sseHub: deps.sseHub,
    kernel: deps.kernel,
    embedTickets: deps.embedTickets,
    services,
  });

  return router;
}
