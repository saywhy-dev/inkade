import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, type CreateDocumentInput } from "@inkade/core";
import { t } from "@inkade/i18n";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { QueryClient } from "@tanstack/react-query";
import { createTestInkadeClient, makeTestDoc } from "../../test-utils/factories.ts";
import { readStoredNewDocDraft, writeStoredNewDocDraft } from "../shell/new-doc-draft.ts";
import { listAllPendingNewDocOfflineQueueItems } from "../shell/new-doc-offline-queue.ts";
import {
  clearNewDocDraftCreateStarted,
  hasNewDocDraftCreateStarted,
  markNewDocDraftCreateStarted,
} from "../shell/new-doc-draft-session.ts";
import {
  buildInitialDraftState,
  clearNewDocDraftCreateMarkerOnDefinitiveFailure,
  createOrQueueMaterializedDraft,
  dispatchKeepaliveCreateDraft,
  promoteAndSyncCreatedDraft,
} from "./document-draft-persistence.ts";

const SCOPE = "http://localhost:3456";
const DRAFT_KEY = "draft_4xx_regression";

function failedCreate(status: number): never {
  throw Object.assign(new Error(`HTTP ${status}`), { status });
}

describe("new-doc create failure must not eat the local draft", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    clearNewDocDraftCreateStarted(SCOPE, DRAFT_KEY);
    harness?.cleanup();
    harness = null;
  });

  it("restores a 500-character draft after a definitive 400 create failure and a refresh on the same draft key", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const body = "未保存的正文内容".repeat(63); // 8 * 63 = 504 chars
    writeStoredNewDocDraft(SCOPE, {
      draftKey: DRAFT_KEY,
      kind: "article",
      spaceId: asSpaceId("spc_research"),
      title: "不可丢失的草稿",
      contentMarkdown: body,
      tags: [],
      properties: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    markNewDocDraftCreateStarted(SCOPE, DRAFT_KEY);
    const client = createTestInkadeClient();
    client.documents.create = (() => Promise.resolve(failedCreate(400)));

    const result = await createOrQueueMaterializedDraft({
      client,
      workspaceScope: SCOPE,
      activeDraftKey: DRAFT_KEY,
      currentWorkspaceId: undefined,
      createInput: {
        spaceId: asSpaceId("spc_research"),
        kind: "article",
        title: "不可丢失的草稿",
        contentMarkdown: body,
        tags: [],
      } satisfies CreateDocumentInput,
      t,
      persistSnapshot: () => {},
      onCreated: () => {},
    });

    expect(result).toBeNull();
    expect(hasNewDocDraftCreateStarted(SCOPE, DRAFT_KEY)).toBe(false);
    const refreshed = buildInitialDraftState({ key: DRAFT_KEY, workspaceScope: SCOPE, spaces: [] });
    expect(refreshed.contentMarkdown).toBe(body);
    expect(refreshed.title).toBe("不可丢失的草稿");
    expect(refreshed.restoredFromStorage).toBe(true);
  });

  it("clears the marker only for authoritative non-retryable failures, including synchronous exceptions", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    markNewDocDraftCreateStarted(SCOPE, DRAFT_KEY);

    expect(clearNewDocDraftCreateMarkerOnDefinitiveFailure(Object.assign(new Error("bad"), { status: 403 }), SCOPE, DRAFT_KEY)).toBe(true);
    expect(hasNewDocDraftCreateStarted(SCOPE, DRAFT_KEY)).toBe(false);

    markNewDocDraftCreateStarted(SCOPE, DRAFT_KEY);
    expect(clearNewDocDraftCreateMarkerOnDefinitiveFailure(new TypeError("Failed to fetch"), SCOPE, DRAFT_KEY)).toBe(false);
    expect(hasNewDocDraftCreateStarted(SCOPE, DRAFT_KEY)).toBe(true);

    expect(clearNewDocDraftCreateMarkerOnDefinitiveFailure(new Error("synchronous validation exception"), SCOPE, DRAFT_KEY)).toBe(true);
    expect(hasNewDocDraftCreateStarted(SCOPE, DRAFT_KEY)).toBe(false);
  });

  it("keeps the consume marker when a retryable 429 create is queued offline", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const body = "retryable body";
    writeStoredNewDocDraft(SCOPE, {
      draftKey: DRAFT_KEY,
      kind: "article",
      spaceId: asSpaceId("spc_research"),
      title: "Queued",
      contentMarkdown: body,
      tags: [],
      properties: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    markNewDocDraftCreateStarted(SCOPE, DRAFT_KEY);
    const client = createTestInkadeClient();
    client.documents.create = (() => Promise.resolve(failedCreate(429)));

    await createOrQueueMaterializedDraft({
      client,
      workspaceScope: SCOPE,
      activeDraftKey: DRAFT_KEY,
      currentWorkspaceId: undefined,
      createInput: {
        spaceId: asSpaceId("spc_research"),
        kind: "article",
        title: "Queued",
        contentMarkdown: body,
        tags: [],
      } satisfies CreateDocumentInput,
      t,
      persistSnapshot: () => {},
      onCreated: () => {},
    });

    expect(hasNewDocDraftCreateStarted(SCOPE, DRAFT_KEY)).toBe(true);
  });

  it("marks autosave unsaved and keeps the draft when the materialized-doc sync update fails with 4xx", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    const created = makeTestDoc({ contentMarkdown: "# Test Document\n\nolder body" });
    const liveMd = "# Test Document\n\nnewer body";
    writeStoredNewDocDraft(SCOPE, {
      draftKey: DRAFT_KEY,
      kind: "article",
      spaceId: asSpaceId("spc_research"),
      title: "Test Document",
      contentMarkdown: liveMd,
      tags: [],
      properties: null,
      updatedAt: "2026-12-01T00:00:00.000Z",
    });
    const client = createTestInkadeClient();
    client.documents.update = () =>
      Promise.reject(Object.assign(new Error("VERSION_CONFLICT"), { status: 409 }));
    const statuses: string[] = [];

    promoteAndSyncCreatedDraft({
      created,
      liveMd,
      client,
      queryClient: new QueryClient(),
      workspaceScope: SCOPE,
      activeDraftKey: DRAFT_KEY,
      t,
      materializedDocRef: { current: null },
      latestDraftRef: { current: liveMd },
      onSaveSuccessRef: { current: null },
      setIsDirty: () => {},
      setAutosaveStatus: (value) => statuses.push(String(value)),
    });
    await Bun.sleep(0);

    expect(statuses.at(-1)).toBe("unsaved");
    expect(readStoredNewDocDraft(SCOPE, DRAFT_KEY)?.contentMarkdown).toBe(liveMd);
  });

  it("F-P1-02: dispatchKeepaliveCreateDraft clears marker without enqueueing on 400/409, and enqueues on network failure", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    window.localStorage.setItem("inkade:auth-token", "tok_keepalive_test");
    const draft = {
      key: DRAFT_KEY,
      spaceId: asSpaceId("spc_research"),
      spaceExplicit: true,
      kind: "article" as const,
      title: "Keepalive",
      contentMarkdown: "Important",
      tags: [] as string[],
      properties: null,
      hasUserInput: true,
      restoredFromStorage: false,
    };

    for (const status of [400, 409] as const) {
      const key = `${DRAFT_KEY}_${status}`;
      const client = createTestInkadeClient();
      client.documents.create = () => Promise.reject(Object.assign(new Error(`HTTP ${status}`), { status }));
      dispatchKeepaliveCreateDraft({
        client,
        workspaceScope: SCOPE,
        activeDraftKey: key,
        currentWorkspaceId: undefined,
        draft,
        title: "Keepalive",
        contentMarkdown: "Important",
        enqueueOnError: true,
      });
      await Bun.sleep(10);
      expect(hasNewDocDraftCreateStarted(SCOPE, key)).toBe(false);
      expect(listAllPendingNewDocOfflineQueueItems()).toHaveLength(0);
    }

    const netKey = `${DRAFT_KEY}_net`;
    const netClient = createTestInkadeClient();
    netClient.documents.create = () => Promise.reject(new TypeError("Failed to fetch"));
    dispatchKeepaliveCreateDraft({
      client: netClient,
      workspaceScope: SCOPE,
      activeDraftKey: netKey,
      currentWorkspaceId: undefined,
      draft,
      title: "Keepalive",
      contentMarkdown: "Important",
      enqueueOnError: true,
    });
    await Bun.sleep(20);
    expect(listAllPendingNewDocOfflineQueueItems().some((item) => item.draftKey === netKey)).toBe(true);
    clearNewDocDraftCreateStarted(SCOPE, netKey);
  });
});
