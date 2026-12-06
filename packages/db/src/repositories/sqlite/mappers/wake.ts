import {
  asApiTokenId,
  asBridgeSessionId,
  asDocumentId,
  asThreadBindingId,
  asWakeEventId,
  asWorkspaceId,
  jsonRecordSchema,
  normalizeHostKind,
  parseJsonWithSchema,
  wakeSourcePayloadSchema,
  type BridgeSessionRecord,
  type WakeEnvelope,
  type WakeSourcePayload,
} from "@inkade/core";
import type { bridgeSessions, threadWakeEvents } from "../../../schema/sqlite.ts";

function buildFallbackSourcePayload(row: typeof threadWakeEvents.$inferSelect): WakeSourcePayload {
  return {
    kind: "inkade.wake.v1",
    wakeId: asWakeEventId(row.id),
    reason: row.reason,
    senderKind: row.senderKind,
    senderName: row.senderName,
    documentId: asDocumentId(row.documentId),
    documentTitle: row.documentId,
    bindingId: row.bindingId ? asThreadBindingId(row.bindingId) : null,
    summary: row.summary,
    createdAt: row.createdAt,
  };
}

export function mapWakeEventRow(row: typeof threadWakeEvents.$inferSelect): WakeEnvelope {
  return {
    id: asWakeEventId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    bindingId: row.bindingId ? asThreadBindingId(row.bindingId) : null,
    documentId: asDocumentId(row.documentId),
    targetAdeKind: row.targetAdeKind ? normalizeHostKind(row.targetAdeKind) : null,
    targetExternalThreadId: row.targetExternalThreadId,
    targetWorkspacePath: row.targetWorkspacePath,
    targetTokenId: row.targetTokenId ? asApiTokenId(row.targetTokenId) : null,
    senderKind: row.senderKind,
    senderName: row.senderName,
    reason: row.reason,
    summary: row.summary,
    formattedPromptText: row.formattedPromptText,
    sourcePayload: parseJsonWithSchema(
      row.sourcePayloadJson,
      wakeSourcePayloadSchema,
      buildFallbackSourcePayload(row),
    ),
    deliveryStatus: row.deliveryStatus,
    attemptCount: row.attemptCount,
    lastError: row.lastError ?? null,
    createdAt: row.createdAt,
    deliveredAt: row.deliveredAt,
    ackedAt: row.ackedAt,
  };
}

export function mapBridgeSessionRow(
  row: typeof bridgeSessions.$inferSelect,
): BridgeSessionRecord {
  return {
    id: asBridgeSessionId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    harnessName: row.harnessName,
    adeKind: normalizeHostKind(row.adeKind),
    externalThreadId: row.externalThreadId,
    workspacePath: row.workspacePath,
    pid: row.pid,
    capabilities: parseJsonWithSchema(row.capabilitiesJson, jsonRecordSchema, {}),
    status: row.status,
    lastSeenAt: row.lastSeenAt,
    createdAt: row.createdAt,
  };
}
