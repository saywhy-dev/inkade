import { and, desc, eq, sql } from "drizzle-orm";
import { asApiTokenId, asBriefingJobId, asThreadBindingId, asWorkspaceId, briefingSourcesConfigSchema, briefingTargetConfigSchema, createId, DEFAULT_BRIEFING_SOURCES_CONFIG, DEFAULT_BRIEFING_TARGET_CONFIG, ID_PREFIXES, InkadeError, parseJsonWithSchema, tokenScopeSchema, type AgentBriefingJobRecord, type AgentBriefingRunRecord, type ApiTokenId, type BriefingJobId, type BriefingRunId, type BriefingRunStatus, type OpenEntityType, type ParsedCreateBriefingJobInput, type ParsedUpdateBriefingJobInput, type UserId, type WorkspaceId } from "@inkade/core";
import { adeThreadBindings, agentBriefingJobs, apiTokens, objects, spaces } from "../../../../schema/sqlite.ts";
import type { BriefingJobCreationAudit, CreateBriefingRunInput, ListBriefingRunsOptions, UpdateBriefingRunInput } from "../object.store.ts";
import { createBriefingRunSync, getBriefingRunByIdSync, listBriefingRunsSync, updateBriefingRunSync } from "./briefing-runs.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "../../helpers/common.ts";

function mapBriefingJobRowLocal(row: typeof agentBriefingJobs.$inferSelect): AgentBriefingJobRecord {
  const creatorScope = row.creatorScopeJson
    ? parseJsonWithSchema(row.creatorScopeJson, tokenScopeSchema.nullable(), null)
    : null;
  const principal = row.creatorPrincipalId
    ? (row.creatorPrincipalId as UserId | ApiTokenId)
    : null;
  return {
    id: asBriefingJobId(row.id),
    workspaceId: asWorkspaceId(row.workspaceId),
    name: row.name,
    description: row.description,
    cronExpr: row.cronExpr,
    timezone: row.timezone,
    executionPath: row.executionPath,
    bindingId: row.bindingId ? asThreadBindingId(row.bindingId) : null,
    tokenRuleId: row.tokenRuleId ? asApiTokenId(row.tokenRuleId) : null,
    targetEntityType: (row.targetEntityType) ?? null,
    targetEntityId: row.targetEntityId ?? null,
    creatorPrincipalId: principal,
    promptTemplate: row.promptTemplate,
    sources: parseJsonWithSchema(
      row.sourcesJson,
      briefingSourcesConfigSchema,
      DEFAULT_BRIEFING_SOURCES_CONFIG,
    ),
    target: parseJsonWithSchema(
      row.targetJson,
      briefingTargetConfigSchema,
      DEFAULT_BRIEFING_TARGET_CONFIG,
    ),
    enabled: Boolean(row.enabled),
    lastRunAt: row.lastRunAt,
    lastStatus: row.lastStatus,
    nextRunAt: null,
    ...(row.createdByTokenId ? { createdByTokenId: asApiTokenId(row.createdByTokenId) } : {}),
    ...(creatorScope ? { creatorScope } : {}),
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function assertJobReferencesExistSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  refs: {
    readonly bindingId?: string | null | undefined;
    readonly tokenRuleId?: string | null | undefined;
    readonly targetSpaceId?: string | null | undefined;
    readonly targetEntityType?: OpenEntityType | null | undefined;
    readonly targetEntityId?: string | null | undefined;
  },
): void {
  if (refs.bindingId) {
    const binding = ctx.db
      .select({ id: adeThreadBindings.id })
      .from(adeThreadBindings)
      .where(
        and(eq(adeThreadBindings.workspaceId, workspaceId), eq(adeThreadBindings.id, refs.bindingId)),
      )
      .get();
    if (!binding) throw new InkadeError("NOT_FOUND", `Thread binding "${refs.bindingId}" not found`);
  }
  if (refs.tokenRuleId) {
    const token = ctx.db
      .select({ id: apiTokens.id })
      .from(apiTokens)
      .where(and(eq(apiTokens.workspaceId, workspaceId), eq(apiTokens.id, refs.tokenRuleId)))
      .get();
    if (!token) throw new InkadeError("NOT_FOUND", `API token "${refs.tokenRuleId}" not found`);
  }
  if (refs.targetSpaceId) {
    const space = ctx.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, refs.targetSpaceId)))
      .get();
    if (!space) throw new InkadeError("NOT_FOUND", `Space "${refs.targetSpaceId}" not found`);
  }
  if (refs.targetEntityType && refs.targetEntityId) {
    const root = ctx.db
      .select({ entityId: objects.id })
      .from(objects)
      .where(
        and(
          eq(objects.workspaceId, workspaceId),
          eq(objects.typeId, refs.targetEntityType),
          eq(objects.id, refs.targetEntityId),
        ),
      )
      .get();
    if (!root) {
      throw new InkadeError(
        "NOT_FOUND",
        `Target entity ${refs.targetEntityType} "${refs.targetEntityId}" not found`,
      );
    }
  }
}

export function createBriefingStore(ctx: SqliteRepoContext) {
  return {
    listBriefingJobs(workspaceId: WorkspaceId): Promise<readonly AgentBriefingJobRecord[]> {
      return syncToPromise(() =>
        ctx.db
          .select()
          .from(agentBriefingJobs)
          .where(eq(agentBriefingJobs.workspaceId, workspaceId))
        .orderBy(desc(agentBriefingJobs.createdAt), desc(sql`rowid`))
          .all()
          .map(mapBriefingJobRowLocal),
      );
    },

    listAllEnabledBriefingJobs(): Promise<readonly AgentBriefingJobRecord[]> {
      return syncToPromise(() =>
        ctx.db
          .select()
          .from(agentBriefingJobs)
          .where(eq(agentBriefingJobs.enabled, true))
          .orderBy(desc(agentBriefingJobs.createdAt))
          .all()
          .map(mapBriefingJobRowLocal),
      );
    },

    getBriefingJobById(
      workspaceId: WorkspaceId,
      jobId: BriefingJobId | string,
    ): Promise<AgentBriefingJobRecord | null> {
      return syncToPromise(() => {
        const row = ctx.db
          .select()
          .from(agentBriefingJobs)
          .where(and(eq(agentBriefingJobs.workspaceId, workspaceId), eq(agentBriefingJobs.id, jobId)))
          .get();
        return row ? mapBriefingJobRowLocal(row) : null;
      });
    },

    createBriefingJob(
      workspaceId: WorkspaceId,
      input: ParsedCreateBriefingJobInput,
      options?: {
        readonly id?: string | undefined;
        readonly targetEntityType?: OpenEntityType | null | undefined;
        readonly targetEntityId?: string | null | undefined;
      } & BriefingJobCreationAudit,
    ): Promise<AgentBriefingJobRecord> {
      return ctx.tx.runAtomic(() => {
        const targetEntityType =
          options?.targetEntityType !== undefined
            ? options.targetEntityType
            : (input.targetEntityType ?? null);
        const targetEntityId =
          options?.targetEntityId !== undefined
            ? options.targetEntityId
            : (input.targetEntityId ?? null);
        assertJobReferencesExistSync(ctx, workspaceId, {
          bindingId: input.bindingId,
          tokenRuleId: input.tokenRuleId,
          targetSpaceId: input.target.targetSpaceId,
          targetEntityType,
          targetEntityId,
        });

        const ts = nowIso();
        const row: typeof agentBriefingJobs.$inferSelect = {
          id: options?.id ?? createId(ID_PREFIXES.briefingJob),
          workspaceId,
          name: input.name,
          description: input.description ?? "",
          cronExpr: input.cronExpr,
          timezone: input.timezone ?? "UTC",
          executionPath: input.executionPath ?? "builtin_rag",
          bindingId: input.bindingId ?? null,
          tokenRuleId: input.tokenRuleId ?? null,
          targetSpaceId: input.target.targetSpaceId ?? null,
          targetEntityType,
          targetEntityId,
          creatorPrincipalId: options?.creatorPrincipalId ?? null,
          promptTemplate: input.promptTemplate,
          sourcesJson: JSON.stringify(input.sources ?? DEFAULT_BRIEFING_SOURCES_CONFIG),
          targetJson: JSON.stringify(input.target ?? DEFAULT_BRIEFING_TARGET_CONFIG),
          createdByTokenId: options?.createdByTokenId ?? null,
          creatorScopeJson: options?.creatorScope ? JSON.stringify(options.creatorScope) : null,
          enabled: input.enabled ?? true,
          lastRunAt: null,
          lastStatus: null,
          createdAt: ts,
          updatedAt: ts,
        };
        ctx.db.insert(agentBriefingJobs).values(row).run();
        return mapBriefingJobRowLocal(row);
      });
    },

    updateBriefingJob(
      workspaceId: WorkspaceId,
      jobId: BriefingJobId | string,
      input: ParsedUpdateBriefingJobInput &
        BriefingJobCreationAudit & {
          readonly lastRunAt?: string | null | undefined;
          readonly lastStatus?: BriefingRunStatus | null | undefined;
        },
    ): Promise<AgentBriefingJobRecord> {
      return ctx.tx.runAtomic(() => {
        const current = ctx.db
          .select()
          .from(agentBriefingJobs)
          .where(and(eq(agentBriefingJobs.workspaceId, workspaceId), eq(agentBriefingJobs.id, jobId)))
          .get();
      if (!current) throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);

        const nextBindingId = input.bindingId !== undefined ? input.bindingId : current.bindingId;
        const nextTokenRuleId =
          input.tokenRuleId !== undefined ? input.tokenRuleId : current.tokenRuleId;
        const nextTarget =
          input.target !== undefined
            ? input.target
            : parseJsonWithSchema(
                current.targetJson,
                briefingTargetConfigSchema,
                DEFAULT_BRIEFING_TARGET_CONFIG,
              );
        const nextTargetEntityType =
          input.targetEntityType !== undefined ? input.targetEntityType : current.targetEntityType;
        const nextTargetEntityId =
          input.targetEntityId !== undefined ? input.targetEntityId : current.targetEntityId;

        assertJobReferencesExistSync(ctx, workspaceId, {
          bindingId: nextBindingId,
          tokenRuleId: nextTokenRuleId,
          targetSpaceId: nextTarget.targetSpaceId,
          targetEntityType: nextTargetEntityType,
          targetEntityId: nextTargetEntityId,
        });

        const ts = nowIso();
        ctx.db
          .update(agentBriefingJobs)
          .set({
            name: input.name ?? current.name,
            description: input.description ?? current.description,
            cronExpr: input.cronExpr ?? current.cronExpr,
            timezone: input.timezone ?? current.timezone,
            executionPath: input.executionPath ?? current.executionPath,
            bindingId: nextBindingId,
            tokenRuleId: nextTokenRuleId,
            targetSpaceId: nextTarget.targetSpaceId ?? null,
            targetEntityType: nextTargetEntityType,
            targetEntityId: nextTargetEntityId,
            creatorPrincipalId:
              input.creatorPrincipalId !== undefined
                ? input.creatorPrincipalId
                : current.creatorPrincipalId,
            promptTemplate: input.promptTemplate ?? current.promptTemplate,
            sourcesJson:
              input.sources !== undefined ? JSON.stringify(input.sources) : current.sourcesJson,
            targetJson: input.target !== undefined ? JSON.stringify(nextTarget) : current.targetJson,
            enabled: input.enabled ?? current.enabled,
            lastRunAt: input.lastRunAt !== undefined ? input.lastRunAt : current.lastRunAt,
            lastStatus: input.lastStatus !== undefined ? input.lastStatus : current.lastStatus,
            createdByTokenId:
              input.createdByTokenId !== undefined
                ? input.createdByTokenId
                : current.createdByTokenId,
            creatorScopeJson:
              input.creatorScope !== undefined
                ? input.creatorScope
                  ? JSON.stringify(input.creatorScope)
                  : null
                : current.creatorScopeJson,
            updatedAt: ts,
          })
          .where(eq(agentBriefingJobs.id, jobId))
          .run();

        const updated = ctx.db
          .select()
          .from(agentBriefingJobs)
          .where(eq(agentBriefingJobs.id, jobId))
          .get();
        if (!updated) throw new InkadeError("INTERNAL_ERROR", "Failed to read updated briefing job");
        return mapBriefingJobRowLocal(updated);
      });
    },

    deleteBriefingJob(workspaceId: WorkspaceId, jobId: BriefingJobId | string): Promise<void> {
      return ctx.tx.runAtomic(() => {
        const existing = ctx.db
          .select({ id: agentBriefingJobs.id })
          .from(agentBriefingJobs)
          .where(and(eq(agentBriefingJobs.workspaceId, workspaceId), eq(agentBriefingJobs.id, jobId)))
          .get();
      if (!existing) throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
        ctx.db.delete(agentBriefingJobs).where(eq(agentBriefingJobs.id, jobId)).run();
      });
    },

    listBriefingRuns(
      workspaceId: WorkspaceId,
      options?: ListBriefingRunsOptions,
    ): Promise<readonly AgentBriefingRunRecord[]> {
      return syncToPromise(() => listBriefingRunsSync(ctx, workspaceId, options));
    },

    getBriefingRunById(
      workspaceId: WorkspaceId,
      runId: BriefingRunId | string,
    ): Promise<AgentBriefingRunRecord | null> {
      return syncToPromise(() => getBriefingRunByIdSync(ctx, workspaceId, runId));
    },

    createBriefingRun(
      workspaceId: WorkspaceId,
      input: CreateBriefingRunInput,
    ): Promise<AgentBriefingRunRecord> {
      return ctx.tx.runAtomic(() => createBriefingRunSync(ctx, workspaceId, input));
    },

    updateBriefingRun(
      workspaceId: WorkspaceId,
      runId: BriefingRunId | string,
      patch: UpdateBriefingRunInput,
    ): Promise<AgentBriefingRunRecord> {
      return ctx.tx.runAtomic(() => updateBriefingRunSync(ctx, workspaceId, runId, patch));
    },

    dismissBriefingRun(
      workspaceId: WorkspaceId,
      runId: BriefingRunId | string,
    ): Promise<AgentBriefingRunRecord> {
      return ctx.tx.runAtomic(() =>
        updateBriefingRunSync(ctx, workspaceId, runId, { dismissedAt: nowIso() }),
      );
    }
  };
}
