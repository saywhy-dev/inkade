import type { MiddlewareHandler } from "hono";
import { isInkadeError } from "@inkade/core";
import {
  createExecutionContext,
  type AuditSink,
} from "../../application/execution-context.ts";
import type { AuditService } from "../../services/audit-service.ts";
import type { WakeService } from "../../services/wake-service.ts";
import type { InkadeAppEnv } from "../../types.ts";

/**
 * Attaches an explicit ExecutionContext for REST requests and records access-control/fallback audits.
 */
export function createRestAuditMiddleware(
  auditService: AuditService,
  wakeService: WakeService,
): MiddlewareHandler<InkadeAppEnv> {
  return async (c, next) => {
    const path = c.req.path;
    const headerBatchId = auditService.resolveRequestBatchHeader(c.req.header("x-inkade-batch-id"));
    const bridgeContext = wakeService.parseBridgeHeaders(c.req.raw.headers);
    const sink: AuditSink = {};
    const execCtx = createExecutionContext({
      transport: "rest",
      batchId: headerBatchId,
      bridgeContext,
      auditSink: sink,
    });
    c.set("execCtx", execCtx);

    if (path.endsWith("/events") || path.endsWith("/viewer-context")) {
      await next();
      return;
    }

    await next();

    const principal = c.get("principal");
    if (!principal) return;
    const batchMeta = auditService.ensureActiveBatchContext(principal, execCtx);

    const method = c.req.method.toUpperCase();
    const isMutation = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
    const err = c.error;

    if (err) {
      const denied =
        isInkadeError(err) &&
        (err.code === "FORBIDDEN" || err.code === "HARD_DELETE_BLOCKED");
      if (denied && !sink.recorded) {
        sink.recorded = true;
        await auditService
          .recordPrincipalEvent(
            principal,
            {
              transport: "rest",
              action: sink.action ?? `${method} ${path}`,
              resource: sink.resource ?? path,
              spaceId: sink.spaceId ?? null,
              documentId: sink.documentId ?? null,
              decision: "denied",
              reason: err.message,
              summary: `${err.code}: ${err.message}`,
              reversible: false,
              irreversibleReason: "Access denied",
              batchId: sink.batchId ?? batchMeta.batchId,
              executionMode: sink.executionMode ?? batchMeta.executionMode,
            },
            execCtx,
          )
          .catch(() => {});
      }
      return;
    }

    if (!sink.recorded && isMutation && c.res.status < 400) {
      await auditService
        .recordPrincipalEvent(
          principal,
          {
            transport: "rest",
            action: sink.action ?? `${method} ${path}`,
            resource: sink.resource ?? path,
            spaceId: sink.spaceId ?? null,
            documentId: sink.documentId ?? null,
            decision: "allowed",
            summary: sink.summary ?? `${method} ${path} -> ${c.res.status}`,
            beforeRevisionId: sink.beforeRevisionId ?? null,
            afterRevisionId: sink.afterRevisionId ?? null,
            diffPreview: sink.diffPreview ?? null,
            reversible: sink.reversible ?? false,
            irreversibleReason: sink.irreversibleReason ?? null,
            batchId: sink.batchId ?? batchMeta.batchId,
            executionMode: sink.executionMode ?? batchMeta.executionMode,
          },
          execCtx,
        )
        .catch(() => {});
    }
  };
}
