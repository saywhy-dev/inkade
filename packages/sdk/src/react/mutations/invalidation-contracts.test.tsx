import { afterEach, describe, expect, test } from "bun:test";
import {
  asDocumentId,
  asEntityCommentId,
  asLinkId,
  asProjectId,
  asProjectMilestoneId,
  asTaskId,
  asTaskReminderId,
  asUserId,
} from "@inkade/core";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import React, { act } from "react";
import { createInkadeClient, type FetchLike } from "../../client.ts";
import { inkadeQueryKeys } from "../../query-keys.ts";
import { FIXED_TEST_ISO, jsonResponse, makeTestDocument } from "../../test-helpers.ts";
import { InkadeSdkProvider } from "../provider.tsx";
import { useAttestDocumentOwnerMutation } from "./documents.ts";
import { useDeleteEntityCommentMutation, useDeleteEntityLinkMutation } from "./entities.ts";
import { useDeleteProjectMilestoneMutation } from "./projects.ts";
import { useDeleteTaskReminderMutation } from "./tasks.ts";

interface MinimalRoot {
  render(element: React.ReactNode): void;
  unmount(): void;
}
type CreateRootFn = (container: unknown) => MinimalRoot;
interface JsdomWindowLike extends Record<string, unknown> {
  readonly document: {
    readonly body: { appendChild(node: unknown): void };
    createElement(tag: string): { remove(): void };
  };
  close(): void;
}
type JsdomCtor = new (html: string, options: { url: string }) => {
  readonly window: JsdomWindowLike;
};

const webRequire = createRequire(resolve(import.meta.dir, "../../../../../apps/web/package.json"));
const { JSDOM } = webRequire("jsdom") as { readonly JSDOM: JsdomCtor };
const { createRoot } = webRequire("react-dom/client") as { readonly createRoot: CreateRootFn };

const cleanups: Array<() => void | Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn) await fn();
  }
});

function mountInDom(element: React.ReactElement): void {
  const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
  const prevWindow = (globalThis as Record<string, unknown>).window;
  const prevDocument = (globalThis as Record<string, unknown>).document;
  const prevActEnv = (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT;

  (globalThis as Record<string, unknown>).window = dom.window;
  (globalThis as Record<string, unknown>).document = dom.window.document;
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

  const container = dom.window.document.createElement("div");
  dom.window.document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });

  cleanups.push(async () => {
    act(() => {
      root.unmount();
    });
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    container.remove();
    dom.window.close();
    (globalThis as Record<string, unknown>).window = prevWindow;
    (globalThis as Record<string, unknown>).document = prevDocument;
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = prevActEnv;
  });
}

interface RecordedRequest {
  readonly method: string;
  readonly path: string;
  readonly search: string;
  readonly body: unknown;
}

function createRecordingClient(responseFor: (request: RecordedRequest) => Response): {
  readonly client: ReturnType<typeof createInkadeClient>;
  readonly requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fetchFn: FetchLike = (input, init) => {
    const url = new URL(
      typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
    );
    const rawBody = init?.body;
    const body = typeof rawBody === "string" ? (JSON.parse(rawBody) as unknown) : undefined;
    const request: RecordedRequest = {
      method: (init?.method ?? "GET").toUpperCase(),
      path: url.pathname,
      search: url.search,
      body,
    };
    requests.push(request);
    return Promise.resolve(responseFor(request));
  };
  return {
    client: createInkadeClient({ baseUrl: "http://127.0.0.1:4610", fetch: fetchFn }),
    requests,
  };
}

function makeQueryClient(): QueryClient {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  cleanups.push(() => {
    qc.clear();
  });
  return qc;
}

function recordInvalidations(qc: QueryClient): Array<readonly unknown[]> {
  const keys: Array<readonly unknown[]> = [];
  const original = qc.invalidateQueries.bind(qc);
  const spy = ((filters, options) => {
    const key = (filters as unknown as { readonly queryKey?: readonly unknown[] } | undefined)
      ?.queryKey;
    if (key) keys.push(key);
    return original(filters, options);
  }) as QueryClient["invalidateQueries"];
  qc.invalidateQueries = spy;
  return keys;
}

async function runMutation(run: () => Promise<unknown>): Promise<void> {
  await act(async () => {
    await run();
    await new Promise((r) => setTimeout(r, 0));
  });
}

describe("React mutation invalidation context contracts", () => {
  test("useDeleteEntityCommentMutation scopes thread invalidation to explicit targets and falls back only on explicit null", async () => {
    const commentId = asEntityCommentId("cmt_invalid_1");
    const taskId = asTaskId("tsk_scope_1");
    const otherTaskId = asTaskId("tsk_scope_2");
    const { client, requests } = createRecordingClient((request) => {
      if (request.method === "DELETE" && request.path === `/api/v1/comments/${commentId}`) {
        return jsonResponse({ deleted: true, id: commentId });
      }
      return jsonResponse({});
    });
    const qc = makeQueryClient();
    const targetThreadKey = inkadeQueryKeys.entityCommentThreadsPrefix("task", taskId);
    const otherThreadKey = inkadeQueryKeys.entityCommentThreadsPrefix("task", otherTaskId);
    qc.setQueryData(targetThreadKey, []);
    qc.setQueryData(otherThreadKey, []);
    const invalidations = recordInvalidations(qc);

    let mutation: ReturnType<typeof useDeleteEntityCommentMutation> | null = null;
    function Harness(): null {
      mutation = useDeleteEntityCommentMutation();
      return null;
    }
    mountInDom(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <Harness />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await runMutation(() =>
      mutation!.mutateAsync({
        commentId,
        targetType: "task",
        targetId: taskId,
      }),
    );
    expect(requests).toContainEqual({
      method: "DELETE",
      path: `/api/v1/comments/${commentId}`,
      search: "",
      body: undefined,
    });
    expect(invalidations).toContainEqual(targetThreadKey);
    expect(invalidations).not.toContainEqual(inkadeQueryKeys.entityCommentThreadsPrefix());
    expect(invalidations).toContainEqual(inkadeQueryKeys.entityComment(commentId));
    expect(qc.getQueryState(targetThreadKey)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(otherThreadKey)?.isInvalidated).toBe(false);

    invalidations.length = 0;
    await runMutation(() =>
      mutation!.mutateAsync({
        commentId,
        targetType: null,
        targetId: null,
      }),
    );
    expect(invalidations).toContainEqual(inkadeQueryKeys.entityCommentThreadsPrefix());
    expect(invalidations).not.toContainEqual(targetThreadKey);
    expect(qc.getQueryState(otherThreadKey)?.isInvalidated).toBe(true);
  });

  test("useDeleteEntityLinkMutation invalidates the exact document backlinks key unless null opts into prefix invalidation", async () => {
    const linkId = asLinkId("lnk_invalid_1");
    const documentId = asDocumentId("doc_backlinks_1");
    const otherDocumentId = asDocumentId("doc_backlinks_2");
    const { client, requests } = createRecordingClient((request) => {
      if (request.method === "DELETE" && request.path === `/api/v1/entity-links/${linkId}`) {
        return jsonResponse({ deleted: true, id: linkId });
      }
      return jsonResponse({});
    });
    const qc = makeQueryClient();
    const documentBacklinksKey = inkadeQueryKeys.backlinks(documentId);
    const otherBacklinksKey = inkadeQueryKeys.backlinks(otherDocumentId);
    qc.setQueryData(documentBacklinksKey, []);
    qc.setQueryData(otherBacklinksKey, []);
    const invalidations = recordInvalidations(qc);

    let mutation: ReturnType<typeof useDeleteEntityLinkMutation> | null = null;
    function Harness(): null {
      mutation = useDeleteEntityLinkMutation();
      return null;
    }
    mountInDom(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <Harness />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await runMutation(() => mutation!.mutateAsync({ linkId, targetDocumentId: documentId }));
    expect(requests).toContainEqual({
      method: "DELETE",
      path: `/api/v1/entity-links/${linkId}`,
      search: "",
      body: undefined,
    });
    expect(invalidations).toContainEqual(documentBacklinksKey);
    expect(invalidations).not.toContainEqual(inkadeQueryKeys.backlinksPrefix());
    expect(qc.getQueryState(documentBacklinksKey)?.isInvalidated).toBe(true);
    expect(qc.getQueryState(otherBacklinksKey)?.isInvalidated).toBe(false);

    invalidations.length = 0;
    await runMutation(() => mutation!.mutateAsync({ linkId, targetDocumentId: null }));
    expect(invalidations).toContainEqual(inkadeQueryKeys.backlinksPrefix());
    expect(invalidations).not.toContainEqual(documentBacklinksKey);
    expect(qc.getQueryState(otherBacklinksKey)?.isInvalidated).toBe(true);
  });

  test("useAttestDocumentOwnerMutation forwards AttestDocumentInput and updates document plus guidance caches", async () => {
    const documentId = asDocumentId("doc_attest_1");
    const before = makeTestDocument({ id: documentId, version: 3, ownerAttestedAt: null });
    const attested = makeTestDocument({
      id: documentId,
      version: 4,
      ownerAttestedAt: FIXED_TEST_ISO,
      ownerAttestedBy: asUserId("usr_1"),
      ownerAttestedHash: "hash_attest_1",
    });
    const { client, requests } = createRecordingClient((request) => {
      if (
        request.method === "POST" &&
        request.path === `/api/v1/documents/${documentId}/attest`
      ) {
        return jsonResponse({ document: attested });
      }
      return jsonResponse({});
    });
    const qc = makeQueryClient();
    const documentKey = inkadeQueryKeys.document(documentId);
    const guidanceKey = inkadeQueryKeys.guidance({});
    qc.setQueryData(documentKey, before);
    qc.setQueryData(guidanceKey, { layers: [] });
    const invalidations = recordInvalidations(qc);

    let mutation: ReturnType<typeof useAttestDocumentOwnerMutation> | null = null;
    function Harness(): null {
      mutation = useAttestDocumentOwnerMutation();
      return null;
    }
    mountInDom(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <Harness />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await runMutation(() =>
      mutation!.mutateAsync({
        documentId,
        input: { expectedVersion: 3, expectedContentHash: "hash_attest_1" },
      }),
    );
    expect(requests).toContainEqual({
      method: "POST",
      path: `/api/v1/documents/${documentId}/attest`,
      search: "",
      body: { expectedVersion: 3, expectedContentHash: "hash_attest_1" },
    });
    expect(qc.getQueryData(documentKey)).toEqual(attested);
    expect(invalidations).toContainEqual(documentKey);
    expect(invalidations).toContainEqual(inkadeQueryKeys.outlineNodes(documentId));
    expect(invalidations).toContainEqual(inkadeQueryKeys.guidancePrefix());
    expect(invalidations).toContainEqual(inkadeQueryKeys.projectGuidancePrefix());
    expect(invalidations).toContainEqual(inkadeQueryKeys.schemaDiscoveryPrefix());
  });

  test("delete task reminder and project milestone hooks require explicit task/project scope or null", async () => {
    const taskId = asTaskId("tsk_invalid_reminder");
    const reminderId = asTaskReminderId("trm_invalid_1");
    const projectId = asProjectId("prj_invalid_milestone");
    const milestoneId = asProjectMilestoneId("mls_invalid_1");
    const { client, requests } = createRecordingClient((request) => {
      if (
        request.method === "DELETE" &&
        request.path === `/api/v1/task-reminders/${reminderId}`
      ) {
        return jsonResponse({ deleted: true, id: reminderId });
      }
      if (request.method === "DELETE" && request.path === `/api/v1/milestones/${milestoneId}`) {
        return jsonResponse({ deleted: true, id: milestoneId });
      }
      return jsonResponse({});
    });
    const qc = makeQueryClient();
    const taskKey = inkadeQueryKeys.task(taskId);
    const taskRemindersKey = inkadeQueryKeys.taskReminders(taskId);
    const projectKey = inkadeQueryKeys.project(projectId);
    const projectMilestonesKey = inkadeQueryKeys.projectMilestones(projectId);
    qc.setQueryData(taskKey, {});
    qc.setQueryData(taskRemindersKey, []);
    qc.setQueryData(projectKey, {});
    qc.setQueryData(projectMilestonesKey, []);
    const invalidations = recordInvalidations(qc);

    let deleteReminder: ReturnType<typeof useDeleteTaskReminderMutation> | null = null;
    let deleteMilestone: ReturnType<typeof useDeleteProjectMilestoneMutation> | null = null;
    function Harness(): null {
      deleteReminder = useDeleteTaskReminderMutation();
      deleteMilestone = useDeleteProjectMilestoneMutation();
      return null;
    }
    mountInDom(
      <QueryClientProvider client={qc}>
        <InkadeSdkProvider client={client}>
          <Harness />
        </InkadeSdkProvider>
      </QueryClientProvider>,
    );

    await runMutation(() => deleteReminder!.mutateAsync({ reminderId, taskId }));
    expect(requests).toContainEqual({
      method: "DELETE",
      path: `/api/v1/task-reminders/${reminderId}`,
      search: `?taskId=${taskId}`,
      body: undefined,
    });
    expect(invalidations).toContainEqual(taskKey);
    expect(invalidations).toContainEqual(taskRemindersKey);

    invalidations.length = 0;
    await runMutation(() => deleteReminder!.mutateAsync({ reminderId, taskId: null }));
    expect(requests).toContainEqual({
      method: "DELETE",
      path: `/api/v1/task-reminders/${reminderId}`,
      search: "",
      body: undefined,
    });
    expect(invalidations).not.toContainEqual(taskKey);
    expect(invalidations).toContainEqual(inkadeQueryKeys.tasksPrefix());

    invalidations.length = 0;
    await runMutation(() => deleteMilestone!.mutateAsync({ milestoneId, projectId }));
    expect(invalidations).toContainEqual(projectKey);
    expect(invalidations).toContainEqual(projectMilestonesKey);

    invalidations.length = 0;
    await runMutation(() =>
      deleteMilestone!.mutateAsync({ milestoneId, projectId: null }),
    );
    expect(invalidations).not.toContainEqual(projectKey);
    expect(invalidations).toContainEqual(inkadeQueryKeys.projectPrefix());
    expect(invalidations).toContainEqual(inkadeQueryKeys.projectMilestonesPrefix());
  });
});
