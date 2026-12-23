import type { MiddlewareHandler } from "hono";
import { isInkadeError, AUDIT_DECISIONS, AUDIT_TRANSPORTS } from "@inkade/core";
import {
  buildSinkAuditFields,
  isAccessDeniedError,
  recordAuditOutcomeSafe,
  type PrincipalAuditEventInput,
} from "../../application/audit-runner.ts";
import {
  createExecutionContext,
  type AuditSink,
} from "../../application/execution-context.ts";
import type { ServerLogger } from "../../logger.ts";
import type { AuditService } from "../../services/audit-service.ts";
import type { WakeService } from "../../services/wake-service.ts";
import type { InkadeAppEnv } from "../../types.ts";

/**
 * Attaches an explicit ExecutionContext for REST requests and records access-control/fallback audits.
 */
export function createRestAuditMiddleware(
  auditService: AuditService,
  wakeService: WakeService,
  logger?: ServerLogger,
): MiddlewareHandler<InkadeAppEnv> {
  return async (c, next) => {
    const path = c.req.path;
    const headerBatchId = auditService.resolveRequestBatchHeader(c.req.header("x-inkade-batch-id"));
    const bridgeContext = wakeService.parseBridgeHeaders(c.req.raw.headers);
    const sink: AuditSink = {};
    const execCtx = createExecutionContext({
      transport: AUDIT_TRANSPORTS.byKey.Rest,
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
    if (!principal || sink.recorded) return;

    const method = c.req.method.toUpperCase();
    const isMutation = method !== "GET" && method !== "HEAD" && method !== "OPTIONS";
    const err = c.error;

    if (err && !isAccessDeniedError(err)) {
      return;
    }
    if (!err && (!isMutation || c.res.status >= 400)) {
      return;
    }

    sink.recorded = true;
    const batchMeta = auditService.ensureActiveBatchContext(principal, execCtx);
    const baseFields = buildSinkAuditFields({
      transport: AUDIT_TRANSPORTS.byKey.Rest,
      action: `${method} ${path}`,
      defaultResource: path,
      targetIds: { spaceId: null, documentId: null, artifactId: null },
      sink,
      batchMeta,
    });

    const event: PrincipalAuditEventInput = err
      ? {
          ...baseFields,
          decision: AUDIT_DECISIONS.byKey.Denied,
          reason: err.message,
          summary: `${isInkadeError(err) ? err.code : "ERROR"}: ${err.message}`,
          reversible: false,
          irreversibleReason: "Access denied",
        }
      : {
          ...baseFields,
          decision: AUDIT_DECISIONS.byKey.Allowed,
          summary: sink.summary ?? `${method} ${path} -> ${c.res.status}`,
          beforeRevisionId: sink.beforeRevisionId ?? null,
          afterRevisionId: sink.afterRevisionId ?? null,
          diffPreview: sink.diffPreview ?? null,
          reversible: sink.reversible ?? false,
          irreversibleReason: sink.irreversibleReason ?? null,
        };

    await recordAuditOutcomeSafe(auditService, principal, event, execCtx, logger);
  };
}
