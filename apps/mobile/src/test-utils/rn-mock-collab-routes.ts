import {
  agentPendingApprovalSchema,
  agentSteeringNoteSchema,
  asBriefingJobId,
  asBriefingRunId,
  safeDecodeUriComponent,
  type AdeThreadBinding,
  type AdeThreadStatus,
  type AgentBriefingRunRecord,
} from "@inkade/core";
import { SEED_FIXED_ISO, type MutableMobileSeedState } from "./rn-mock-fixtures.ts";
import type { MockJsonRouteResult } from "./rn-mock-task-routes.ts";

function isAdeThreadStatus(value: unknown): value is AdeThreadStatus {
  return (
    value === "queued" ||
    value === "running" ||
    value === "waiting_input" ||
    value === "completed" ||
    value === "failed" ||
    value === "archived" ||
    value === "canceled" ||
    value === "expired"
  );
}

function buildInboxFeedResponse(state: MutableMobileSeedState) {
  const items = state.inboxFeedItems;
  let unread = 0;
  let triage = 0;
  let agentUpdate = 0;
  let threadWaiting = 0;
  let commentReply = 0;
  for (const item of items) {
    if (!item.isRead) unread += 1;
    if (item.kind === "triage") triage += 1;
    else if (item.kind === "agent_update") agentUpdate += 1;
    else if (item.kind === "thread_waiting") threadWaiting += 1;
    else if (item.kind === "comment_reply") commentReply += 1;
  }
  return {
    items,
    nextCursor: null,
    counts: {
      total: items.length,
      unread,
      triage,
      agent_update: agentUpdate,
      thread_waiting: threadWaiting,
      comment_reply: commentReply,
    },
  };
}

function applyThreadBindingAction(
  current: AdeThreadBinding,
  method: string,
  action: string | undefined,
  body: Record<string, unknown>,
): AdeThreadBinding | null {
  if (method === "PATCH" && !action) {
    const status = isAdeThreadStatus(body.status) ? body.status : current.status;
    const pendingApproval = agentPendingApprovalSchema.safeParse(body.pendingApproval);
    return {
      ...current,
      status,
      unreadResult:
        typeof body.unreadResult === "boolean" ? body.unreadResult : current.unreadResult,
      ...(pendingApproval.success ? { pendingApproval: pendingApproval.data } : {}),
      lastSyncedAt: SEED_FIXED_ISO,
    };
  }
  if (method !== "POST") return null;
  if (action === "retry") {
    return { ...current, status: "queued", lastSyncedAt: SEED_FIXED_ISO };
  }
  if (action === "archive") {
    return { ...current, status: "archived", lastSyncedAt: SEED_FIXED_ISO };
  }
  if (action === "undo-approval") {
    return {
      ...current,
      lastSyncedAt: SEED_FIXED_ISO,
      ...(current.pendingApproval
        ? { pendingApproval: { ...current.pendingApproval, decision: null, decidedAt: null } }
        : {}),
    };
  }
  if (action === "approve") {
    const decision =
      body.decision === "approved" || body.decision === "denied" || body.decision === "adjusted"
        ? body.decision
        : null;
    return {
      ...current,
      lastSyncedAt: SEED_FIXED_ISO,
      ...(current.pendingApproval
        ? {
            pendingApproval: {
              ...current.pendingApproval,
              decision,
              decidedAt: decision ? SEED_FIXED_ISO : null,
            },
          }
        : {}),
    };
  }
  if (action === "cancel") {
    return {
      ...current,
      status: "canceled",
      cancelRequestedAt: SEED_FIXED_ISO,
      lastSyncedAt: SEED_FIXED_ISO,
      ...(typeof body.reason === "string" && body.reason.trim().length > 0
        ? { lastSummary: body.reason.trim() }
        : {}),
    };
  }
  if (action === "release") {
    return {
      ...current,
      releasedAt: SEED_FIXED_ISO,
      leaseExpiresAt: null,
      lastSyncedAt: SEED_FIXED_ISO,
    };
  }
  if (action === "steer") {
    const text = typeof body.text === "string" ? body.text.trim() : "";
    const mode = body.mode === "interrupt" ? "interrupt" : "queued";
    return {
      ...current,
      lastSyncedAt: SEED_FIXED_ISO,
      steeringQueue: [
        ...(current.steeringQueue ?? []),
        agentSteeringNoteSchema.parse({
          id: `stn_${(current.steeringQueue?.length ?? 0) + 1}`,
          text,
          mode,
          createdAt: SEED_FIXED_ISO,
        }),
      ],
    };
  }
  return null;
}

function handleBriefingRoutes(
  state: MutableMobileSeedState,
  method: string,
  path: string,
  url: URL,
  body: Record<string, unknown>,
): MockJsonRouteResult | null {
  if (path === "/api/v1/briefings/runs" && method === "GET") {
    const jobId = url.searchParams.get("jobId");
    const status = url.searchParams.get("status");
    const undismissedOnly = url.searchParams.get("undismissedOnly") === "true";
    const runs = state.briefingRuns.filter((run) => {
      if (jobId && run.jobId !== jobId) return false;
      if (status && run.status !== status) return false;
      if (undismissedOnly && run.dismissedAt !== null) return false;
      return true;
    });
    return { status: 200, payload: { runs } };
  }
  const briefingJobRunMatch = /^\/api\/v1\/briefings\/jobs\/([^/]+)\/run$/.exec(path);
  if (briefingJobRunMatch && method === "POST") {
    const jobId = safeDecodeUriComponent(briefingJobRunMatch[1] ?? "");
    const existingForJob = state.briefingRuns.find((run) => run.jobId === jobId);
    const simulatedError =
      typeof body.simulateError === "string" && body.simulateError.length > 0
        ? body.simulateError
        : null;
    const createdRun: AgentBriefingRunRecord = {
      id: asBriefingRunId(`brun_mock_${state.briefingRuns.length + 1}`),
      jobId: asBriefingJobId(jobId),
      jobName: existingForJob?.jobName ?? "Daily Briefing",
      workspaceId: state.whoami.workspaceId,
      triggerKind: "manual",
      status: simulatedError ? "failed" : "succeeded",
      batchId: null,
      documentId: existingForJob?.documentId ?? null,
      summary: simulatedError ? null : "Mock briefing completed.",
      citations: [],
      errorMessage: simulatedError,
      dismissedAt: null,
      durationMs: 25,
      startedAt: SEED_FIXED_ISO,
      finishedAt: SEED_FIXED_ISO,
    };
    state.briefingRuns = [createdRun, ...state.briefingRuns];
    return { status: 200, payload: { run: createdRun } };
  }
  const briefingDismissMatch = /^\/api\/v1\/briefings\/runs\/([^/]+)\/dismiss$/.exec(path);
  if (briefingDismissMatch && method === "POST") {
    const runId = safeDecodeUriComponent(briefingDismissMatch[1] ?? "");
    const existingIndex = state.briefingRuns.findIndex((run) => run.id === runId);
    const existingRun = existingIndex >= 0 ? state.briefingRuns[existingIndex] : undefined;
    if (!existingRun) {
      return { status: 404, payload: { error: { code: "NOT_FOUND", message: "Briefing run not found" } } };
    }
    const updatedRun: AgentBriefingRunRecord = { ...existingRun, dismissedAt: SEED_FIXED_ISO };
    state.briefingRuns = state.briefingRuns.map((run, idx) =>
      idx === existingIndex ? updatedRun : run,
    );
    return { status: 200, payload: { run: updatedRun } };
  }
  return null;
}

/** Handles thread-binding, inbox feed, and briefing endpoints for the mobile mock server. */
export function handleMockCollabRoutes(
  state: MutableMobileSeedState,
  method: string,
  path: string,
  url: URL,
  body: Record<string, unknown>,
): MockJsonRouteResult | null {
  const threadMatch =
    /^\/api\/v1\/thread-bindings\/([^/]+)(?:\/(approve|undo-approval|retry|archive|steer|cancel|release))?$/.exec(
      path,
    );
  if (threadMatch) {
    const bindingId = safeDecodeUriComponent(threadMatch[1] ?? "");
    const index = state.threadBindings.findIndex((binding) => binding.id === bindingId);
    const current = index >= 0 ? state.threadBindings[index] : undefined;
    if (!current) {
      return { status: 404, payload: { error: { code: "NOT_FOUND", message: "Thread binding not found" } } };
    }
    const updated = applyThreadBindingAction(current, method, threadMatch[2], body);
    if (!updated) return null;
    state.threadBindings = state.threadBindings.map((binding, idx) =>
      idx === index ? updated : binding,
    );
    return { status: 200, payload: { binding: updated } };
  }
  if (path === "/api/v1/thread-bindings") {
    return { status: 200, payload: { bindings: state.threadBindings } };
  }
  if (path === "/api/v1/inbox/feed") {
    return { status: 200, payload: buildInboxFeedResponse(state) };
  }
  return handleBriefingRoutes(state, method, path, url, body);
}
