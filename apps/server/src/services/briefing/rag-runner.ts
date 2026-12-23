import type {
  AgentBriefingJobRecord,
  AgentBriefingRunRecord,
  AuditBatchId,
  BriefingTriggerKind,
  Space,
  SpaceId,
} from "@inkade/core";
import {
  createCommandPipeline,
  type CommandPipeline,
} from "../../application/command-pipeline.ts";
import {
  createExecutionContext,
  type CommandTransport,
  type ExecutionContext,
} from "../../application/execution-context.ts";
import type { Principal } from "../../types.ts";
import { createBriefingWriteCommand } from "./commands.ts";
import type {
  BriefingRuntimeTransport,
  BriefingServiceDeps,
  GatheredBriefingEvidence,
} from "./types.ts";
import { BRIEFING_TRIGGER_KINDS, AUDIT_TRANSPORTS } from "@inkade/core";

/**
 * The shared pipeline wins when the host injects it; a local one over the same kernel keeps the
 * scheduler/CLI paths transactional in tests and before `create-services` wiring lands.
 */
function resolveBriefingPipeline(deps: BriefingServiceDeps): CommandPipeline {
  return (
    deps.commandPipeline ??
    createCommandPipeline({
      kernel: deps.kernel,
      sseHub: deps.sseHub,
      auditService: deps.auditService,
      ...(deps.onDocumentChanged !== undefined
        ? { onDocumentChanged: deps.onDocumentChanged }
        : {}),
    })
  );
}

/** Cron ticks are `scheduler` writes; every manual/CLI run inherits its own ingress. */
function resolveBriefingTransport(
  triggerKind: BriefingTriggerKind,
  ctx?: ExecutionContext,
): CommandTransport {
  if (ctx?.commandTransport !== undefined) return ctx.commandTransport;
  return triggerKind === BRIEFING_TRIGGER_KINDS.byKey.Schedule ? "scheduler" : "system";
}

export async function runBuiltinRagBriefing(params: {
  readonly deps: BriefingServiceDeps;
  readonly transport: BriefingRuntimeTransport;
  readonly principal: Principal;
  readonly job: AgentBriefingJobRecord;
  readonly run: AgentBriefingRunRecord;
  readonly batchId: AuditBatchId;
  readonly targetSpaceId: SpaceId;
  readonly allSpaces: readonly Space[];
  readonly evidence: GatheredBriefingEvidence;
  readonly startedMs: number;
  readonly triggerKind: BriefingTriggerKind;
  readonly ctx?: ExecutionContext | undefined;
}): Promise<AgentBriefingRunRecord> {
  const { deps, transport, principal, ctx, triggerKind, ...input } = params;
  const execCtx: ExecutionContext = {
    ...(ctx ?? createExecutionContext({ transport: AUDIT_TRANSPORTS.byKey.System })),
    commandTransport: resolveBriefingTransport(triggerKind, ctx),
  };

  return resolveBriefingPipeline(deps).run(
    createBriefingWriteCommand({ deps, transport }),
    principal,
    { ...input, triggerKind },
    execCtx,
  );
}
