import type {
  AgentBriefingJobRecord,
  AgentBriefingRunRecord,
  ApiTokenId,
  AuditBatchId,
  BriefingCitation,
  BriefingJobId,
  BriefingRunId,
  BriefingRunStatus,
  BriefingTriggerKind,
  DocumentId,
  ParsedCreateBriefingJobInput,
  TokenScope,
  UpdateBriefingJobInput,
} from "@inkade/core";

/** Audit metadata recorded with a briefing job and never editable through the job payload. */
export interface BriefingJobCreationAudit {
  readonly createdByTokenId?: ApiTokenId | null | undefined;
  readonly creatorScope?: TokenScope | null | undefined;
}

export interface ListBriefingRunsOptions {
  readonly jobId?: BriefingJobId | string | undefined;
  readonly status?: BriefingRunStatus | undefined;
  readonly includeDismissed?: boolean | undefined;
  readonly undismissedOnly?: boolean | undefined;
  readonly limit?: number | undefined;
}

export interface CreateBriefingRunInput {
  readonly id?: BriefingRunId | string | undefined;
  readonly jobId: BriefingJobId | string;
  readonly triggerKind: BriefingTriggerKind;
  readonly status: BriefingRunStatus;
  readonly batchId?: AuditBatchId | string | null | undefined;
  readonly documentId?: DocumentId | string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly citations?: readonly BriefingCitation[] | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly durationMs?: number | null | undefined;
  readonly startedAt?: string | undefined;
  readonly finishedAt?: string | null | undefined;
}

export interface UpdateBriefingRunInput {
  readonly status?: BriefingRunStatus | undefined;
  readonly batchId?: AuditBatchId | string | null | undefined;
  readonly documentId?: DocumentId | string | null | undefined;
  readonly summary?: string | null | undefined;
  readonly citations?: readonly BriefingCitation[] | undefined;
  readonly errorMessage?: string | null | undefined;
  readonly dismissedAt?: string | null | undefined;
  readonly durationMs?: number | null | undefined;
  readonly finishedAt?: string | null | undefined;
}

export interface BriefingRepo {
  listBriefingJobs(workspaceId: string): Promise<readonly AgentBriefingJobRecord[]>;
  listAllEnabledBriefingJobs(): Promise<readonly AgentBriefingJobRecord[]>;
  getBriefingJobById(
    workspaceId: string,
    jobId: BriefingJobId | string,
  ): Promise<AgentBriefingJobRecord | null>;
  createBriefingJob(
    workspaceId: string,
    input: ParsedCreateBriefingJobInput,
    options?: { readonly id?: string | undefined } & BriefingJobCreationAudit,
  ): Promise<AgentBriefingJobRecord>;
  updateBriefingJob(
    workspaceId: string,
    jobId: BriefingJobId | string,
    input: UpdateBriefingJobInput &
      BriefingJobCreationAudit & {
        readonly lastRunAt?: string | null | undefined;
        readonly lastStatus?: BriefingRunStatus | null | undefined;
      },
  ): Promise<AgentBriefingJobRecord>;
  deleteBriefingJob(workspaceId: string, jobId: BriefingJobId | string): Promise<void>;

  listBriefingRuns(
    workspaceId: string,
    options?: ListBriefingRunsOptions,
  ): Promise<readonly AgentBriefingRunRecord[]>;
  getBriefingRunById(
    workspaceId: string,
    runId: BriefingRunId | string,
  ): Promise<AgentBriefingRunRecord | null>;
  createBriefingRun(
    workspaceId: string,
    input: CreateBriefingRunInput,
  ): Promise<AgentBriefingRunRecord>;
  updateBriefingRun(
    workspaceId: string,
    runId: BriefingRunId | string,
    patch: UpdateBriefingRunInput,
  ): Promise<AgentBriefingRunRecord>;
  dismissBriefingRun(
    workspaceId: string,
    runId: BriefingRunId | string,
  ): Promise<AgentBriefingRunRecord>;
}
