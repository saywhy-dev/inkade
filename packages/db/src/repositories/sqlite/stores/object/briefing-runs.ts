import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { asAuditBatchId, asBriefingJobId, asBriefingRunId, asDocumentId, asWorkspaceId, briefingCitationsArraySchema, createId, ID_PREFIXES, InkadeError, parseJsonWithSchema, type AgentBriefingRunRecord, type BriefingRunId } from "@inkade/core";
import { agentBriefingJobs, agentBriefingRuns, documents } from "../../../../schema/sqlite.ts";
import type { CreateBriefingRunInput, ListBriefingRunsOptions, UpdateBriefingRunInput } from "../object.store.ts";
import { nowIso, type SqliteRepoContext } from "../../helpers/common.ts";

function mapBriefingRunRowLocal(
  row: typeof agentBriefingRuns.$inferSelect,
  jobName: string,
): AgentBriefingRunRecord {
  return {
    id: asBriefingRunId(row.id),
    jobId: asBriefingJobId(row.jobId),
    jobName,
    workspaceId: asWorkspaceId(row.workspaceId),
    triggerKind: row.triggerKind,
    status: row.status,
    batchId: row.batchId ? asAuditBatchId(row.batchId) : null,
    documentId: row.documentId ? asDocumentId(row.documentId) : null,
    summary: row.summary,
    citations: parseJsonWithSchema(row.citationsJson, briefingCitationsArraySchema, []),
    errorMessage: row.errorMessage,
    dismissedAt: row.dismissedAt,
    durationMs: row.durationMs,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

export function listBriefingRunsSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  options?: ListBriefingRunsOptions,
): AgentBriefingRunRecord[] {
  const conds = [eq(agentBriefingRuns.workspaceId, workspaceId)];
  if (options?.jobId) conds.push(eq(agentBriefingRuns.jobId, options.jobId));
  if (options?.status) conds.push(eq(agentBriefingRuns.status, options.status));
  if (options?.includeDismissed === false || options?.undismissedOnly === true) {
    conds.push(isNull(agentBriefingRuns.dismissedAt));
  }
  const limit = Math.min(Math.max(options?.limit ?? 50, 1), 200);
  const rawOffset = options?.offset ?? 0;
  const offset = Number.isFinite(rawOffset)
    ? Math.min(Math.max(Math.trunc(rawOffset), 0), Number.MAX_SAFE_INTEGER)
    : 0;
  const rows = ctx.db
    .select({ run: agentBriefingRuns, jobName: agentBriefingJobs.name })
    .from(agentBriefingRuns)
    .innerJoin(agentBriefingJobs, eq(agentBriefingRuns.jobId, agentBriefingJobs.id))
    .where(and(...conds))
    .orderBy(desc(agentBriefingRuns.startedAt), desc(sql`agent_briefing_runs.rowid`))
    .limit(limit)
    .offset(offset)
    .all();
  return rows.map((r) => mapBriefingRunRowLocal(r.run, r.jobName));
}

export function getBriefingRunByIdSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  runId: BriefingRunId | string,
): AgentBriefingRunRecord | null {
  const row = ctx.db
    .select({ run: agentBriefingRuns, jobName: agentBriefingJobs.name })
    .from(agentBriefingRuns)
    .innerJoin(agentBriefingJobs, eq(agentBriefingRuns.jobId, agentBriefingJobs.id))
    .where(and(eq(agentBriefingRuns.workspaceId, workspaceId), eq(agentBriefingRuns.id, runId)))
    .get();
  return row ? mapBriefingRunRowLocal(row.run, row.jobName) : null;
}

export function createBriefingRunSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  input: CreateBriefingRunInput,
): AgentBriefingRunRecord {
  const job = ctx.db
    .select({ id: agentBriefingJobs.id, name: agentBriefingJobs.name })
    .from(agentBriefingJobs)
    .where(
      and(eq(agentBriefingJobs.workspaceId, workspaceId), eq(agentBriefingJobs.id, input.jobId)),
    )
    .get();
  if (!job) throw new InkadeError("NOT_FOUND", `Briefing job "${input.jobId}" not found`);

  let docId: string | null = input.documentId ?? null;
  if (docId) {
    const doc = ctx.db
      .select({ id: documents.id })
      .from(documents)
      .where(and(eq(documents.workspaceId, workspaceId), eq(documents.id, docId)))
      .get();
    if (!doc) docId = null;
  }

  const ts = input.startedAt ?? nowIso();
  const row: typeof agentBriefingRuns.$inferSelect = {
    id: input.id ?? createId(ID_PREFIXES.briefingRun),
    jobId: job.id,
    workspaceId,
    triggerKind: input.triggerKind,
    status: input.status,
    batchId: input.batchId ?? null,
    documentId: docId,
    summary: input.summary ?? null,
    citationsJson: JSON.stringify(input.citations ?? []),
    errorMessage: input.errorMessage ?? null,
    dismissedAt: null,
    durationMs: input.durationMs ?? null,
    startedAt: ts,
    finishedAt: input.finishedAt ?? null,
  };
  ctx.db.insert(agentBriefingRuns).values(row).run();
  return mapBriefingRunRowLocal(row, job.name);
}

export function updateBriefingRunSync(
  ctx: SqliteRepoContext,
  workspaceId: string,
  runId: BriefingRunId | string,
  patch: UpdateBriefingRunInput,
): AgentBriefingRunRecord {
  const current = ctx.db
    .select({ run: agentBriefingRuns, jobName: agentBriefingJobs.name })
    .from(agentBriefingRuns)
    .innerJoin(agentBriefingJobs, eq(agentBriefingRuns.jobId, agentBriefingJobs.id))
    .where(and(eq(agentBriefingRuns.workspaceId, workspaceId), eq(agentBriefingRuns.id, runId)))
    .get();
  if (!current) throw new InkadeError("NOT_FOUND", `Briefing run "${runId}" not found`);

  ctx.db
    .update(agentBriefingRuns)
    .set({
      status: patch.status ?? current.run.status,
      batchId: patch.batchId !== undefined ? patch.batchId : current.run.batchId,
      documentId: patch.documentId !== undefined ? patch.documentId : current.run.documentId,
      summary: patch.summary !== undefined ? patch.summary : current.run.summary,
      citationsJson:
        patch.citations !== undefined ? JSON.stringify(patch.citations) : current.run.citationsJson,
      errorMessage:
        patch.errorMessage !== undefined ? patch.errorMessage : current.run.errorMessage,
      dismissedAt:
        patch.dismissedAt !== undefined ? patch.dismissedAt : current.run.dismissedAt,
      durationMs: patch.durationMs !== undefined ? patch.durationMs : current.run.durationMs,
      finishedAt: patch.finishedAt !== undefined ? patch.finishedAt : current.run.finishedAt,
    })
    .where(eq(agentBriefingRuns.id, runId))
    .run();

  const updated = ctx.db
    .select({ run: agentBriefingRuns, jobName: agentBriefingJobs.name })
    .from(agentBriefingRuns)
    .innerJoin(agentBriefingJobs, eq(agentBriefingRuns.jobId, agentBriefingJobs.id))
    .where(eq(agentBriefingRuns.id, runId))
    .get();
  if (!updated) throw new InkadeError("INTERNAL_ERROR", "Failed to read updated briefing run");
  return mapBriefingRunRowLocal(updated.run, updated.jobName);
}
