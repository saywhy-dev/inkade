import "../../test-utils/bootstrap-dom.ts";
import { afterEach, describe, expect, it } from "bun:test";
import { asSpaceId, type CreateDocumentInput } from "@inkade/core";
import { t } from "@inkade/i18n";
import { useLocalFirstCreateDocument, useOptionalSyncEngine } from "@inkade/client-runtime";
import { installWebDomHarness, type WebDomHarness } from "../../test-utils/dom-harness.ts";
import { createTestInkadeClient } from "../../test-utils/factories.ts";
import {
  clearNewDocDraftCreateStarted,
  hasNewDocDraftCreateStarted,
  markNewDocDraftCreateStarted,
} from "../shell/new-doc-draft-session.ts";
import {
  deriveDeterministicDraftDocumentId,
  listAllPendingNewDocOfflineQueueItems,
} from "../shell/new-doc-offline-queue.ts";
import {
  handleNewDocUnloadDraft,
  runDraftMaterialization,
} from "./useDocumentLocalDraftLifecycle.ts";

const SCOPE = "http://localhost:3456";
const KEY = "draft_sync_engine_regression";

function syncContext(online: boolean): ReturnType<typeof useOptionalSyncEngine> {
  return {
    engine: { getState: () => ({ online }) },
    replicaStore: {},
  } as unknown as ReturnType<typeof useOptionalSyncEngine>;
}

function localFirstCreate(mutateAsync: () => Promise<never>): ReturnType<typeof useLocalFirstCreateDocument> {
  return { mutateAsync } as unknown as ReturnType<typeof useLocalFirstCreateDocument>;
}

const CREATE_INPUT: CreateDocumentInput = {
  spaceId: asSpaceId("spc_research"),
  kind: "article",
  title: "sync engine draft",
  contentMarkdown: "body",
  tags: [],
};

describe("runDraftMaterialization releases the consume marker on definite create failures", () => {
  let harness: WebDomHarness | null = null;

  afterEach(() => {
    clearNewDocDraftCreateStarted(SCOPE, KEY);
    harness?.cleanup();
    harness = null;
  });

  it("clears the marker when an authoritative 400 create fails with a live sync engine", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    markNewDocDraftCreateStarted(SCOPE, KEY);
    const client = createTestInkadeClient();
    client.documents.create = (() =>
      Promise.resolve((() => {
        throw Object.assign(new Error("bad request"), { status: 400 });
      })()));

    const result = await runDraftMaterialization({
      syncCtx: syncContext(true),
      localFirstCreateDoc: localFirstCreate(() => Promise.reject(new Error("unused"))),
      client,
      workspaceScope: SCOPE,
      activeDraftKey: KEY,
      currentWorkspaceId: undefined,
      createInput: CREATE_INPUT,
      t,
      persistSnapshot: () => {},
      finalizeCreatedDocument: () => {},
    });

    expect(result).toBeNull();
    expect(hasNewDocDraftCreateStarted(SCOPE, KEY)).toBe(false);
  });

  it("clears the marker when the offline local-first enqueue fails synchronously", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    markNewDocDraftCreateStarted(SCOPE, KEY);

    const result = await runDraftMaterialization({
      syncCtx: syncContext(false),
      localFirstCreateDoc: localFirstCreate(() => Promise.reject(new Error("invalid space"))),
      client: createTestInkadeClient(),
      workspaceScope: SCOPE,
      activeDraftKey: KEY,
      currentWorkspaceId: undefined,
      createInput: CREATE_INPUT,
      t,
      persistSnapshot: () => {},
      finalizeCreatedDocument: () => {},
    });

    expect(result).toBeNull();
    expect(hasNewDocDraftCreateStarted(SCOPE, KEY)).toBe(false);
  });

  it("uses deriveDeterministicDraftDocumentId when materializing offline via SyncEngine", async () => {
    harness = installWebDomHarness({ locale: "en-US" });
    let capturedId: string | undefined;
    const result = await runDraftMaterialization({
      syncCtx: syncContext(false),
      localFirstCreateDoc: {
        mutateAsync: (input: { readonly id?: string }) => {
          capturedId = input.id;
          return Promise.resolve({
            document: { id: input.id, kind: "article", title: "offline", contentMarkdown: "body", version: 1 },
            mutationId: "mut_1",
          });
        },
      } as unknown as ReturnType<typeof useLocalFirstCreateDocument>,
      client: createTestInkadeClient(),
      workspaceScope: SCOPE,
      activeDraftKey: KEY,
      currentWorkspaceId: undefined,
      createInput: CREATE_INPUT,
      t,
      persistSnapshot: () => {},
      finalizeCreatedDocument: () => {},
    });

    expect(result).not.toBeNull();
    expect(capturedId).toBe(deriveDeterministicDraftDocumentId(KEY));
  });

  it("queues unload draft offline without keepalive POST when SyncEngine is offline even if navigator.onLine is true", () => {
    harness = installWebDomHarness({ locale: "en-US" });
    harness.window.localStorage.setItem("inkade:auth-token", "tok_test_offline_draft");
    const client = createTestInkadeClient();
    let keepaliveCalls = 0;
    client.documents.create = () => {
      keepaliveCalls += 1;
      return Promise.reject(new Error("should not fire keepalive POST"));
    };

    const queued = handleNewDocUnloadDraft({
      syncEngine: { getState: () => ({ online: false }) } as unknown as NonNullable<
        ReturnType<typeof useOptionalSyncEngine>
      >["engine"],
      client,
      workspaceScope: SCOPE,
      activeDraftKey: KEY,
      currentWorkspaceId: undefined,
      draft: {
        key: KEY,
        kind: "article",
        spaceId: asSpaceId("spc_research"),
        spaceExplicit: true,
        title: "Offline unload title",
        contentMarkdown: "Unload body",
        tags: [],
        properties: null,
        hasUserInput: true,
        restoredFromStorage: false,
      },
      title: "Offline unload title",
      contentMarkdown: "Unload body",
      persistSnapshot: () => {},
    });

    expect(queued).toBe("queued_offline");
    expect(keepaliveCalls).toBe(0);
    const items = listAllPendingNewDocOfflineQueueItems();
    expect(items).toHaveLength(1);
    expect(items[0]?.item.documentId).toBe(deriveDeterministicDraftDocumentId(KEY));
  });
});
