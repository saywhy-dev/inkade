import type {
  AgentBriefingJobRecord,
  AgentBriefingRunRecord,
  BriefingJobId,
  BriefingRunId,
  CreateBriefingJobInput,
  RunBriefingJobInput,
  UpdateBriefingJobInput,
} from "@inkade/core";
import {
  DELETE_BRIEFING_JOB_ENDPOINT,
  GET_BRIEFING_JOBS_ENDPOINT,
  GET_BRIEFING_JOB_ENDPOINT,
  GET_BRIEFING_RUNS_ENDPOINT,
  PATCH_BRIEFING_JOB_ENDPOINT,
  POST_BRIEFING_JOBS_ENDPOINT,
  POST_BRIEFING_JOB_RUN_ENDPOINT,
  POST_BRIEFING_RUN_DISMISS_ENDPOINT,
  type BriefingRunsListQuery,
  type ListBriefingJobsResponse as CoreListBriefingJobsResponse,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";

export type ListBriefingJobsResponse = CoreListBriefingJobsResponse;

export type ListBriefingRunsParams = BriefingRunsListQuery;

export interface BriefingsResource {
  listJobs(): Promise<ListBriefingJobsResponse>;
  getJob(jobId: BriefingJobId): Promise<AgentBriefingJobRecord>;
  createJob(input: CreateBriefingJobInput): Promise<AgentBriefingJobRecord>;
  updateJob(jobId: BriefingJobId, input: UpdateBriefingJobInput): Promise<AgentBriefingJobRecord>;
  deleteJob(jobId: BriefingJobId): Promise<{ readonly deleted: true; readonly id: BriefingJobId }>;
  runJobNow(jobId: BriefingJobId, input?: RunBriefingJobInput): Promise<AgentBriefingRunRecord>;
  listRuns(params?: ListBriefingRunsParams): Promise<readonly AgentBriefingRunRecord[]>;
  dismissRun(runId: BriefingRunId): Promise<AgentBriefingRunRecord>;
}

export function createBriefingsResource(transport: InkadeHttpTransport): BriefingsResource {
  return {
    listJobs() {
      return transport.requestContract(GET_BRIEFING_JOBS_ENDPOINT, {});
    },

    async getJob(jobId) {
      const res = await transport.requestContract(GET_BRIEFING_JOB_ENDPOINT, {
        params: { id: jobId },
      });
      return res.job;
    },

    async createJob(input) {
      const res = await transport.requestContract(POST_BRIEFING_JOBS_ENDPOINT, {
        body: input,
      });
      return res.job;
    },

    async updateJob(jobId, input) {
      const res = await transport.requestContract(PATCH_BRIEFING_JOB_ENDPOINT, {
        params: { id: jobId },
        body: input,
      });
      return res.job;
    },

    deleteJob(jobId) {
      return transport.requestContract(DELETE_BRIEFING_JOB_ENDPOINT, {
        params: { id: jobId },
      });
    },

    async runJobNow(jobId, input) {
      const res = await transport.requestContract(POST_BRIEFING_JOB_RUN_ENDPOINT, {
        params: { id: jobId },
        body: input,
      });
      return res.run;
    },

    listRuns(params = {}) {
      return transport
        .requestContract(GET_BRIEFING_RUNS_ENDPOINT, { query: params })
        .then((res) => res.runs);
    },

    async dismissRun(runId) {
      const res = await transport.requestContract(POST_BRIEFING_RUN_DISMISS_ENDPOINT, {
        params: { runId },
      });
      return res.run;
    },
  };
}
