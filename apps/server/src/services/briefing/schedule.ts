import {
  asApiTokenId,
  evaluateScopeAccess,
  InkadeError,
  intersectTokenScopes,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type BriefingJobId,
  type BriefingSourcesConfig,
  type Space,
  type SpaceId,
  type TokenScope,
  type WorkspaceId,
} from "@inkade/core";
import {
  type BriefingJobCreationAudit,
  type BriefingRepo,
  type TokenRuleRepo,
} from "@inkade/db";
import { Cron } from "croner";
import { resolveFallbackSpace } from "../../lib/default-space-resolver.ts";
import type { Principal } from "../../types.ts";
import { assertScope } from "../scope-guard.ts";

export function validateScheduleConfig(cronExpr: string, timezone: string): string {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: timezone });
  } catch {
    throw new InkadeError("VALIDATION_ERROR", `Invalid IANA timezone "${timezone}"`);
  }

  let probe: Cron;
  try {
    probe = new Cron(cronExpr, { timezone, paused: true });
  } catch (err) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      `Invalid cron expression "${cronExpr}": ${err instanceof Error ? err.message : "parse failed"}`,
    );
  }
  try {
    const nextRun = probe.nextRun();
    if (!nextRun) {
      throw new InkadeError(
        "VALIDATION_ERROR",
        `Cron expression "${cronExpr}" produces no upcoming occurrences in timezone "${timezone}"`,
      );
    }
    return nextRun.toISOString();
  } finally {
    probe.stop();
  }
}

export function computeNextRunAt(
  cronExpr: string,
  timezone: string,
  enabled: boolean,
): string | null {
  if (!enabled) return null;
  try {
    const probe = new Cron(cronExpr, { timezone, paused: true });
    try {
      return probe.nextRun()?.toISOString() ?? null;
    } finally {
      probe.stop();
    }
  } catch {
    // intentional-fallback: best-effort lookup failed; absence is a valid fallback
    return null;
  }
}

export function enrichJobNextRun(job: AgentBriefingJobRecord): AgentBriefingJobRecord {
  return {
    ...job,
    nextRunAt: computeNextRunAt(job.cronExpr, job.timezone, job.enabled),
  };
}

export function resolveTargetSpaceId(
  job: Pick<AgentBriefingJobRecord, "target">,
  allSpaces: readonly Space[],
): SpaceId {
  if (job.target.targetSpaceId) {
    return job.target.targetSpaceId;
  }
  const preferredPresets =
    job.target.mode === "daily_section" ? (["daily"] as const) : (["research", "inbox"] as const);
  const resolved = resolveFallbackSpace(allSpaces, { preferredPresets });
  if (resolved) {
    return resolved.id;
  }
  const anySeedOrFirst = allSpaces[0]?.id;
  if (anySeedOrFirst) {
    return anySeedOrFirst;
  }
  throw new InkadeError("NOT_FOUND", "No workspace space available for briefing target");
}

/**
 * A job may only read sources the caller can read right now. `sources.spaceIds` is a
 * declaration of intent, so it is authorised before it is persisted — otherwise a
 * one-space token could schedule a job that reads the whole workspace.
 */
export function assertSourcesWithinScope(
  scope: TokenScope,
  sources: BriefingSourcesConfig,
  allSpaces: readonly Space[],
): void {
  if (sources.spaceIds === "*") {
    if (scope.spaceIds === "*") return;
    // "*" is only honest when it covers every live space the caller could reach.
    for (const space of allSpaces) {
      assertScope(scope, "read", { spaceId: space.id, resourceType: "space" }, allSpaces);
    }
    return;
  }
  for (const spaceId of sources.spaceIds) {
    assertScope(scope, "read", { spaceId, resourceType: "space" }, allSpaces);
  }
}

/** Audit columns recorded on the job so a schedule run never has to guess a scope. */
export function creationAudit(principal: Principal): BriefingJobCreationAudit {
  return {
    createdByTokenId: principal.kind === "token" ? principal.tokenId : null,
    creatorScope: principal.scope,
  };
}

/**
 * Scheduled runs carry the scope the job was saved under. A legacy row without one,
 * or a creator token that has since been revoked, fails closed instead of widening.
 */
export async function resolveScheduledPrincipal(
  tokenRuleRepo: TokenRuleRepo,
  workspaceId: WorkspaceId,
  job: AgentBriefingJobRecord,
  allSpaces: readonly Space[],
): Promise<Principal | string> {
  const creatorScope = job.creatorScope ?? null;
  if (creatorScope === null) {
    return "Legacy briefing job missing creator scope; re-save job to authorize";
  }

  const creatorTokenId = job.createdByTokenId ?? null;
  let scope: TokenScope = creatorScope;
  if (creatorTokenId !== null) {
    const tokenRecord = await tokenRuleRepo.getApiTokenById(workspaceId, creatorTokenId);
    if (
      !tokenRecord ||
      tokenRecord.revokedAt !== null ||
      (tokenRecord.expiresAt !== null && Date.parse(tokenRecord.expiresAt) <= Date.now())
    ) {
      return "Briefing creator token is missing, revoked, or expired; re-save job to authorize";
    }
    scope = intersectTokenScopes(creatorScope, tokenRecord.scope, allSpaces, {
      forceDenyHardDelete: true,
    });
  }

  const actorId = creatorTokenId ?? job.tokenRuleId ?? asApiTokenId("tok_briefing_scheduler");
  return {
    kind: "token",
    tokenId: actorId,
    tokenName: `briefing:${job.name}`,
    workspaceId,
    scope,
    actorType: "agent",
    actorId,
  };
}

/** Records the refusal as an inspected failed run without touching any workspace data. */
export async function recordScheduledFailure(
  briefingRepo: BriefingRepo,
  workspaceId: WorkspaceId,
  job: AgentBriefingJobRecord,
  message: string,
): Promise<void> {
  const nowIso = new Date().toISOString();
  await briefingRepo.createBriefingRun(workspaceId, {
    jobId: job.id,
    triggerKind: "schedule",
    status: "failed",
    errorMessage: message,
    startedAt: nowIso,
    finishedAt: nowIso,
    durationMs: 0,
  });
  await briefingRepo.updateBriefingJob(workspaceId, job.id, {
    lastRunAt: nowIso,
    lastStatus: "failed",
  });
}

export async function resolveExecutionScope(
  tokenRuleRepo: TokenRuleRepo,
  principal: Principal,
  job: AgentBriefingJobRecord,
  allSpaces: readonly Space[],
): Promise<{ readonly effectiveScope: TokenScope; readonly tokenPolicyError: string | null }> {
  let baseIntersected = intersectTokenScopes(principal.scope, principal.scope, allSpaces, {
    forceDenyHardDelete: true,
  });

  if (!job.tokenRuleId) {
    return { effectiveScope: baseIntersected, tokenPolicyError: null };
  }

  const tokenRecord = await tokenRuleRepo.getApiTokenById(
    principal.workspaceId,
    job.tokenRuleId,
  );
  if (
    !tokenRecord ||
    tokenRecord.revokedAt !== null ||
    (tokenRecord.expiresAt !== null && Date.parse(tokenRecord.expiresAt) <= Date.now())
  ) {
    return {
      effectiveScope: baseIntersected,
      tokenPolicyError: "Assigned briefing API token policy is missing, revoked, or expired",
    };
  }

  baseIntersected = intersectTokenScopes(baseIntersected, tokenRecord.scope, allSpaces, {
    forceDenyHardDelete: true,
  });
  return { effectiveScope: baseIntersected, tokenPolicyError: null };
}

export function filterVisibleBriefingJobs(
  principal: Principal,
  jobs: readonly AgentBriefingJobRecord[],
  allSpaces: readonly Space[],
): AgentBriefingJobRecord[] {
  return jobs
    .filter((job) => {
      if (principal.scope.spaceIds === "*") return true;
      const spaceId = resolveTargetSpaceId(job, allSpaces);
      return evaluateScopeAccess(principal.scope, "read", { spaceId, resourceType: "space" }, allSpaces)
        .allowed;
    })
    .map(enrichJobNextRun);
}

export function filterVisibleBriefingRuns(
  principal: Principal,
  runs: readonly AgentBriefingRunRecord[],
  jobs: readonly AgentBriefingJobRecord[],
  allSpaces: readonly Space[],
): readonly AgentBriefingRunRecord[] {
  if (principal.scope.spaceIds === "*") return runs;
  const jobById = new Map(jobs.map((j) => [j.id, j]));
  return runs.filter((run) => {
    const job = jobById.get(run.jobId);
    if (!job) return true;
    const spaceId = resolveTargetSpaceId(job, allSpaces);
    return evaluateScopeAccess(principal.scope, "read", { spaceId, resourceType: "space" }, allSpaces)
      .allowed;
  });
}

export function stopAndClearCronJobs(activeCronJobs: Map<BriefingJobId, Cron>): void {
  for (const cron of activeCronJobs.values()) {
    cron.stop();
  }
  activeCronJobs.clear();
}

export function registerCronForBriefingJob(params: {
  readonly activeCronJobs: Map<BriefingJobId, Cron>;
  readonly schedulerEnabled: boolean;
  readonly job: AgentBriefingJobRecord;
  readonly onTick: (workspaceId: WorkspaceId, jobId: BriefingJobId) => void | Promise<void>;
  readonly warn?: ((msg: string, meta?: unknown) => void) | undefined;
}): void {
  const { activeCronJobs, schedulerEnabled, job, onTick, warn } = params;
  const existing = activeCronJobs.get(job.id);
  if (existing) {
    existing.stop();
    activeCronJobs.delete(job.id);
  }
  if (!schedulerEnabled || !job.enabled) {
    return;
  }
  try {
    const cron = new Cron(
      job.cronExpr,
      { timezone: job.timezone, protect: true, unref: true },
      () => onTick(job.workspaceId, job.id),
    );
    activeCronJobs.set(job.id, cron);
  } catch (err) {
    warn?.("Failed to register briefing cron schedule", {
      jobId: job.id,
      cronExpr: job.cronExpr,
      timezone: job.timezone,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
