/**
 * Public entry for the REST use-case dispatcher. The handler table and audit wrapper live in
 * `./dispatch/`; this module owns the dispatcher itself plus its public request/response surface.
 */
import { resolveOrCreateServerInstanceId } from "../services/sync/server-instance-id.ts";
import { extractAuditTargetIds, resolveDynamicMutatingOp, runAuditedUseCase } from "./audit-runner.ts";
import { createHandlers } from "./dispatch/handlers.ts";
import { MUTATING_REST_OPS } from "./dispatch/types.ts";
import type { DispatchRequest, RestUseCaseOp, UseCaseDispatcher, UseCaseDispatcherDeps } from "./dispatch/types.ts";
import type { ExecutionContext } from "./execution-context.ts";

export function createUseCaseDispatcher(deps: UseCaseDispatcherDeps): UseCaseDispatcher {
  const { services, documentRepo, logger } = deps;
  const serverInstanceId =
    deps.serverInstanceId ??
    services.serverInstanceId ??
    resolveOrCreateServerInstanceId(deps.dataDir ?? ":memory:");
  const handlers = createHandlers(deps, documentRepo, logger, serverInstanceId);

  return {
    async dispatch<K extends RestUseCaseOp>(
      req: DispatchRequest<K>,
    ): Promise<Record<string, unknown>> {
      const { op, principal, input, signal } = req;
      const rawArgs = input as Record<string, unknown>;
      const mutating = resolveDynamicMutatingOp(op, rawArgs, MUTATING_REST_OPS.has(op));
      return runAuditedUseCase(
        {
          auditService: services.audit,
          principal,
          action: op,
          transport: req.ctx.transport,
          mutating,
          targetIds: extractAuditTargetIds(rawArgs),
          execCtx: req.ctx,
          logger,
        },
        (effectiveCtx: ExecutionContext) => {
          const handler = handlers[op] as (
            p: typeof principal,
            a: typeof input,
            c: typeof effectiveCtx,
            s?: AbortSignal,
          ) => Promise<Record<string, unknown>>;
          return handler(principal, input, effectiveCtx, signal);
        },
      );
    },
  };
}

export type {
  UseCaseDispatcherDeps,
  RestUseCaseArgsMap,
  RestUseCaseOp,
  DispatchRequest,
  UseCaseDispatcher,
} from "./dispatch/types.ts";
