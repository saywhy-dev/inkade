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
  type UpdateIngestWebhookInput,
} from "@inkade/core";
import { createExecutionContext } from "../../application/execution-context.ts";
import { sha256Hex } from "../../auth/tokens.ts";
import {
  publishSpaceEntityChanged,
  publishWorkspaceEntityChanged,
} from "../../realtime/entity-events.ts";
import type { Principal } from "../../types.ts";
import { assertAdminPrincipal, getAllWorkspaceSpaces } from "../scope-guard.ts";
import { resolveDefaultCaptureSpaceId, type IngestServiceRuntimeDeps } from "./types.ts";

export async function listWebhooksOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
): Promise<readonly IngestWebhookRecord[]> {
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);
  return deps.ingestRepo.listIngestWebhooks(principal.workspaceId);
}

export async function createWebhookOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  input: CreateIngestWebhookInput,
): Promise<CreateIngestWebhookResponse> {
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);
  const targetSpaceId = await resolveDefaultCaptureSpaceId(deps, principal, input.targetSpaceId);

  const rawToken = `ink_whk_${randomBytes(24).toString("base64url")}`;
  const tokenHash = await sha256Hex(rawToken);
  const tokenPrefix = rawToken.slice(0, 14);
  const webhook = await deps.ingestRepo.createIngestWebhook(principal.workspaceId, {
    name: input.name,
    targetSpaceId,
    defaultKind: input.defaultKind ?? "clip",
    tags: input.tags ?? [],
    enabled: input.enabled ?? true,
    tokenHash,
    tokenPrefix,
  });

  publishSpaceEntityChanged(deps.sseHub, principal, webhook.targetSpaceId, {
    entity: "ingest_webhook",
    action: "created",
    entityId: webhook.id,
  });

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
): Promise<IngestWebhookRecord> {
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);
  if (patch.targetSpaceId) {
    await resolveDefaultCaptureSpaceId(deps, principal, patch.targetSpaceId);
  }
  const updated = await deps.ingestRepo.updateIngestWebhook(principal.workspaceId, webhookId, patch);
  publishSpaceEntityChanged(deps.sseHub, principal, updated.targetSpaceId, {
    entity: "ingest_webhook",
    action: "updated",
    entityId: updated.id,
  });
  return updated;
}

export async function deleteWebhookOp(
  deps: IngestServiceRuntimeDeps,
  principal: Principal,
  webhookId: IngestWebhookId,
): Promise<void> {
  const allSpaces = await getAllWorkspaceSpaces(deps.spaceRepo, principal.workspaceId);
  assertAdminPrincipal(principal, allSpaces);
  await deps.ingestRepo.deleteIngestWebhook(principal.workspaceId, webhookId);
  publishWorkspaceEntityChanged(deps.sseHub, principal, {
    entity: "ingest_webhook",
    action: "deleted",
    entityId: webhookId,
  });
}

export async function resolveWebhookByTokenOp(
  deps: Pick<IngestServiceRuntimeDeps, "ingestRepo">,
  rawToken: string,
): Promise<IngestWebhookRecord> {
  const cleanToken = rawToken.trim();
  if (!cleanToken) {
    throw new InkadeError("UNAUTHORIZED", "Missing webhook token");
  }
  const tokenHash = await sha256Hex(cleanToken);
  const webhook = await deps.ingestRepo.findIngestWebhookByTokenHash(tokenHash);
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
      permission: "write",
      spaceIds: [webhook.targetSpaceId],
      includeDescendants: false,
      denyHardDelete: true,
    },
  };

  const body = (payload.contentMarkdown ?? payload.text ?? "").trim();
  const inferredTitle =
    payload.title?.trim() ||
    body.split(/\r?\n/)[0]?.replace(/^#+\s*/, "").trim().slice(0, 120) ||
    payload.url ||
    `Webhook Capture (${webhook.name})`;
  const kind = payload.kind ?? webhook.defaultKind;
  const tags = [...new Set([...webhook.tags, ...(payload.tags ?? [])])];
  const batchId: AuditBatchId = createId(ID_PREFIXES.auditBatch);

  const webhookCtx = createExecutionContext({ transport: "system", batchId });
  const created = await deps.documentService.createDocument(
    scopedPrincipal,
    {
      spaceId: webhook.targetSpaceId,
      kind,
      title: inferredTitle,
      contentMarkdown: kind === "outline" ? "" : body || inferredTitle,
      tags,
      sourceUrl: payload.url,
      sourceMeta: {
        ...(payload.sourceMeta ?? {}),
        ingestChannel: "webhook",
        webhookId: webhook.id,
        webhookName: webhook.name,
      },
      properties: payload.properties,
    },
    webhookCtx,
  );

  if (kind === "outline" && body) {
    const lines = body
      .split(/\r?\n/)
      .map((l) => l.replace(/^\s*[-*]\s+/, "").trim())
      .filter(Boolean);
    for (const line of lines.slice(0, 100)) {
      await deps.outlineService.createNode(
        scopedPrincipal,
        {
          documentId: created.id,
          parentNodeId: null,
          contentMarkdown: line,
          checked: null,
          collapsed: false,
        },
        webhookCtx,
      );
    }
  }

  await deps.ingestRepo.touchIngestWebhookLastUsed(webhook.id, new Date().toISOString());
  publishSpaceEntityChanged(
    deps.sseHub,
    { workspaceId: webhook.workspaceId, actorType: "agent" },
    webhook.targetSpaceId,
    {
      documentId: created.id,
      entity: "ingest_webhook",
      action: "ingested",
      entityId: webhook.id,
      relatedDocumentId: created.id,
    },
  );

  return {
    webhookId: webhook.id,
    document: created,
    batchId,
  };
}
