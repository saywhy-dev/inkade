import { describe, expect, test } from "bun:test";
import { asBridgeSessionId, asDocumentId, asThreadBindingId } from "../ids.ts";
import type { DocumentGraphEdge, EntityCommentRecord } from "../types/index.ts";
import type { WakeEnvelope } from "../wake.ts";
import {
  CALENDAR_FEED_ICS_ENDPOINT,
  CALENDAR_SCHEDULE_OVERVIEW_ENDPOINT,
  ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT,
  INBOX_FEED_ENDPOINT,
  TASKS_COMPLETE_ENDPOINT,
  TASKS_CREATE_ENDPOINT,
  TASKS_DELETE_ENDPOINT,
  THREAD_BINDINGS_CANCEL_ENDPOINT,
  WORK_COLLAB_ROUTE_CONTRACT_MANIFEST,
  type AckWakeEventBodyInput,
  type AppendThreadActivityBodyInput,
  type ApproveThreadBindingBodyInput,
  type AssignTaskInput,
  type BatchUpdateTasksBodyInput,
  type BatchUpdateTasksResponse,
  type BridgeSessionsListQuery,
  type CalendarEventsListQuery,
  type CalendarFeedIcsUrlOptions,
  type CalendarScheduleOverviewClientQuery,
  type CancelTaskDelegateBodyInput,
  type CancelThreadBindingInput,
  type ClaimDueRemindersInput,
  type ClaimDueRemindersResponse,
  type ClaimThreadBindingBodyInput,
  type ClaimedDueReminder,
  type CompleteFocusSessionBodyInput,
  type CompleteTaskBodyInput,
  type CreateCalendarFeedTokenWireResponse,
  type CreateCalendarSubscriptionBodyInput,
  type CreateEntityCommentBodyInput,
  type CreateTaskBodyInput,
  type CreateTaskReminderBodyInput,
  type CreateThreadBindingBodyInput,
  type CreateWorkflowStateBodyInput,
  type DelegateTaskBodyInput,
  type DelegateTaskResponse,
  type DeleteTaskQueryInput,
  type DeleteTaskReminderQueryInput,
  type DeleteWorkflowStateBodyInput,
  type DeleteWorkflowStateResponse,
  type DispatchEntityCommentBodyInput,
  type DispatchEntityCommentResponse,
  type EntityCommentsListQuery,
  type GetThreadBindingQueryInput,
  type HeartbeatBridgeSessionBodyInput,
  type InboxFeedClientQuery,
  type ListCommentThreadsQueryInput,
  type ListTasksClientQuery,
  type PatchThreadBindingBodyInput,
  type PollWakeEventsBodyInput,
  type ReleaseDelegateBodyInput,
  type ReleaseThreadBindingBodyInput,
  type ReorderTaskBodyInput,
  type ReorderWorkflowStatesBodyInput,
  type ReplyEntityCommentBodyInput,
  type RequestHumanDecisionBodyInput,
  type RescheduleTaskBodyInput,
  type StartFocusSessionBodyInput,
  type SteerThreadBindingBodyInput,
  type SyncCalendarSubscriptionResponse,
  type ThreadBindingsListQuery,
  type UnassignTaskBodyInput,
  type UpdateCalendarSubscriptionBodyInput,
  type UpdateEntityCommentBodyInput,
  type UpdateTaskBodyInput,
  type UpdateWorkflowStateBodyInput,
  type WaitWakeEventsQueryInput,
  type WorkflowStatesListQuery,
} from "./index.ts";
import type { ContractRequestInput } from "./endpoint.ts";

// Every exported Slice B contract type participates in this compile-time union.
type AllContractTypes =
  | AckWakeEventBodyInput
  | AppendThreadActivityBodyInput
  | ApproveThreadBindingBodyInput
  | AssignTaskInput
  | BatchUpdateTasksBodyInput
  | BatchUpdateTasksResponse
  | BridgeSessionsListQuery
  | CalendarEventsListQuery
  | CalendarFeedIcsUrlOptions
  | CalendarScheduleOverviewClientQuery
  | CancelTaskDelegateBodyInput
  | CancelThreadBindingInput
  | ClaimDueRemindersInput
  | ClaimDueRemindersResponse
  | ClaimThreadBindingBodyInput
  | ClaimedDueReminder
  | CompleteFocusSessionBodyInput
  | CompleteTaskBodyInput
  | CreateCalendarFeedTokenWireResponse
  | CreateCalendarSubscriptionBodyInput
  | CreateEntityCommentBodyInput
  | CreateTaskBodyInput
  | CreateTaskReminderBodyInput
  | CreateThreadBindingBodyInput
  | CreateWorkflowStateBodyInput
  | DelegateTaskBodyInput
  | DelegateTaskResponse
  | DeleteTaskQueryInput
  | DeleteTaskReminderQueryInput
  | DeleteWorkflowStateBodyInput
  | DeleteWorkflowStateResponse
  | DispatchEntityCommentBodyInput
  | DispatchEntityCommentResponse
  | EntityCommentsListQuery
  | GetThreadBindingQueryInput
  | HeartbeatBridgeSessionBodyInput
  | InboxFeedClientQuery
  | ListCommentThreadsQueryInput
  | ListTasksClientQuery
  | PatchThreadBindingBodyInput
  | PollWakeEventsBodyInput
  | ReleaseDelegateBodyInput
  | ReleaseThreadBindingBodyInput
  | ReorderTaskBodyInput
  | ReorderWorkflowStatesBodyInput
  | ReplyEntityCommentBodyInput
  | RequestHumanDecisionBodyInput
  | RescheduleTaskBodyInput
  | StartFocusSessionBodyInput
  | SteerThreadBindingBodyInput
  | SyncCalendarSubscriptionResponse
  | ThreadBindingsListQuery
  | UnassignTaskBodyInput
  | UpdateCalendarSubscriptionBodyInput
  | UpdateEntityCommentBodyInput
  | UpdateTaskBodyInput
  | UpdateWorkflowStateBodyInput
  | WaitWakeEventsQueryInput
  | WorkflowStatesListQuery;

describe("@inkade/core/contracts Slice B (work-collab)", () => {
  test("route contract manifest exhaustively lists every Slice B /api/v1 route", () => {
    expect(WORK_COLLAB_ROUTE_CONTRACT_MANIFEST).toHaveLength(70);
    expect(
      new Set(
        WORK_COLLAB_ROUTE_CONTRACT_MANIFEST.map((entry) => `${entry.method} ${entry.path}`),
      ).size,
    ).toBe(70);
    for (const entry of WORK_COLLAB_ROUTE_CONTRACT_MANIFEST) {
      expect(entry.path.startsWith("/api/v1/")).toBe(true);
      expect(["json_contract", "stream_with_json_input"]).toContain(entry.category);
    }
    expect(
      WORK_COLLAB_ROUTE_CONTRACT_MANIFEST.filter(
        (entry) => entry.category === "stream_with_json_input",
      ),
    ).toEqual([
      {
        method: "GET",
        path: "/api/v1/calendar/feed.ics",
        category: "stream_with_json_input",
        reason:
          "Streams text/calendar iCalendar feed while validating query parameters via contract schema",
      },
    ]);
    expect(WORK_COLLAB_ROUTE_CONTRACT_MANIFEST).toContainEqual({
      method: "POST",
      path: "/api/v1/tasks/:id/complete",
      category: "json_contract",
    });
    expect(WORK_COLLAB_ROUTE_CONTRACT_MANIFEST).toContainEqual({
      method: "DELETE",
      path: "/api/v1/workflow-states/:id",
      category: "json_contract",
    });
    expect(WORK_COLLAB_ROUTE_CONTRACT_MANIFEST).toContainEqual({
      method: "POST",
      path: "/api/v1/thread-bindings/:id/cancel",
      category: "json_contract",
    });
    expect(WORK_COLLAB_ROUTE_CONTRACT_MANIFEST).toContainEqual({
      method: "GET",
      path: "/api/v1/tasks/stats",
      category: "json_contract",
    });
    expect(WORK_COLLAB_ROUTE_CONTRACT_MANIFEST).toContainEqual({
      method: "GET",
      path: "/api/v1/inbox/feed",
      category: "json_contract",
    });
  });

  test("descriptors keep only method, path, and statuses at runtime", () => {
    expect(TASKS_COMPLETE_ENDPOINT).toEqual({
      method: "POST",
      path: "/api/v1/tasks/:id/complete",
      statuses: [200],
    });
    expect(TASKS_CREATE_ENDPOINT).toEqual({
      method: "POST",
      path: "/api/v1/tasks",
      statuses: [200, 201],
    });
    expect(TASKS_DELETE_ENDPOINT).toEqual({
      method: "DELETE",
      path: "/api/v1/tasks/:id",
      statuses: [200],
    });
    expect(CALENDAR_FEED_ICS_ENDPOINT).toEqual({
      method: "GET",
      path: "/api/v1/calendar/feed.ics",
      statuses: [200],
    });
    expect(CALENDAR_SCHEDULE_OVERVIEW_ENDPOINT.path).toBe(
      "/api/v1/calendar/schedule-overview",
    );
    expect(ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT.path).toBe("/api/v1/comments/:id/replies");
    expect(THREAD_BINDINGS_CANCEL_ENDPOINT.path).toBe("/api/v1/thread-bindings/:id/cancel");
    expect(INBOX_FEED_ENDPOINT.path).toBe("/api/v1/inbox/feed");
    const allContractTypes: AllContractTypes | null = null;
    expect(allContractTypes).toBeNull();
  });

  test("completeTaskBody client input allows omitting completed (defaults to true server-side)", () => {
    const emptyBody: CompleteTaskBodyInput = {};
    const request: ContractRequestInput<typeof TASKS_COMPLETE_ENDPOINT> = {
      params: { id: "tsk_1" },
      body: emptyBody,
    };
    expect(request.body).toEqual({});
    expect(request.params).toEqual({ id: "tsk_1" });
    const explicitBody: CompleteTaskBodyInput = { completed: false, expectedVersion: 2 };
    expect(explicitBody.completed).toBe(false);
    expect(explicitBody.expectedVersion).toBe(2);
  });

  test("threads.cancel client input exposes reason, lastSummary, and force", () => {
    const cancelBody: CancelThreadBindingInput = {
      reason: "user stopped",
      lastSummary: "partial summary",
      force: true,
    };
    const request: ContractRequestInput<typeof THREAD_BINDINGS_CANCEL_ENDPOINT> = {
      params: { id: "bnd_1" },
      body: cancelBody,
    };
    expect(request.body).toEqual({
      reason: "user stopped",
      lastSummary: "partial summary",
      force: true,
    });
  });

  test("reply entity comment client input accepts mentionBindingId and bridgeSessionId", () => {
    const replyBody: ReplyEntityCommentBodyInput = {
      bodyMarkdown: "Please investigate",
      mentionBindingId: asThreadBindingId("bnd_1"),
      bridgeSessionId: asBridgeSessionId("bgs_1"),
    };
    const request: ContractRequestInput<typeof ENTITY_COMMENT_REPLIES_CREATE_ENDPOINT> = {
      params: { id: "cmt_1" },
      body: replyBody,
    };
    expect(request.body).toMatchObject({
      bodyMarkdown: "Please investigate",
      mentionBindingId: "bnd_1",
      bridgeSessionId: "bgs_1",
    });
  });

  test("calendar client query accepts boolean | undefined includeCompleted", () => {
    const queries: readonly CalendarScheduleOverviewClientQuery[] = [
      { start: "2026-01-01", end: "2026-01-31" },
      { start: "2026-01-01", end: "2026-01-31", includeCompleted: true },
      { start: "2026-01-01", end: "2026-01-31", includeCompleted: false },
      { start: "2026-01-01", end: "2026-01-31", includeCompleted: undefined },
    ];
    expect(queries).toHaveLength(4);
    const feedQuery: CalendarFeedIcsUrlOptions = {
      start: "2026-01-01",
      end: "2026-01-31",
      includeCompleted: undefined,
    };
    expect(feedQuery.includeCompleted).toBeUndefined();
  });

  test("list comment threads client query allows omitting the defaulted status", () => {
    const query: ListCommentThreadsQueryInput = {
      targetType: "task",
      targetId: "tsk_1",
    };
    expect(query.status).toBeUndefined();
  });

  test("DocumentGraphEdge and DispatchEntityCommentResponse discriminate strictly", () => {
    const linkEdge: DocumentGraphEdge = {
      id: "lnk_1",
      sourceDocumentId: asDocumentId("doc_a"),
      targetDocumentId: asDocumentId("doc_b"),
      anchorText: "ref",
      kind: "link",
      relationKind: "wikilink",
      direction: "out",
      evidenceQuote: "see ref",
    };
    const semanticEdge: DocumentGraphEdge = {
      id: "semantic:doc_a:doc_c",
      sourceDocumentId: asDocumentId("doc_a"),
      targetDocumentId: asDocumentId("doc_c"),
      anchorText: null,
      kind: "semantic",
      relationKind: null,
      direction: "out",
      evidenceQuote: null,
      weight: 0.85,
    };
    expect(linkEdge.kind).toBe("link");
    expect("weight" in linkEdge).toBe(false);
    expect(semanticEdge.kind).toBe("semantic");
    expect(semanticEdge.weight).toBe(0.85);

    const mockComment = {} as EntityCommentRecord;
    const mockWake = {} as WakeEnvelope;
    const dispatchedRes: DispatchEntityCommentResponse = {
      dispatched: true,
      comment: mockComment,
      binding: null,
      wakeEvent: mockWake,
    };
    const skippedRes: DispatchEntityCommentResponse = {
      dispatched: false,
      comment: mockComment,
      binding: null,
      wakeEvent: null,
    };
    const getWake = (res: DispatchEntityCommentResponse): WakeEnvelope | null =>
      res.dispatched ? res.wakeEvent : null;
    expect(getWake(dispatchedRes)).toBe(mockWake);
    expect(getWake(skippedRes)).toBeNull();
  });
});
