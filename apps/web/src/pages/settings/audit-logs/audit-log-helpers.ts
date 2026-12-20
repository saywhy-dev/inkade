import type { AuditLogId, AuditLogRecord } from "@inkade/core";
import type { AgentLedgerCascadeStatus } from "../../../features/agents/AgentLedgerRow.tsx";
import { AUDIT_DECISIONS } from "@inkade/core";

const READ_ONLY_REST_PREFIXES = [
  "POST /api/v1/sync/pull",
  "POST /api/v1/sync/checksums",
  "POST /api/v1/search/",
  "GET ",
  "HEAD ",
] as const;

const READ_ONLY_MCP_ACTIONS: ReadonlySet<string> = new Set([
  "poll_wake_events",
  "get_thread_binding",
  "list_documents",
  "get_document",
  "search_documents",
  "get_context_pack",
  "bridge_heartbeat",
]);

export function isReadOnlyAuditPollingEntry(entry: AuditLogRecord): boolean {
  if (entry.decision !== AUDIT_DECISIONS.byKey.Allowed || entry.reversible) return false;
  const action = entry.action.trim();
  if (READ_ONLY_REST_PREFIXES.some((prefix) => action.startsWith(prefix))) {
    return true;
  }
  return READ_ONLY_MCP_ACTIONS.has(action);
}

export function resolveCascadeStatus(
  entryId: AuditLogId,
  hoveredAuditId: AuditLogId | null,
  affectedCascadeIdSet: ReadonlySet<string>,
): AgentLedgerCascadeStatus {
  if (hoveredAuditId === entryId) return "target";
  if (affectedCascadeIdSet.has(entryId)) return "downstream_review";
  return "none";
}

export function formatAuditLedgerSummary(logs: readonly AuditLogRecord[]): string {
  return logs
    .slice(0, 20)
    .map(
      (entry) =>
        `${entry.createdAt} | ${entry.tokenName ?? entry.principalKind} | ${entry.action} | ${entry.resource} | ${entry.decision}`,
    )
    .join("\n");
}
