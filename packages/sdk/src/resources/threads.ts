import type {
  AdeThreadBinding,
  BridgeSessionRecord,
  ThreadBindingId,
  WakeEnvelope,
  WakeEventId,
} from "@inkade/core";
import {
  THREAD_BINDINGS_ACTIVITIES_ENDPOINT,
  THREAD_BINDINGS_APPROVE_ENDPOINT,
  THREAD_BINDINGS_ARCHIVE_ENDPOINT,
  THREAD_BINDINGS_CANCEL_ENDPOINT,
  THREAD_BINDINGS_CLAIM_ENDPOINT,
  THREAD_BINDINGS_COMPLETE_ENDPOINT,
  THREAD_BINDINGS_CREATE_ENDPOINT,
  THREAD_BINDINGS_DELETE_ENDPOINT,
  THREAD_BINDINGS_GET_ENDPOINT,
  THREAD_BINDINGS_LIST_ENDPOINT,
  THREAD_BINDINGS_RELEASE_ENDPOINT,
  THREAD_BINDINGS_RETRY_ENDPOINT,
  THREAD_BINDINGS_STEER_ENDPOINT,
  THREAD_BINDINGS_UNDO_APPROVAL_ENDPOINT,
  THREAD_BINDINGS_UPDATE_ENDPOINT,
  WAKE_ACK_ENDPOINT,
  WAKE_POLL_ENDPOINT,
  WAKE_SESSIONS_HEARTBEAT_ENDPOINT,
  WAKE_SESSIONS_LIST_ENDPOINT,
  WAKE_WAIT_ENDPOINT,
  type AckWakeEventBodyInput,
  type AppendThreadActivityBodyInput,
  type ApproveThreadBindingBodyInput,
  type BridgeSessionsListQuery,
  type CancelThreadBindingInput,
  type ClaimThreadBindingBodyInput,
  type CreateThreadBindingBodyInput,
  type GetThreadBindingQueryInput,
  type HeartbeatBridgeSessionBodyInput,
  type PatchThreadBindingBodyInput,
  type PollWakeEventsBodyInput,
  type ReleaseThreadBindingBodyInput,
  type SteerThreadBindingBodyInput,
  type WaitWakeEventsQueryInput,
} from "@inkade/core/contracts";
import type { InkadeHttpTransport } from "../http-transport.ts";
import type { ThreadBindingListFilter } from "../query-keys.ts";
import { ADE_THREAD_STATUSES } from "@inkade/core/pure";

export interface ThreadRequestOptions {
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMs?: number | undefined;
}

function buildThreadRequestInit(
  options?: ThreadRequestOptions,
): { readonly signal?: AbortSignal; readonly timeoutMs?: number } | undefined {
  if (!options?.signal && options?.timeoutMs === undefined) return undefined;
  return {
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
  };
}

export type ListThreadBindingsParams = ThreadBindingListFilter;

export interface ThreadBindingsResource {
  list(
    params?: ListThreadBindingsParams,
    options?: ThreadRequestOptions,
  ): Promise<readonly AdeThreadBinding[]>;
  get(
    bindingId: ThreadBindingId,
    options?: GetThreadBindingQueryInput,
  ): Promise<AdeThreadBinding>;
  upsert(input: CreateThreadBindingBodyInput): Promise<AdeThreadBinding>;
  update(bindingId: ThreadBindingId, input: PatchThreadBindingBodyInput): Promise<AdeThreadBinding>;
  retry(bindingId: ThreadBindingId): Promise<AdeThreadBinding>;
  undoApproval(bindingId: ThreadBindingId): Promise<AdeThreadBinding>;
  complete(bindingId: ThreadBindingId): Promise<AdeThreadBinding>;
  archive(bindingId: ThreadBindingId): Promise<AdeThreadBinding>;
  claim(bindingId: ThreadBindingId, input: ClaimThreadBindingBodyInput): Promise<AdeThreadBinding>;
  approve(bindingId: ThreadBindingId, input: ApproveThreadBindingBodyInput): Promise<AdeThreadBinding>;
  steer(
    bindingId: ThreadBindingId,
    input: SteerThreadBindingBodyInput,
  ): Promise<AdeThreadBinding>;
  appendActivity(bindingId: ThreadBindingId, activity: AppendThreadActivityBodyInput): Promise<AdeThreadBinding>;
  release(bindingId: ThreadBindingId): Promise<AdeThreadBinding>;
  cancel(
    bindingId: ThreadBindingId,
    input?: CancelThreadBindingInput,
  ): Promise<AdeThreadBinding>;
  delete(bindingId: ThreadBindingId): Promise<void>;
  heartbeatBridgeSession(
    input: HeartbeatBridgeSessionBodyInput,
    options?: ThreadRequestOptions,
  ): Promise<BridgeSessionRecord>;
  listBridgeSessions(params?: BridgeSessionsListQuery): Promise<readonly BridgeSessionRecord[]>;
  pollWakeEvents(
    input?: PollWakeEventsBodyInput,
    options?: ThreadRequestOptions,
  ): Promise<readonly WakeEnvelope[]>;
  waitWakeEvents(
    input?: WaitWakeEventsQueryInput,
    options?: ThreadRequestOptions,
  ): Promise<readonly WakeEnvelope[]>;
  ackWakeEvent(
    wakeId: WakeEventId,
    input?: AckWakeEventBodyInput,
    options?: ThreadRequestOptions,
  ): Promise<WakeEnvelope>;
}

function createWakeBridgeMethods(
  transport: InkadeHttpTransport,
): Pick<
  ThreadBindingsResource,
  | "heartbeatBridgeSession"
  | "listBridgeSessions"
  | "pollWakeEvents"
  | "waitWakeEvents"
  | "ackWakeEvent"
> {
  return {
    async heartbeatBridgeSession(input, options) {
      const res = await transport.requestContract(
        WAKE_SESSIONS_HEARTBEAT_ENDPOINT,
        { body: input },
        buildThreadRequestInit(options),
      );
      return res.session;
    },

    async listBridgeSessions(params = {}) {
      const res = await transport.requestContract(WAKE_SESSIONS_LIST_ENDPOINT, {
        query: params,
      });
      return res.sessions;
    },

    async pollWakeEvents(input = {}, options) {
      const res = await transport.requestContract(
        WAKE_POLL_ENDPOINT,
        { body: input },
        buildThreadRequestInit(options),
      );
      return res.wakes;
    },

    async waitWakeEvents(input = {}, options) {
      const res = await transport.requestContract(
        WAKE_WAIT_ENDPOINT,
        { query: input },
        buildThreadRequestInit(options),
      );
      return res.wakes;
    },

    async ackWakeEvent(wakeId, input = {}, options) {
      const res = await transport.requestContract(
        WAKE_ACK_ENDPOINT,
        {
          params: { id: wakeId },
          body: input,
        },
        buildThreadRequestInit(options),
      );
      return res.wake;
    },
  };
}

export function createThreadBindingsResource(
  transport: InkadeHttpTransport,
): ThreadBindingsResource {
  return {
    async list(params = {}, options) {
      const res = await transport.requestContract(
        THREAD_BINDINGS_LIST_ENDPOINT,
        { query: params },
        buildThreadRequestInit(options),
      );
      return res.bindings;
    },

    async get(bindingId, options) {
      const res = await transport.requestContract(THREAD_BINDINGS_GET_ENDPOINT, {
        params: { id: bindingId },
        query: options,
      });
      return res.binding;
    },

    async upsert(input) {
      const body: CreateThreadBindingBodyInput = {
        status: ADE_THREAD_STATUSES.byKey.Queued,
        unreadResult: false,
        ...input,
      };
      const res = await transport.requestContract(THREAD_BINDINGS_CREATE_ENDPOINT, { body });
      return res.binding;
    },

    async update(bindingId, input) {
      const res = await transport.requestContract(THREAD_BINDINGS_UPDATE_ENDPOINT, {
        params: { id: bindingId },
        body: input,
      });
      return res.binding;
    },

    async retry(bindingId) {
      const res = await transport.requestContract(THREAD_BINDINGS_RETRY_ENDPOINT, {
        params: { id: bindingId },
      });
      return res.binding;
    },

    async undoApproval(bindingId) {
      const res = await transport.requestContract(THREAD_BINDINGS_UNDO_APPROVAL_ENDPOINT, {
        params: { id: bindingId },
      });
      return res.binding;
    },

    async complete(bindingId) {
      const res = await transport.requestContract(THREAD_BINDINGS_COMPLETE_ENDPOINT, {
        params: { id: bindingId },
      });
      return res.binding;
    },

    async archive(bindingId) {
      const res = await transport.requestContract(THREAD_BINDINGS_ARCHIVE_ENDPOINT, {
        params: { id: bindingId },
      });
      return res.binding;
    },

    async claim(bindingId, input) {
      const res = await transport.requestContract(THREAD_BINDINGS_CLAIM_ENDPOINT, {
        params: { id: bindingId },
        body: input,
      });
      return res.binding;
    },

    async approve(bindingId, input) {
      const res = await transport.requestContract(THREAD_BINDINGS_APPROVE_ENDPOINT, {
        params: { id: bindingId },
        body: input,
      });
      return res.binding;
    },

    async steer(bindingId, input) {
      const res = await transport.requestContract(THREAD_BINDINGS_STEER_ENDPOINT, {
        params: { id: bindingId },
        body: input,
      });
      return res.binding;
    },

    async appendActivity(bindingId, activity) {
      const res = await transport.requestContract(THREAD_BINDINGS_ACTIVITIES_ENDPOINT, {
        params: { id: bindingId },
        body: activity,
      });
      return res.binding;
    },

    async release(bindingId) {
      const body: ReleaseThreadBindingBodyInput = {};
      const res = await transport.requestContract(THREAD_BINDINGS_RELEASE_ENDPOINT, {
        params: { id: bindingId },
        body,
      });
      return res.binding;
    },

    async cancel(bindingId, input) {
      const res = await transport.requestContract(THREAD_BINDINGS_CANCEL_ENDPOINT, {
        params: { id: bindingId },
        body: input ?? {},
      });
      return res.binding;
    },

    async delete(bindingId) {
      await transport.requestContract(THREAD_BINDINGS_DELETE_ENDPOINT, {
        params: { id: bindingId },
      });
    },

    ...createWakeBridgeMethods(transport),
  };
}
