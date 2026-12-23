import {
  AUDIT_PRINCIPAL_KINDS,
  BRIEFING_EXECUTION_PATHS,
  BRIEFING_TARGET_MODES,
  DOCUMENT_VISIBILITIES,
  evaluateScopeAccess,
  InkadeError,
  intersectTokenScopes,
  PERMISSION_RANK,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type BriefingJobId,
  type BriefingSourcesConfig,
  type OpenEntityType,
  type ScopeAction,
  type Space,
  type SpaceId,
  type TokenScope,
  type WorkspaceId,
  BRIEFING_RUN_STATUSES,
  BRIEFING_TRIGGER_KINDS,
  CORE_ENTITY_TYPES,
} from "@inkade/core";
import type { InkadeDbKernel } from "@inkade/db";
import { Cron } from "croner";
import { PrincipalResolver } from "../../auth/principal-resolver.ts";
import { resolveFallbackSpace } from "../../lib/default-space-resolver.ts";
import type { Principal } from "../../types.ts";
import {
  assertScope,
  isUnrestrictedAdmin,
} from "../scope-guard.ts";
import {
  authorizeTargetEntity,
  batchLoadEntityTargets,
  formatEntityRefKey,
  loadEntityTargetRecord,
  toLoadedScopeTarget,
  type LoadedEntityTarget,
} from "../entity-target-auth.ts";

/** Creation/ownership audit columns, taken from the kernel store so no mirrored port type is needed. */
export type BriefingJobCreationAudit = Pick<
  NonNullable<Parameters<InkadeDbKernel["object"]["createBriefingJob"]>[2]>,
  "createdByTokenId" | "creatorPrincipalId" | "creatorScope"
>;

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

function computeNextRunAt(cronExpr: string, timezone: string, enabled: boolean): string | null {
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
  fallbackEntitySpaceId?: SpaceId | null,
): SpaceId {
  if (job.target.targetSpaceId) {
    return job.target.targetSpaceId;
  }
  if (fallbackEntitySpaceId) {
    return fallbackEntitySpaceId;
  }
  const preferredPresets =
    job.target.mode === BRIEFING_TARGET_MODES.byKey.DailySection ? (["daily"] as const) : (["research", "inbox"] as const);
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

export function isLoadedBriefingTargetAvailable(
  loaded: LoadedEntityTarget | null | undefined,
): loaded is LoadedEntityTarget {
  if (!loaded || loaded.trashed) return false;
  if (loaded.document && loaded.document.visibility !== DOCUMENT_VISIBILITIES.byKey.User) return false;
  if (loaded.project && loaded.project.archivedAt !== null) return false;
  return true;
}

export async function authorizeOptionalJobTargetEntity(
  kernel: InkadeDbKernel,
  principal: Principal,
  input: {
    readonly targetEntityType?: OpenEntityType | null | undefined;
    readonly targetEntityId?: string | null | undefined;
  },
  action: ScopeAction,
  allSpaces: readonly Space[],
): Promise<SpaceId | null> {
  const hasType = input.targetEntityType != null;
  const hasId = typeof input.targetEntityId === "string" && input.targetEntityId.trim().length > 0;
  if (hasType !== hasId) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Both targetEntityType and targetEntityId must be provided together",
    );
  }
  if (!input.targetEntityType || !input.targetEntityId) {
    return null;
  }
  const { loaded } = await authorizeTargetEntity(
    kernel,
    principal,
    { entityType: input.targetEntityType, entityId: input.targetEntityId },
    action,
    { allSpaces, hideUnseen: true },
  );
  if (!isLoadedBriefingTargetAvailable(loaded)) {
    throw new InkadeError(
      "NOT_FOUND",
      `Target ${input.targetEntityType} "${input.targetEntityId}" not found`,
    );
  }
  return loaded.spaceId;
}

export function assertSourcesWithinScope(
  scope: TokenScope,
  sources: BriefingSourcesConfig,
  allSpaces: readonly Space[],
): void {
  if (sources.spaceIds === "*") {
    if (scope.spaceIds === "*") return;
    for (const space of allSpaces) {
      assertScope(scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId: space.id }, allSpaces);
    }
    return;
  }
  if (sources.spaceIds.length === 0) {
    throw new InkadeError(
      "VALIDATION_ERROR",
      "Briefing job sources.spaceIds must include at least one space when not targeting all spaces",
    );
  }
  for (const spaceId of sources.spaceIds) {
    assertScope(scope, "read", { entityType: CORE_ENTITY_TYPES.byKey.Space, spaceId }, allSpaces);
  }
}

/** Audit columns recorded on the job so scheduled execution always re-validates the real creator. */
export function creationAudit(principal: Principal): BriefingJobCreationAudit {
  return {
    createdByTokenId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.Token ? principal.tokenId : null,
    creatorPrincipalId: principal.kind === AUDIT_PRINCIPAL_KINDS.byKey.User ? principal.userId : principal.tokenId,
    creatorScope: principal.scope,
  };
}

/**
 * Resolves the live creator principal on scheduled cron execution via `PrincipalResolver`.
 * Fails closed whenever creatorScope/creatorPrincipal is absent, the user was removed or
 * demoted, the token was revoked/expired, or the effective scope lost target/source rights.
 */
export async function resolveScheduledPrincipal(
  resolverDeps: {
    readonly principalResolver?: PrincipalResolver | undefined;
    readonly kernel: InkadeDbKernel;
  },
  workspaceId: WorkspaceId,
  job: AgentBriefingJobRecord,
  allSpaces: readonly Space[],
): Promise<Principal | string> {
  const creatorScope = job.creatorScope ?? null;
  if (creatorScope === null) {
    return "Legacy briefing job missing creator scope; re-save job to authorize";
  }

  const creatorPrincipalId = job.creatorPrincipalId ?? job.createdByTokenId ?? null;
  if (!creatorPrincipalId) {
    return "Briefing job missing creator principal; re-save job to authorize";
  }

  const resolver =
    resolverDeps.principalResolver ?? new PrincipalResolver({ kernel: resolverDeps.kernel });
  const livePrincipal = await resolver.resolveStoredPrincipal(workspaceId, {
    creatorPrincipalId: job.creatorPrincipalId,
    createdByTokenId: job.createdByTokenId,
  });
  if (!livePrincipal) {
    return "Briefing creator principal is missing, removed, revoked, or expired; re-save job to authorize";
  }
  if (PERMISSION_RANK[livePrincipal.scope.permission] < PERMISSION_RANK[creatorScope.permission]) {
    return "Briefing creator privileges were demoted; re-save job to authorize";
  }

  const effectiveScope = intersectTokenScopes(creatorScope, livePrincipal.scope, allSpaces, {
    forceDenyHardDelete: true,
  });

  const requiredTargetPerm: ScopeAction =
    job.executionPath === BRIEFING_EXECUTION_PATHS.byKey.ExternalAde || job.target.mode === BRIEFING_TARGET_MODES.byKey.DailySection
      ? "append"
      : "write";

  let entitySpaceId: SpaceId | null = null;
  if (job.targetEntityType && job.targetEntityId) {
    const targetLoaded = await loadEntityTargetRecord(resolverDeps.kernel, workspaceId, {
      entityType: job.targetEntityType,
      entityId: job.targetEntityId,
    });
    if (!isLoadedBriefingTargetAvailable(targetLoaded)) {
      return `Briefing target ${job.targetEntityType} "${job.targetEntityId}" is missing or unavailable`;
    }
    entitySpaceId = targetLoaded.spaceId;
    const entityAccess = evaluateScopeAccess(
      effectiveScope,
      requiredTargetPerm,
      toLoadedScopeTarget(targetLoaded),
      allSpaces,
    );
    if (!entityAccess.allowed) {
      return `Briefing creator no longer has permission for target ${job.targetEntityType}`;
    }
  }

  const targetSpaceId = resolveTargetSpaceId(job, allSpaces, entitySpaceId);
  const spaceAccess = evaluateScopeAccess(
    effectiveScope,
    requiredTargetPerm,
    { entityType: job.targetEntityType ?? "space", spaceId: targetSpaceId, tags: job.target.tags },
    allSpaces,
  );
  if (!spaceAccess.allowed) {
    return "Briefing creator no longer has permission to write target space";
  }

  try {
    assertSourcesWithinScope(effectiveScope, job.sources, allSpaces);
  } catch {
    return "Briefing creator no longer has permission to read configured sources";
  }

  return {
    ...livePrincipal,
    scope: effectiveScope,
  };
}

/** Records the refusal as an inspected failed run without touching any workspace data. */
export async function recordScheduledFailure(
  kernel: InkadeDbKernel,
  workspaceId: WorkspaceId,
  job: AgentBriefingJobRecord,
  message: string,
): Promise<void> {
  const nowIso = new Date().toISOString();
  await kernel.object.createBriefingRun(workspaceId, {
    jobId: job.id,
    triggerKind: BRIEFING_TRIGGER_KINDS.byKey.Schedule,
    status: BRIEFING_RUN_STATUSES.byKey.Failed,
    errorMessage: message,
    startedAt: nowIso,
    finishedAt: nowIso,
    durationMs: 0,
  });
  await kernel.object.updateBriefingJob(workspaceId, job.id, {
    lastRunAt: nowIso,
    lastStatus: BRIEFING_RUN_STATUSES.byKey.Failed,
  });
}

export async function resolveExecutionScope(
  kernel: Pick<InkadeDbKernel, "workspaceAuth">,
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

  const tokenRecord = await kernel.workspaceAuth.getApiTokenById(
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

function isBriefingJobVisible(
  principal: Principal,
  job: AgentBriefingJobRecord,
  loadedTargets: ReadonlyMap<string, LoadedEntityTarget>,
  allSpaces: readonly Space[],
): boolean {
  if (Boolean(job.targetEntityType) !== Boolean(job.targetEntityId)) {
    return false;
  }
  if (job.targetEntityType && job.targetEntityId) {
    const loaded = loadedTargets.get(
      formatEntityRefKey({ entityType: job.targetEntityType, entityId: job.targetEntityId }),
    );
    if (!isLoadedBriefingTargetAvailable(loaded)) {
      return false;
    }
    const targetScope = toLoadedScopeTarget(loaded);
    if (!evaluateScopeAccess(principal.scope, "read", targetScope, allSpaces).allowed) {
      return false;
    }
    const outputSpaceId = resolveTargetSpaceId(job, allSpaces, loaded.spaceId);
    return evaluateScopeAccess(
      principal.scope,
      "read",
      { ...targetScope, spaceId: outputSpaceId },
      allSpaces,
    ).allowed;
  }
  const spaceId = resolveTargetSpaceId(job, allSpaces);
  return evaluateScopeAccess(
    principal.scope,
    "read",
    { entityType: job.targetEntityType ?? "space", spaceId, tags: job.target.tags },
    allSpaces,
  ).allowed;
}

async function loadBriefingJobTargetsMap(
  kernel: InkadeDbKernel,
  workspaceId: WorkspaceId,
  jobs: readonly AgentBriefingJobRecord[],
): Promise<Map<string, LoadedEntityTarget>> {
  const targets = jobs
    .filter(
      (job): job is AgentBriefingJobRecord & { readonly targetEntityType: OpenEntityType; readonly targetEntityId: string } =>
        Boolean(job.targetEntityType && job.targetEntityId),
    )
    .map((job) => ({ entityType: job.targetEntityType, entityId: job.targetEntityId }));
  if (targets.length === 0) return new Map();
  return batchLoadEntityTargets(kernel, workspaceId, targets);
}

export async function filterVisibleBriefingJobs(
  kernel: InkadeDbKernel,
  principal: Principal,
  jobs: readonly AgentBriefingJobRecord[],
  allSpaces: readonly Space[],
): Promise<AgentBriefingJobRecord[]> {
  const loadedTargets = await loadBriefingJobTargetsMap(kernel, principal.workspaceId, jobs);
  return jobs
    .filter((job) => isBriefingJobVisible(principal, job, loadedTargets, allSpaces))
    .map(enrichJobNextRun);
}

export async function filterVisibleBriefingRuns(
  kernel: InkadeDbKernel,
  principal: Principal,
  runs: readonly AgentBriefingRunRecord[],
  jobs: readonly AgentBriefingJobRecord[],
  allSpaces: readonly Space[],
): Promise<readonly AgentBriefingRunRecord[]> {
  const loadedTargets = await loadBriefingJobTargetsMap(kernel, principal.workspaceId, jobs);
  const jobById = new Map(jobs.map((j) => [j.id, j]));
  const visibleJobIds = new Set(
    jobs
      .filter((job) => isBriefingJobVisible(principal, job, loadedTargets, allSpaces))
      .map((job) => job.id),
  );
  return runs.filter((run) => {
    const job = jobById.get(run.jobId);
    if (!job) return isUnrestrictedAdmin(principal);
    return visibleJobIds.has(job.id);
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
  if (!schedulerEnabled || !job.enabled) return;

  try {
    const task = new Cron(job.cronExpr, { timezone: job.timezone }, () => {
      void onTick(job.workspaceId, job.id);
    });
    activeCronJobs.set(job.id, task);
  } catch (err) {
    warn?.("Failed to register briefing cron schedule", {
      jobId: job.id,
      cronExpr: job.cronExpr,
      timezone: job.timezone,
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
