import { Hono, type MiddlewareHandler } from "hono";
import { embedCommandInputSchema, type WorkspaceId } from "@inkade/core";
import type { StorageDialect, TokenRuleRepo, WorkspaceRepo } from "@inkade/db";
import type { UseCaseDispatcher } from "../application/dispatcher.ts";
import type { InkadeAuth } from "../auth/better-auth.ts";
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
  readonly dialect: StorageDialect;
  readonly tokenRuleRepo: TokenRuleRepo;
  readonly workspaceRepo: WorkspaceRepo;
  readonly auth: InkadeAuth;
  readonly embedTickets: EmbedTicketManager;
  readonly sseHub: SseHub;
  readonly services: InkadeServices;
  readonly dispatcher: UseCaseDispatcher;
  readonly principalMiddleware: MiddlewareHandler<InkadeAppEnv>;
  readonly logger?: ServerLogger | undefined;
  /** Honour `X-Forwarded-*` only when the deployment trusts a reverse proxy. */
  readonly trustProxy?: boolean | undefined;
}

const SYNC_POKE_ENTITY_PATH_PATTERNS = [
  "/documents*",
  "/tasks*",
  "/projects*",
  "/milestones*",
  "/workflow-states*",
  "/comments*",
  "/entity-links*",
  "/entity-tags*",
  "/property-schemas*",
  "/spaces*",
] as const;

/**
 * One `sync.poke` per successful entity write request. REST writes already append
 * `sync_changelog` rows transactionally; without this wake-up other tabs never pull, so their
 * replica and reload hydration keep stale state. Publishing at the request boundary
 * (not per repository write) keeps bulk operations from storming peers.
 */
export async function publishSyncPoke(
  services: Pick<InkadeServices, "publishRestSyncPoke">,
  workspaceId: WorkspaceId,
): Promise<void> {
  await services.publishRestSyncPoke(workspaceId);
}

function createEntityWriteSyncPokeMiddleware(
  services: InkadeServices,
): MiddlewareHandler<InkadeAppEnv> {
  return async (c, next) => {
    await next();
    const method = c.req.method;
    if (method !== "POST" && method !== "PATCH" && method !== "PUT" && method !== "DELETE") return;
    if (c.res.status >= 400) return;
    await publishSyncPoke(services, c.get("principal").workspaceId);
  };
}

export function createApiV1Router(deps: ApiV1RouterDeps): Hono<InkadeAppEnv> {
  const router = new Hono<InkadeAppEnv>();
  const { services, dispatcher } = deps;
  services.syncPush.setOnAttachmentUnbound((workspaceId, attachmentId, entityType, entityId) =>
    services.attachment.purgeEntityAttachmentFts(
      workspaceId,
      attachmentId,
      entityType,
      entityId,
    ),
  );

  registerPublicBootstrapRoutes(router, {
    dialect: deps.dialect,
    services,
    embedTickets: deps.embedTickets,
  });
  registerPublicInvitationRoutes(router, services);
  registerPublicIngestRoutes(router, services);

  router.use("*", deps.principalMiddleware);
  router.use("*", createRestAuditMiddleware(services.audit, services.wake, deps.logger));

  const syncPokeMiddleware = createEntityWriteSyncPokeMiddleware(services);
  for (const pathPattern of SYNC_POKE_ENTITY_PATH_PATTERNS) {
    router.use(pathPattern, syncPokeMiddleware);
  }

  router.post(
    "/embed/command",
    zValidate("json", embedCommandInputSchema),
    async (c) => {
      const body = c.req.valid("json");
      const principal = c.get("principal");
      const resolvedEmbedSessionId = await resolveAuthorizedEmbedSessionId({
        embedTickets: deps.embedTickets,
        tokenRuleRepo: deps.tokenRuleRepo,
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
    dispatcher,
    embedTickets: deps.embedTickets,
    trustProxy: deps.trustProxy,
  });
  registerWorkspaceSaasRoutes(router, services, deps.auth);
  registerAccountRoutes(router, services, deps.auth);
  const forwardedTrust = { trustProxy: deps.trustProxy === true };
  registerSpaceRoutes(router, services, dispatcher, forwardedTrust);
  registerDocumentRoutes(router, services, dispatcher);
  registerProjectRoutes(router, services);
  registerWorkflowRoutes(router, services);
  registerEntityCommentRoutes(router, services);
  registerEntityLinkRoutes(router, services);
  registerEntityRoutes(router, services);
  registerShareLinkRoutes(router, services);
  registerAttachmentRoutes(router, services);
  registerTagRoutes(router, services);
  registerInboxRoutes(router, services);
  registerTaskRoutes(router, services, dispatcher);
  registerOutlineRoutes(router, services, dispatcher);
  registerThreadRoutes(router, services, dispatcher);
  registerClipRoutes(router, services, dispatcher);
  registerSearchRoutes(router, services, dispatcher);
  registerAdminRoutes(router, services, dispatcher);
  registerAiRoutes(router, services);
  registerArtifactRoutes(router, services, dispatcher, forwardedTrust);
  registerContextPackRoutes(router, services, dispatcher, forwardedTrust);
  registerBriefingRoutes(router, services);
  registerPreferencesRoutes(router, services);
  registerImportHubRoutes(router, services);
  registerPdfRoutes(router, services);
  registerIngestFeedsAndWebhooksRoutes(router, services);
  registerAudioIngestRoutes(router, services);
  registerMaintenanceRoutes(router, services);
  registerSyncRoutes(router, services);
  registerRealtimeRoutes(router, {
    sseHub: deps.sseHub,
    tokenRuleRepo: deps.tokenRuleRepo,
    workspaceRepo: deps.workspaceRepo,
    embedTickets: deps.embedTickets,
    services,
    dispatcher,
  });

  return router;
}
