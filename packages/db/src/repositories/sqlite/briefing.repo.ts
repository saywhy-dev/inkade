import { and, desc, eq, sql } from "drizzle-orm";
import {
  briefingTargetConfigSchema,
  createId,
  DEFAULT_BRIEFING_SOURCES_CONFIG,
  DEFAULT_BRIEFING_TARGET_CONFIG,
  ID_PREFIXES,
  InkadeError,
  parseJsonWithSchema,
  type AgentBriefingJobRecord,
  type AgentBriefingRunRecord,
  type BriefingJobId,
  type BriefingRunId,
  type BriefingRunStatus,
  type ParsedCreateBriefingJobInput,
  type UpdateBriefingJobInput,
} from "@inkade/core";
import {
  adeThreadBindings,
  agentBriefingJobs,
  apiTokens,
  spaces,
} from "../../schema/sqlite.ts";
import type {
  BriefingJobCreationAudit,
  BriefingRepo,
  CreateBriefingRunInput,
  ListBriefingRunsOptions,
  UpdateBriefingRunInput,
} from "../ports/briefing.port.ts";
import {
  createBriefingRunSync,
  getBriefingRunByIdSync,
  listBriefingRunsSync,
  updateBriefingRunSync,
} from "./briefing-runs.ts";
import { nowIso, syncToPromise, type SqliteRepoContext } from "./helpers.ts";
import { mapBriefingJobRow } from "./mappers/index.ts";

function assertJobReferencesExistSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  refs: {
    readonly bindingId?: string | null | undefined;
    readonly tokenRuleId?: string | null | undefined;
    readonly targetSpaceId?: string | null | undefined;
  },
): void {
  if (refs.bindingId) {
    const binding = ctx.db
      .select({ id: adeThreadBindings.id })
      .from(adeThreadBindings)
      .where(
        and(
          eq(adeThreadBindings.workspaceId, workspaceId),
          eq(adeThreadBindings.id, refs.bindingId),
        ),
      )
      .get();
    if (!binding) {
      throw new InkadeError("NOT_FOUND", `Thread binding "${refs.bindingId}" not found`);
    }
  }
  if (refs.tokenRuleId) {
    const token = ctx.db
      .select({ id: apiTokens.id })
      .from(apiTokens)
      .where(and(eq(apiTokens.workspaceId, workspaceId), eq(apiTokens.id, refs.tokenRuleId)))
      .get();
    if (!token) {
      throw new InkadeError("NOT_FOUND", `API token "${refs.tokenRuleId}" not found`);
    }
  }
  if (refs.targetSpaceId) {
    const space = ctx.db
      .select({ id: spaces.id })
      .from(spaces)
      .where(and(eq(spaces.workspaceId, workspaceId), eq(spaces.id, refs.targetSpaceId)))
      .get();
    if (!space) {
      throw new InkadeError("NOT_FOUND", `Space "${refs.targetSpaceId}" not found`);
    }
  }
}

export class SqliteBriefingRepo implements BriefingRepo {
  constructor(private readonly ctx: SqliteRepoContext) {}

  listBriefingJobs(workspaceId: string): Promise<readonly AgentBriefingJobRecord[]> {
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(agentBriefingJobs)
        .where(eq(agentBriefingJobs.workspaceId, workspaceId))
        .orderBy(desc(agentBriefingJobs.createdAt), desc(sql`rowid`))
        .all()
        .map(mapBriefingJobRow),
    );
  }

  listAllEnabledBriefingJobs(): Promise<readonly AgentBriefingJobRecord[]> {
    return syncToPromise(() =>
      this.ctx.db
        .select()
        .from(agentBriefingJobs)
        .where(eq(agentBriefingJobs.enabled, true))
        .orderBy(desc(agentBriefingJobs.createdAt))
        .all()
        .map(mapBriefingJobRow),
    );
  }

  getBriefingJobById(
    workspaceId: string,
    jobId: BriefingJobId | string,
  ): Promise<AgentBriefingJobRecord | null> {
    return syncToPromise(() => {
      const row = this.ctx.db
        .select()
        .from(agentBriefingJobs)
        .where(and(eq(agentBriefingJobs.workspaceId, workspaceId), eq(agentBriefingJobs.id, jobId)))
        .get();
      return row ? mapBriefingJobRow(row) : null;
    });
  }

  createBriefingJob(
    workspaceId: string,
    input: ParsedCreateBriefingJobInput,
    options?: { readonly id?: string | undefined } & BriefingJobCreationAudit,
  ): Promise<AgentBriefingJobRecord> {
    return this.ctx.tx.runAtomic(() => {
      assertJobReferencesExistSync(this.ctx, workspaceId, {
        bindingId: input.bindingId,
        tokenRuleId: input.tokenRuleId,
        targetSpaceId: input.target.targetSpaceId,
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
      this.ctx.db.insert(agentBriefingJobs).values(row).run();
      return mapBriefingJobRow(row);
    });
  }

  updateBriefingJob(
    workspaceId: string,
    jobId: BriefingJobId | string,
    input: UpdateBriefingJobInput &
      BriefingJobCreationAudit & {
        readonly lastRunAt?: string | null | undefined;
        readonly lastStatus?: BriefingRunStatus | null | undefined;
      },
  ): Promise<AgentBriefingJobRecord> {
    return this.ctx.tx.runAtomic(() => {
      const current = this.ctx.db
        .select()
        .from(agentBriefingJobs)
        .where(and(eq(agentBriefingJobs.workspaceId, workspaceId), eq(agentBriefingJobs.id, jobId)))
        .get();
      if (!current) {
        throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
      }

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

      assertJobReferencesExistSync(this.ctx, workspaceId, {
        bindingId: nextBindingId,
        tokenRuleId: nextTokenRuleId,
        targetSpaceId: nextTarget.targetSpaceId,
      });

      const ts = nowIso();
      this.ctx.db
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

      const updated = this.ctx.db
        .select()
        .from(agentBriefingJobs)
        .where(eq(agentBriefingJobs.id, jobId))
        .get();
      if (!updated) {
        throw new InkadeError("INTERNAL_ERROR", "Failed to read updated briefing job");
      }
      return mapBriefingJobRow(updated);
    });
  }

  deleteBriefingJob(workspaceId: string, jobId: BriefingJobId | string): Promise<void> {
    return this.ctx.tx.runAtomic(() => {
      const existing = this.ctx.db
        .select({ id: agentBriefingJobs.id })
        .from(agentBriefingJobs)
        .where(and(eq(agentBriefingJobs.workspaceId, workspaceId), eq(agentBriefingJobs.id, jobId)))
        .get();
      if (!existing) {
        throw new InkadeError("NOT_FOUND", `Briefing job "${jobId}" not found`);
      }
      this.ctx.db.delete(agentBriefingJobs).where(eq(agentBriefingJobs.id, jobId)).run();
    });
  }

  listBriefingRuns(
    workspaceId: string,
    options?: ListBriefingRunsOptions,
  ): Promise<readonly AgentBriefingRunRecord[]> {
    return syncToPromise(() => listBriefingRunsSync(this.ctx, workspaceId, options));
  }

  getBriefingRunById(
    workspaceId: string,
    runId: BriefingRunId | string,
  ): Promise<AgentBriefingRunRecord | null> {
    return syncToPromise(() => getBriefingRunByIdSync(this.ctx, workspaceId, runId));
  }

  createBriefingRun(
    workspaceId: string,
    input: CreateBriefingRunInput,
  ): Promise<AgentBriefingRunRecord> {
    return this.ctx.tx.runAtomic(() => createBriefingRunSync(this.ctx, workspaceId, input));
  }

  updateBriefingRun(
    workspaceId: string,
    runId: BriefingRunId | string,
    patch: UpdateBriefingRunInput,
  ): Promise<AgentBriefingRunRecord> {
    return this.ctx.tx.runAtomic(() => updateBriefingRunSync(this.ctx, workspaceId, runId, patch));
  }

  dismissBriefingRun(
    workspaceId: string,
    runId: BriefingRunId | string,
  ): Promise<AgentBriefingRunRecord> {
    return this.ctx.tx.runAtomic(() =>
      updateBriefingRunSync(this.ctx, workspaceId, runId, { dismissedAt: nowIso() }),
    );
  }
}
