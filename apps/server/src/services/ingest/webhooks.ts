import { randomBytes } from "node:crypto";
import {
  asApiTokenId,
  createId,
  ID_PREFIXES,
  InkadeError,
  type AuditBatchId,
  type CreateIngestWebhookInput,
  type CreateIngestWebhookResponse,
  type DocumentRecord,
  type IngestWebhookId,
  type IngestWebhookRecord,
  type ParsedWebhookIngestPayload,
  type SpaceId,
  type UpdateIngestWebhookInput,
  AUDIT_TRANSPORTS,
  TOKEN_PERMISSIONS,
} from "@inkade/core";
import { createExecutionContext, type ExecutionContext } from "../../application/execution-context.ts";
import { sha256Hex } from "../../auth/tokens.ts";
import {
  publishSpaceEntityChanged,
  publishWorkspaceEntityChanged,
  type EntityChange,
} from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import { assertAdminPrincipal, getAllWorkspaceSpaces } from "../scope-guard.ts";
import { createWebhookIngestCommand } from "./commands.ts";
import { resolveDefaultCaptureSpaceId, type IngestServiceRuntimeDeps } from "./types.ts";

/**
 * Emits one ingest-webhook frame. Inside a `CommandPipeline` (`ctx.postCommit` present) the frame is
 * queued and only fires after the outermost transaction commits, so a rolled-back webhook write
 * emits zero frames.
 */
function publishWebhookChangeAfterCommit(
  deps: Pick<IngestServiceRuntimeDeps, "sseHub">,
  principal: Principal,
  spaceId: SpaceId | null,
  change: EntityChange,
  ctx?: ExecutionContext,
): void {
  if (ctx?.suppressSse) return;
  const publish = (): void => {
    if (spaceId === null) {
      publishWorkspaceEntityChanged(deps.sseHub, principal, change);
      return;
    }
    publishSpaceEntityChanged(deps.sseHub, principal, spaceId, change);
  };
  const postCommit = ctx?.postCommit;
  if (postCommit !== undefined) {
    postCommit.enqueueSse(publish);
    return;
  }
  publish();
}

export async function listWebhooksOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
): Promise<readonly IngestWebhookRecord[]> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);
  return deps.kernel.object.listIngestWebhooks(principal.workspaceId);
}

export async function createWebhookOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  input: CreateIngestWebhookInput,
  ctx?: ExecutionContext,
): Promise<CreateIngestWebhookResponse> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);
  const targetSpaceId = await resolveDefaultCaptureSpaceId(deps, principal, input.targetSpaceId);

  const rawToken = `ink_whk_${randomBytes(24).toString("base64url")}`;
  const tokenHash = await sha256Hex(rawToken);
  const tokenPrefix = rawToken.slice(0, 14);
  const webhook = await deps.kernel.object.createIngestWebhook(principal.workspaceId, {
    name: input.name,
    targetSpaceId,
    defaultKind: input.defaultKind ?? "clip",
    tags: input.tags ?? [],
    enabled: input.enabled ?? true,
    tokenHash,
    tokenPrefix,
  });

  publishWebhookChangeAfterCommit(
    deps,
    principal,
    webhook.targetSpaceId,
    { entity: "ingest_webhook", action: "created", entityId: webhook.id },
    ctx,
  );

  return {
    webhook,
    rawToken,
    ingestPath: `/api/v1/ingest/${rawToken}`,
  };
}

export async function updateWebhookOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  webhookId: IngestWebhookId,
  patch: UpdateIngestWebhookInput,
  ctx?: ExecutionContext,
): Promise<IngestWebhookRecord> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);
  if (patch.targetSpaceId) {
    await resolveDefaultCaptureSpaceId(deps, principal, patch.targetSpaceId);
  }
  const updated = await deps.kernel.object.updateIngestWebhook(principal.workspaceId, webhookId, patch);
  publishWebhookChangeAfterCommit(
    deps,
    principal,
    updated.targetSpaceId,
    { entity: "ingest_webhook", action: "updated", entityId: updated.id },
    ctx,
  );
  return updated;
}

export async function deleteWebhookOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  webhookId: IngestWebhookId,
  ctx?: ExecutionContext,
): Promise<void> {
  const allSpaces = await getAllWorkspaceSpaces(deps.kernel, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);
  await deps.kernel.object.deleteIngestWebhook(principal.workspaceId, webhookId);
  publishWebhookChangeAfterCommit(
    deps,
    principal,
    null,
    { entity: "ingest_webhook", action: "deleted", entityId: webhookId },
    ctx,
  );
}

export async function resolveWebhookByTokenOp(
  deps: Pick<IngestServiceRuntimeDeps, "kernel">,
  rawToken: string,
): Promise<IngestWebhookRecord> {
  const cleanToken = rawToken.trim();
  if (!cleanToken) {
    throw new InkadeError("UNAUTHORIZED", "Missing webhook token");
  }
  const tokenHash = await sha256Hex(cleanToken);
  const webhook = await deps.kernel.object.findIngestWebhookByTokenHash(tokenHash);
  if (!webhook || !webhook.enabled) {
    throw new InkadeError("UNAUTHORIZED", "Invalid or disabled webhook token");
  }
  return webhook;
}

export async function ingestByWebhookTokenOp(
  deps: IngestServiceRuntimeDeps,
  rawToken: string,
  payload: ParsedWebhookIngestPayload,
): Promise<{
  readonly webhookId: IngestWebhookId;
  readonly document: DocumentRecord;
  readonly batchId: AuditBatchId;
}> {
  const webhook = await resolveWebhookByTokenOp(deps, rawToken);

  deps.webhookRateLimiter.consume(webhook.id);

  const scopedPrincipal: Principal = {
    kind: "token",
    actorType: "agent",
    actorId: asApiTokenId(`whk_${webhook.id}`),
    workspaceId: webhook.workspaceId,
    tokenId: asApiTokenId(`tok_${webhook.id}`),
    tokenName: `Webhook:${webhook.name}`,
    scope: {
      permission: TOKEN_PERMISSIONS.byKey.Write,
      spaceIds: [webhook.targetSpaceId],
      includeDescendants: false,
      denyHardDelete: true,
    },
  };

  const batchId: AuditBatchId = createId(ID_PREFIXES.auditBatch);
  return deps.commandPipeline.run(
    createWebhookIngestCommand(deps),
    scopedPrincipal,
    { webhook, payload, batchId },
    createExecutionContext({
      transport: AUDIT_TRANSPORTS.byKey.System,
      batchId,
      commandTransport: "webhook",
    }),
  );
}
